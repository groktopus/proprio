import { createHash, randomUUID } from "node:crypto";
import { linkSync, unlinkSync, mkdtempSync, renameSync, readdirSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ordered } from "./order.mjs";

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  }
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Invalid number");
  return value;
}
export const digest = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
export const read = file => JSON.parse(readFileSync(file, "utf8"));
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
export function terminal(row) {
  return !["unstarted", "unresolved", "awaiting-retry"].includes(row.disposition);
}

export function publishLedger(dir, seal) {
  const ledger = replay(dir, seal);
  if (!ledger.rows.every(terminal)) throw new Error("Cannot publish incomplete study");
  if (optional(join(dir, "ledger.json")) === undefined) publish(dir, join(dir, "ledger.json"), ledger);
}

function publish(dir, destination, value) {
  const temporary = join(dir, "..", ".paired-ledger-" + randomUUID());
  save(temporary, value);
  try {
    linkSync(temporary, destination);
  } finally {
    unlinkSync(temporary);
  }
}

function hasEvidence(result) {
  const value = result.artifact;
  return (typeof value === "string" || (value !== null && typeof value === "object")) &&
    result.evidenceKey === digest(value);
}

function fingerprint(dir) {
  return ["manifest.json", "schedule.json"].map(file => {
    const s = lstatSync(join(dir, file), { bigint: true });
    if (!s.isFile()) throw new Error("Invalid sealed file");
    return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(":");
  }).join("/");
}

const validId = id => typeof id === "string" && /^[a-z0-9][a-z0-9._-]{0,99}$/i.test(id);
const positive = n => Number.isSafeInteger(n) && n > 0;
const arms = ["baseline", "candidate"];

export function plan(spec) {
  const { version, seed, cases, repeats, limits, variants, grader } = spec;
  if (![version, seed, grader, spec.environment].every(validId) || spec.mode !== "synthetic" ||
      !positive(repeats) || repeats > 100 || !positive(limits?.deadlineMs) ||
      !positive(limits?.turns) || !positive(limits?.attempts) || limits.attempts > 10 ||
      limits.liveBudgetCents !== 0 || spec.retry !== "confirmed-no-effect" ||
      spec.primary !== "accepted-per-assigned" || spec.interval !== "paired-hoeffding-95" ||
      spec.stop !== "first-unresolved" || !Array.isArray(cases) || !cases.length || cases.length * repeats * 2 > 1000 ||
      new Set(cases.map(c => c.id)).size !== cases.length ||
      cases.some(c => !validId(c.id) || !validId(c.block) || !c.input || !c.expected ||
        digest(c.input) !== c.inputHash || digest(c.expected) !== c.evidenceHash) ||
      arms.some(key => !["prompt", "tools", "model", "topology"].every(field => validId(variants?.[key]?.[field])))) {
    throw new Error("Invalid synthetic study manifest");
  }
  return [...new Set(cases.map(c => c.block))].sort().flatMap(block => {
    const pairs = cases.filter(c => c.block === block).flatMap(c =>
      Array.from({ length: repeats }, (_, i) => ({ caseId: c.id, repeat: i + 1, inputHash: c.inputHash })));
    return ordered(pairs, seed, p => [p.caseId, p.repeat]).flatMap(p =>
      ordered(arms, seed, arm => [p.caseId, p.repeat, arm]).map(arm => ({
        ...p, block, arm, trialId: digest([version, p.caseId, p.repeat, arm]),
      })));
  });
}

export function freeze(dir, spec) {
  const schedule = plan(spec);
  mkdirSync(dir, { mode: 0o700 });
  save(join(dir, "manifest.json"), spec);
  save(join(dir, "schedule.json"), schedule);
  return digest({ spec, schedule });
}

function verified(dir, seal) {
  const spec = read(join(dir, "manifest.json"));
  const schedule = read(join(dir, "schedule.json"));
  if (digest({ spec, schedule }) !== seal || digest(schedule) !== digest(plan(spec))) {
    throw new Error("Study seal or schedule mismatch");
  }
  return { spec, schedule };
}

// A single offline writer publishes the intent before invoking the fixture.
// Exclusive creation also fences concurrent replays. A torn file fails closed.
export function replay(dir, seal, simulate) {
  const stamp = fingerprint(dir);
  const { spec, schedule } = verified(dir, seal);
  // Validate the complete history before deciding which work can start.
  const history = inspect(dir, seal, spec, schedule);
  const snapshot = optional(join(dir, "ledger.json"));
  if (snapshot !== undefined && (!history.rows.every(terminal) || digest(snapshot) !== digest(history))) throw new Error("Ledger snapshot mismatch");
  if (!simulate || snapshot || history.rows.some(row => row.disposition === "unresolved")) return history;
  const ledger = inspect(dir, seal, spec, schedule, simulate, stamp);
  verified(dir, seal);
  return ledger;
}

function inspect(dir, seal, spec, schedule, simulate, stamp) {
  const pending = new Set(readdirSync(dir).filter(name => !["manifest.json", "schedule.json", "ledger.json"].includes(name)));
  const rows = [];
  let stopped = false;
  for (const cell of schedule) {
    const fixture = spec.cases.find(c => c.id === cell.caseId);
    const attempts = [];
    const row = { ...cell, attempts, disposition: "unstarted" };
    rows.push(row);
    for (let i = 1; i <= spec.limits.attempts; i++) {
      const attemptId = digest([seal, cell.trialId, i]);
      const workspace = join(dir, attemptId);
      const intentFile = join(workspace, "intent.json");
      const resultFile = join(workspace, "receipt.json");
      const intent = { attemptId, trialId: cell.trialId, ordinal: i, session: attemptId, seal };
      const directory = optionalDirectory(workspace);
      const existing = optional(intentFile);
      if (directory && !existing) throw new Error("Unowned workspace or missing intent");
      if (!directory) {
        if (stopped || !simulate) {
          stopped = true;
          if (i > 1) row.disposition = "awaiting-retry";
          break;
        }
        if (fingerprint(dir) !== stamp) throw new Error("Study seal changed during dispatch");
        // A process exit before rename leaves only an unpublished sibling.
        const staged = mkdtempSync(join(dir, "..", ".paired-intent-"));
        save(join(staged, "intent.json"), intent);
        renameSync(staged, workspace);
        try {
          const response = simulate(structuredClone({
            ...cell, attemptId, ordinal: i, workspace, session: attemptId,
            input: fixture.input, config: spec.variants[cell.arm], limits: spec.limits,
          }));
          // Validate and hash the same JSON representation that replay will read.
          const result = JSON.parse(JSON.stringify(response));
          if (["accepted", "rejected"].includes(result?.outcome) &&
              !hasEvidence(result)) {
            result.outcome = "ungraded";
          }
          publish(dir, resultFile, { attemptId, result, checksum: digest([attemptId, result]) });
        } catch {
          save(join(workspace, "failure.json"), { attemptId, owner: "harness",
            expected: fixture.evidenceHash, observed: null, divergence: "missing-receipt" });
        }
      } else if (!pending.delete(attemptId) || stopped || digest(existing) !== digest(intent)) {
        throw new Error("Dispatch after stop or invalid intent");
      }
      const receipt = optional(resultFile);
      if (receipt === undefined) {
        row.disposition = "unresolved";
        attempts.push({ attemptId, outcome: "unresolved", turns: [], elapsedMs: null });
        stopped = true;
        break;
      }
      if (!receipt || typeof receipt !== "object") throw new Error("Invalid attempt receipt");
      const r = receipt.result;
      if (receipt.attemptId !== attemptId || receipt.checksum !== digest([attemptId, r])) {
        throw new Error("Invalid receipt identity or checksum");
      }
      validateReceipt(r, spec.limits);
      attempts.push({ attemptId, ...r });
      row.disposition = r.outcome;
      if (r.outcome !== "no-effect") break;
    }
  }
  if (pending.size) throw new Error("Unexpected or orphaned attempt directory");
  return { seal, rows };
}

function optional(file) {
  try { return read(file); } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

function optionalDirectory(path) {
  try {
    if (!lstatSync(path).isDirectory()) throw new Error("Invalid workspace");
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export function validateReceipt(r, limits) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (!r || !["accepted", "rejected", "ungraded", "cancelled", "timed-out", "no-effect"].includes(r.outcome) ||
      !count(r.elapsedMs) || !Array.isArray(r.turns) || r.turns.length > limits.turns ||
      (!r.turns.length && !["missing", "zero"].includes(r.usage)) ||
      (r.turns.length && r.usage !== undefined) ||
      r.turns.some(t => !validId(t.actor) || !["production", "coordination", "verification", "rework", "unknown"].includes(t.purpose) ||
        !(t.cents === null || count(t.cents))) || (r.elapsedMs > limits.deadlineMs && r.outcome !== "timed-out") ||
      ("lateArtifactHash" in r && r.outcome !== "timed-out") ||
      (r.outcome === "no-effect" && (r.confirmedNoEffect !== true ||
        ["artifact", "evidenceKey", "lateArtifactHash", "claimedReady"].some(k => k in r))) ||
      ["queueMs", "reviewWaitMs", "humanMs", "rescue", "requiredDecisions"].some(k => k in r && !count(r[k])) ||
      (["accepted", "rejected"].includes(r.outcome) && !hasEvidence(r)) ||
      ("attemptId" in r)) throw new Error("Invalid attempt receipt");
}
