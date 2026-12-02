import assert from "node:assert/strict";
import test from "node:test";
import { evaluateReleaseReadiness } from "./evidence.mjs";

import { candidate, required, completed, repo, checks, fixtures } from "./fixtures.mjs";

for (const { label, input, expected } of fixtures) {
  test(label, () => {
    assert.equal(evaluateReleaseReadiness(input).disposition, expected);
  });
}

test("reports the check identity when evidence is missing or failed", () => {
  const other = { name: "durable work", appId: 19 };
  const input = { candidate, repositoryEvidence: repo, checkEvidence: {
    ...checks, requiredChecks: [required, other],
    checkRuns: [{ ...completed, conclusion: "failure" }],
  } };
  assert.deepEqual(evaluateReleaseReadiness(input), {
    disposition: "not_ready", missing: ['["durable work",19]'], failed: ['["smoke",7]'],
  });
});

test("rejects malformed identities, time windows and Stop state", () => {
  for (const invalid of [
    { candidate: { ...candidate, sha: "main" } },
    { candidate: { ...candidate, deadline: candidate.requestedAt } },
    { candidate: { ...candidate, requestedAt: "2026-12-02T09:00:00" } },
    { candidate, stopped: "false" },
  ]) assert.throws(() => evaluateReleaseReadiness(invalid));
  assert.equal(evaluateReleaseReadiness({ candidate, repositoryEvidence: repo,
    checkEvidence: { ...checks, observedAt: "2026-11-31T09:02:00Z" } }).disposition, "unverified");
});
