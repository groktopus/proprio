import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { digest, freeze, plan, read, replay, publishLedger } from "./study.mjs";
import { summarize } from "./report.mjs";
import { manifest, run, grade } from "./delegation.mjs";
import { comparisonSchedule } from "../release-readiness/comparison.mjs";
import { frozenCapture } from "../release-readiness/fixtures.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "paired-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "study");
  const spec = manifest();
  return { dir, spec, seal: freeze(dir, spec) };
}
const receipt = (outcome, cents = 1) => ({ outcome, elapsedMs: 40, turns: [{ actor: "script", purpose: "production", cents }] });

test("retains the historical readiness pilot order", () => {
  const { cases, seed } = frozenCapture("release-readiness-review");
  assert.equal(digest(comparisonSchedule(cases, seed)), "1fe77e405f2ae48aeb2497fc8a8a892c2f38355527e59c89ab0ee24f42b51a98");
});

test("blocks and pairs are stable but the order responds to seed", () => {
  const spec = manifest();
  const rows = plan(spec);
  const shuffled = plan({ ...spec, seed: "other" });
  assert.notDeepEqual(rows, shuffled);
  assert.deepEqual(rows.map(r => r.trialId).sort(), shuffled.map(r => r.trialId).sort());
  assert.deepEqual(plan({ ...spec, cases: spec.cases.reverse() }), rows);
  for (let i = 0; i < rows.length; i += 2) {
    assert.equal(rows[i].inputHash, rows[i + 1].inputHash);
    assert.notEqual(rows[i].arm, rows[i + 1].arm);
  }
  for (const patch of [{ repeats: 0 }, { mode: "paid" }, { cases: [spec.cases[0], spec.cases[0]] },
    { cases: [{ ...spec.cases[0], expected: {} }] }]) {
    assert.throws(() => plan({ ...spec, ...patch }), /manifest/);
  }
});

test("rejects stale seal and a missing scheduled row before launch or reporting", t => {
  const { dir, spec, seal } = fixture(t);
  assert.throws(() => replay(dir, "wrong", assert.fail), /seal/);
  const ledger = replay(dir, seal);
  assert.ok(ledger.rows.every(r => r.disposition === "unstarted"));
  ledger.rows.pop();
  assert.throws(() => summarize(spec, ledger), /scheduled/);
  const file = join(dir, "schedule.json");
  writeFileSync(file, JSON.stringify(read(file).slice(1)));
  assert.throws(() => replay(dir, seal, assert.fail), /seal/);
});

test("an interrupted dispatch stops the study and never launches a second time", t => {
  const { dir, seal } = fixture(t);
  let calls = 0;
  const crash = cell => {
    calls++;
    assert.equal(read(join(cell.workspace, "intent.json")).attemptId, cell.attemptId);
    throw new Error("private details");
  };
  const first = replay(dir, seal, crash);
  assert.equal(first.rows[0].disposition, "unresolved");
  assert.ok(first.rows.slice(1).every(r => r.disposition === "unstarted"));
  assert.deepEqual(replay(dir, seal, crash), first);
  assert.equal(calls, 1);
  const failure = read(join(dir, first.rows[0].attempts[0].attemptId, "failure.json"));
  assert.equal(failure.observed, null);
  assert.ok(!JSON.stringify(failure).includes("private"));
});

test("retains cancellations, missing grades, late replies, zero price and unavailable usage", t => {
  const { dir, spec, seal } = fixture(t);
  const sessions = new Set();
  const workspaces = new Set();
  const ledger = replay(dir, seal, cell => {
    assert.ok(!sessions.has(cell.session) && !workspaces.has(cell.workspace));
    sessions.add(cell.session);
    workspaces.add(cell.workspace);
    if (cell.arm === "candidate") return { ...receipt("timed-out", null), elapsedMs: 1001 };
    return receipt(cell.repeat === 1 ? "cancelled" : "ungraded", 0);
  });
  const report = summarize(spec, ledger);
  assert.equal(report.incomplete, 16);
  assert.equal(report.candidate.accountedCents, null);
  assert.equal(report.baseline.accountedCents, 0);
  assert.equal(report.baseline.dispositions.cancelled, 8);
  assert.equal(report.baseline.dispositions.ungraded, 8);
  assert.equal(report.candidate.missedDeliveries, 16);
});

test("retry needs affirmative non-delivery and keeps the original attempt charges", t => {
  const { dir, spec, seal } = fixture(t);
  const ledger = replay(dir, seal, cell => cell.ordinal === 1
    ? { ...receipt("no-effect", 2), confirmedNoEffect: true } : { ...receipt("accepted", 3), artifact: "done", evidenceKey: digest("done") });
  const { baseline } = summarize(spec, ledger);
  assert.equal(baseline.accountedCents, 80);
  assert.equal(baseline.accepted, 16);
  assert.deepEqual(replay(dir, seal, assert.fail), ledger);
  const bad = fixture(t);
  assert.throws(() => replay(bad.dir, bad.seal, () => receipt("no-effect")), /receipt/);
});

test("reproduces the report from receipts and groups repeats by case", t => {
  const { dir, seal, spec } = fixture(t);
  const result = run(dir, seal, true);
  assert.deepEqual(run(dir, seal, false), result);
  assert.deepEqual(result.summary, read(new URL("./report.json", import.meta.url)));
  assert.equal(result.summary.pairs, 16);
  assert.equal(result.summary.cases, 8);
  for (const c of spec.cases) assert.equal(grade(c.expected, c.expected).outcome, "accepted");
  const id = result.ledger.rows[0].attempts[0].attemptId;
  const file = join(dir, id, "receipt.json");
  const data = read(file);
  data.result.outcome = "cancelled";
  writeFileSync(file, JSON.stringify(data));
  assert.throws(() => run(dir, seal, false), /checksum/);
});

test("refuses launch after manifest drift during a study", t => {
  const { dir, seal } = fixture(t);
  let calls = 0;
  assert.throws(() => replay(dir, seal, () => {
    calls++;
    writeFileSync(join(dir, "manifest.json"), "{}");
    return receipt("accepted");
  }), /seal/);
  assert.equal(calls, 1);
});

test("a modified disposition cannot promote an unstarted assignment", t => {
  const { dir, seal, spec } = fixture(t);
  const ledger = replay(dir, seal);
  ledger.rows[0].disposition = "accepted";
  assert.throws(() => summarize(spec, ledger), /disposition/);
});

test("restart refuses a hole before any new work starts", t => {
  const { dir, seal } = fixture(t);
  const ledger = replay(dir, seal, () => receipt("accepted"));
  rmSync(join(dir, ledger.rows[0].attempts[0].attemptId), { recursive: true });
  let calls = 0;
  assert.throws(() => replay(dir, seal, () => { calls++; }), /after stop/);
  assert.equal(calls, 0);
});

test("a published ledger must match the receipts", t => {
  const { dir, seal } = fixture(t);
  const ledger = replay(dir, seal, () => receipt("cancelled"));
  const path = join(dir, "ledger.json");
  writeFileSync(path, JSON.stringify(ledger));
  assert.deepEqual(replay(dir, seal, assert.fail), ledger);
  ledger.rows.pop();
  writeFileSync(path, JSON.stringify(ledger));
  assert.throws(() => replay(dir, seal, assert.fail), /snapshot/);
});

test("unsubstantiated success is ungraded and a null file is invalid", t => {
  const { dir, seal } = fixture(t);
  const ledger = replay(dir, seal, () => receipt("accepted"));
  assert.ok(ledger.rows.every(r => r.disposition === "ungraded"));
  writeFileSync(join(dir, ledger.rows[0].attempts[0].attemptId, "receipt.json"), "null");
  assert.throws(() => replay(dir, seal), /Invalid attempt receipt/);
});

test("unpublished staging cannot claim a launched attempt", t => {
  const { dir, seal } = fixture(t);
  writeFileSync(join(dir, "..", ".paired-intent-interrupted"), "partial");
  const result = replay(dir, seal, () => receipt("cancelled"));
  assert.ok(result.rows.every(r => r.disposition === "cancelled"));
});

test("verifies the seal after the last adapter returns", t => {
  const { dir, seal, spec } = fixture(t);
  let remaining = plan(spec).length;
  assert.throws(() => replay(dir, seal, () => {
    if (!--remaining) writeFileSync(join(dir, "schedule.json"), "[]");
    return receipt("cancelled");
  }), /seal/);
  assert.equal(remaining, 0);
});

test("known cancellation with unavailable usage differs from measured zero", t => {
  const { dir, seal, spec } = fixture(t);
  const ledger = replay(dir, seal, ({ arm }) => ({
    outcome: "cancelled", elapsedMs: 10, turns: [], usage: arm === "baseline" ? "zero" : "missing",
  }));
  const { baseline, candidate } = summarize(spec, ledger);
  assert.equal(baseline.accountedCents, 0);
  assert.equal(baseline.missingUsageAttempts, 0);
  assert.equal(candidate.accountedCents, null);
  assert.equal(candidate.missingUsageAttempts, 16);
  assert.equal(candidate.dispositions.cancelled, 16);
});

test("an empty submitted artifact can carry a real rejection", t => {
  const { dir, seal } = fixture(t);
  const ledger = replay(dir, seal, () => ({ ...receipt("rejected"), artifact: "", evidenceKey: digest("") }));
  assert.ok(ledger.rows.every(r => r.disposition === "rejected"));
});

test("an interrupted staged ledger leaves the receipts readable", t => {
  const { dir, seal } = fixture(t);
  const result = run(dir, seal, true);
  writeFileSync(join(dir, "..", ".paired-ledger-interrupted"), "{");
  assert.deepEqual(run(dir, seal, false), result);
});

test("delivery evidence prevents retry even with a no-effect flag", t => {
  const { dir, seal } = fixture(t);
  let calls = 0;
  assert.throws(() => replay(dir, seal, () => {
    calls++;
    return { ...receipt("no-effect"), confirmedNoEffect: true, artifact: "sent" };
  }), /receipt/);
  assert.equal(calls, 1);
});

test("interruption before retry keeps spend, excludes partial latency and resumes once", t => {
  const { dir, seal, spec } = fixture(t);
  let executions = 0;
  const result = replay(dir, seal, () => {
    if (++executions === 1) return { ...receipt("no-effect", 4), confirmedNoEffect: true };
    throw new Error("interrupted");
  });
  // Reconstruct the directory as it was just before the second intent.
  rmSync(join(dir, result.rows[0].attempts[1].attemptId), { recursive: true });
  const ledger = replay(dir, seal);
  assert.equal(ledger.rows[0].disposition, "awaiting-retry");
  const arm = summarize(spec, ledger)[ledger.rows[0].arm];
  assert.equal(arm.accountedCents, 4);
  assert.equal(arm.elapsedN, 0);
  assert.equal(arm.missedDeliveries, arm.assigned - 1);
  assert.throws(() => publishLedger(dir, seal), /incomplete/);
  const resumed = replay(dir, seal, () => receipt("cancelled"));
  assert.equal(resumed.rows[0].attempts.length, 2);
  assert.equal(resumed.rows[0].disposition, "cancelled");
});

test("publication derives only from verified receipts", t => {
  const { dir, seal } = fixture(t);
  assert.throws(() => publishLedger(dir, { rows: [] }), /seal/);
  const result = run(dir, seal, true);
  publishLedger(dir, seal);
  publishLedger(dir, seal);
  assert.deepEqual(read(join(dir, "ledger.json")), result.ledger);
});

test("summaries reject invented usage or a later attempt after loss of supervision", t => {
  const { dir, seal, spec } = fixture(t);
  const ledger = replay(dir, seal, () => { throw new Error("stop"); });
  ledger.rows[0].attempts[0].humanMs = 1;
  assert.throws(() => summarize(spec, ledger), /unresolved/);
  delete ledger.rows[0].attempts[0].humanMs;
  ledger.rows[1].attempts.push(receipt("cancelled"));
  assert.throws(() => summarize(spec, ledger), /after stop/);
});

test("serialized receipt metadata round trips and late delivery cannot be accepted", t => {
  const { dir, seal } = fixture(t);
  const rows = replay(dir, seal, () => ({ ...receipt("cancelled"), at: new Date(0) }));
  assert.deepEqual(replay(dir, seal), rows);
  const bad = fixture(t);
  assert.throws(() => replay(bad.dir, bad.seal, () => ({
    ...receipt("accepted"), artifact: "ok", evidenceKey: digest("ok"), lateArtifactHash: digest("ok"),
  })), /receipt/);
});
