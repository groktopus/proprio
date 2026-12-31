import assert from "node:assert/strict";
import { test } from "node:test";

// Each trace has its own candidate. State changes precede reads at the same second.
// "hint" identifies a head, never the trusted conclusion.
// Expected projection reads and virtual detection delay for each trace.
const cases = [
  ["missing dispatch", [300], [0], [], [[300, "a", "owner", "investigate"]]],
  ["healthy", [20, 200, 300], [], [[20, { hint: "a" }], [200, { hint: "a" }]], []],
  ["old head", [10, 90, 300], [0], [
    [10, { head: "b", hint: "b" }], [20, { hint: "a" }],
    [90, { checks: ["fail"], hint: "b" }],
  ], [[90, "b", "owner", "repair"]]],
  ["overlap", [18, 19, 20, 300], [0], [
    [18, { checks: ["pass", "running"], hint: "a" }],
    [19, { checks: ["pass", "pass"], hint: "a" }], [20, { hint: "a" }],
  ], [[19, "a", "owner", "review"]]],
  ["lost hint", [300], [230], [[70, { checks: ["fail"] }]], [[70, "a", "owner", "repair"]]],
  ["revocation", [15, 25, 300], [0], [
    [15, { owner: null, checks: ["fail"], hint: "a" }],
    [25, { owner: "replacement", hint: "a" }],
  ], [[25, "a", "replacement", "repair"]]],
  ["restart", [12, 14, 17, 80, 99, 300], [2, 0, 0], [
    [12, { checks: ["fail"], hint: "a", crash: true }],
    [13, { hint: "a" }], [14, { restart: true }], [17, { hint: "a" }],
    [80, { checks: ["pass"], hint: "a" }],
    [99, { checks: ["fail"], hint: "a" }],
    [330, { hint: "a" }], [331, { restart: true }],
  ], [[12, "a", "owner", "repair"], [80, "a", "owner", "review"], [99, "a", "owner", "repair"]]],
];

// null means a transition missed by the polling baseline.
const polling = {
  "missing dispatch": [0],
  healthy: [],
  "old head": [30],
  overlap: [41],
  "lost hint": [50],
  revocation: [35],
  restart: [48, null, null],
};

function replay(name, events, mode) {
  const state = { head: "a", owner: "owner", checks: name === "missing dispatch" ? [] : ["running"] };
  const actions = [];
  const reads = [];
  let stored = "null";
  let worker = { last: null };
  for (let t = 1; t <= 360; t++) {
    const { hint, crash, restart, ...change } = events.find(([at]) => at === t)?.[1] ?? {};
    Object.assign(state, change);
    if (t >= 330) continue;
    if (restart && mode === "projection") worker = { last: JSON.parse(stored) };
    if (!worker) continue;
    const due = mode === "operator" ? t % 60 === 0 : restart || hint === state.head || t === 300;
    if (!due) continue;
    reads.push(t);
    let action;
    if (!state.checks.length) action = t === 300 ? "investigate" : null;
    else if (state.checks.includes("fail")) action = "repair";
    else if (state.checks.every(check => check === "pass")) action = "review";
    const key = action && state.owner ? [state.head, state.owner, action] : null;
    // Crash before projection. A restart reads the authoritative state again.
    if (mode === "projection" && crash) {
      worker = null;
      continue;
    }
    if (key && JSON.stringify(key) !== JSON.stringify(worker.last)) actions.push([t, ...key]);
    worker.last = key;
    stored = JSON.stringify(key);
  }
  return { actions, reads };
}

for (const [name, projectionReads, projectionDelays, events, expected] of cases) {
  test(name, () => {
    for (const mode of ["operator", "projection"]) {
      const { actions, reads } = replay(name, events, mode);
      const delays = mode === "operator" ? polling[name] : projectionDelays;
      assert.equal(delays.length, expected.length);
      const observed = expected.flatMap(([at, ...action], i) =>
        delays[i] === null ? [] : [[at + delays[i], ...action]]);
      assert.deepEqual(actions, observed);
      assert(reads.every(at => at < 330));
      if (mode === "operator") assert.deepEqual(reads, [60, 120, 180, 240, 300]);
      else assert.deepEqual(reads, projectionReads);
    }
  });
}

test("a hint after the only deadline cannot classify a missing dispatch", () => {
  const result = replay("late", [[310, { checks: [], hint: "a" }]], "projection");
  assert.deepEqual(result, { actions: [], reads: [300, 310] });
});

test("restart recovers the projected action and suppresses repeat delivery", () => {
  const result = replay("settled", [
    [10, { checks: ["fail"], hint: "a" }],
    [12, { hint: "a", crash: true }], [13, { hint: "a" }],
    [15, { restart: true }],
  ], "projection");
  assert.deepEqual(result, { actions: [[10, "a", "owner", "repair"]], reads: [10, 12, 15, 300] });
});
