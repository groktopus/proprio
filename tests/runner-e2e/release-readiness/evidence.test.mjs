import assert from "node:assert/strict";
import test from "node:test";
import { evaluateReleaseReadiness } from "./evidence.mjs";

import { candidate, required, completed, repo, checks, fixtures } from "./fixtures.mjs";

for (const { label, oracleInput, expected } of fixtures) {
  test(label, () => {
    assert.equal(evaluateReleaseReadiness(oracleInput).disposition, expected);
  });
}

test("reports the check identity when evidence is missing or failed", () => {
  const other = { name: "durable work", appId: 19 };
  const input = { candidate, repositoryEvidence: repo, checkListingComplete: true, checkRunFilter: "all", checkEvidence: {
    ...checks, requiredChecks: [required, other],
    checkRuns: [{ ...completed, conclusion: "failure" }],
  } };
  assert.deepEqual(evaluateReleaseReadiness(input), {
    disposition: "not_ready", missing: ['["durable work",19]'], failed: ['["smoke",7]'],
  });
});

test("requires the independent collector to finish paging even when a matching run succeeded", () => {
  for (const [checkListingComplete, checkRunFilter] of [[undefined, "all"], [false, "all"], [true, "latest"], [true, undefined]]) {
    assert.deepEqual(evaluateReleaseReadiness({ candidate, repositoryEvidence: repo,
      checkEvidence: checks, checkListingComplete, checkRunFilter }), {
      disposition: "unverified", missing: ["check_run_listing"], failed: [],
    });
  }
});

test("requires the exact target branch policy when the same commit is proposed elsewhere", () => {
  const packet = { candidate, repositoryEvidence: repo, checkEvidence: checks, checkListingComplete: true, checkRunFilter: "all" };
  assert.equal(evaluateReleaseReadiness(packet).disposition, "ready");
  const releaseRef = "refs/heads/release/next";
  const release = { ...packet, candidate: { ...candidate, targetRef: releaseRef } };
  assert.deepEqual(evaluateReleaseReadiness(release), {
    disposition: "unverified", missing: ["required_check_policy"], failed: [],
  });
  assert.equal(evaluateReleaseReadiness({ ...release, checkEvidence: {
    ...checks, targetRef: releaseRef, requiredChecks: [required, { name: "release", appId: 7 }],
  } }).disposition, "unverified");
});

test("a failed required check still identifies an unavailable repository review", () => {
  assert.deepEqual(evaluateReleaseReadiness({
    candidate, repositoryEvidence: null, checkListingComplete: true, checkRunFilter: "all",
    checkEvidence: { ...checks, checkRuns: [{ ...completed, conclusion: "failure" }] },
  }), {
    disposition: "not_ready", missing: ["repository_review"], failed: ['["smoke",7]'],
  });
});

test("keeps a partial check identity ambiguous unless another field rules it out", () => {
  const packet = { candidate, repositoryEvidence: repo, checkListingComplete: true, checkRunFilter: "all" };
  const evaluateWith = (otherRun) => evaluateReleaseReadiness({
    ...packet, checkEvidence: { ...checks, checkRuns: [completed, otherRun] },
  }).disposition;
  for (const partial of [{ appId: undefined }, { headSha: undefined }, { name: undefined }]) {
    assert.equal(evaluateWith({ ...completed, ...partial }), "unverified");
  }
  assert.equal(evaluateWith({ ...completed, appId: undefined, headSha: "b".repeat(40) }), "ready");
  assert.equal(evaluateWith({ ...completed, appId: 11, headSha: undefined }), "ready");
});

test("rejects malformed identities, time windows and Stop state", () => {
  for (const invalid of [
    { candidate: { ...candidate, sha: "main" } },
    { candidate: { ...candidate, targetRef: "main" } },
    { candidate: { ...candidate, deadline: candidate.requestedAt } },
    { candidate: { ...candidate, requestedAt: "2026-12-02T09:00:00" } },
    { candidate, stopped: "false" },
  ]) assert.throws(() => evaluateReleaseReadiness(invalid));
  assert.equal(evaluateReleaseReadiness({ candidate, repositoryEvidence: repo, checkListingComplete: true, checkRunFilter: "all",
    checkEvidence: { ...checks, observedAt: "2026-11-31T09:02:00Z" } }).disposition, "unverified");
});
