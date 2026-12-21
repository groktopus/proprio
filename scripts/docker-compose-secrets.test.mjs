import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const baseEnv = Object.fromEntries(
  ["PATH", "HOME", "SystemRoot", "ComSpec", "TEMP", "TMP", "USERPROFILE"]
    .filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]),
);
const compose = spawnSync("docker", ["compose", "version"], { env: baseEnv });
assert.equal(compose.status, 0, "Docker Compose is required for this integration check.");

const quickstart = "docker/docker-compose.quickstart.yml";
const fullStack = "docker/docker-compose.yml";
const loopbackDatabase = "docker/docker-compose.local-postgres.yml";
const envExample = readFileSync(path.join(repoRoot, "docker/.env.compose.example"), "utf8");
const testValues = {
  BETTER_AUTH_SECRET: "session-test-value",
  PROPRIO_TOOL_ACTION_SIGNING_SECRET: "tool-test-value",
  PROPRIO_POSTGRES_PASSWORD: "0123456789abcdef",
};

function renderCompose(t, files, values) {
  const temporary = mkdtempSync(path.join(os.tmpdir(), "proprio-compose-config-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const envFile = path.join(temporary, "compose.env");
  const valuesFromExample = envExample.replace(/^([A-Z_]+)=$/gm, (line, name) => {
    return Object.hasOwn(values, name) ? `${name}=${values[name]}` : line;
  });
  writeFileSync(envFile, valuesFromExample);
  const overrides = Object.fromEntries(Object.entries(values).filter(([name]) => !Object.hasOwn(testValues, name)));
  return spawnSync("docker", [
    "compose", "--env-file", envFile, ...files.flatMap((file) => ["-f", file]), "config", "--format", "json",
  ], { cwd: repoRoot, env: { ...baseEnv, ...overrides }, encoding: "utf8" });
}

function services(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).services;
}

for (const [file, service, githubOverlay] of [
  [quickstart, "proprio", "docker/docker-compose.github.quickstart.yml"],
  [fullStack, "server", "docker/docker-compose.github.yml"],
]) {
  test(`${file} does not pass a GitHub App signing key from the environment`, (t) => {
    const defaults = services(renderCompose(t, [file], testValues))[service];
    assert.equal(defaults.environment.PROPRIO_GITHUB_DEVICE_ENABLED, "false");
    assert.equal(defaults.environment.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY, undefined);
    assert.equal(defaults.environment.PROPRIO_GITHUB_DEVICE_KEY_OVERLAY, undefined);
    assert.equal(defaults.volumes.some(({ target }) => target === "/run/proprio-github-device-key"), false);
    assert.equal(defaults.security_opt, undefined);
    assert.equal(defaults.cap_drop, undefined);
    const metadata = {
      PROPRIO_GITHUB_DEVICE_ENABLED: "true",
      PROPRIO_GITHUB_DEVICE_CLIENT_ID: "fixtureClient",
      PROPRIO_GITHUB_DEVICE_APP_ID: "123",
      PROPRIO_GITHUB_DEVICE_APP_SLUG: "fixture-app",
    };
    const fixture = {
      ...metadata,
      PROPRIO_GITHUB_DEVICE_PRIVATE_KEY: "fixture\nmultiline",
      PROPRIO_GITHUB_DEVICE_PRIVATE_KEY_FILE: "/operator/fixture-key.pem",
    };
    const result = renderCompose(t, [file], { ...testValues, ...fixture });
    const model = services(result);
    assert.equal(model[service].environment.PROPRIO_GITHUB_DEVICE_LEGACY_KEY_CONFIGURED, "true");
    assert.equal(result.stdout.includes("multiline"), false);
    for (const [name, config] of Object.entries(model)) {
      for (const [key, value] of Object.entries(metadata)) {
        assert.equal(config.environment?.[key], name === service ? value : undefined);
      }
      assert.equal(config.environment?.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY_FILE, undefined);
    }
    const missingPem = renderCompose(t, [file, githubOverlay], testValues);
    assert.notEqual(missingPem.status, 0);
    assert.match(missingPem.stderr, /Set PROPRIO_GITHUB_DEVICE_PRIVATE_KEY_FILE/);

    const configured = services(renderCompose(t, [file, githubOverlay], {
      ...testValues,
      ...metadata,
      PROPRIO_GITHUB_DEVICE_PRIVATE_KEY_FILE: fixture.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY_FILE,
    }));
    assert.deepEqual(Object.keys(configured).sort(), Object.keys(model).sort());
    const app = configured[service];
    assert.equal(app.environment.PROPRIO_GITHUB_DEVICE_KEY_OVERLAY, "true");
    const mount = app.volumes.find(({ target }) => target === "/run/proprio-github-device-key");
    // Some Compose versions omit false fields from the rendered bind options.
    // Verify the source opts out explicitly and reject any rendered override.
    assert.match(readFileSync(path.join(repoRoot, githubOverlay), "utf8"), /^ +create_host_path: false$/m);
    assert.deepEqual({ ...mount, bind: { create_host_path: false, ...mount.bind } }, {
      type: "bind",
      source: fixture.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY_FILE,
      target: "/run/proprio-github-device-key",
      read_only: true,
      bind: { create_host_path: false },
    });
    assert.ok(app.security_opt.includes("no-new-privileges:true"));
    assert.ok(app.cap_drop.includes("SYS_PTRACE"));
  });

  test(`${file} uses the documented setup and production target`, (t) => {
    const model = services(renderCompose(t, [file], testValues));
    const app = model[service];
    assert.equal(app.build.target, "production");
    assert.deepEqual(app.ports.map(({ host_ip, published, target }) => [host_ip, published, target]), [
      ["127.0.0.1", "3100", 3100],
    ]);
    assert.equal(app.environment.PROPRIO_PUBLIC_URL, "http://localhost:3100");
    assert.equal(app.environment.BETTER_AUTH_SECRET, testValues.BETTER_AUTH_SECRET);
    assert.equal(app.environment.PROPRIO_TOOL_ACTION_SIGNING_SECRET, testValues.PROPRIO_TOOL_ACTION_SIGNING_SECRET);

    const legacyModel = services(renderCompose(t, [file], { ...testValues, PROPRIO_TOOL_ACTION_SIGNING_SECRET: "" }));
    assert.equal(legacyModel[service].environment.PROPRIO_TOOL_ACTION_SIGNING_SECRET, "");

    const extraHostname = "other.example.test";
    const customModel = services(renderCompose(t, [file], {
      ...testValues, PROPRIO_PORT: "3200", PROPRIO_ALLOWED_HOSTNAMES: extraHostname,
    }));
    assert.equal(customModel[service].ports[0].published, "3200");
    assert.equal(customModel[service].environment.PROPRIO_PUBLIC_URL, "http://localhost:3200");
    assert.equal(customModel[service].environment.PROPRIO_ALLOWED_HOSTNAMES, extraHostname);

    const explicitModel = services(renderCompose(t, [file], {
      ...testValues, PROPRIO_BIND_IP: "192.0.2.10", PROPRIO_PUBLIC_URL: "https://proprio.example.test",
    }));
    assert.equal(explicitModel[service].ports[0].host_ip, "192.0.2.10");
    assert.equal(explicitModel[service].environment.PROPRIO_PUBLIC_URL, "https://proprio.example.test");
  });
}

test("full-stack database requires its own password, stays private, and checks TCP readiness", (t) => {
  const noPassword = renderCompose(t, [fullStack], { ...testValues, PROPRIO_POSTGRES_PASSWORD: "" });
  assert.notEqual(noPassword.status, 0);
  assert.match(noPassword.stderr, /Set PROPRIO_POSTGRES_PASSWORD/);

  const defaultModel = services(renderCompose(t, [fullStack], testValues));
  assert.equal(defaultModel.db.ports, undefined);
  assert.deepEqual(defaultModel.db.healthcheck.test, [
    "CMD-SHELL", 'pg_isready -h 127.0.0.1 -U "$${POSTGRES_USER}" -d "$${POSTGRES_DB}"',
  ]);
  assert.equal(defaultModel.db.environment.POSTGRES_PASSWORD, testValues.PROPRIO_POSTGRES_PASSWORD);
  const databaseUrl = new URL(defaultModel.server.environment.DATABASE_URL);
  assert.equal(databaseUrl.hostname, "db");
  assert.equal(databaseUrl.password, testValues.PROPRIO_POSTGRES_PASSWORD);

  const override = services(renderCompose(t, [fullStack, loopbackDatabase], {
    ...testValues, PROPRIO_POSTGRES_PORT: "5544",
  }));
  assert.deepEqual(override.db.ports.map(({ host_ip, published, target }) => [host_ip, published, target]), [
    ["127.0.0.1", "5544", 5432],
  ]);
});

test("both application health probes wait for a ready body", async (t) => {
  const quick = services(renderCompose(t, [quickstart], testValues)).proprio.healthcheck;
  const full = services(renderCompose(t, [fullStack], testValues)).server.healthcheck;
  assert.deepEqual(quick, full);
  const [mode, executable, ...args] = quick.test;
  assert.equal(mode, "CMD");
  assert.equal(executable, "node");

  let status = "starting";
  const health = createServer((_request, response) => response.end(JSON.stringify({ status })));
  await new Promise((resolve) => health.listen(0, "127.0.0.1", resolve));
  t.after(() => health.close());
  const probe = () => promisify(execFile)(process.execPath, args.map((arg) =>
    arg.replace("127.0.0.1:3100", `127.0.0.1:${health.address().port}`)));
  await assert.rejects(probe(), { code: 1 });
  status = "ok";
  await probe();
});
