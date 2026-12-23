import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const monitor = fileURLToPath(new URL("../self-host-storage-alerts.mjs", import.meta.url));

async function startMonitorFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "proprio-storage-monitor-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = join(dir, "mounted");
  const available = join(dir, "available");
  const target = join(dir, "target");
  const replacement = join(dir, "replacement");
  await writeFile(join(dir, "mountpoint"), '#!/bin/sh\ntest -f "$FAKE_MOUNT"\n', { mode: 0o700 });
  await writeFile(join(dir, "findmnt"), '#!/bin/sh\ntest -f "$FAKE_MOUNT" && cat "$FAKE_MOUNT"\n', { mode: 0o700 });
  await writeFile(join(dir, "df"), `#!/bin/sh
if [ "$2" = "--output=avail,target" ]; then
  printf 'Avail Mounted on\\n%s %s\\n' "$(cat "$FAKE_AVAILABLE")" "$(cat "$FAKE_TARGET")"
  if [ -f "$FAKE_REPLACEMENT" ]; then mv "$FAKE_REPLACEMENT" "$FAKE_MOUNT"; fi
else
  printf 'Avail\\n'
  cat "$FAKE_AVAILABLE"
fi
`, { mode: 0o700 });
  await writeFile(marker, "123\n");
  await writeFile(available, "2097152\n");
  await writeFile(target, "/fake-mount\n");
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
      FAKE_TARGET: target,
      FAKE_REPLACEMENT: replacement,
    },
  });
  return {
    dir, marker, available, target, replacement, received, poll, fakePrivateDetail,
    setWarnings: (value) => { warnings = value; },
    setHealthCode: (value) => { healthCode = value; },
    setReceiverCode: (value) => { receiverCode = value; },
  };
}

const firing = [
  { signal: "backup", resource: "database", status: "firing", conditions: ["database_backup_stale"] },
  { signal: "storage", resource: "workspace", status: "firing", conditions: ["storage_low_space"] },
];

test("sends only changed observations, retries rejection, and does not clear an unknown signal", async (t) => {
  const { poll, received, available, marker, fakePrivateDetail, setWarnings, setHealthCode, setReceiverCode } =
    await startMonitorFixture(t);
  await poll();
  assert.deepEqual(received, []);
  setWarnings(["database_backup_stale"]);
  await writeFile(available, "2097151\n");
  setReceiverCode(502);
  await assert.rejects(poll(), (error) => error.code === 1
    && error.stderr.includes("notification failed")
    && !error.stderr.includes(fakePrivateDetail));
  setReceiverCode(204);
  await poll();
  await writeFile(available, "-1\n");
  await poll();
  assert.deepEqual(received.splice(0), [...firing, ...firing]);

  setHealthCode(503);
  await rm(marker);
  await poll();
  assert.deepEqual(received.splice(0), [
    { signal: "backup", resource: "database", status: "unknown", conditions: ["backup_probe_unavailable"] },
    { signal: "storage", resource: "workspace", status: "unknown", conditions: ["storage_probe_unavailable"] },
  ]);

  setHealthCode(200);
  setWarnings(["database_backup_last_failure"]);
  await writeFile(marker, "123\n");
  await poll();
  assert.deepEqual(received.splice(0), [
    { ...firing[0], conditions: ["database_backup_last_failure"] },
    firing[1],
  ]);
  setWarnings([]);
  await writeFile(available, "2097152\n");
  await poll();
  assert.deepEqual(received.splice(0), firing.map((event) => ({ ...event, status: "cleared", conditions: [] })));
});

test("only clears pressure after sampling the expected and stable mount", async (t) => {
  const { poll, received, available, target, replacement } = await startMonitorFixture(t);
  await writeFile(available, "1048576\n");
  await poll();
  assert.deepEqual(received.splice(0), [firing[1]]);

  // The mount lookup still succeeds, but df gets the underlying filesystem.
  await writeFile(available, "4194304\n");
  await writeFile(target, "/\n");
  await poll();
  assert.deepEqual(received.splice(0), [
    { ...firing[1], status: "unknown", conditions: ["storage_probe_unavailable"] },
  ]);
  await writeFile(target, "/fake-mount\n");
  await writeFile(replacement, "456\n");
  await poll();
  assert.deepEqual(received.splice(0), []);
  await poll();
  assert.deepEqual(received.splice(0), [{ ...firing[1], status: "cleared", conditions: [] }]);
});

test("a failed write of an acknowledged backup alert does not suppress storage delivery", async (t) => {
  const { dir, poll, received, available, setWarnings } = await startMonitorFixture(t);
  setWarnings(["database_backup_stale"]);
  await writeFile(available, "1048576\n");
  const writeBlock = join(dir, "observations.json.tmp");
  await mkdir(writeBlock);
  await assert.rejects(poll(), (error) => error.code === 1 && error.stderr.includes("cannot save acknowledgments"));
  assert.deepEqual(received.splice(0), firing);

  await rm(writeBlock, { recursive: true });
  await poll();
  await poll();
  assert.deepEqual(received, firing);
});
