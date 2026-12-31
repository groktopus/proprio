import assert from "node:assert/strict";
import { test } from "node:test";

// Each trace has its own candidate. State changes precede reads at the same second.
// "hint" identifies a head, never the trusted conclusion.
// Expected projection reads and virtual detection delay for each trace.
const cases = [
  ["missing dispatch", 1, [0], [], [[300, "a", "owner", "investigate"]]],
  ["healthy", 3, [], [[20, { hint: "a" }], [200, { hint: "a" }]], []],
  ["old head", 3, [0], [
    [10, { head: "b", hint: "b" }], [20, { hint: "a" }],
    [90, { checks: ["fail"], hint: "b" }],
  ], [[90, "b", "owner", "repair"]]],
  ["overlap", 4, [0], [
    [18, { checks: ["pass", "running"], hint: "a" }],
    [19, { checks: ["pass", "pass"], hint: "a" }], [20, { hint: "a" }],
  ], [[19, "a", "owner", "review"]]],
  ["lost hint", 1, [230], [[70, { checks: ["fail"] }]], [[70, "a", "owner", "repair"]]],
  ["revocation", 3, [0], [
    [15, { owner: null, checks: ["fail"], hint: "a" }],
    [25, { owner: "replacement", hint: "a" }],
  ], [[25, "a", "replacement", "repair"]]],
  ["restart", 6, [2, 0, 0], [
    [12, { checks: ["fail"], hint: "a", crash: true }],
    [14, { restart: true }], [17, { hint: "a" }],
    [80, { checks: ["pass"], hint: "a" }],
    [99, { checks: ["fail"], hint: "a" }],
  ], [[12, "a", "owner", "repair"], [80, "a", "owner", "review"], [99, "a", "owner", "repair"]]],
];

function replay(name, events, mode) {
  const state = { head: "a", owner: "owner", checks: name === "missing dispatch" ? [] : ["running"] };
  const actions = [];
  let reads = 0;
  let last = null;
  for (let t = 1; t <= 360; t++) {
    const { hint, crash, restart, ...change } = events.find(([at]) => at === t)?.[1] ?? {};
    Object.assign(state, change);
    if (t >= 330) continue;
    const due = mode === "operator" ? t % 60 === 0 : restart || hint === state.head || t === 300;
    if (!due) continue;
    reads++;
    let action;
    if (!state.checks.length) action = t >= 300 ? "investigate" : null;
    else if (state.checks.includes("fail")) action = "repair";
    else if (state.checks.every(check => check === "pass")) action = "review";
    const key = action && state.owner ? [state.head, state.owner, action] : null;
    // Crash before projection. A restart reads the authoritative state again.
    if (mode === "projection" && crash) continue;
    if (key && JSON.stringify(key) !== JSON.stringify(last)) actions.push([t, ...key]);
    last = key;
  }
  return { actions, reads };
}

for (const [name, projectionReads, projectionDelays, events, expected] of cases) {
  test(name, () => {
    for (const mode of ["operator", "projection"]) {
      const { actions, reads } = replay(name, events, mode);
      const observed = mode === "operator" && name === "restart" ? expected.slice(0, 1) : expected;
      assert.deepEqual(actions.map(row => row.slice(1)), observed.map(row => row.slice(1)));
      const delays = actions.map(([at], i) => at - observed[i][0]);
      assert(delays.every(delay => delay >= 0));
      assert.equal(reads, mode === "projection" ? projectionReads : 5);
      if (mode === "projection") assert.deepEqual(delays, projectionDelays);
    }
  });
}
