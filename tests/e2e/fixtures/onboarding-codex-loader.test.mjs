import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const loader = pathToFileURL(resolve(here, "onboarding-codex-loader.mjs")).href;

function runLoader(environment) {
  const env = { ...process.env, ...environment };
  for (const key of ["NODE_ENV", "NODE_OPTIONS", "NODE_TEST_CONTEXT", "PROPRIO_ONBOARDING_CODEX_FIXTURE", "PROPRIO_ONBOARDING_CODEX_COMMAND"]) {
    if (environment[key] === undefined) delete env[key];
  }
  return spawnSync(process.execPath, ["--import", loader, "-e", "process.stdout.write('started\\n')"], {
    encoding: "utf8",
    env,
  });
}

test("loads the controlled Codex fixture with explicit opt-in and no NODE_ENV", () => {
  const result = runLoader({
    PROPRIO_ONBOARDING_CODEX_FIXTURE: "1",
    PROPRIO_ONBOARDING_CODEX_COMMAND: "/proprio-onboarding-fixture/codex",
  });
  assert.equal(result.status, 0, result.stderr);
});

test("fails closed when fixture opt-in is absent", () => {
  const result = runLoader({ PROPRIO_ONBOARDING_CODEX_COMMAND: "/proprio-onboarding-fixture/codex" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /explicit fixture opt-in/);
});

test("fails closed when fixture command path is absent", () => {
  const result = runLoader({ PROPRIO_ONBOARDING_CODEX_FIXTURE: "1" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /explicit fixture opt-in/);
});
