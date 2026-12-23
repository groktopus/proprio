import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, realpath, rename, rm } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import { isAbsolute, join, relative, resolve } from "node:path";

const timeout = 5_000;
const httpAgent = new http.Agent();
const httpsAgent = new https.Agent();
const backupCodes = new Set([
  "database_backup_missing",
  "database_backup_stale",
  "database_backup_last_failure",
  "database_backup_check_failed",
]);
const backupUnavailable = "backup_probe_unavailable";
const storageUnavailable = "storage_probe_unavailable";
const storageIdentityUnavailable = "storage_identity_unavailable";
const storageLow = "storage_low_space";
const invalidMountPath = "storage mount paths cannot contain parent segments (..); use the exact mount point reported by findmnt";

function validState(value) {
  const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const storageKey = (name) => /^storage:[a-z][a-z0-9-]{0,31}$/.test(name);
  const key = (name) => name === "backup:database" || storageKey(name);
  const digest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  return record(value) && digest(value.receiverId)
    && record(value.accepted) && record(value.pending)
    && Object.entries(value.accepted).every(([name, codes]) => key(name) && Array.isArray(codes)
      && codes.every((code) => name === "backup:database"
        ? backupCodes.has(code) || code === backupUnavailable
        : code === storageLow || code === storageUnavailable || code === storageIdentityUnavailable))
    && (value.mounts === undefined || (record(value.mounts)
      && Object.entries(value.mounts).every(([name, id]) => storageKey(name) && digest(id))))
    && (value.filesystems === undefined || (record(value.filesystems)
      && Object.entries(value.filesystems).every(([name, id]) => storageKey(name) && (id === null || id === false || digest(id)))))
    && Object.entries(value.pending).every(([name, pending]) => key(name)
      && (pending === true || (pending === "visibility" && value.filesystems?.[name] === null)));
}

const identity = (value) => createHash("sha256").update(value).digest("hex");
const openIfPresent = (path, flags) => open(path, flags).catch((error) => {
  if (error.code !== "ENOENT") throw error;
});
const createPrivateFile = (path) => open(
  path, constants.O_NOFOLLOW | constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600,
);

async function persistState(stateDir, statePath, state) {
  const temp = join(stateDir, `.alert-state-${randomUUID()}.tmp`);
  const file = await createPrivateFile(temp);
  let published = false;
  try {
    try {
      // An exclusive new file can be made readable by its owner even under a restrictive umask.
      await file.chmod(0o600);
      await file.writeFile(JSON.stringify(state));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, statePath);
    published = true;
  } finally {
    if (!published) await rm(temp, { force: true });
  }
  await syncStateDirectory(stateDir);
}

async function syncStateDirectory(stateDir) {
  const directory = await open(stateDir, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function readState(path) {
  const file = await openIfPresent(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  if (!file) return undefined;
  try {
    if (!(await file.stat()).isFile()) throw new Error("alert state is not a regular file");
    const state = JSON.parse(await file.readFile("utf8"));
    if (!validState(state)) throw new Error("invalid alert state");
    return state;
  } finally {
    await file.close();
  }
}

async function verifyStateDirectory(stateDir, statePath, receiverId) {
  const live = await readState(statePath);
  if (live) {
    const path = join(await realpath(stateDir), "observations.json");
    const { filesystems } = JSON.parse(await storageCommand("findmnt", [
      "--kernel", "--json", "--list", "--output", "TARGET", "--target", path,
    ], AbortSignal.timeout(timeout)));
    const target = filesystems?.[0]?.target;
    if (filesystems?.length !== 1 || typeof target !== "string" || !isAbsolute(target)) {
      throw new Error("cannot verify state entry mount");
    }
    // The directory may be mounted, but rename cannot replace a mount point.
    const withinMount = relative(target, path);
    if (!withinMount || withinMount === ".." || withinMount.startsWith("../") || isAbsolute(withinMount)) {
      throw new Error("state entry is not replaceable within its containing mount");
    }
  }
  const scratch = join(stateDir, `.alert-preflight-${randomUUID()}`);
  const reserved = await createPrivateFile(scratch);
  try {
    await reserved.close();
    const sample = { receiverId, accepted: {}, pending: {}, mounts: {}, filesystems: {} };
    await persistState(stateDir, scratch, sample);
    const roundTrip = await readState(scratch);
    if (JSON.stringify(roundTrip) !== JSON.stringify(sample)) throw new Error("state check did not round-trip");
  } finally {
    await rm(scratch, { force: true });
  }
}

function validate(config) {
  const { healthPort, receiver, storage } = config;
  const url = new URL(receiver);
  const loopback = ["127.0.0.1", "[::1]"].includes(url.hostname);
  if (!Number.isInteger(healthPort) || healthPort < 1 || healthPort > 65535
    || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    || url.username || url.password || url.hash
    || !Array.isArray(storage) || storage.length === 0
    || storage.some(({ label, mount, minAvailableMiB }) =>
      typeof label !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(label)
      || typeof mount !== "string" || !isAbsolute(mount)
      || !Number.isSafeInteger(minAvailableMiB) || minAvailableMiB <= 0)
    || new Set(storage.map(({ label }) => label)).size !== storage.length) {
    throw new Error("invalid configuration");
  }
  if (storage.some(({ mount }) => mount.split("/").includes(".."))) throw new Error(invalidMountPath);
  return { ...config, receiver: url };
}

function directRequest(url, body) {
  const tls = url.protocol === "https:";
  return new Promise((resolve, reject) => {
    const request = (tls ? https : http).request(url, {
      agent: tls ? httpsAgent : httpAgent,
      signal: AbortSignal.timeout(timeout),
      method: body ? "POST" : "GET",
      headers: body ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : undefined,
    }, resolve);
    request.on("error", reject);
    request.end(body);
  });
}

async function backupConditions(port) {
  try {
    const response = await directRequest(new URL(`http://127.0.0.1:${port}/api/health`));
    if (response.statusCode !== 200) {
      response.destroy();
      return [backupUnavailable];
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > 256 * 1024) return [backupUnavailable];
      chunks.push(chunk);
    }
    const { status, databaseBackup } = JSON.parse(Buffer.concat(chunks));
    const warnings = databaseBackup?.warnings;
    if (status !== "ok" || databaseBackup?.enabled !== true || !Array.isArray(warnings)
      || warnings.some((warning) => !backupCodes.has(warning?.code))
      || databaseBackup.status !== (warnings.length ? "warning" : "ok")) {
      return [backupUnavailable];
    }
    return [...new Set(warnings.map(({ code }) => code))].sort();
  } catch {
    return [backupUnavailable];
  }
}

function storageCommand(name, args, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(name, args, {
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, LC_ALL: "C" },
    });
    let stdout = "";
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abandon);
      if (error) reject(error);
      else resolve(stdout);
    };
    const abandon = () => {
      // A helper blocked in kernel I/O may not exit on signal until I/O returns.
      child.stdout.destroy();
      child.unref();
      child.kill("SIGKILL");
      finish(new Error("storage probe did not complete"));
    };
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 16_384) abandon();
    });
    child.on("error", finish);
    child.on("close", (code) => finish(code === 0 ? null : new Error("storage command failed")));
    signal.addEventListener("abort", abandon, { once: true });
  });
}

async function storageConditions({ mount, minAvailableMiB }) {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeout);
  const exec = (name, args) => storageCommand(name, args, deadline.signal);
  const target = resolve(mount);
  const sampleMount = async () => {
    const { filesystems } = JSON.parse(await exec("findmnt", [
      "--json", "--list", "--output", "ID,UUID,FSTYPE,SOURCE", "--mountpoint", target,
    ]));
    if (filesystems?.length !== 1) throw new Error("ambiguous mount");
    const { id, uuid, fstype, source } = filesystems[0];
    if (!/^\d+$/.test(String(id)) || typeof fstype !== "string" || !fstype
      || typeof source !== "string" || !source) throw new Error("invalid mount identity");
    if (typeof uuid === "string" && uuid) return { id, filesystem: identity(JSON.stringify(["uuid", fstype, uuid])) };
    const fsid = await exec("stat", ["-f", "--format=%i", "--", target]).then((result) => result.trim(), () => "");
    return { id, filesystem: /^[0-9a-f]+$/i.test(fsid) && /[1-9a-f]/i.test(fsid)
      ? identity(JSON.stringify(["fsid", fstype, source, fsid.toLowerCase()])) : null };
  };
  try {
    const before = await sampleMount();
    const stdout = await exec("df", ["-B1", "--output=avail,target", "--", target]);
    const sample = /^\s*(-?\d+)[ \t]+(.+)$/.exec(stdout.split("\n").at(-2) ?? "");
    if (!sample || sample[2] !== target) return { conditions: [storageUnavailable] };
    const after = await sampleMount();
    if (after.id !== before.id || after.filesystem !== before.filesystem) return { conditions: [storageUnavailable] };
    const available = sample[1];
    return {
      filesystem: before.filesystem,
      conditions: BigInt(available) < BigInt(minAvailableMiB) * 1_048_576n ? [storageLow] : [],
    };
  } catch {
    return { conditions: [storageUnavailable] };
  } finally {
    clearTimeout(timer);
  }
}

async function deliver(receiver, event) {
  const response = await directRequest(receiver, JSON.stringify(event));
  response.destroy();
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new Error("receiver did not acknowledge alert");
  }
}

function recordIntent(state, { key, mountBinding, filesystem }) {
  state.pending[key] = filesystem === null ? "visibility" : true;
  if (mountBinding) {
    state.mounts[key] = mountBinding;
    state.filesystems[key] = filesystem;
  }
}

async function main(configPath, stateDirOrTest, reconcileOption) {
  const config = validate(JSON.parse(await readFile(configPath, "utf8")));
  if (stateDirOrTest === "--test-receiver") {
    try {
      await deliver(config.receiver, { signal: "monitor", resource: "receiver", status: "test", conditions: [] });
      console.log("storage monitor: receiver accepted test event");
    } catch {
      console.error("storage monitor: receiver test failed");
      process.exitCode = 1;
    }
    return;
  }
  const statePath = join(stateDirOrTest, "observations.json");
  const receiverId = identity(config.receiver.href);
  if (reconcileOption === "--check-state") {
    try {
      await verifyStateDirectory(stateDirOrTest, statePath, receiverId);
      console.log("storage monitor: state directory passed write and sync check");
    } catch {
      console.error("storage monitor: state directory check failed");
      process.exitCode = 1;
    }
    return;
  }
  let stored;
  let stateUnreadable = false;
  try {
    stored = await readState(statePath);
  } catch {
    stateUnreadable = true;
    console.error("storage monitor: cannot read alert state; automatic clears and state writes disabled");
    process.exitCode = 1;
  }
  const receiverChanged = stored !== undefined && stored.receiverId !== receiverId;
  let state = stored?.receiverId === receiverId ? stored : { receiverId, accepted: {}, pending: {} };
  state.mounts ??= {};
  state.filesystems ??= {};
  let writeFailed = false;
  function reportStateFailure(what) {
    if (!writeFailed) console.error(`storage monitor: cannot ${what}; check the state directory`);
    writeFailed = true;
    process.exitCode = 1;
  }
  async function saveState(next, what = "acknowledgments") {
    try {
      await persistState(stateDirOrTest, statePath, next);
      return true;
    } catch {
      reportStateFailure(`save ${what}`);
      return false;
    }
  }
  const probes = [
    { signal: "backup", resource: "database", sample: async () => ({ conditions: await backupConditions(config.healthPort) }) },
    ...config.storage.map((entry) => ({
      signal: "storage",
      resource: entry.label,
      mountBinding: identity(resolve(entry.mount)),
      sample: () => storageConditions(entry),
    })),
  ];
  const reconcile = reconcileOption?.startsWith("--reconcile=") ? reconcileOption.slice("--reconcile=".length) : null;
  if (reconcile && stateUnreadable) return;
  const requested = reconcileOption === undefined ? probes
    : probes.filter(({ signal, resource }) => `${signal}:${resource}` === reconcile);
  if (!requested.length) throw new Error("unknown reconciliation resource");
  const selected = requested.filter(({ signal, resource, mountBinding }) => {
    if (!mountBinding || stateUnreadable) return true;
    const key = `${signal}:${resource}`;
    // Legacy boolean intent does not distinguish a lost visibility reply from missing pressure ownership.
    if (state.filesystems[key] === null
      && (state.pending[key] === true || state.accepted[key]?.includes(storageLow))) {
      console.error(`storage monitor: quarantined ambiguous storage state for ${key}; verify and reconcile it at the receiver`);
      process.exitCode = 1;
      return false;
    }
    const previous = state.mounts[key];
    if (previous === mountBinding || (!previous && !Object.hasOwn(state.accepted, key) && !state.pending[key])) return true;
    // The receiver uses the alias, so reusing it could also settle the old mount's open incident.
    console.error(`storage monitor: storage alias ${resource} does not match a recorded mount; review receiver incidents before changing aliases`);
    process.exitCode = 1;
    return false;
  });
  const observations = await Promise.all(selected.map(async ({ signal, resource, mountBinding, sample }) => ({
    signal, resource, mountBinding, current: await sample(),
  })));
  const events = [];
  for (const { signal, resource, mountBinding, current: sample } of observations) {
    const key = `${signal}:${resource}`;
    let current = sample.conditions;
    const pressure = current.includes(storageLow);
    let filesystem;
    if (mountBinding) {
      const hadIncident = Boolean(state.pending[key] || state.accepted[key]?.length);
      if (reconcile && !hadIncident) {
        console.error(`storage monitor: no recorded storage incident for ${key}; verify and reconcile it at the receiver`);
        process.exitCode = 1;
        return;
      }
      const previous = hadIncident ? state.filesystems[key] : null;
      // null is a visibility-only incident; false is pressure without a verifiable owner.
      const missingOwner = hadIncident && (previous === undefined || previous === false);
      const mismatch = typeof previous === "string" && sample.filesystem !== undefined && sample.filesystem !== previous;
      filesystem = previous === undefined ? false : previous;
      if (previous === null && pressure && typeof sample.filesystem === "string") filesystem = sample.filesystem;
      if (missingOwner || mismatch || sample.filesystem === null) {
        current = [storageIdentityUnavailable, ...current];
        console.error(`storage monitor: cannot verify filesystem identity for ${key}; review the receiver incident before changing aliases`);
        process.exitCode = 1;
      }
    }
    if (stateUnreadable && !current.length) continue;
    if (reconcile && current.length) {
      console.error(`storage monitor: ${key} is not confirmed healthy; no clear sent`);
      process.exitCode = 1;
      return;
    }
    const manual = pressure && (stateUnreadable || typeof filesystem !== "string" || filesystem !== sample.filesystem);
    if (!manual && !reconcile && !state.pending[key] && JSON.stringify(current) === JSON.stringify(state.accepted[key] ?? [])) continue;
    const status = current.some((code) => code.endsWith("_unavailable") || code === "database_backup_check_failed")
      ? "unknown" : current.length ? "firing" : "cleared";
    events.push({ key, mountBinding, filesystem, pressure, manual, event: { signal, resource, status, conditions: current } });
  }
  const managed = events.filter(({ manual }) => !manual);
  let intentSaved = false;
  if (!stateUnreadable && (managed.length || receiverChanged)) {
    const next = { ...state, pending: { ...state.pending }, mounts: { ...state.mounts }, filesystems: { ...state.filesystems } };
    for (const entry of managed) recordIntent(next, entry);
    intentSaved = await saveState(next, receiverChanged ? "receiver change" : "acknowledgments");
    if (intentSaved) state = next;
  } else if (stored !== undefined) {
    // A previous rename can be visible even though its directory sync failed.
    try {
      await syncStateDirectory(stateDirOrTest);
    } catch {
      reportStateFailure("confirm state durability");
    }
  }
  // Failed pressure intents must not leak into a later acknowledgment write for a different resource.
  if (!intentSaved) for (const entry of managed) if (!entry.pressure) recordIntent(state, entry);
  let acknowledged = false;
  for (const { key, pressure, manual, event } of events) {
    if (event.signal === "storage" && event.status === "cleared" && !intentSaved) {
      console.error(`storage monitor: cannot confirm durable state for ${key}; no clear sent`);
      continue;
    }
    const manualDelivery = manual || (pressure && !intentSaved);
    const outgoing = manualDelivery ? { ...event, signal: "storage_manual", status: "firing" } : event;
    const deliveryKey = `${outgoing.signal}:${outgoing.resource}`;
    if (manualDelivery) {
      console.error(`storage monitor: cannot fence pressure for ${key}; route ${deliveryKey} for manual closure`);
      process.exitCode = 1;
    }
    try {
      await deliver(config.receiver, outgoing);
    } catch {
      console.error(`storage monitor: notification failed for ${deliveryKey}; will recheck on the next run`);
      process.exitCode = 1;
      continue;
    }
    if (manualDelivery) continue;
    state.accepted[key] = event.conditions;
    if (event.status === "cleared") delete state.filesystems[key];
    delete state.pending[key];
    acknowledged = true;
  }
  if (acknowledged && !stateUnreadable) await saveState(state);
}

main(...process.argv.slice(2)).catch((error) => {
  console.error(`storage monitor: ${error.message === invalidMountPath ? invalidMountPath : "cannot read configuration or keep state"}`);
  process.exitCode = 1;
});
