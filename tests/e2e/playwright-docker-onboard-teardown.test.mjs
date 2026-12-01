import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import teardown from "./playwright-docker-onboard-teardown.ts";

test("detached teardown stops the provider mock before deleting its credentials", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "proprio-onboard-teardown-"));
  const bin = path.join(root, "bin");
  const dataDir = path.join(root, "smoke-data");
  const providerDir = `${dataDir}-provider-mock`;
  const logPath = path.join(root, "smoke.log");
  const commandLog = path.join(root, "docker.log");
  const containerName = "onboard-test";
  const providerName = `${containerName}-provider-mock`;
  const docker = path.join(bin, "docker");
  mkdirSync(bin);
  mkdirSync(providerDir);
  writeFileSync(path.join(providerDir, "key.pem"), "temporary test key");
  writeFileSync(docker, `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$DOCKER_CALL_LOG"
if [ "$1" = stop ] && [ "$2" = "${providerName}" ]; then
  test -f "$PROVIDER_MOCK_DIR/key.pem"
fi
if [ "$1" = rm ] && [ "$2" = -f ] && [ "$3" = "${providerName}" ]; then
  test -f "$PROVIDER_MOCK_DIR/key.pem"
fi
if [ "$1" = logs ]; then
  printf 'captured app log\\n'
fi
`);
  chmodSync(docker, 0o755);

  const priorEnvironment = new Map(
    ["PATH", "SMOKE_CONTAINER_NAME", "SMOKE_DATA_DIR", "SMOKE_LOG_FILE", "DOCKER_CALL_LOG", "PROVIDER_MOCK_DIR"]
      .map(key => [key, process.env[key]]),
  );
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ""}`;
  process.env.SMOKE_CONTAINER_NAME = containerName;
  process.env.SMOKE_DATA_DIR = dataDir;
  process.env.SMOKE_LOG_FILE = logPath;
  process.env.DOCKER_CALL_LOG = commandLog;
  process.env.PROVIDER_MOCK_DIR = providerDir;
  try {
    await teardown();
    const commands = readFileSync(commandLog, "utf8").trim().split("\n");
    assert.ok(commands.indexOf(`stop ${providerName}`) >= 0);
    assert.ok(commands.indexOf(`rm -f ${providerName}`) > commands.indexOf(`stop ${providerName}`));
    assert.equal(existsSync(providerDir), false);
    assert.match(readFileSync(logPath, "utf8"), /captured app log/);
  } finally {
    for (const [key, value] of priorEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
