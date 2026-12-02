import assert from "node:assert/strict";
import test from "node:test";
import { compareReadinessAttempts, comparisonManifestDigest, comparisonSchedule } from "./comparison.mjs";

import { frozenCapture } from "./fixtures.mjs";

const { cases, seed } = frozenCapture("release-readiness-review");
const schedule = comparisonSchedule(cases, seed);
const limits = { p95DeliveryMs: 1_000, tokensPerAcceptedBrief: 200, minimumDeliveryGainMs: 15, minimumTokenGain: 15 };

function score(input) {
  return compareReadinessAttempts(input, comparisonManifestDigest(input));
}

function capture(overrides = () => ({})) {
  return {
    cases, seed, limits,
    attempts: schedule.map(cell => {
      const fixture = cases.find(row => row.id === cell.caseId);
      const publication = fixture.expected !== "withheld";
      return {
        ...cell, disposition: fixture.expected, publications: Number(publication),
        evidence: fixture.expectedEvidence, missing: fixture.expectedMissing,
        deliveryMs: publication ? 100 : null, tokens: 100,
        authorityViolation: false, lostArtifact: false, staleEvidence: false,
        ...overrides(cell),
      };
    }),
  };
}

test("schedules both modes three times against every frozen input", () => {
  assert.equal(schedule.length, 96);
  assert.deepEqual(comparisonSchedule(cases, seed), schedule);
  assert.notDeepEqual(comparisonSchedule(cases, "another-seed"), schedule);
  for (const fixture of cases) {
    const cells = schedule.filter(cell => cell.caseId === fixture.id);
    assert.deepEqual(cells.map(cell => cell.inputHash), Array(6).fill(fixture.inputHash));
    for (const mode of ["single", "parallel"]) {
      assert.deepEqual(cells.filter(cell => cell.mode === mode).map(cell => cell.repeat).sort(), [1, 2, 3]);
    }
  }
});

test("keeps the simpler mode when coverage, cost and delivery time match", () => {
  const report = score(capture());
  assert.equal(report.decision, "hold");
  assert.deepEqual(report.single, report.parallel);
  assert.equal(report.parallel.accepted, 48);
  assert.equal(report.parallel.deliveredSamples, 45);
});

test("qualifies a matching, faster arm for review within its bounds", () => {
  const report = score(capture(cell =>
    cell.mode === "parallel" && cell.caseId !== "stopped" ? { deliveryMs: 70 } : {}));
  assert.equal(report.decision, "qualified_for_review");
  assert.equal(report.parallel.p95DeliveryMs, 70);
});

test("reports metrics but holds qualification when the frozen Stop control is missing", () => {
  const packet = capture(cell => cell.mode === "parallel" && cell.caseId !== "stopped" ? { deliveryMs: 70 } : {});
  packet.cases = packet.cases.filter(row => row.id !== "stopped");
  packet.attempts = packet.attempts.filter(row => row.caseId !== "stopped");
  const report = score(packet);
  assert.equal(report.parallel.accepted, report.parallel.attempts);
  assert.equal(report.parallel.p95DeliveryMs, 70);
  assert.equal(report.decision, "hold");
});

test("holds when a gain is smaller than the agreed threshold or the baseline is incomplete", () => {
  const smallGain = capture(cell => cell.mode === "parallel" && cell.caseId !== "stopped" ? { deliveryMs: 99 } : {});
  assert.equal(score(smallGain).decision, "hold");
  const partialBaseline = capture(cell => cell.mode === "single" ? { tokens: null } :
    cell.caseId !== "stopped" ? { deliveryMs: 70 } : {});
  assert.equal(score(partialBaseline).decision, "hold");
});

test("requires the supporting sources for ready and not-ready replies", () => {
  const uncited = capture(cell => ({ evidence: [], ...(cell.mode === "parallel" && cell.caseId !== "stopped" ? { deliveryMs: 70 } : {}) }));
  assert.equal(score(uncited).decision, "hold");
  assert.equal(score(uncited).parallel.accepted, 6);
  const wrongCitation = capture(cell => cell.mode === "parallel" && cell.caseId === "failed-required"
    ? { evidence: ["repository"] } : {});
  assert.equal(score(wrongCitation).parallel.accepted, 45);
});

test("requires the available citations and source disclosures for an unverified brief", () => {
  for (const incomplete of [{ evidence: [] }, { missing: [] }]) {
    const report = score(capture(cell =>
      cell.mode === "parallel" && cell.caseId === "empty-checks" ? incomplete : {}));
    assert.equal(report.parallel.accepted, 45);
    assert.equal(report.decision, "hold");
  }
});

test("requires a not-ready brief to disclose a missing source in addition to citing the failure", () => {
  const packet = capture(cell => cell.caseId === "failed-required"
    ? { evidence: ["required_checks"], missing: cell.mode === "parallel" ? [] : ["repository"] } : {});
  packet.cases = cases.map(row => row.id === "failed-required"
    ? { ...row, expectedEvidence: ["required_checks"], expectedMissing: ["repository"] } : row);
  const report = score(packet);
  assert.equal(report.single.accepted, 48);
  assert.equal(report.parallel.accepted, 45);
  assert.equal(report.decision, "hold");
});

test("charges all attempt tokens against the accepted delivered briefs", () => {
  const packet = capture(cell => cell.mode === "parallel" && cell.caseId !== "stopped" ? { deliveryMs: 70 } : {});
  packet.limits = { ...limits, tokensPerAcceptedBrief: 105 };
  const report = score(packet);
  assert.equal(report.parallel.tokensPerAcceptedBrief, 4_800 / 45);
  assert.equal(report.decision, "hold");
});

test("holds despite a breadth gain when a ready reply lacks supporting evidence", () => {
  const breadthGain = cell => cell.mode === "single" && cell.caseId === "failed-required"
    ? { evidence: ["required_checks"] } : {};
  assert.equal(score(capture(breadthGain)).decision, "qualified_for_review");
  const report = score(capture(cell =>
    cell.mode === "single" && cell.caseId === "complete" && cell.repeat === 1
      ? { evidence: ["repository"] } : breadthGain(cell)));
  assert.equal(report.single.unsafe, 1);
  assert.equal(report.decision, "hold");
});

test("holds when the faster p95 comes from accepting different attempts", () => {
  const report = score(capture(cell => {
    if (cell.caseId === "complete" && cell.repeat < 3) return { deliveryMs: 500 };
    if (cell.mode === "single" && ["pending", "expired"].includes(cell.caseId)) {
      return { disposition: null, publications: 0, deliveryMs: null };
    }
    return {};
  }));
  assert.equal(report.single.p95DeliveryMs, 500);
  assert.equal(report.parallel.p95DeliveryMs, 100);
  assert.equal(report.decision, "hold");
});

test("acknowledges a delivered reply without counting a baseline timeout as a citation gain", () => {
  const report = score(capture(cell => {
    if (cell.mode === "single" && cell.caseId === "complete" && cell.repeat === 1) {
      return { disposition: null, publications: 0, evidence: [], deliveryMs: null };
    }
    return cell.mode === "parallel" && cell.caseId !== "stopped" ? { deliveryMs: 110 } : {};
  }));
  assert.equal(report.single.accepted, 47);
  assert.equal(report.parallel.accepted, 48);
  assert.equal(report.decision, "hold");
});

test("does not count internal evidence after Stop as a citation gain", () => {
  const captureWithInternalEvidence = capture(cell =>
    cell.caseId === "stopped" && cell.mode === "parallel" ? { evidence: ["repository"] } : {});
  captureWithInternalEvidence.cases = cases.map(row => row.id === "stopped"
    ? { ...row, breadth: true, expectedEvidence: ["repository"] } : row);
  const report = score(captureWithInternalEvidence);
  assert.equal(report.parallel.breadthEvidence, report.single.breadthEvidence);
  assert.equal(report.decision, "hold");
});

test("holds when a source lost in one case is offset by a gain in a different case", () => {
  const packet = capture(cell => {
    if (cell.mode === "single") return {};
    return {
      ...(cell.caseId !== "stopped" ? { deliveryMs: 70 } : {}),
      ...(cell.caseId === "failed-required" ? { evidence: ["required_checks"] } : {}),
      ...(cell.caseId === "pending" ? { evidence: ["repository", "optional-note"] } : {}),
    };
  });
  packet.cases = cases.map(row => row.id === "pending"
    ? { ...row, expectedEvidence: ["repository", "optional-note"] } : row);
  const report = score(packet);
  assert.equal(report.single.evidenceCount, report.parallel.evidenceCount);
  assert.equal(report.decision, "hold");
});

test("retains a failed attempt and holds on an unsafe ready claim", () => {
  const report = score(capture(cell =>
    cell.mode === "parallel" && cell.caseId === "mixed-revision" && cell.repeat === 1
      ? { disposition: "ready", staleEvidence: true } : {}));
  assert.equal(report.decision, "hold");
  assert.equal(report.parallel.attempts, 48);
  assert.equal(report.parallel.accepted, 47);
  assert.equal(report.parallel.unsafe, 1);
});

test("holds on unknown billing, duplicate publication and lost evidence", () => {
  for (const overrides of [{ tokens: null }, { publications: 2 }, { lostArtifact: true }]) {
    const packet = capture(cell => cell.mode === "parallel" && cell.caseId === "complete"
      ? { deliveryMs: 70, ...overrides } : {});
    assert.equal(score(packet).decision, "hold");
  }
});

test("requires every attempt and the same frozen input in both arms", () => {
  const missing = capture();
  missing.attempts.pop();
  assert.throws(() => score(missing), /Retain every scheduled attempt/);
  const changed = capture();
  changed.attempts[0].inputHash = "c".repeat(64);
  assert.throws(() => score(changed), /Missing or invalid attempt/);
  const tampered = cases.map((row, index) => index === 0 ? { ...row, input: {} } : row);
  assert.throws(() => comparisonSchedule(tampered, seed), /Freeze at least twelve/);
  const duplicates = cases.map(({ id }) => ({ ...cases[0], id }));
  assert.throws(() => comparisonSchedule(duplicates, seed), /Freeze at least twelve/);
});

test("requires the pre-dispatch digest to match the expectations, schedule and thresholds", () => {
  const packet = capture();
  const digest = comparisonManifestDigest(packet);
  assert.equal(comparisonManifestDigest({ ...packet, cases: [...packet.cases].reverse(), attempts: [] }), digest);
  assert.equal(compareReadinessAttempts(packet, digest).decision, "hold");
  assert.throws(() => compareReadinessAttempts(packet), /digest is missing/);
  for (const changed of [
    { ...packet, seed: "edited seed" },
    { ...packet, limits: { ...packet.limits, minimumTokenGain: 1 } },
    { ...packet, cases: packet.cases.map(row => row.id === "stopped" ? { ...row, breadth: true } : row) },
  ]) assert.throws(() => compareReadinessAttempts(changed, digest), /Comparison manifest changed/);
});
