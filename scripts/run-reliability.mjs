// Evaluate one closed observation window. Emit aggregates only.
import { readSync } from "node:fs";

function readWindow() {
  const limit = 4 * 1024 * 1024;
  const buffer = Buffer.alloc(limit + 1);
  let used = 0;
  while (used <= limit) {
    const bytes = readSync(0, buffer, used, Math.min(65536, buffer.length - used), null);
    if (!bytes) return buffer.toString("utf8", 0, used);
    used += bytes;
  }
  throw new Error("report exceeds limit");
}

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("invalid count");
  return value;
}

function fields(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).some(key => !allowed.includes(key))) throw new Error("invalid fields");
}

function flag(value) {
  if (value !== undefined && typeof value !== "boolean") throw new Error("invalid flag");
}

function evaluate(window, allowEmpty = false) {
  fields(window, ["eligible", "targetBps", "deadlineMs", "observations", "reconciled"]);
  const { eligible, targetBps, deadlineMs, observations, reconciled } = window;
  flag(reconciled);
  count(eligible);
  if (!count(deadlineMs) || !count(targetBps) || targetBps > 10000
      || !Array.isArray(observations)
      || observations.length > eligible) throw new Error("invalid window");
  const seen = new Set();
  let good = 0;
  let duplicateJourneys = 0;
  for (const row of observations) {
    fields(row, ["sequence", "visibleSuccess", "artifactsIntact", "effects", "elapsedMs"]);
    flag(row.visibleSuccess);
    flag(row.artifactsIntact);
    if (row.effects !== undefined && count(row.effects) > 1) duplicateJourneys++;
    if (!count(row.sequence) || row.sequence > eligible || seen.has(row.sequence)) {
      throw new Error("invalid sequence");
    }
    seen.add(row.sequence);
    const elapsedMs = row.elapsedMs === undefined ? null : count(row.elapsedMs);
    if (row.visibleSuccess === true && row.artifactsIntact === true &&
        row.effects === 1 && elapsedMs !== null && elapsedMs <= deadlineMs) good++;
  }
  const missing = eligible - seen.size;
  let status;
  if (!reconciled || missing > 0) status = "incomplete";
  else if (!eligible) status = allowEmpty ? "not_applicable" : "incomplete";
  else status = BigInt(good) * 10000n < BigInt(targetBps) * BigInt(eligible) ? "breached" : "met";
  return { eligible, good, missing, duplicateJourneys, status };
}

try {
  const raw = readWindow();
  const input = JSON.parse(raw);
  // The schema admits only fixed ASCII names and scope strings without
  // whitespace, booleans and unsigned integers. Round-trip the wire format
  // to reject duplicate fields and numeric tokens rounded by JSON.parse.
  if (JSON.stringify(input) !== raw.replace(/[ \t\r\n]/g, "")) throw new Error("ambiguous input");
  fields(input, ["scope", "accepted", "interrupted", "backlog"]);
  const { scope } = input;
  if (scope !== "cohort" && scope !== "probe") throw new Error("invalid scope");
  const accepted = evaluate(input.accepted);
  const interrupted = evaluate(input.interrupted, scope === "cohort");
  const backlog = count(input.backlog);
  const alert = backlog > 0 || [accepted, interrupted].some(
    row => row.duplicateJourneys > 0 || row.status === "incomplete" || row.status === "breached",
  );
  console.log(JSON.stringify({ scope, alert, accepted, interrupted, backlog }));
  process.exitCode = alert ? 1 : 0;
} catch {
  console.log(JSON.stringify({ alert: true, invalidInput: true }));
  process.exitCode = 2;
}
