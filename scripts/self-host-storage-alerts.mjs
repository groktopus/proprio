import { execFile } from "node:child_process";
import { readFile, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const timeout = 5_000;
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
  return config;
}

async function backupConditions(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return ["backup_probe_unavailable"];
    }
    const { status, databaseBackup } = await response.json();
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
  const response = await fetch(receiver, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(event),
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error("receiver did not acknowledge alert");
}

async function main(configPath, stateDir) {
  const config = validate(JSON.parse(await readFile(configPath, "utf8")));
  const statePath = join(stateDir, "observations.json");
  const state = await readFile(statePath, "utf8").then(JSON.parse, (error) => {
    if (error.code === "ENOENT") return {};
    throw error;
  });
  const probes = [
    { signal: "backup", resource: "database", conditions: backupConditions(config.healthPort) },
    ...config.storage.map((entry) => ({
      signal: "storage",
      resource: entry.label,
      conditions: storageConditions(entry),
    })),
  ];
  let changed = false;
  for (const { signal, resource, conditions } of probes) {
    const current = await conditions;
    const key = `${signal}:${resource}`;
    if (JSON.stringify(current) === JSON.stringify(state[key] ?? [])) continue;
    const status = current.some((code) => code.endsWith("_unavailable") || code === "database_backup_check_failed")
      ? "unknown" : current.length ? "firing" : "cleared";
    try {
      await deliver(config.receiver, { signal, resource, status, conditions: current });
    } catch {
      console.error(`storage monitor: notification failed for ${key}; will recheck on the next run`);
      process.exitCode = 1;
      continue;
    }
    state[key] = current;
    changed = true;
  }
  if (changed) {
    try {
      await writeFile(`${statePath}.tmp`, JSON.stringify(state), { mode: 0o600 });
      await rename(`${statePath}.tmp`, statePath);
    } catch {
      console.error("storage monitor: cannot save acknowledgments; check the state directory");
      process.exitCode = 1;
    }
  }
}

main(process.argv[2], process.argv[3]).catch(() => {
  console.error("storage monitor: cannot read configuration or keep state");
  process.exitCode = 1;
});
