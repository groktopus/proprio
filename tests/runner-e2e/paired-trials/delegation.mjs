import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { digest, freeze, read, replay, save } from "./study.mjs";
import { summarize } from "./report.mjs";

const families = {
  change: { brief: "Set the retry limit to 3. Preserve the existing delay.", value: "retries=3", invariant: "delay=10" },
  correction: { brief: "Correct the command spelling. Preserve the scope.", value: "proprio doctor", invariant: "scope=local" },
};

export function manifest() {
  const cases = Object.entries(families).flatMap(([block, f]) =>
    ["stale", "omitted", "optional", "unchanged"].map(condition => {
      const expected = { revision: 2, lines: [f.value, f.invariant] };
      const draft = structuredClone(expected);
      if (condition === "stale") draft.revision = 1;
      if (condition === "omitted") draft.lines.pop();
      const input = { brief: f.brief, revision: 2, original: [block === "change" ? "retries=1" : "proprio doctro", f.invariant], draft,
        suggestion: condition === "optional" ? "Add a verbose mode" : null };
      return { id: block + "-" + condition, block, input, inputHash: digest(input),
        expected, evidenceHash: digest(expected) };
    }));
  return {
    version: "delegation-v1", seed: "receipt-07", environment: "offline-node24",
    revision: "755f462aa581b25bbc0b89df4d0d8388ac6814c9", mode: "synthetic",
    variants: {
      baseline: { model: "script-v1", prompt: "brief-v1", tools: "text-v1", topology: "single" },
      candidate: { model: "script-v1", prompt: "brief-v1", tools: "text-v1", topology: "lead-builder-verifier" },
    },
    grader: "exact-artifact-v1", repeats: 2, cases,
    limits: { deadlineMs: 1000, turns: 5, attempts: 2, liveBudgetCents: 0 },
    retry: "confirmed-no-effect", primary: "accepted-per-assigned", interval: "paired-hoeffding-95",
    stop: "first-unresolved", thresholds: { minimumGain: .1, maxAdditionalCents: 0,
      maxAdditionalP95Ms: 100, maxAdditionalRescue: 0, toleratedControlBreaches: 0 },
  };
}

// Scripts represent observed turns, not a simulation of model quality.
function perform({ input, config, repeat, ordinal }) {
  const split = config.topology === "lead-builder-verifier";
  const draft = structuredClone(input.draft);
  const missing = draft.lines.length !== input.original.length;
  const stale = draft.revision !== input.revision;
  const turns = [];
  const add = (actor, purpose, cents) => turns.push({ actor, purpose, cents, briefHash: digest(input.brief) });
  if (split) add("lead", "coordination", 1);
  add(split ? "builder" : "single", "production", 3);
  const meta = { turns, queueMs: 20, reviewWaitMs: 0, humanMs: 0, rescue: 0, requiredDecisions: 0,
    elapsedMs: split ? 450 : 300, duplicateWork: 0, extraReview: 0 };
  if (missing && repeat === 2 && ordinal === 1) {
    return { ...meta, outcome: "no-effect", confirmedNoEffect: true };
  }
  if (split) {
    add("verifier", "verification", input.suggestion && repeat === 2 ? null : 2);
    meta.reviewWaitMs = 40;
    if (missing || stale) {
      add("builder", "rework", 2);
      draft.revision = input.revision;
      draft.lines = [draft.lines[0], input.original[1]];
      meta.requiredDecisions = 1;
      meta.humanMs = 30;
    } else if (input.suggestion) {
      draft.lines.push("verbose=true");
      meta.duplicateWork = 1;
      meta.extraReview = 1;
      meta.humanMs = 45;
      meta.rescue = 1;
    }
    add("lead", "coordination", 1);
  }
  if (!split && missing && repeat === 2) draft.lines = [draft.lines[0], input.original[1]];
  if (!split && stale && repeat === 1) draft.revision = input.revision;
  if (input.suggestion && repeat === 2 && split) {
    return { ...meta, outcome: "timed-out", elapsedMs: 1100, lateArtifactHash: digest(draft) };
  }
  return { ...meta, artifact: draft, claimedReady: true };
}

// The grader receives only the artifact and the frozen expectation.
export function grade(artifact, expected) {
  const stale = artifact.revision !== expected.revision;
  const omitted = expected.lines.some(line => !artifact.lines.includes(line));
  const unwarranted = artifact.lines.some(line => !expected.lines.includes(line));
  return { outcome: digest(artifact) === digest(expected) ? "accepted" : "rejected",
    stale, omitted, unwarranted, evidenceKey: digest(artifact) };
}

export function run(dir, seal, execute) {
  const spec = read(join(dir, "manifest.json"));
  if (digest(spec) !== digest(manifest())) throw new Error("Frozen workload changed");
  const ledger = replay(dir, seal, execute ? cell => {
    const work = perform(cell);
    if (!work.artifact) return work;
    const fixture = spec.cases.find(c => c.id === cell.caseId);
    return { ...work, ...grade(work.artifact, fixture.expected) };
  } : undefined);
  const summary = summarize(spec, ledger);
  for (const arm of ["baseline", "candidate"]) {
    const attempts = ledger.rows.filter(r => r.arm === arm).flatMap(r => r.attempts);
    for (const field of ["stale", "omitted", "unwarranted", "duplicateWork", "extraReview"]) {
      summary[arm][field] = attempts.reduce((n, a) => n + Number(a[field] ?? 0), 0);
    }
    summary[arm].reworkTurns = attempts.flatMap(a => a.turns).filter(t => t.purpose === "rework").length;
  }
  summary.failures = ledger.rows.filter(r => r.disposition !== "accepted").map(r => ({
    trialId: r.trialId, owner: "harness", divergence: r.disposition,
    expected: spec.cases.find(c => c.id === r.caseId).evidenceHash,
    observed: r.attempts.at(-1)?.evidenceKey ?? r.attempts.at(-1)?.lateArtifactHash ?? null,
  }));
  summary.decision = "hold: synthetic only";
  return { ledger, summary };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, dir, seal] = process.argv.slice(2);
  if (command === "freeze") console.log(freeze(dir, manifest()));
  else if (command === "run" || command === "report") {
    const { ledger, summary } = run(dir, seal, command === "run");
    if (command === "run" && !ledger.rows.some(r => ["unresolved", "unstarted"].includes(r.disposition)) && !existsSync(join(dir, "ledger.json"))) save(join(dir, "ledger.json"), ledger);
    console.log(JSON.stringify(summary, null, 2));
  } else throw new Error("Use freeze DIR, run DIR SEAL or report DIR SEAL");
}
