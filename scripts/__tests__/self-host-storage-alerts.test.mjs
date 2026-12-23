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
  let dropReply = false;
  let afterReceive;
  const received = [];
  const receiverPaths = [];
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
      assert.ok(["/receive", "/rotated"].includes(request.url));
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      assert.ok(!body.includes(fakePrivateDetail));
      received.push(JSON.parse(body));
      receiverPaths.push(request.url);
      await afterReceive?.();
      if (dropReply) return response.destroy();
      response.writeHead(receiverCode).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const config = join(dir, "config.json");
  const configure = (receiverPath = "/receive") => writeFile(config, JSON.stringify({
    healthPort: port,
    receiver: `http://127.0.0.1:${port}${receiverPath}`,
    storage: [{ label: "workspace", mount: "/fake-mount", minAvailableMiB: 2 }],
  }));
  await configure();
  const poll = (options = {}) => run(process.execPath, [
    monitor, config, ...(options.testReceiver ? ["--test-receiver"] : [dir]),
    ...(options.reconcile ? [`--reconcile=${options.reconcile}`] : []),
  ], {
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      FAKE_MOUNT: marker,
      FAKE_AVAILABLE: available,
      FAKE_TARGET: target,
      FAKE_REPLACEMENT: replacement,
      ...options.env,
    },
  });
  return {
    dir, marker, available, target, replacement, received, receiverPaths, poll, configure, fakePrivateDetail,
    setWarnings: (value) => { warnings = value; },
    setHealthCode: (value) => { healthCode = value; },
    setReceiverCode: (value) => { receiverCode = value; },
    setDropReply: (value) => { dropReply = value; },
    setAfterReceive: (value) => { afterReceive = value; },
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
  const { dir, poll, received, available, setWarnings, setAfterReceive } = await startMonitorFixture(t);
  setWarnings(["database_backup_stale"]);
  await writeFile(available, "1048576\n");
  const writeBlock = join(dir, "observations.json.tmp");
  setAfterReceive(() => mkdir(writeBlock, { recursive: true }));
  await assert.rejects(poll(), (error) => error.code === 1 && error.stderr.includes("cannot save acknowledgments"));
  assert.deepEqual(received.splice(0), firing);

  setAfterReceive(undefined);
  await rm(writeBlock, { recursive: true });
  setWarnings([]);
  await writeFile(available, "2097152\n");
  await poll();
  await poll();
  assert.deepEqual(received, firing.map((event) => ({ ...event, status: "cleared", conditions: [] })));
});

test("can reconcile receiver incidents after a complete state write outage", async (t) => {
  const { dir, poll, received, available, setWarnings } = await startMonitorFixture(t);
  setWarnings(["database_backup_stale"]);
  await writeFile(available, "1048576\n");
  const writeBlock = join(dir, "observations.json.tmp");
  await mkdir(writeBlock);
  await assert.rejects(poll(), (error) => error.code === 1 && error.stderr.includes("cannot save acknowledgments"));
  assert.deepEqual(received.splice(0), firing);
  await rm(writeBlock, { recursive: true });

  await assert.rejects(poll({ reconcile: "backup:database" }), (error) => error.code === 1);
  assert.deepEqual(received, []);
  setWarnings([]);
  await writeFile(available, "2097152\n");
  await poll({ reconcile: "backup:database" });
  await poll({ reconcile: "storage:workspace" });
  await poll();
  assert.deepEqual(received, firing.map((event) => ({ ...event, status: "cleared", conditions: [] })));
});

test("clears a firing alert whose acknowledgment was lost before source recovery", async (t) => {
  const { poll, received, setWarnings, setDropReply } = await startMonitorFixture(t);
  setWarnings(["database_backup_stale"]);
  setDropReply(true);
  await assert.rejects(poll(), (error) => error.code === 1);
  assert.deepEqual(received.splice(0), [firing[0]]);
  setDropReply(false);
  setWarnings([]);
  await poll();
  await poll();
  assert.deepEqual(received, [{ ...firing[0], status: "cleared", conditions: [] }]);
});

test("does not inherit the previous receiver's acknowledgments after rotation", async (t) => {
  const { poll, receiverPaths, configure, setWarnings } = await startMonitorFixture(t);
  setWarnings(["database_backup_stale"]);
  await poll();
  await configure("/rotated");
  await poll();
  await poll();
  assert.deepEqual(receiverPaths, ["/receive", "/rotated"]);
});

test("loopback health and receiver do not use an environment proxy", async (t) => {
  const { poll, received, setWarnings } = await startMonitorFixture(t);
  let interceptions = 0;
  const proxy = createServer((_, response) => { interceptions++; response.writeHead(502).end(); });
  proxy.on("connect", (_, socket) => { interceptions++; socket.destroy(); });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;
  setWarnings(["database_backup_stale"]);
  const observed = await poll({ env: {
    NODE_USE_ENV_PROXY: "1", HTTP_PROXY: proxyUrl, http_proxy: proxyUrl, HTTPS_PROXY: proxyUrl,
    NO_PROXY: "", no_proxy: "",
  } }).then(() => 0, (error) => error.code);
  assert.deepEqual({ interceptions, observed, received }, { interceptions: 0, observed: 0, received: [firing[0]] });
});

test("explicitly tests delivery without making healthy polls noisy or changing state", async (t) => {
  const { poll, received, setReceiverCode, setWarnings } = await startMonitorFixture(t);
  await poll();
  assert.deepEqual(received, []);
  const runTest = () => poll({ testReceiver: true });
  setReceiverCode(503);
  await assert.rejects(runTest(), (error) => error.code === 1);
  setReceiverCode(204);
  await runTest();
  const testEvent = { signal: "monitor", resource: "receiver", status: "test", conditions: [] };
  assert.deepEqual(received.splice(0), [testEvent, testEvent]);
  setWarnings(["database_backup_stale"]);
  await poll();
  await runTest();
  await poll();
  assert.deepEqual(received, [firing[0], testEvent]);
});
