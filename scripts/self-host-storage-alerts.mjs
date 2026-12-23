import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const timeout = 5_000;
const httpAgent = new http.Agent();
const httpsAgent = new https.Agent();
const backupCodes = new Set([
  "database_backup_missing",
  "database_backup_stale",
  "database_backup_last_failure",
  "database_backup_check_failed",
]);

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
      return ["backup_probe_unavailable"];
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > 256 * 1024) return ["backup_probe_unavailable"];
      chunks.push(chunk);
    }
    const { status, databaseBackup } = JSON.parse(Buffer.concat(chunks));
    const warnings = databaseBackup?.warnings;
    if (status !== "ok" || databaseBackup?.enabled !== true || !Array.isArray(warnings)
      || warnings.some((warning) => !backupCodes.has(warning?.code))
      || databaseBackup.status !== (warnings.length ? "warning" : "ok")) {
      return ["backup_probe_unavailable"];
    }
    return [...new Set(warnings.map(({ code }) => code))].sort();
  } catch {
    return ["backup_probe_unavailable"];
  }
}

async function storageConditions({ mount, minAvailableMiB }) {
  const options = { timeout, env: { ...process.env, LC_ALL: "C" } };
  const target = resolve(mount);
  const mountId = async () => {
    const { stdout } = await exec("findmnt", ["-n", "-o", "ID", "--mountpoint", target], options);
    return stdout.trim();
  };
  try {
    const before = await mountId();
    if (!/^\d+$/.test(before)) return ["storage_probe_unavailable"];
    const { stdout } = await exec("df", ["-B1", "--output=avail,target", "--", target], options);
    const sample = /^\s*(-?\d+)[ \t]+(.+)$/.exec(stdout.split("\n").at(-2) ?? "");
    // df can fall back to the parent during an unmount; also reject a replaced mount.
    if (!sample || sample[2] !== target || await mountId() !== before) return ["storage_probe_unavailable"];
    const available = sample[1];
    return BigInt(available) < BigInt(minAvailableMiB) * 1_048_576n ? ["storage_low_space"] : [];
  } catch {
    return ["storage_probe_unavailable"];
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
  const stored = await readFile(statePath, "utf8").then(JSON.parse, (error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const state = stored?.receiverId === receiverId ? stored : { receiverId, accepted: {}, pending: {} };
  let writeFailed = false;
  async function saveState() {
    try {
      await writeFile(`${statePath}.tmp`, JSON.stringify(state), { mode: 0o600 });
      await rename(`${statePath}.tmp`, statePath);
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
  const selected = reconcileOption === undefined ? probes
    : probes.filter(({ signal, resource }) => `${signal}:${resource}` === reconcile);
  if (!selected.length) throw new Error("unknown reconciliation resource");
  const observations = await Promise.all(selected.map(async ({ signal, resource, sample }) => ({
    signal, resource, current: await sample(),
  })));
  const events = [];
  for (const { signal, resource, current } of observations) {
    const key = `${signal}:${resource}`;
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
  await saveState();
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
  if (acknowledged) await saveState();
}

main(...process.argv.slice(2)).catch(() => {
  console.error("storage monitor: cannot read configuration or keep state");
  process.exitCode = 1;
});
