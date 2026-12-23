import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { link, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const monitor = fileURLToPath(new URL("../self-host-storage-alerts.mjs", import.meta.url));

async function startMonitorFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "proprio storage-monitor-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = join(dir, "mounted");
  const available = join(dir, "available");
  const target = join(dir, "target");
  const replacement = join(dir, "replacement");
  const filesystem = join(dir, "filesystem");
  const fsid = join(dir, "fsid");
  await writeFile(join(dir, "mountpoint"), '#!/bin/sh\ntest -f "$FAKE_MOUNT"\n', { mode: 0o700 });
  await writeFile(join(dir, "findmnt"), `#!/bin/sh
if [ "$1" = "--kernel" ]; then
  if [ "$FAKE_STATE_MOUNT" = "unavailable" ]; then exit 1; fi
  for requested do :; done
  case "$requested" in
    "$FAKE_STATE_MOUNT"|"$FAKE_STATE_MOUNT"/*) containing="\${FAKE_STATE_MOUNT:-/}" ;;
    *) containing=/ ;;
  esac
  printf '{"filesystems":[{"target":"%s"}]}\\n' "$containing"
  exit
fi
test -f "$FAKE_MOUNT" || exit 1
if [ "$1" = "--json" ]; then
  printf '{"filesystems":[{"id":%s,"uuid":"%s","fstype":"ext4","source":"/dev/fixture"}]}\\n' "$(cat "$FAKE_MOUNT")" "$(cat "$FAKE_FILESYSTEM")"
else
  cat "$FAKE_MOUNT"
fi
`, { mode: 0o700 });
  await writeFile(join(dir, "stat"), '#!/bin/sh\ntest -f "$FAKE_FSID" && cat "$FAKE_FSID"\n', { mode: 0o700 });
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
  await writeFile(filesystem, "private-fixture-filesystem-a\n");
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
  const configure = (receiverPath = "/receive", storage = {}) => writeFile(config, JSON.stringify({
    healthPort: port,
    receiver: `http://127.0.0.1:${port}${receiverPath}`,
    storage: (Array.isArray(storage) ? storage : [storage])
      .map((entry) => ({ label: "workspace", mount: "/fake-mount", minAvailableMiB: 2, ...entry })),
  }));
  await configure();
  const poll = (options = {}) => run(process.execPath, [
    ...(options.preload ? ["--import", options.preload] : []),
    monitor, config, ...(options.testReceiver ? ["--test-receiver"] : [options.stateDir ?? dir]),
    ...(options.checkState ? ["--check-state"] : []),
    ...(options.reconcile ? [`--reconcile=${options.reconcile}`] : []),
  ], {
    timeout: options.timeout,
    killSignal: "SIGKILL",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      FAKE_MOUNT: marker,
      FAKE_FILESYSTEM: filesystem,
      FAKE_FSID: fsid,
      FAKE_AVAILABLE: available,
      FAKE_TARGET: target,
      FAKE_REPLACEMENT: replacement,
      ...options.env,
    },
  });
  return {
    dir, marker, available, target, replacement, filesystem, fsid, received, receiverPaths, poll, configure, fakePrivateDetail,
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
const storageIdentityUnknown = () => ({
  ...firing[1],
  status: "unknown",
  conditions: ["storage_identity_unavailable"],
});
const manualPressure = (identityUnavailable = false, resource = "workspace") => ({
  ...firing[1],
  signal: "storage_manual",
  resource,
  conditions: [...(identityUnavailable ? ["storage_identity_unavailable"] : []), "storage_low_space"],
});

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

test("rejects a literal parent segment before it can probe a different symlink-relative mount", async (t) => {
  const { dir, configure, poll, received, available, target } = await startMonitorFixture(t);
  const logical = join(dir, "logical");
  const actual = join(dir, "actual");
  const logicalMount = join(logical, "backups..ready");
  const actualMount = join(actual, "backups..ready");
  await mkdir(logicalMount, { recursive: true });
  await mkdir(actualMount, { recursive: true });
  await mkdir(join(actual, "team"));
  const link = join(logical, "private-link");
  await symlink(join(actual, "team"), link);
  const ambiguous = `${link}/../backups..ready`;
  assert.equal(await realpath(ambiguous), await realpath(actualMount));
  assert.notEqual(await realpath(ambiguous), await realpath(logicalMount));

  await configure("/receive", { mount: ambiguous });
  await writeFile(available, "1048576\n");
  await writeFile(target, `${logicalMount}\n`);
  const result = await poll().catch((error) => error);
  assert.deepEqual(received, []);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /parent segments.*exact mount point/i);
  assert.ok(!result.stderr.includes("private-link"));
  await assert.rejects(readFile(join(dir, "observations.json")), { code: "ENOENT" });

  const alias = join(dir, "private-direct-alias");
  await symlink(actualMount, alias);
  await configure("/receive", { mount: alias, label: "symlink-alias" });
  await writeFile(target, `${actualMount}\n`);
  await poll();
  assert.deepEqual(received.splice(0), [{
    ...firing[1], resource: "symlink-alias", status: "unknown", conditions: ["storage_probe_unavailable"],
  }]);
  await configure("/receive", { mount: actualMount });
  await poll();
  assert.deepEqual(received.splice(0), [firing[1]]);
});

test("contradictory accepted and pending pressure state cannot clear on a healthy replacement", async (t) => {
  const key = "storage:workspace";
  for (const pending of [false, true]) {
    await t.test(pending ? "pending" : "accepted", async (t) => {
      const { dir, poll, received, available, filesystem, setWarnings, setDropReply } = await startMonitorFixture(t);
      const statePath = join(dir, "observations.json");
      await writeFile(available, "1048576\n");
      setDropReply(pending);
      if (pending) await assert.rejects(poll(), { code: 1 });
      else await poll();
      setDropReply(false);
      assert.deepEqual(received.splice(0), [firing[1]]);
      const bad = JSON.parse(await readFile(statePath, "utf8"));
      bad.filesystems[key] = null;
      await writeFile(statePath, JSON.stringify(bad));
      await writeFile(filesystem, "private-fixture-filesystem-b\n");
      await writeFile(available, "4194304\n");
      setWarnings(["database_backup_stale"]);
      const result = await poll().catch((error) => error);
      assert.deepEqual(received.splice(0), [firing[0]]);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /quarantined ambiguous storage state for storage:workspace/);
      assert.ok(!result.stderr.includes("private-fixture-filesystem"));
      await assert.rejects(poll({ reconcile: key }), { code: 1 });
      assert.deepEqual(received, []);
      setWarnings([]);
      await poll({ reconcile: "backup:database" });
      assert.deepEqual(received.splice(0), [{ ...firing[0], status: "cleared", conditions: [] }]);
      const preserved = JSON.parse(await readFile(statePath, "utf8"));
      for (const field of ["accepted", "pending", "mounts", "filesystems"]) {
        assert.deepEqual(preserved[field][key], bad[field][key]);
      }
    });
  }
});

test("a genuine visibility-only incident recovers with or without an acknowledgment", async (t) => {
  for (const pending of [false, true]) {
    const { dir, poll, received, marker, setDropReply } = await startMonitorFixture(t);
    await rm(marker);
    setDropReply(pending);
    if (pending) await assert.rejects(poll(), { code: 1 });
    else await poll();
    assert.deepEqual(received.splice(0), [{
      ...firing[1], status: "unknown", conditions: ["storage_probe_unavailable"],
    }]);
    const state = JSON.parse(await readFile(join(dir, "observations.json"), "utf8"));
    assert.equal(state.filesystems["storage:workspace"], null);
    assert.equal(state.pending["storage:workspace"], pending ? "visibility" : undefined);
    setDropReply(false);
    await writeFile(marker, "456\n");
    await poll();
    assert.deepEqual(received.splice(0), [{ ...firing[1], status: "cleared", conditions: [] }]);
  }
});

test("legacy uncertain visibility does not strand acknowledged backup or another storage alias", async (t) => {
  const key = "storage:workspace";
  const peer = { ...firing[1], resource: "workspace-peer" };
  const { dir, configure, poll, received, available, marker, setWarnings, setDropReply } = await startMonitorFixture(t);
  const statePath = join(dir, "observations.json");
  await configure("/receive", { label: peer.resource });
  await writeFile(available, "1048576\n");
  await poll();
  assert.deepEqual(received.splice(0), [peer]);
  await configure();
  await writeFile(available, "4194304\n");
  setWarnings(["database_backup_stale"]);
  await poll();
  assert.deepEqual(received.splice(0), [firing[0]]);
  await rm(marker);
  setDropReply(true);
  await assert.rejects(poll(), { code: 1 });
  assert.deepEqual(received.splice(0), [{
    ...firing[1], status: "unknown", conditions: ["storage_probe_unavailable"],
  }]);
  setDropReply(false);
  const legacy = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(legacy.filesystems[key], null);
  assert.equal(legacy.pending[key], "visibility");
  legacy.pending[key] = true;
  const legacyBytes = `${JSON.stringify(legacy)}\n`;
  await writeFile(statePath, legacyBytes);
  await writeFile(marker, "456\n");
  setWarnings([]);
  await configure("/receive", [{}, { label: peer.resource }]);

  const cleared = (event) => ({ ...event, status: "cleared", conditions: [] });
  const quarantined = (error) => error.code === 1
    && /quarantined ambiguous storage state for storage:workspace/.test(error.stderr);
  await poll({ reconcile: "backup:database" });
  assert.deepEqual(received.splice(0), [cleared(firing[0])]);
  await assert.rejects(poll({ reconcile: key }), quarantined);
  assert.deepEqual(received, []);

  // Replay the same upgrade using normal polling rather than an explicit backup clear.
  await writeFile(statePath, legacyBytes);
  await assert.rejects(poll(), quarantined);
  assert.deepEqual(received.splice(0), [cleared(firing[0]), cleared(peer)]);
  const recovered = JSON.parse(await readFile(statePath, "utf8"));
  for (const field of ["accepted", "pending", "mounts", "filesystems"]) {
    assert.deepEqual(recovered[field][key], legacy[field][key]);
  }
  await assert.rejects(poll(), quarantined);
  assert.deepEqual(received, []);
});

test("a stable replacement at the same path cannot clear the original filesystem incident", async (t) => {
  const { dir, poll, received, available, marker, filesystem, setWarnings, setDropReply } = await startMonitorFixture(t);
  setDropReply(true);
  await writeFile(available, "1048576\n");
  await assert.rejects(poll(), { code: 1 });
  assert.deepEqual(received.splice(0), [firing[1]]);
  setDropReply(false);

  await writeFile(marker, "456\n");
  await writeFile(filesystem, "private-fixture-filesystem-b\n");
  await writeFile(available, "4194304\n");
  setWarnings(["database_backup_stale"]);
  const blocked = (error) => error.code === 1 && error.stderr.includes("cannot verify filesystem identity")
    && !error.stderr.includes("private-fixture-filesystem");
  await assert.rejects(poll(), blocked);
  assert.deepEqual(received.splice(0), [firing[0], storageIdentityUnknown()]);
  await assert.rejects(poll({ reconcile: "storage:workspace" }), blocked);
  assert.deepEqual(received, []);

  await writeFile(available, "1048576\n");
  await assert.rejects(poll(), blocked);
  assert.deepEqual(received.splice(0), [manualPressure(true)]);
  await assert.rejects(poll(), blocked);
  assert.deepEqual(received.splice(0), [manualPressure(true)]);
  assert.ok(!(await readFile(join(dir, "observations.json"), "utf8")).includes("private-fixture-filesystem"));

  await writeFile(filesystem, "private-fixture-filesystem-a\n");
  await writeFile(marker, "789\n");
  await writeFile(available, "4194304\n");
  await poll({ reconcile: "storage:workspace" });
  assert.deepEqual(received.splice(0), [{ ...firing[1], status: "cleared", conditions: [] }]);
});

test("a non-UUID filesystem uses its nonzero filesystem ID, not the transient mount ID", async (t) => {
  const { poll, received, available, marker, filesystem, fsid } = await startMonitorFixture(t);
  await writeFile(filesystem, "");
  await writeFile(fsid, "a01234\n");
  await writeFile(available, "1048576\n");
  await poll();
  assert.deepEqual(received.splice(0), [firing[1]]);
  await writeFile(marker, "456\n");
  await writeFile(available, "4194304\n");
  await writeFile(fsid, "0\n");
  await assert.rejects(poll(), { code: 1 });
  assert.deepEqual(received.splice(0), [storageIdentityUnknown()]);
  await writeFile(fsid, "abcdef\n");
  await assert.rejects(poll(), { code: 1 });
  assert.deepEqual(received, []);
  await writeFile(fsid, "a01234\n");
  await poll();
  assert.deepEqual(received.splice(0), [{ ...firing[1], status: "cleared", conditions: [] }]);
});

test("unverified storage pressure and legacy path-only incidents do not acquire a new owner", async (t) => {
  const { dir, configure, poll, received, available, filesystem } = await startMonitorFixture(t);
  const statePath = join(dir, "observations.json");
  await writeFile(available, "1048576\n");
  await writeFile(filesystem, "");
  await assert.rejects(poll(), { code: 1 });
  assert.deepEqual(received.splice(0), [manualPressure(true)]);
  await assert.rejects(stat(statePath), { code: "ENOENT" });
  await writeFile(filesystem, "private-fixture-filesystem-a\n");
  await writeFile(available, "4194304\n");
  await poll();
  assert.deepEqual(received, []);
  await writeFile(available, "1048576\n");
  await poll();
  assert.deepEqual(received.splice(0), [firing[1]]);
  const legacy = JSON.parse(await readFile(statePath, "utf8"));
  delete legacy.filesystems;
  await writeFile(statePath, JSON.stringify(legacy));
  await writeFile(available, "4194304\n");
  await assert.rejects(poll({ reconcile: "storage:workspace" }), { code: 1 });
  assert.deepEqual(received, []);
  await assert.rejects(poll(), { code: 1 });
  assert.deepEqual(received.splice(0), [storageIdentityUnknown()]);
  await configure("/receive", { label: "workspace-next" });
  await writeFile(available, "1048576\n");
  await poll();
  assert.deepEqual(received.splice(0), [{ ...firing[1], resource: "workspace-next" }]);
});

async function blockStateWritesWhenMarked(dir, once = false) {
  const preload = join(dir, "write-outage.mjs");
  const marker = join(dir, "write-outage");
  await writeFile(preload, `
import { existsSync, promises as fs, unlinkSync } from "node:fs";
import { basename } from "node:path";
import { syncBuiltinESMExports } from "node:module";
const open = fs.open;
fs.open = (...args) => {
  if (basename(args[0]).startsWith(".alert-state-") && existsSync(${JSON.stringify(marker)})) {
    if (${once}) unlinkSync(${JSON.stringify(marker)});
    throw new Error("fixture temporary create failure");
  }
  return open(...args);
};
syncBuiltinESMExports();
`);
  return { preload, marker };
}

test("a failed write of an acknowledged backup alert does not suppress storage delivery", async (t) => {
  const { dir, poll, received, available, setWarnings, setAfterReceive } = await startMonitorFixture(t);
  setWarnings(["database_backup_stale"]);
  await writeFile(available, "1048576\n");
  const { preload, marker } = await blockStateWritesWhenMarked(dir);
  setAfterReceive(() => writeFile(marker, ""));
  await assert.rejects(poll({ preload }), (error) => error.code === 1 && error.stderr.includes("cannot save acknowledgments"));
  assert.deepEqual(received.splice(0), firing);

  setAfterReceive(undefined);
  await rm(marker);
  setWarnings([]);
  await writeFile(available, "2097152\n");
  await poll();
  await poll();
  assert.deepEqual(received, firing.map((event) => ({ ...event, status: "cleared", conditions: [] })));
});

test("backup can reconcile after a complete write outage, but storage needs its recorded identity", async (t) => {
  const { dir, poll, received, available, setWarnings } = await startMonitorFixture(t);
  setWarnings(["database_backup_stale"]);
  await writeFile(available, "1048576\n");
  const { preload, marker } = await blockStateWritesWhenMarked(dir);
  await writeFile(marker, "");
  await assert.rejects(poll({ preload }), (error) => error.code === 1 && error.stderr.includes("cannot save acknowledgments"));
  assert.deepEqual(received.splice(0), [firing[0], manualPressure()]);
  await rm(marker);

  await assert.rejects(poll({ reconcile: "backup:database" }), (error) => error.code === 1);
  assert.deepEqual(received, []);
  setWarnings([]);
  await writeFile(available, "2097152\n");
  await poll({ reconcile: "backup:database" });
  await assert.rejects(poll({ reconcile: "storage:workspace" }), (error) => error.code === 1
    && error.stderr.includes("no recorded storage incident"));
  await poll();
  assert.deepEqual(received, [{ ...firing[0], status: "cleared", conditions: [] }]);
});

function receiverLedger(fixture) {
  const incidents = new Map();
  let reject = false;
  fixture.setAfterReceive(() => {
    if (reject) return;
    const event = fixture.received.at(-1);
    const key = `${fixture.receiverPaths.at(-1)}:${event.signal}:${event.resource}`;
    if (event.status === "cleared") incidents.delete(key);
    else if (event.conditions.includes("storage_low_space")) incidents.set(key, "pressure");
    else if (event.status !== "test" && !incidents.has(key)) incidents.set(key, event.status);
  });
  return { incidents, reject: (value) => { reject = value; } };
}

test("unfenced pressure cannot replace visibility on the managed receiver key", async (t) => {
  for (const scenario of ["total outage", "intent only", "identity unavailable"]) {
    await t.test(scenario, async (t) => {
      const f = await startMonitorFixture(t);
      const { incidents } = receiverLedger(f);
      const key = "storage:workspace";
      const managed = `/receive:${key}`;
      const manual = "/receive:storage_manual:workspace";
      const state = join(f.dir, "observations.json");
      const readState = async () => JSON.parse(await readFile(state, "utf8"));
      await f.configure("/receive", [{}, { label: "peer" }]);
      await rm(f.marker);
      await f.poll();
      assert.equal(incidents.get(managed), "unknown");
      const before = await readFile(state);
      await writeFile(f.marker, "123\n");
      const identityUnavailable = scenario === "identity unavailable";
      if (identityUnavailable) await writeFile(f.filesystem, "");
      await writeFile(f.available, "1048576\n");
      f.setWarnings(["database_backup_stale"]);
      const { preload, marker } = await blockStateWritesWhenMarked(f.dir, scenario === "intent only");
      await writeFile(marker, "");
      if (scenario === "total outage") f.setDropReply(true);
      f.received.length = 0;
      await assert.rejects(f.poll({ preload }), (error) => error.code === 1 && /cannot fence pressure/.test(error.stderr));
      assert.deepEqual(f.received, [firing[0], manualPressure(identityUnavailable), manualPressure(identityUnavailable, "peer")]);
      assert.equal(incidents.get(managed), "unknown");
      assert.equal(incidents.get(manual), "pressure");
      assert.equal(incidents.get("/receive:storage_manual:peer"), "pressure");
      if (scenario === "intent only") {
        const saved = await readState();
        assert.deepEqual(saved.accepted["backup:database"], firing[0].conditions);
        const old = JSON.parse(before);
        for (const alias of [key, "storage:peer"]) {
          for (const field of ["pending", "accepted", "filesystems", "mounts"]) {
            assert.deepEqual(saved[field][alias], old[field][alias]);
          }
        }
      } else {
        assert.deepEqual(await readFile(state), before);
      }
      if (scenario === "total outage") {
        f.received.length = 0;
        await assert.rejects(f.poll({ preload }), { code: 1 });
        assert.deepEqual(f.received, [firing[0], manualPressure(), manualPressure(false, "peer")]);
        assert.equal([...incidents.keys()].filter((k) => k === manual).length, 1);
      }
      f.setDropReply(false);
      f.setWarnings([]);
      await writeFile(f.marker, "456\n");
      await writeFile(f.filesystem, "private-fixture-filesystem-b\n");
      await writeFile(f.available, "4194304\n");
      f.received.length = 0;
      await f.poll();
      assert.deepEqual(f.received.filter((e) => e.signal === "storage").map((e) => e.status), ["cleared", "cleared"]);
      assert.equal(incidents.has(managed), false);
      assert.equal(incidents.get(manual), "pressure");
      await assert.rejects(f.poll({ reconcile: "storage_manual:workspace" }), { code: 1 });
      f.received.length = 0;
      await writeFile(f.available, "1048576\n");
      await f.poll();
      await f.poll();
      assert.deepEqual(f.received, [firing[1], { ...firing[1], resource: "peer" }]);
      assert.equal(incidents.get(managed), "pressure");
      assert.equal(incidents.get(manual), "pressure");
      await writeFile(f.available, "4194304\n");
      await f.poll();
      assert.equal(incidents.has(managed), false);
      assert.equal(incidents.get(manual), "pressure");
    });
  }
});

test("visibility clear retries stay unbound while a managed pressure clear keeps its owner until acknowledgment", async (t) => {
  for (const scenario of ["visibility rejected", "visibility reply lost", "pressure rejected", "pressure reply lost"]) {
    await t.test(scenario, async (t) => {
      const f = await startMonitorFixture(t);
      const { incidents, reject } = receiverLedger(f);
      const state = join(f.dir, "observations.json");
      const key = "storage:workspace";
      const ledgerKey = `/receive:${key}`;
      const readState = async () => JSON.parse(await readFile(state, "utf8"));
      const visibility = scenario.startsWith("visibility");
      const dropped = scenario.endsWith("lost");
      if (visibility) await rm(f.marker);
      else await writeFile(f.available, "1048576\n");
      await f.poll();
      const owner = (await readState()).filesystems[key];
      if (visibility) assert.equal(owner, null);
      else assert.match(owner, /^[a-f0-9]{64}$/);
      assert.equal(incidents.get(ledgerKey), visibility ? "unknown" : "pressure");
      await writeFile(f.marker, "123\n");
      await writeFile(f.available, "4194304\n");
      f.setReceiverCode(dropped ? 204 : 503);
      f.setDropReply(dropped);
      reject(!dropped);
      f.received.length = 0;
      const clear = { ...firing[1], status: "cleared", conditions: [] };
      await assert.rejects(f.poll(), (error) => error.code === 1 && /notification failed/.test(error.stderr));
      assert.deepEqual(f.received, [clear]);
      const pending = await readState();
      assert.equal(pending.pending[key], visibility ? "visibility" : true);
      assert.equal(pending.filesystems[key], owner);
      assert.equal(incidents.has(ledgerKey), !dropped);
      f.setReceiverCode(204);
      f.setDropReply(false);
      reject(false);
      await writeFile(f.marker, "456\n");
      await writeFile(f.filesystem, "private-fixture-filesystem-b\n");
      f.received.length = 0;
      if (!visibility) {
        await assert.rejects(f.poll(), { code: 1 });
        assert.deepEqual(f.received.splice(0), [storageIdentityUnknown()]);
        assert.equal((await readState()).filesystems[key], owner);
        await writeFile(f.filesystem, "private-fixture-filesystem-a\n");
      }
      await f.poll();
      await f.poll();
      assert.deepEqual(f.received, [clear]);
      const recovered = await readState();
      assert.equal(Object.hasOwn(recovered.filesystems, key), false);
      assert.equal(Object.hasOwn(recovered.pending, key), false);
      assert.equal(incidents.has(ledgerKey), false);
    });
  }
});

test("quiet receiver reset survives rotation back without overwriting malformed state", async (t) => {
  const f = await startMonitorFixture(t);
  const { incidents } = receiverLedger(f);
  const a = "/receive:storage:workspace";
  const state = join(f.dir, "observations.json");
  await writeFile(f.available, "1048576\n");
  await f.poll();
  assert.equal(incidents.get(a), "pressure");
  const old = await readFile(state);
  await writeFile(f.available, "4194304\n");
  assert.equal(incidents.delete(a), true);
  await f.configure("/rotated");
  const { preload, marker } = await blockStateWritesWhenMarked(f.dir);
  await writeFile(marker, "");
  f.received.length = 0;
  await assert.rejects(f.poll({ preload }), (error) => error.code === 1 && /cannot save receiver change/.test(error.stderr));
  assert.deepEqual(await readFile(state), old);
  assert.deepEqual(f.received, []);
  await f.poll();
  const reset = JSON.parse(await readFile(state, "utf8"));
  assert.notEqual(reset.receiverId, JSON.parse(old).receiverId);
  assert.deepEqual(reset, { receiverId: reset.receiverId, accepted: {}, pending: {}, mounts: {}, filesystems: {} });
  await f.poll();
  assert.deepEqual(f.received, []);
  await f.configure("/receive");
  await writeFile(f.available, "1048576\n");
  await f.poll();
  await f.poll();
  assert.deepEqual(f.received, [firing[1]]);
  assert.equal(incidents.get(a), "pressure");

  await writeFile(state, "malformed");
  await f.configure("/rotated");
  await writeFile(f.available, "4194304\n");
  f.received.length = 0;
  await assert.rejects(f.poll(), (error) => error.code === 1 && /cannot read alert state/.test(error.stderr));
  assert.equal(await readFile(state, "utf8"), "malformed");
  assert.deepEqual(f.received, []);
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

test("publishes private readable intent despite a stale write-only temp or restrictive umask", async (t) => {
  for (const stale of [true, false]) {
    const { dir, poll, received, setWarnings, setDropReply } = await startMonitorFixture(t);
    const state = join(dir, "observations.json");
    const oldTemp = `${state}.tmp`;
    if (stale) {
      await writeFile(oldTemp, "leftover", { mode: 0o200 });
      if (process.getuid() !== 0) await assert.rejects(readFile(oldTemp), { code: "EACCES" });
    }
    const preload = join(dir, "umask-fixture.mjs");
    await writeFile(preload, "process.umask(0o777);\n");
    const options = stale ? {} : { preload };
    assert.match((await poll({ checkState: true, ...options })).stdout, /state directory passed/);
    assert.deepEqual(received, []);
    await assert.rejects(stat(state), { code: "ENOENT" });
    setWarnings(["database_backup_stale"]);
    setDropReply(true);
    await assert.rejects(poll(options), (error) => error.code === 1 && /notification failed/.test(error.stderr));
    assert.deepEqual(received.splice(0), [firing[0]]);
    assert.equal((await stat(state)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(state, "utf8")).pending, { "backup:database": true });
    if (stale) assert.equal((await stat(oldTemp)).mode & 0o777, 0o200);
    setDropReply(false);
    setWarnings([]);
    await poll(options);
    assert.deepEqual(received, [{ ...firing[0], status: "cleared", conditions: [] }]);
    assert.equal((await stat(state)).mode & 0o777, 0o600);
    assert.ok((await readdir(dir)).every((name) => !name.startsWith(".alert-")));
  }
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

test("a receiver ledger shared across routes still owns an open incident after quiet cutover", async (t) => {
  const { configure, poll, received, available, setAfterReceive } = await startMonitorFixture(t);
  const ledger = new Set();
  setAfterReceive(() => {
    const event = received.at(-1);
    const key = `${event.signal}:${event.resource}`;
    if (event.status === "firing") ledger.add(key);
    if (event.status === "cleared") ledger.delete(key);
  });
  await writeFile(available, "1048576\n");
  await poll();
  assert.deepEqual(received.splice(0), [firing[1]]);
  await configure("/rotated");
  await writeFile(available, "4194304\n");
  await poll();
  const result = await poll({ reconcile: "storage:workspace" }).catch((error) => error);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /no recorded storage incident/);
  assert.deepEqual(received, []);
  assert.deepEqual([...ledger], ["storage:workspace"]);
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

test("degrades without inventing clears or overwriting corrupt or unreadable state", async (t) => {
  const { dir, poll, available, received, setWarnings, setHealthCode } = await startMonitorFixture(t);
  const statePath = join(dir, "observations.json");
  setWarnings(["database_backup_stale"]);
  await writeFile(available, "1048576\n");
  await poll();
  const valid = JSON.parse(await readFile(statePath, "utf8"));
  const { receiverId } = valid;
  assert.deepEqual(received.splice(0), firing);
  for (const damaged of [
    "not JSON\n",
    JSON.stringify({ receiverId, pending: {} }),
    JSON.stringify({ ...valid, pending: { "storage:workspace": "visibility" } }),
    JSON.stringify({ ...valid, filesystems: { "storage:workspace": "not-an-identity" } }),
    null,
  ]) {
    if (damaged === null) {
      await rm(statePath);
      await mkdir(statePath);
    } else {
      await writeFile(statePath, damaged);
    }
    await assert.rejects(poll(), (error) => error.code === 1);
    assert.deepEqual(received.splice(0), [firing[0], manualPressure()]);
    setHealthCode(503);
    await assert.rejects(poll(), (error) => error.code === 1);
    assert.deepEqual(received.splice(0), [
      { ...firing[0], status: "unknown", conditions: ["backup_probe_unavailable"] },
      manualPressure(),
    ]);
    setHealthCode(200);
    setWarnings([]);
    await writeFile(available, "2097152\n");
    await assert.rejects(poll(), (error) => error.code === 1 && error.stderr.includes("cannot read alert state"));
    assert.deepEqual(received.splice(0), []);
    await assert.rejects(poll({ reconcile: "backup:database" }), (error) => error.code === 1);
    assert.deepEqual(received.splice(0), []);
    if (damaged === null) assert.ok((await stat(statePath)).isDirectory());
    else assert.equal(await readFile(statePath, "utf8"), damaged);
    setWarnings(["database_backup_stale"]);
    await writeFile(available, "1048576\n");
  }
});

test("a storage child that ignores timeout signaling does not hold the poll open", async (t) => {
  const { dir, poll, received, setWarnings } = await startMonitorFixture(t);
  const helperPid = join(dir, "helper.pid");
  const signalLog = join(dir, "signal.log");
  const preload = join(dir, "stalled-child-fixture.mjs");
  await writeFile(preload, `
import childProcesses from "node:child_process";
import { writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const spawn = childProcesses.spawn;
childProcesses.spawn = (...args) => {
  const child = spawn(...args);
  if (args[0] === "df") child.kill = (signal) => {
    writeFileSync(process.env.FAKE_SIGNAL_LOG, signal);
    return true;
  };
  return child;
};
syncBuiltinESMExports();
`);
  await writeFile(join(dir, "df"), '#!/bin/sh\ntrap "" TERM\nprintf "%s\\n" "$$" >"$FAKE_PID"\nexec sleep 30\n');
  setWarnings(["database_backup_stale"]);
  try {
    await poll({ timeout: 8_000, preload, env: {
      FAKE_PID: helperPid, FAKE_SIGNAL_LOG: signalLog,
    } });
    assert.deepEqual(received, [
      firing[0],
      { ...firing[1], status: "unknown", conditions: ["storage_probe_unavailable"] },
    ]);
    const pid = Number(await readFile(helperPid, "utf8"));
    assert.equal(await readFile(signalLog, "utf8"), "SIGKILL");
    // The fixture ignored the kill request. The monitor must exit anyway.
    assert.equal(process.kill(pid, 0), true);
  } finally {
    const pid = Number(await readFile(helperPid, "utf8").catch(() => "0"));
    if (pid > 0) {
      try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    }
  }
});

async function traceStateSync(dir) {
  const trace = join(dir, "sync-trace");
  const preload = join(dir, "sync-fixture.mjs");
  await writeFile(preload, `
import { appendFileSync, promises as fs } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const { FAKE_STATE_DIR: dir, FAKE_TRACE: trace, FAKE_FAIL_SYNC: fail } = process.env;
const mark = (event) => appendFileSync(trace, event + "\\n");
const open = fs.open;
fs.open = async (...args) => {
  const handle = await open(...args);
  const isTemp = args[0].startsWith(dir + "/.alert-state-") && args[0].endsWith(".tmp");
  const label = args[0] === dir ? "directory" : isTemp ? "file" : "";
  if (label) {
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      mark("sync-" + label);
      if (fail === label) throw new Error("fixture sync failure");
      await sync();
    };
  }
  return handle;
};
const rename = fs.rename;
fs.rename = async (...args) => {
  if (args[1] === dir + "/observations.json" || args[1].startsWith(dir + "/.alert-preflight-")) mark("rename");
  return rename(...args);
};
syncBuiltinESMExports();
`);
  return { trace, preload, env: { FAKE_STATE_DIR: dir, FAKE_TRACE: trace } };
}

test("syncs the pending file and parent around atomic rename before sending", async (t) => {
  const { dir, poll, received, setWarnings, setAfterReceive } = await startMonitorFixture(t);
  const { trace, preload, env } = await traceStateSync(dir);
  const state = join(dir, "observations.json");
  setWarnings(["database_backup_stale"]);
  for (const fail of ["file", "directory", ""]) {
    await rm(state, { force: true });
    await writeFile(trace, "");
    let beforeDelivery;
    let pendingAtDelivery;
    setAfterReceive(async () => {
      beforeDelivery = (await readFile(trace, "utf8")).trim().split("\n");
      pendingAtDelivery = await readFile(state, "utf8").then((value) => JSON.parse(value).pending, () => null);
    });
    const result = await poll({ preload, env: { ...env, FAKE_FAIL_SYNC: fail } }).catch((error) => error);
    assert.deepEqual(beforeDelivery, fail === "file" ? ["sync-file"] : ["sync-file", "rename", "sync-directory"]);
    assert.deepEqual(pendingAtDelivery, fail === "file" ? null : { "backup:database": true });
    assert.deepEqual(received.splice(0), [firing[0]]);
    assert.ok((await readdir(dir)).every((name) => !name.startsWith(".alert-state-")));
    if (fail) {
      assert.equal(result.code, 1);
      assert.match(result.stderr, /cannot save acknowledgments/);
      if (fail === "file") await assert.rejects(stat(state), { code: "ENOENT" });
    } else {
      assert.equal(result.stderr, "");
      assert.deepEqual((await readFile(trace, "utf8")).trim().split("\n"),
        ["sync-file", "rename", "sync-directory", "sync-file", "rename", "sync-directory"]);
    }
  }
  const liveState = await readFile(state);
  for (const fail of ["file", "directory", ""]) {
    await writeFile(trace, "");
    const result = await poll({ preload, checkState: true, env: { ...env, FAKE_FAIL_SYNC: fail } }).catch((error) => error);
    assert.deepEqual((await readFile(trace, "utf8")).trim().split("\n"),
      fail === "file" ? ["sync-file"] : ["sync-file", "rename", "sync-directory"]);
    assert.deepEqual(await readFile(state), liveState);
    assert.ok((await readdir(dir)).every((name) => !name.startsWith(".alert-")));
    assert.deepEqual(received, []);
    if (fail) {
      assert.equal(result.code, 1);
      assert.match(result.stderr, /state directory check failed/);
    } else {
      assert.match(result.stdout, /state directory passed/);
    }
  }
});

test("confirms a visible quiet receiver reset on retry without rewriting state", async (t) => {
  const f = await startMonitorFixture(t);
  const { incidents } = receiverLedger(f);
  const { trace, preload, env } = await traceStateSync(f.dir);
  const a = "/receive:storage:workspace";
  const state = join(f.dir, "observations.json");
  const readTrace = async () => (await readFile(trace, "utf8")).trim().split("\n");
  const fail = (error) => error.code === 1 && /receiver change|confirm state durability/.test(error.stderr);
  const unavailable = () => f.poll({ preload, env: { ...env, FAKE_FAIL_SYNC: "directory" } });
  await writeFile(f.available, "1048576\n");
  await f.poll();
  const receiverA = JSON.parse(await readFile(state, "utf8")).receiverId;
  assert.equal(incidents.get(a), "pressure");
  await writeFile(f.available, "4194304\n");
  assert.equal(incidents.delete(a), true);
  f.received.length = 0;
  await f.configure("/rotated");

  await assert.rejects(unavailable(), fail);
  assert.deepEqual(await readTrace(), ["sync-file", "rename", "sync-directory"]);
  const visible = await readFile(state);
  const ino = (await stat(state)).ino;
  const reset = JSON.parse(visible);
  assert.notEqual(reset.receiverId, receiverA);
  assert.deepEqual(reset.accepted, {});
  for (let attempt = 0; attempt < 2; attempt++) {
    await writeFile(trace, "");
    await assert.rejects(unavailable(), fail);
    assert.deepEqual(await readTrace(), ["sync-directory"]);
  }
  await writeFile(trace, "");
  await f.poll({ preload, env });
  assert.deepEqual(await readTrace(), ["sync-directory"]);
  assert.equal((await stat(state)).ino, ino);
  assert.deepEqual(await readFile(state), visible);
  assert.deepEqual(f.received, []);

  await f.configure("/receive");
  await writeFile(f.available, "1048576\n");
  await f.poll();
  await f.poll();
  assert.deepEqual(f.received, [firing[1]]);
  assert.equal(incidents.get(a), "pressure");
});

test("a post-rename pressure sync failure stays manual and defers managed clears until durable", async (t) => {
  const f = await startMonitorFixture(t);
  const { incidents } = receiverLedger(f);
  const { trace, preload, env } = await traceStateSync(f.dir);
  const unavailable = () => f.poll({ preload, env: { ...env, FAKE_FAIL_SYNC: "directory" } });
  const key = "storage:workspace";
  const a = `/receive:${key}`;
  const manual = "/receive:storage_manual:workspace";
  const state = join(f.dir, "observations.json");
  const readState = async () => JSON.parse(await readFile(state, "utf8"));
  await rm(f.marker);
  await f.poll();
  assert.equal(incidents.get(a), "unknown");
  assert.equal((await readState()).filesystems[key], null);
  f.received.length = 0;

  await writeFile(f.marker, "123\n");
  await writeFile(f.available, "1048576\n");
  await assert.rejects(unavailable(), (error) => error.code === 1 && /cannot fence pressure/.test(error.stderr));
  assert.deepEqual((await readFile(trace, "utf8")).trim().split("\n"), ["sync-file", "rename", "sync-directory"]);
  assert.deepEqual(f.received.splice(0), [manualPressure()]);
  assert.equal(incidents.get(a), "unknown");
  assert.equal(incidents.get(manual), "pressure");
  const visible = await readState();
  assert.equal(visible.pending[key], true);
  assert.match(visible.filesystems[key], /^[a-f0-9]{64}$/);

  await writeFile(f.available, "4194304\n");
  await assert.rejects(unavailable(), (error) => error.code === 1 && /cannot save acknowledgments/.test(error.stderr));
  assert.deepEqual(f.received, []);
  assert.equal(incidents.get(a), "unknown");
  assert.equal((await readState()).filesystems[key], visible.filesystems[key]);

  await writeFile(f.marker, "456\n");
  await writeFile(f.filesystem, "private-fixture-filesystem-b\n");
  await assert.rejects(f.poll(), { code: 1 });
  assert.deepEqual(f.received.splice(0), [storageIdentityUnknown()]);
  assert.equal(incidents.get(a), "unknown");
  assert.equal((await readState()).filesystems[key], visible.filesystems[key]);

  await writeFile(f.filesystem, "private-fixture-filesystem-a\n");
  await f.poll();
  assert.deepEqual(f.received, [{ ...firing[1], status: "cleared", conditions: [] }]);
  assert.equal(incidents.has(a), false);
  assert.equal(incidents.get(manual), "pressure");
});

test("rejects mount reuse under an existing receiver alias and separates a new alias", async (t) => {
  const { dir, poll, configure, received, available, target, setWarnings } = await startMonitorFixture(t);
  const open = new Set();
  const consume = () => {
    for (const { signal, resource, status } of received.splice(0)) {
      const key = `${signal}:${resource}`;
      if (status === "cleared") open.delete(key);
      if (status === "firing") open.add(key);
    }
    return [...open].sort();
  };
  await writeFile(available, "1048576\n");
  await poll();
  assert.deepEqual(consume(), ["storage:workspace"]);

  await configure("/receive", { mount: "/second-private-mount" });
  await writeFile(target, "/second-private-mount\n");
  await writeFile(available, "2097152\n");
  setWarnings(["database_backup_stale"]);
  const rejected = (error) => error.code === 1 && error.stderr.includes("storage alias workspace")
    && !error.stderr.includes("/second-private-mount");
  await assert.rejects(poll(), rejected);
  assert.deepEqual(consume(), ["backup:database", "storage:workspace"]);
  await assert.rejects(poll({ reconcile: "storage:workspace" }), rejected);
  assert.deepEqual(received, []);

  await writeFile(available, "1048576\n");
  await assert.rejects(poll(), rejected);
  assert.deepEqual(received, []);
  await configure("/receive", { mount: "/second-private-mount", label: "workspace-next" });
  await poll();
  assert.deepEqual(consume(), ["backup:database", "storage:workspace", "storage:workspace-next"]);
  assert.ok(!(await readFile(join(dir, "observations.json"), "utf8")).includes("private-mount"));
  await poll();
  assert.deepEqual(received, []);

  await configure("/receive", { mount: "/second-private-mount/", label: "workspace-next", minAvailableMiB: 1 });
  await poll();
  assert.deepEqual(consume(), ["backup:database", "storage:workspace"]);
});

test("does not infer a mount identity for prior legacy alert state", async (t) => {
  const { dir, poll, configure, received, available, setWarnings } = await startMonitorFixture(t);
  setWarnings(["database_backup_stale"]);
  await writeFile(available, "1048576\n");
  await poll();
  assert.deepEqual(received.splice(0), firing);
  const path = join(dir, "observations.json");
  const old = JSON.parse(await readFile(path, "utf8"));
  delete old.mounts;
  delete old.accepted["storage:workspace"];
  old.pending["storage:workspace"] = true;
  await writeFile(path, JSON.stringify(old));
  await writeFile(available, "2097152\n");
  setWarnings([]);
  await assert.rejects(poll(), (error) => error.code === 1 && error.stderr.includes("storage alias workspace"));
  assert.deepEqual(received.splice(0), [{ ...firing[0], status: "cleared", conditions: [] }]);
  await configure("/receive", { label: "workspace-new" });
  await poll();
  assert.deepEqual(received, []);
});

test("preflights the intended state directory without sending or replacing live state", async (t) => {
  const { dir, poll, received, setWarnings } = await startMonitorFixture(t);
  const options = { checkState: true };
  const missing = join(dir, "does-not-exist");
  const blocked = join(dir, "not-a-directory");
  await writeFile(blocked, "");
  await assert.rejects(poll({ ...options, stateDir: missing }), (error) => error.code === 1);
  await assert.rejects(stat(missing), { code: "ENOENT" });
  await assert.rejects(poll({ ...options, stateDir: blocked }), (error) => error.code === 1);
  assert.deepEqual(received, []);

  await poll();
  const statePath = join(dir, "observations.json");
  await assert.rejects(stat(statePath), { code: "ENOENT" });
  let list = await readdir(dir);
  let check = await poll(options);
  assert.match(check.stdout, /state directory passed/);
  assert.deepEqual(await readdir(dir), list);
  assert.deepEqual(received, []);

  setWarnings(["database_backup_stale"]);
  await poll();
  assert.deepEqual(received.splice(0), [firing[0]]);
  const before = await readFile(statePath);
  list = await readdir(dir);
  await poll(options);
  assert.deepEqual(await readFile(statePath), before);
  assert.deepEqual(await readdir(dir), list);
  assert.deepEqual(received, []);
  await mkdir(`${statePath}.tmp`);
  await poll(options);
  assert.ok((await stat(`${statePath}.tmp`)).isDirectory());
  assert.deepEqual(await readFile(statePath), before);
  assert.deepEqual(received, []);
});

test("state preflight rejects a mounted file but accepts state inside a mounted directory", async (t) => {
  const { dir, poll, received, setWarnings } = await startMonitorFixture(t);
  setWarnings(["database_backup_stale"]);
  await poll();
  const directory = await realpath(dir);
  const state = join(directory, "observations.json");
  const temp = `${state}.tmp`;
  await writeFile(temp, "fixture temporary entry");
  const before = await readFile(state);
  const tempBefore = await readFile(temp);
  const names = await readdir(directory);
  received.length = 0;
  for (const mounted of [state, "unavailable"]) {
    const result = await poll({ checkState: true, env: { FAKE_STATE_MOUNT: mounted } }).catch((error) => error);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /state directory check failed/);
    assert.ok(!result.stderr.includes(directory));
  }
  await poll({ checkState: true, env: { FAKE_STATE_MOUNT: temp } });
  await poll({ checkState: true, env: { FAKE_STATE_MOUNT: directory } });
  assert.deepEqual(await readFile(state), before);
  assert.deepEqual(await readFile(temp), tempBefore);
  assert.deepEqual(await readdir(directory), names);
  const empty = join(directory, "empty-state");
  await mkdir(empty);
  await poll({ stateDir: empty, checkState: true, env: { FAKE_STATE_MOUNT: empty } });
  assert.deepEqual(await readdir(empty), []);
  assert.deepEqual(received, []);
});

test("ignores obsolete temp links without changing the target, and rejects an unsafe live entry", async (t) => {
  const { dir, poll, received, setWarnings } = await startMonitorFixture(t);
  const state = join(dir, "observations.json");
  const temp = `${state}.tmp`;
  const target = join(dir, "unrelated");
  await writeFile(target, "unchanged", { mode: 0o640 });
  const original = await stat(target);
  for (const makeLink of [symlink, link]) {
    await makeLink(target, temp);
    await poll({ checkState: true });
    setWarnings(["database_backup_stale"]);
    await poll();
    assert.deepEqual(received.splice(0), [firing[0]]);
    assert.equal(await readFile(target, "utf8"), "unchanged");
    assert.equal((await stat(target)).mode, original.mode);
    assert.equal((await stat(temp)).ino, original.ino);
    await rm(temp);
    await rm(state);
  }
  await symlink(target, state);
  await assert.rejects(poll({ checkState: true }), { code: 1 });
  assert.equal((await stat(state)).ino, original.ino);
  await rm(state);
  await mkdir(state);
  await assert.rejects(poll({ checkState: true }), { code: 1 });
  assert.ok((await stat(state)).isDirectory());
  assert.deepEqual(received, []);
});

test("does not replace or clean up a collided temporary name", async (t) => {
  const { dir, poll, received, setWarnings } = await startMonitorFixture(t);
  const preload = join(dir, "temp-name.mjs");
  await writeFile(preload, `
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
crypto.randomUUID = () => "collision";
syncBuiltinESMExports();
`);
  const target = join(dir, "unrelated");
  const temp = join(dir, ".alert-state-collision.tmp");
  await writeFile(target, "unchanged", { mode: 0o640 });
  await link(target, temp);
  const before = await stat(target);
  setWarnings(["database_backup_stale"]);
  await assert.rejects(poll({ preload }), (error) => error.code === 1 && /cannot save acknowledgments/.test(error.stderr));
  assert.deepEqual(received, [firing[0]]);
  assert.equal(await readFile(target, "utf8"), "unchanged");
  assert.equal((await stat(target)).mode, before.mode);
  assert.equal((await stat(temp)).ino, before.ino);
  await assert.rejects(stat(join(dir, "observations.json")), { code: "ENOENT" });
  const scratch = join(dir, ".alert-preflight-collision");
  await link(target, scratch);
  await assert.rejects(poll({ checkState: true, preload }), { code: 1 });
  assert.equal((await stat(scratch)).ino, before.ino);
  assert.equal(await readFile(target, "utf8"), "unchanged");
  assert.deepEqual(received, [firing[0]]);
});
