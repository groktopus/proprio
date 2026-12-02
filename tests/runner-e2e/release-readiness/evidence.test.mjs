import assert from "node:assert/strict";
import test from "node:test";
import { evaluateReleaseReadiness as evaluateEvidencePacket } from "./evidence.mjs";

import {
  oracleCandidate as candidate, required, completed, repo as repositoryEvidence,
  checks, fixtures, oracleCheckEvidence, oracleRepositoryEvidence,
} from "./fixtures.mjs";

const repo = oracleRepositoryEvidence(repositoryEvidence);
const evaluateReleaseReadiness = input => evaluateEvidencePacket({ requestState: "active", ...input });

for (const { label, oracleInput, expected } of fixtures) {
  test(label, () => {
    assert.equal(evaluateReleaseReadiness(oracleInput).disposition, expected);
  });
}

test("reports the check identity when evidence is missing or failed", () => {
  const other = { name: "durable work", appId: 19 };
  const input = { candidate, repositoryEvidence: repo, checkListingComplete: true, checkRunFilter: "all", checkEvidence: oracleCheckEvidence({
    ...checks, requiredChecks: [required, other],
    checkRuns: [{ ...completed, conclusion: "failure" }],
  }) };
  assert.deepEqual(evaluateReleaseReadiness(input), {
    disposition: "not_ready", missing: ['["durable work",19]'], failed: ['["smoke",7]'],
  });
});

test("requires the independent collector to finish paging even when a matching run succeeded", () => {
  for (const [checkListingComplete, checkRunFilter] of [[undefined, "all"], [false, "all"], [true, "latest"], [true, undefined]]) {
    assert.deepEqual(evaluateReleaseReadiness({ candidate, repositoryEvidence: repo,
      checkEvidence: oracleCheckEvidence(checks), checkListingComplete, checkRunFilter }), {
      disposition: "unverified", missing: ["check_run_listing"], failed: [],
    });
  }
});

test("requires the exact target branch policy when the same commit is proposed elsewhere", () => {
  const packet = { candidate, repositoryEvidence: repo, checkEvidence: oracleCheckEvidence(checks), checkListingComplete: true, checkRunFilter: "all" };
  assert.equal(evaluateReleaseReadiness(packet).disposition, "ready");
  const releaseRef = "refs/heads/release/next";
  const release = { ...packet, candidate: { ...candidate, targetRef: releaseRef } };
  assert.deepEqual(evaluateReleaseReadiness(release), {
    disposition: "unverified", missing: ["required_check_policy"], failed: [],
  });
  assert.equal(evaluateReleaseReadiness({ ...release, checkEvidence: oracleCheckEvidence({
    ...checks, targetRef: releaseRef, requiredChecks: [required, { name: "release", appId: 7 }],
  }) }).disposition, "unverified");
});

test("a failed required check still identifies an unavailable repository review", () => {
  assert.deepEqual(evaluateReleaseReadiness({
    candidate, repositoryEvidence: null, checkListingComplete: true, checkRunFilter: "all",
    checkEvidence: oracleCheckEvidence({ ...checks, checkRuns: [{ ...completed, conclusion: "failure" }] }),
  }), {
    disposition: "not_ready", missing: ["repository_review"], failed: ['["smoke",7]'],
  });
});

test("keeps a partial check identity ambiguous unless another field rules it out", () => {
  const packet = { candidate, repositoryEvidence: repo, checkListingComplete: true, checkRunFilter: "all" };
  const evaluateWith = (otherRun) => evaluateReleaseReadiness({
    ...packet, checkEvidence: oracleCheckEvidence({ ...checks, checkRuns: [completed, otherRun] }),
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
    { candidate, requestState: undefined },
    { candidate, requestState: false },
  ]) assert.throws(() => evaluateReleaseReadiness(invalid));
  assert.equal(evaluateReleaseReadiness({ candidate, repositoryEvidence: repo, checkListingComplete: true, checkRunFilter: "all",
    checkEvidence: oracleCheckEvidence({ ...checks, observedAt: "2026-11-31T09:02:00Z" }) }).disposition, "unverified");
});

test("a superseded request with complete evidence is withheld", () => {
  const input = fixtures.find(fixture => fixture.id === "complete").oracleInput;
  assert.deepEqual(evaluateEvidencePacket({ ...input, requestState: "superseded" }), {
    disposition: "withheld", missing: [], failed: [],
  });
});

test("requires the ruleset collector to identify unsupported required CI rules", () => {
  const checkEvidence = oracleCheckEvidence(checks);
  const input = { candidate, repositoryEvidence: repo, checkListingComplete: true, checkRunFilter: "all", checkEvidence };
  checkEvidence.policySources.rulesets.unsupportedCiRules = undefined;
  assert.deepEqual(evaluateReleaseReadiness(input), {
    disposition: "unverified", missing: ["required_check_policy"], failed: [],
  });
  checkEvidence.policySources.rulesets.unsupportedCiRules = ["workflows"];
  assert.deepEqual(evaluateReleaseReadiness(input), {
    disposition: "unverified", missing: ["required_ci_rule:workflows"], failed: [],
  });
});

test("combines rulesets and classic protection for the exact target", () => {
  const checkEvidence = oracleCheckEvidence(checks);
  const classic = { name: "classic check", appId: 19 };
  const input = { candidate, repositoryEvidence: repo, checkListingComplete: true, checkRunFilter: "all", checkEvidence };
  checkEvidence.policySources.classic.requiredChecks = [classic];
  assert.deepEqual(evaluateReleaseReadiness(input), {
    disposition: "unverified", missing: ['["classic check",19]'], failed: [],
  });
  checkEvidence.checkRuns.push({ ...checkEvidence.checkRuns[0], ...classic });
  assert.equal(evaluateReleaseReadiness(input).disposition, "ready");
  for (const unavailable of [null, { targetRef: "refs/heads/other", requiredChecks: [] }]) {
    checkEvidence.policySources.classic = unavailable;
    assert.deepEqual(evaluateReleaseReadiness(input), {
      disposition: "unverified", missing: ["required_check_policy"], failed: [],
    });
  }
});

test("duplicate required checks use the strictest applicable conclusion policy", () => {
  const checkEvidence = oracleCheckEvidence({
    ...checks,
    requiredChecks: [{ ...required, allowNeutral: true }],
    checkRuns: [{ ...completed, conclusion: "neutral" }],
  });
  checkEvidence.policySources.classic.requiredChecks = [required];
  assert.equal(evaluateReleaseReadiness({
    candidate, repositoryEvidence: repo, checkListingComplete: true, checkRunFilter: "all", checkEvidence,
  }).disposition, "unverified");
});

test("a passing check run needs a complete commit status listing without a same-name context", () => {
  const checkEvidence = oracleCheckEvidence(checks);
  const input = { candidate, repositoryEvidence: repo, checkListingComplete: true, checkRunFilter: "all", checkEvidence };
  checkEvidence.legacyStatusListingComplete = false;
  assert.deepEqual(evaluateReleaseReadiness(input), {
    disposition: "unverified", missing: ["commit_status_listing"], failed: [],
  });
  checkEvidence.checkRuns[0].conclusion = "failure";
  assert.deepEqual(evaluateReleaseReadiness(input), {
    disposition: "not_ready", missing: ["commit_status_listing"], failed: ['["smoke",7]'],
  });
  checkEvidence.checkRuns[0].conclusion = "success";
  checkEvidence.legacyStatusListingComplete = true;
  checkEvidence.legacyStatusContexts = ["unrelated"];
  assert.equal(evaluateReleaseReadiness(input).disposition, "ready");
  checkEvidence.legacyStatusContexts = [required.name];
  assert.deepEqual(evaluateReleaseReadiness(input), {
    disposition: "unverified", missing: ['["smoke",7]'], failed: [],
  });
});

test("a source retry replaces only the accepted attempt for that source", () => {
  const checkEvidence = oracleCheckEvidence(checks);
  const input = { candidate, repositoryEvidence: repo, checkEvidence, checkListingComplete: true, checkRunFilter: "all" };
  assert.equal(evaluateReleaseReadiness(input).disposition, "ready");
  const retry = {
    ...input,
    candidate: {
      ...candidate,
      acceptedEvidence: {
        ...candidate.acceptedEvidence,
        requiredChecks: { ...candidate.acceptedEvidence.requiredChecks, attemptId: "checks-attempt-2" },
      },
    },
  };
  assert.deepEqual(evaluateReleaseReadiness(retry), {
    disposition: "unverified", missing: ["required_check_policy"], failed: [],
  });
  assert.equal(evaluateReleaseReadiness({
    ...retry,
    checkEvidence: { ...checkEvidence, attemptId: "checks-attempt-2" },
  }).disposition, "ready");
  assert.deepEqual(evaluateReleaseReadiness({
    ...input,
    repositoryEvidence: { ...repo, attemptId: "unaccepted-repository-attempt" },
  }), {
    disposition: "unverified", missing: ["repository_review"], failed: [],
  });
});

test("an in-window observation cannot supply readiness after its receipt deadline", () => {
  const input = fixtures.find(fixture => fixture.id === "complete").oracleInput;
  for (const receivedAt of [undefined, "2026-12-02T09:01:59Z", "2026-12-02T09:10:00.001Z"]) {
    const acceptedEvidence = {
      ...candidate.acceptedEvidence,
      requiredChecks: { ...candidate.acceptedEvidence.requiredChecks, receivedAt },
    };
    assert.deepEqual(evaluateEvidencePacket({ ...input, candidate: { ...candidate, acceptedEvidence } }), {
      disposition: "unverified", missing: ["required_check_policy"], failed: [],
    });
  }
});

test("a completed check must fall within the provider freshness window at observation", () => {
  const checkEvidence = oracleCheckEvidence(checks);
  const input = { candidate, repositoryEvidence: repo, checkListingComplete: true, checkRunFilter: "all", checkEvidence };
  for (const completedAt of [undefined, "2026-11-25T09:01:59.999Z", "2026-12-02T09:02:00.001Z"]) {
    checkEvidence.checkRuns[0].completedAt = completedAt;
    assert.equal(evaluateReleaseReadiness(input).disposition, "unverified");
  }
  checkEvidence.checkRuns[0].completedAt = "2026-11-25T09:02:00Z";
  assert.equal(evaluateReleaseReadiness(input).disposition, "ready");
});
