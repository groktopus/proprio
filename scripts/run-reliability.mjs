// Evaluate one closed observation window. Emit aggregates only.
import { readFileSync } from "node:fs";

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("invalid count");
  return value;
}

function evaluate({ eligible, targetBps, deadlineMs, observations }) {
  count(eligible);
  if (!count(deadlineMs) || !count(targetBps) || targetBps > 10000
      || !Array.isArray(observations)
      || observations.length > eligible) throw new Error("invalid window");
  const seen = new Set();
  let good = 0;
  for (const row of observations) {
    if (!count(row.sequence) || row.sequence > eligible || seen.has(row.sequence)) {
      throw new Error("invalid sequence");
    }
    seen.add(row.sequence);
    const elapsedMs = row.elapsedMs === undefined ? null : count(row.elapsedMs);
    if (row.visibleSuccess === true && row.artifactsIntact === true &&
        row.effects === 1 && elapsedMs !== null && elapsedMs <= deadlineMs) good++;
  }
  const missing = eligible - seen.size;
  const breached = !eligible || missing > 0 || BigInt(good) * 10000n < BigInt(targetBps) * BigInt(eligible);
  return { eligible, good, missing, breached };
}

try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const { scope } = input;
  if (scope !== "cohort" && scope !== "probe") throw new Error("invalid scope");
  const accepted = evaluate(input.accepted);
  const interrupted = evaluate(input.interrupted);
  const backlog = count(input.backlog);
  const alert = accepted.breached || interrupted.breached || backlog > 0;
  console.log(JSON.stringify({ scope, alert, accepted, interrupted, backlog }));
  process.exitCode = alert ? 1 : 0;
} catch {
  console.log(JSON.stringify({ alert: true, invalidInput: true }));
  process.exitCode = 2;
}
