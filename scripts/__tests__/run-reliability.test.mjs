import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../run-reliability.mjs", import.meta.url));
const good = { sequence: 1, visibleSuccess: true, effects: 1, artifactsIntact: true, elapsedMs: 100 };
const window = { eligible: 1, deadlineMs: 100, targetPercent: 99, observations: [good] };

function evaluate(changes, expected) {
  const result = spawnSync(process.execPath, [script], {
    input: JSON.stringify({ accepted: window, interrupted: window, backlog: 0, ...changes }),
    encoding: "utf8",
  });
  assert.equal(result.status, expected, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /private-data/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.alert, expected !== 0);
  return report;
}

test("deadline is inclusive and budget equality passes", () => {
  evaluate({ accepted: { ...window, eligible: 2, targetPercent: 50,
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
  evaluate({ interrupted: { ...window, eligible: 0, observations: [] } }, 1);
  const report = evaluate({ accepted: { ...window, targetPercent: 50, eligible: 2 } }, 1);
  assert.equal(report.accepted.missing, 1);
  evaluate({}, 0);
});

test("invalid or duplicate evidence fails closed without echoing input", () => {
  evaluate({ accepted: { ...window, eligible: 2, observations: [good, good] } }, 2);
  evaluate({ backlog: "private-data" }, 2);
  evaluate({ interrupted: { ...window, deadlineMs: -1 } }, 2);
});
