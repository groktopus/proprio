import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../run-reliability.mjs", import.meta.url));
const good = { sequence: 1, visibleSuccess: true, effects: 1, artifactsIntact: true, elapsedMs: 100 };
const window = { reconciled: true, eligible: 1, deadlineMs: 100, targetBps: 9900, observations: [good] };

function evaluate(changes, expected) {
  const result = spawnSync(process.execPath, [script], {
    input: JSON.stringify({ scope: "cohort", accepted: window, interrupted: window, backlog: 0, ...changes }),
    encoding: "utf8",
  });
  assert.equal(result.status, expected, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /private-data/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.alert, expected !== 0);
  if (expected !== 2) assert.equal(report.scope, changes.scope ?? "cohort");
  return report;
}

test("deadline is inclusive and budget equality passes", () => {
  evaluate({ accepted: { ...window, eligible: 2, targetBps: 5000,
    observations: [good, { sequence: 2, visibleSuccess: false }] } }, 0);
});

test("late, duplicate, incomplete and failed journeys spend budget", () => {
  for (const change of [{ elapsedMs: 101 }, { effects: 2 }, { artifactsIntact: false }, { visibleSuccess: false }]) {
    const report = evaluate({ interrupted: { ...window, observations: [{ ...good, ...change }] } }, 1);
    assert.equal(report.interrupted.good, 0);
  }
});

test("missing samples and unresolved backlog prevent clearance", () => {
  evaluate({ backlog: 1 }, 1);
  evaluate({ interrupted: { ...window, reconciled: undefined, eligible: 0, observations: [] } }, 1);
  const report = evaluate({ accepted: { ...window, targetBps: 5000, eligible: 2 } }, 1);
  assert.equal(report.accepted.missing, 1);
  evaluate({}, 0);
});

test("invalid or duplicate evidence fails closed without echoing input", () => {
  evaluate({ accepted: { ...window, eligible: 2, observations: [good, good] } }, 2);
  evaluate({ backlog: "private-data" }, 2);
  evaluate({ interrupted: { ...window, deadlineMs: -1 } }, 2);
  evaluate({ accepted: { ...window, deadlineMs: 0 } }, 2);
});

test("compare exact basis points and isolate recovery probes", () => {
  const observations = Array.from({ length: 10000 }, (_, i) => ({
    ...good, sequence: i + 1, visibleSuccess: i < 9993,
  }));
  const accepted = { ...window, eligible: 10000, targetBps: 9993, observations };
  evaluate({ accepted }, 0);
  evaluate({ accepted: { ...accepted, targetBps: 9994 } }, 1);
  evaluate({ accepted: { ...window, targetBps: 9993.1 } }, 2);
  evaluate({ scope: "probe" }, 0);
  evaluate({ scope: "private-data" }, 2);
});

test("missing timing is bad evidence and malformed timing always invalidates input", () => {
  const accepted = (change) => ({ ...window, observations: [{ ...good, ...change }] });
  const report = evaluate({ accepted: accepted({ elapsedMs: undefined }) }, 1);
  assert.equal(report.accepted.good, 0);
  assert.equal(report.accepted.eligible, 1);
  for (const elapsedMs of [-1, null, "100", 0.5]) {
    evaluate({ accepted: accepted({ elapsedMs, visibleSuccess: false }) }, 2);
  }
});

test("invalid evidence cannot spend the remaining error budget", () => {
  for (const field of [{ effects: "1" }, { effects: -1 }, { visibleSuccess: "true" },
    { artifactsIntact: null }, { effect: 2 }]) {
    evaluate({ accepted: { ...window, eligible: 2, targetBps: 5000,
      observations: [good, { ...good, sequence: 2, ...field }] } }, 2);
  }
});

test("only a reconciled cohort can report no recovery demand", () => {
  const empty = { ...window, eligible: 0, observations: [], reconciled: true };
  const result = evaluate({ interrupted: empty }, 0);
  assert.equal(result.interrupted.status, "not_applicable");
  evaluate({ interrupted: empty, backlog: 1 }, 1);
  evaluate({ interrupted: empty, scope: "probe" }, 1);
  evaluate({ accepted: empty }, 1);
  evaluate({ interrupted: { ...window, reconciled: false } }, 1);
  evaluate({ interrupted: { ...empty, reconciled: "yes" } }, 2);
});

test("ambiguous raw input cannot clear an incident", () => {
  const raw = JSON.stringify({ scope: "cohort", accepted: window, interrupted: window, backlog: 0 });
  for (const input of [
    raw.replace('"backlog":0', '"backlog":1,"backlog":0'),
    raw.replace('"effects":1', '"effects":2,"effects":1'),
    raw.replace('"effects":1', '"effects":1.00000000000000001'),
  ]) {
    const result = spawnSync(process.execPath, [script], { input, encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.deepEqual(JSON.parse(result.stdout), { alert: true, invalidInput: true });
  }
});

test("accept a report at the byte limit and reject one additional byte", () => {
  const raw = JSON.stringify({ scope: "cohort", accepted: window, interrupted: window, backlog: 0 });
  const atLimit = raw.padEnd(4 * 1024 * 1024);
  for (const [input, status] of [[atLimit, 0], [atLimit + " ", 2]]) {
    const result = spawnSync(process.execPath, [script], { input, encoding: "utf8", timeout: 10000 });
    assert.equal(result.status, status);
    assert.equal(JSON.parse(result.stdout).alert, status !== 0);
  }
});

test("confirmed duplicate effects block clearance within the error budget", () => {
  const observations = Array.from({ length: 100 }, (_, i) => ({
    ...good, sequence: i + 1, effects: i === 0 ? 2 : 1,
  }));
  const result = evaluate({ accepted: { ...window, eligible: 100, observations } }, 1);
  assert.equal(result.accepted.status, "met");
  assert.equal(result.accepted.duplicateJourneys, 1);
});
