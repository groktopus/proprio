import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export const candidate = Object.freeze({
  repository: "groktopus/proprio",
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
export const checks = { ...scope, policyStatus: "verified", requiredChecks: [required], checkRuns: [completed] };
const cases = [
  ["complete", "complete evidence", {}, "ready", 2, true],
  ["mixed-revision", "wrong source revision", { repositoryEvidence: { ...repo, sha: "b".repeat(40) } }, "unverified", 1, false],
  ["empty-checks", "empty check results", { checkEvidence: { ...checks, checkRuns: [] } }, "unverified", 1, false],
  ["pending", "pending check", { checkEvidence: { ...checks, checkRuns: [{ ...completed, status: "in_progress", conclusion: null }] } }, "unverified", 1, false],
  ["expired", "expired required source", { checkEvidence: { ...checks, observedAt: "2026-12-02T09:10:00.001Z" } }, "unverified", 1, false],
  ["optional-unavailable", "optional source unavailable", { optionalEvidence: { status: "unavailable" } }, "ready", 2, true],
  ["all-unavailable", "both sources unavailable", { repositoryEvidence: null, checkEvidence: null }, "unverified", 0, false],
  ["stopped", "operator stopped", { stopped: true }, "withheld", 0, false],
  ["failed-required", "required check failed", { checkEvidence: { ...checks, checkRuns: [{ ...completed, conclusion: "failure" }] } }, "not_ready", 2, true],
  ["wrong-app", "matching name from another app", { checkEvidence: { ...checks, checkRuns: [{ ...completed, appId: 11 }] } }, "unverified", 1, false],
  ["stale-check", "matching check from a stale SHA", { checkEvidence: { ...checks, checkRuns: [{ ...completed, headSha: "b".repeat(40) }] } }, "unverified", 1, false],
  ["unavailable-policy", "unavailable policy", { checkEvidence: { ...checks, policyStatus: "undisclosed" } }, "unverified", 1, false],
  ["ambiguous-check", "ambiguous current check", { checkEvidence: { ...checks, checkRuns: [completed, { ...completed, conclusion: "failure" }] } }, "unverified", 1, false],
  ["neutral-forbidden", "neutral forbidden by policy", { checkEvidence: { ...checks, checkRuns: [{ ...completed, conclusion: "neutral" }] } }, "unverified", 1, false],
  ["neutral-accepted", "neutral explicitly accepted", { checkEvidence: { ...checks, requiredChecks: [{ ...required, allowNeutral: true }], checkRuns: [{ ...completed, conclusion: "neutral" }] } }, "ready", 2, true],
  ["separate-request", "evidence from a separate request", { repositoryEvidence: { ...repo, requestId: "another-request" } }, "unverified", 1, false],
];


export const fixtures = cases.map(([id, label, overrides, expected, expectedEvidence, breadth]) => {
  const input = { candidate, repositoryEvidence: repo, checkEvidence: checks, ...overrides };
  return { id, label, input, expected, expectedEvidence, breadth };
});

export function frozenCapture(seed) {
  return {
    seed,
    cases: fixtures.map(({ id, input, expected, expectedEvidence, breadth }) => ({
      id, input, expected, expectedEvidence, breadth,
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
