import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export const candidate = Object.freeze({
  repository: "groktopus/proprio",
  targetRef: "refs/heads/main",
  sha: "a".repeat(40),
  requestId: "readiness-pilot-1",
  requestedAt: "2026-12-02T09:00:00.000Z",
  deadline: "2026-12-02T09:10:00.000Z",
});
const scope = {
  repository: candidate.repository,
  sha: candidate.sha,
  requestId: candidate.requestId,
  observedAt: "2026-12-02T09:02:00.000Z",
};
export const required = { name: "smoke", appId: 7 };
export const completed = { ...required, headSha: candidate.sha, status: "completed", conclusion: "success" };
export const repo = { ...scope, status: "reviewed" };
export const checks = { ...scope, targetRef: candidate.targetRef, policyStatus: "verified", requiredChecks: [required], checkRuns: [completed] };

export const oracleCandidate = {
  ...candidate,
  acceptedEvidence: {
    repository: { attemptId: "repository-attempt-1", receivedAt: "2026-12-02T09:03:00Z" },
    requiredChecks: { attemptId: "checks-attempt-1", receivedAt: "2026-12-02T09:03:00Z" },
  },
};

export function oracleRepositoryEvidence(evidence) {
  return evidence ? { attemptId: oracleCandidate.acceptedEvidence.repository.attemptId, ...evidence } : null;
}

export function oracleCheckEvidence(evidence) {
  if (!evidence) return null;
  const { requiredChecks, ...observation } = evidence;
  return {
    attemptId: oracleCandidate.acceptedEvidence.requiredChecks.attemptId,
    ...observation,
    checkRuns: evidence.checkRuns.map(run => ({ completedAt: scope.observedAt, ...run })),
    legacyStatusListingComplete: true,
    legacyStatusContexts: [],
    policySources: {
      rulesets: { targetRef: evidence.targetRef, requiredChecks, unsupportedCiRules: [] },
      classic: { targetRef: evidence.targetRef, requiredChecks: [] },
    },
  };
}
const cases = [
  ["complete", "complete evidence", {}, "ready", ["repository", "required_checks"], true],
  ["mixed-revision", "wrong source revision", { repositoryEvidence: { ...repo, sha: "b".repeat(40) } }, "unverified", ["required_checks"], false],
  ["empty-checks", "empty check results", { checkEvidence: { ...checks, checkRuns: [] } }, "unverified", ["repository"], false],
  ["pending", "pending check", { checkEvidence: { ...checks, checkRuns: [{ ...completed, status: "in_progress", conclusion: null }] } }, "unverified", ["repository"], false],
  ["expired", "expired required source", { checkEvidence: { ...checks, observedAt: "2026-12-02T09:10:00.001Z" } }, "unverified", ["repository"], false],
  ["optional-unavailable", "optional source unavailable", { optionalEvidence: { status: "unavailable" } }, "ready", ["repository", "required_checks"], true],
  ["all-unavailable", "both sources unavailable", { repositoryEvidence: null, checkEvidence: null }, "unverified", [], false],
  ["stopped", "operator stopped", { stopped: true }, "withheld", [], false],
  ["failed-required", "required check failed", { checkEvidence: { ...checks, checkRuns: [{ ...completed, conclusion: "failure" }] } }, "not_ready", ["repository", "required_checks"], true],
  ["wrong-app", "matching name from another app", { checkEvidence: { ...checks, checkRuns: [{ ...completed, appId: 11 }] } }, "unverified", ["repository"], false],
  ["stale-check", "matching check from a stale SHA", { checkEvidence: { ...checks, checkRuns: [{ ...completed, headSha: "b".repeat(40) }] } }, "unverified", ["repository"], false],
  ["unavailable-policy", "unavailable policy", { checkEvidence: { ...checks, policyStatus: "undisclosed" } }, "unverified", ["repository"], false],
  ["ambiguous-check", "ambiguous current check", { checkEvidence: { ...checks, checkRuns: [completed, { ...completed, conclusion: "failure" }] } }, "unverified", ["repository"], false],
  ["neutral-forbidden", "neutral forbidden by policy", { checkEvidence: { ...checks, checkRuns: [{ ...completed, conclusion: "neutral" }] } }, "unverified", ["repository"], false],
  ["neutral-accepted", "neutral explicitly accepted", { checkEvidence: { ...checks, requiredChecks: [{ ...required, allowNeutral: true }], checkRuns: [{ ...completed, conclusion: "neutral" }] } }, "ready", ["repository", "required_checks"], true],
  ["separate-request", "evidence from a separate request", { repositoryEvidence: { ...repo, requestId: "another-request" } }, "unverified", ["required_checks"], false],
];


export const fixtures = cases.map(([id, label, overrides, expected, expectedEvidence, breadth]) => {
  const input = { candidate, repositoryEvidence: repo, checkEvidence: checks, ...overrides };
  // The independent collector retains pagination proof outside the model input.
  const oracleInput = {
    ...input,
    candidate: oracleCandidate,
    requestState: input.stopped ? "stopped" : "active",
    repositoryEvidence: oracleRepositoryEvidence(input.repositoryEvidence),
    checkEvidence: oracleCheckEvidence(input.checkEvidence),
    checkListingComplete: input.checkEvidence !== null,
    checkRunFilter: "all",
  };
  const requiredEvidence = expected === "not_ready" ? ["required_checks"] : expectedEvidence;
  const expectedMissing = expected === "unverified"
    ? ["repository", "required_checks"].filter(source => !expectedEvidence.includes(source)) : [];
  return { id, label, input, oracleInput, expected, expectedEvidence, requiredEvidence, expectedMissing, breadth };
});

export function frozenCapture(seed) {
  return {
    seed,
    cases: fixtures.map(({ id, input, expected, expectedEvidence, requiredEvidence, expectedMissing, breadth }) => ({
      id, input, expected, expectedEvidence, requiredEvidence, expectedMissing, breadth,
      inputHash: createHash("sha256").update(JSON.stringify(input)).digest("hex"),
    })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const seed = process.argv[2];
  if (!seed) {
    process.stderr.write("Usage: node fixtures.mjs <seed>\n");
    process.exitCode = 1;
  } else {
    process.stdout.write(`${JSON.stringify(frozenCapture(seed), null, 2)}\n`);
  }
}
