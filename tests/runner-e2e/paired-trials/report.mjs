import { digest, plan, terminal, validateReceipt } from "./study.mjs";

const sum = values => values.reduce((a, b) => a + b, 0);
const mean = values => sum(values) / values.length;
const accepted = r => Number(r.disposition === "accepted");
const unknown = r => !["accepted", "rejected"].includes(r.disposition);

function armSummary(rows) {
  const attempts = rows.flatMap(r => r.attempts);
  const turns = attempts.flatMap(a => a.turns);
  const priced = turns.filter(t => t.cents !== null);
  const latency = rows.filter(r => terminal(r))
    .map(r => sum(r.attempts.map(a => a.elapsedMs))).sort((a, b) => a - b);
  const count = key => sum(attempts.map(a => a[key] ?? 0));
  const byPurpose = {};
  for (const turn of priced) byPurpose[turn.purpose] = (byPurpose[turn.purpose] ?? 0) + turn.cents;
  return {
    assigned: rows.length, accepted: sum(rows.map(accepted)), unknown: rows.filter(unknown).length,
    dispositions: Object.fromEntries([...new Set(rows.map(r => r.disposition))].sort()
      .map(k => [k, rows.filter(r => r.disposition === k).length])),
    attempts: attempts.length, retries: attempts.length - rows.filter(r => r.attempts.length).length,
    turns: turns.length, priced: priced.length, missingUsageAttempts: attempts.filter(a => a.usage === "missing" || a.outcome === "unresolved").length,
    accountedCents: priced.length || attempts.some(a => a.usage === "zero") ? sum(priced.map(t => t.cents)) : null, byPurpose,
    elapsedP95Ms: latency[Math.ceil(latency.length * .95) - 1] ?? null, elapsedN: latency.length,
    elapsedMs: sum(latency), queueMs: count("queueMs"), reviewWaitMs: count("reviewWaitMs"),
    humanMs: count("humanMs"), rescue: count("rescue"), requiredDecisions: count("requiredDecisions"),
    missedDeliveries: rows.filter(r => ["unstarted", "awaiting-retry", "timed-out", "cancelled", "unresolved", "no-effect"].includes(r.disposition)).length,
  };
}

export function summarize(spec, { rows, seal }) {
  const schedule = plan(spec);
  if (digest({ spec, schedule }) !== seal || rows.length !== schedule.length ||
      schedule.some((cell, i) => Object.keys(cell).some(k => cell[k] !== rows[i]?.[k]))) {
    throw new Error("Missing or mismatched scheduled row");
  }
  let stopped = false;
  for (const row of rows) {
    if (stopped && row.attempts.length) throw new Error("Attempt after stop");
    if (!terminal(row)) stopped = true;
    const last = row.attempts.at(-1)?.outcome ?? "unstarted";
    const pending = last === "no-effect" && row.attempts.length < spec.limits.attempts;
    if (row.attempts.length > spec.limits.attempts ||
        row.disposition !== (pending ? "awaiting-retry" : last)) throw new Error("Invalid disposition");
    for (const [index, { attemptId, ...receipt }] of row.attempts.entries()) {
      if (attemptId !== digest([seal, row.trialId, index + 1]) ||
          (index && row.attempts[index - 1].outcome !== "no-effect")) throw new Error("Invalid retry chain");
      if (receipt.outcome === "unresolved") {
        if (digest(receipt) !== digest({ outcome: "unresolved", turns: [], elapsedMs: null })) {
          throw new Error("Invalid unresolved attempt");
        }
      } else validateReceipt(receipt, spec.limits);
    }
  }
  const baseline = rows.filter(r => r.arm === "baseline");
  const candidate = rows.filter(r => r.arm === "candidate");
  const pairs = baseline.map((a, i) => {
    const b = candidate[i];
    return { caseId: a.caseId, repeat: a.repeat, diff: accepted(b) - accepted(a),
      incomplete: unknown(a) || unknown(b) };
  });
  const cases = spec.cases.map(c => mean(pairs.filter(p => p.caseId === c.id).map(p => p.diff)));
  const difference = mean(cases);
  // Each independent case contributes one value in [-1,1], irrespective of repetitions.
  const radius = Math.sqrt(2 * Math.log(40) / cases.length);
  return {
    seal, population: spec.version, cases: cases.length, pairs: pairs.length,
    incomplete: pairs.filter(p => p.incomplete).length,
    candidateOnly: pairs.filter(p => !p.incomplete && p.diff > 0).length, baselineOnly: pairs.filter(p => !p.incomplete && p.diff < 0).length,
    difference, interval95: [Math.max(-1, difference - radius), Math.min(1, difference + radius)],
    unknownBounds: [difference - baseline.filter(unknown).length / pairs.length,
      difference + candidate.filter(unknown).length / pairs.length],
    baseline: armSummary(baseline), candidate: armSummary(candidate),
  };
}
