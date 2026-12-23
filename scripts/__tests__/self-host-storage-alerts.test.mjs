import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const monitor = fileURLToPath(new URL("../self-host-storage-alerts.mjs", import.meta.url));

test("sends only changed observations, retries rejection, and does not clear an unknown signal", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "proprio-storage-monitor-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = join(dir, "mounted");
  const available = join(dir, "available");
  await writeFile(join(dir, "mountpoint"), '#!/bin/sh\ntest -f "$FAKE_MOUNT"\n', { mode: 0o700 });
  await writeFile(join(dir, "df"), '#!/bin/sh\nprintf "Avail\\n"\ncat "$FAKE_AVAILABLE"\n', { mode: 0o700 });
  await writeFile(marker, "");
  await writeFile(available, "2097152\n");
  const fakePrivateDetail = "fixture-do-not-forward";
  let warnings = [];
  let healthCode = 200;
  let receiverCode = 204;
  const received = [];
  const server = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers.cookie, undefined);
    if (request.url === "/api/health") {
      response.writeHead(healthCode, { "content-type": "application/json" });
      response.end(JSON.stringify({
        status: "ok",
        databaseBackup: {
          enabled: true,
          status: warnings.length ? "warning" : "ok",
          warnings: warnings.map((code) => ({ code, message: fakePrivateDetail })),
          backupDir: fakePrivateDetail,
        },
        workspace: fakePrivateDetail,
      }));
    } else {
      assert.equal(request.url, "/receive");
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      assert.ok(!body.includes(fakePrivateDetail));
      received.push(JSON.parse(body));
      response.writeHead(receiverCode).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const config = join(dir, "config.json");
  await writeFile(config, JSON.stringify({
    healthPort: port,
    receiver: `http://127.0.0.1:${port}/receive`,
    storage: [{ label: "workspace", mount: "/fake-mount", minAvailableMiB: 2 }],
  }));
  const poll = () => run(process.execPath, [monitor, config, dir], {
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      FAKE_MOUNT: marker,
      FAKE_AVAILABLE: available,
    },
  });

  await poll();
  assert.deepEqual(received, []);
  warnings = ["database_backup_stale"];
  await writeFile(available, "2097151\n");
  receiverCode = 502;
  await assert.rejects(poll(), (error) => error.code === 1
    && error.stderr.includes("notification failed")
    && !error.stderr.includes(fakePrivateDetail));
  receiverCode = 204;
  await poll();
  await writeFile(available, "-1\n");
  await poll();
  const firing = [
    { signal: "backup", resource: "database", status: "firing", conditions: ["database_backup_stale"] },
    { signal: "storage", resource: "workspace", status: "firing", conditions: ["storage_low_space"] },
  ];
  assert.deepEqual(received.splice(0), [...firing, ...firing]);

  healthCode = 503;
  await rm(marker);
  await poll();
  assert.deepEqual(received.splice(0), [
    { signal: "backup", resource: "database", status: "unknown", conditions: ["backup_probe_unavailable"] },
    { signal: "storage", resource: "workspace", status: "unknown", conditions: ["storage_probe_unavailable"] },
  ]);

  healthCode = 200;
  warnings = ["database_backup_last_failure"];
  await writeFile(marker, "");
  await poll();
  assert.deepEqual(received.splice(0), [
    { ...firing[0], conditions: ["database_backup_last_failure"] },
    firing[1],
  ]);
  warnings = [];
  await writeFile(available, "2097152\n");
  await poll();
  assert.deepEqual(received.splice(0), firing.map((event) => ({ ...event, status: "cleared", conditions: [] })));
});
