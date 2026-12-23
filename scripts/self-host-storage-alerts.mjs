import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, rename } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import { isAbsolute, join, resolve } from "node:path";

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

function validState(value) {
  const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const key = (name) => name === "backup:database" || /^storage:[a-z][a-z0-9-]{0,31}$/.test(name);
  return record(value) && typeof value.receiverId === "string" && /^[a-f0-9]{64}$/.test(value.receiverId)
    && record(value.accepted) && record(value.pending)
    && Object.entries(value.accepted).every(([name, codes]) => key(name) && Array.isArray(codes)
      && codes.every((code) => name === "backup:database"
        ? backupCodes.has(code) || code === backupUnavailable
        : code === "storage_low_space" || code === storageUnavailable))
    && Object.entries(value.pending).every(([name, pending]) => key(name) && pending === true);
}

async function persistState(stateDir, statePath, state) {
  const temp = `${statePath}.tmp`;
  const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC;
  const file = await open(temp, flags, 0o600);
  try {
    if (!(await file.stat()).isFile()) throw new Error("temporary alert state is not a regular file");
    await file.writeFile(JSON.stringify(state));
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temp, statePath);
  const directory = await open(stateDir, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function readState(path) {
  const file = await open(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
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
  const mountId = async () => (await exec("findmnt", ["-n", "-o", "ID", "--mountpoint", target])).trim();
  try {
    const before = await mountId();
    if (!/^\d+$/.test(before)) return [storageUnavailable];
    const stdout = await exec("df", ["-B1", "--output=avail,target", "--", target]);
    const sample = /^\s*(-?\d+)[ \t]+(.+)$/.exec(stdout.split("\n").at(-2) ?? "");
    // df can fall back to the parent during an unmount; also reject a replaced mount.
    if (!sample || sample[2] !== target || await mountId() !== before) return [storageUnavailable];
    const available = sample[1];
    return BigInt(available) < BigInt(minAvailableMiB) * 1_048_576n ? ["storage_low_space"] : [];
  } catch {
    return [storageUnavailable];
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
  const receiverId = createHash("sha256").update(config.receiver.href).digest("hex");
  let stored;
  let stateUnreadable = false;
  try {
    stored = await readState(statePath);
  } catch {
    stateUnreadable = true;
    console.error("storage monitor: cannot read alert state; automatic clears and state writes disabled");
    process.exitCode = 1;
  }
  const state = stored?.receiverId === receiverId ? stored : { receiverId, accepted: {}, pending: {} };
  let writeFailed = false;
  async function saveState() {
    try {
      await persistState(stateDirOrTest, statePath, state);
    } catch {
      if (!writeFailed) console.error("storage monitor: cannot save acknowledgments; check the state directory");
      writeFailed = true;
      process.exitCode = 1;
    }
  }
  const probes = [
    { signal: "backup", resource: "database", sample: () => backupConditions(config.healthPort) },
    ...config.storage.map((entry) => ({
      signal: "storage",
      resource: entry.label,
      sample: () => storageConditions(entry),
    })),
  ];
  const reconcile = reconcileOption?.startsWith("--reconcile=") ? reconcileOption.slice("--reconcile=".length) : null;
  if (reconcile && stateUnreadable) return;
  const selected = reconcileOption === undefined ? probes
    : probes.filter(({ signal, resource }) => `${signal}:${resource}` === reconcile);
  if (!selected.length) throw new Error("unknown reconciliation resource");
  const observations = await Promise.all(selected.map(async ({ signal, resource, sample }) => ({
    signal, resource, current: await sample(),
  })));
  const events = [];
  for (const { signal, resource, current } of observations) {
    const key = `${signal}:${resource}`;
    if (stateUnreadable && !current.length) continue;
    if (reconcile && current.length) {
      console.error(`storage monitor: ${key} is not confirmed healthy; no clear sent`);
      process.exitCode = 1;
      return;
    }
    if (!reconcile && !state.pending[key] && JSON.stringify(current) === JSON.stringify(state.accepted[key] ?? [])) continue;
    const status = current.some((code) => code.endsWith("_unavailable") || code === "database_backup_check_failed")
      ? "unknown" : current.length ? "firing" : "cleared";
    events.push({ key, event: { signal, resource, status, conditions: current } });
  }
  if (!events.length) return;
  // Persist intent before posting: a receiver may process a request whose response we never see.
  for (const { key } of events) state.pending[key] = true;
  if (!stateUnreadable) await saveState();
  let acknowledged = false;
  for (const { key, event } of events) {
    try {
      await deliver(config.receiver, event);
    } catch {
      console.error(`storage monitor: notification failed for ${key}; will recheck on the next run`);
      process.exitCode = 1;
      continue;
    }
    state.accepted[key] = event.conditions;
    delete state.pending[key];
    acknowledged = true;
  }
  if (acknowledged && !stateUnreadable) await saveState();
}

main(...process.argv.slice(2)).catch(() => {
  console.error("storage monitor: cannot read configuration or keep state");
  process.exitCode = 1;
});
