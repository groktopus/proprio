import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { latestPriorSmokeCheck } from "./stability-smoke-metadata.mjs";

const workflow = readFileSync(new URL("../../.github/workflows/stability-smoke.yml", import.meta.url), "utf8");
const workflowConfig = parse(workflow);
const normalized = value => value.replace(/\s+/g, " ").trim();
const testedShaExpression = normalized(workflowConfig.env.TESTED_SHA);
const expensiveJobIf = normalized(workflowConfig.jobs["route-durable-work"].if);
const smokeEvidenceCheckout = workflowConfig.jobs.smoke.steps[0];
const smokeStep = workflowConfig.jobs.smoke.steps.find(step => step.name === "Require smoke tests and applicable qualification");

const runsExpensiveJobs = ({ eventName, action, baseChange }) =>
  eventName !== "pull_request" || action !== "edited" || baseChange !== null;

const testedShaForEvent = ({ pullRequestHeadSha, githubSha }) => pullRequestHeadSha || githubSha;

const headSha = "a".repeat(40);
const baseSha = "b".repeat(40);
const currentRun = {
  pullRequestNumber: 406,
  headSha,
  baseSha,
  currentRunId: "9999",
};

const smokeCheckRun = (overrides = {}) => ({
  id: 111,
  name: "smoke",
  app: { slug: "github-actions" },
  status: "completed",
  conclusion: "success",
  head_sha: headSha,
  created_at: "2026-11-30T00:00:00Z",
  details_url: "https://github.com/groktopus/proprio/actions/runs/1234/job/5678",
  pull_requests: [{ number: 406, head: { sha: headSha }, base: { sha: baseSha } }],
  ...overrides,
});

test("skips expensive lanes for title and body edits", () => {
  for (const changes of [{ title: { from: "old" } }, { body: { from: "old" } }]) {
    assert.equal(runsExpensiveJobs({ eventName: "pull_request", action: "edited", baseChange: changes.base ?? null }), false, JSON.stringify(changes));
  }
  assert.equal(normalized(smokeStep.env.METADATA_ONLY), "${{ github.event_name == 'pull_request' && github.event.action == 'edited' && github.event.changes.base == null }}");
  assert.match(smokeStep.run, /node trusted\/scripts\/ci\/stability-smoke-metadata\.mjs/);
  assert.equal(smokeEvidenceCheckout.uses, "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1");
  assert.equal(smokeEvidenceCheckout.with.ref, "${{ github.event.pull_request.base.sha }}");
  assert.equal(smokeEvidenceCheckout.with["persist-credentials"], false);
  assert.deepEqual(workflowConfig.jobs.smoke.permissions, { checks: "read", contents: "read" });
  assert.equal(smokeStep.env.CURRENT_RUN_ID, "${{ github.run_id }}");
});

test("keeps base retargeting and normal triggers on the full lanes", () => {
  for (const event of [
    { eventName: "pull_request", action: "edited", baseChange: {} },
    { eventName: "pull_request", action: "opened", baseChange: null },
    { eventName: "pull_request", action: "synchronize", baseChange: null },
    { eventName: "pull_request", action: "reopened", baseChange: null },
    { eventName: "pull_request", action: "ready_for_review", baseChange: null },
    { eventName: "merge_group", action: "checks_requested", baseChange: null },
  ]) {
    assert.equal(runsExpensiveJobs(event), true, JSON.stringify(event));
  }

  assert.equal(expensiveJobIf, "github.repository == 'groktopus/proprio' && (github.event_name != 'pull_request' || github.event.action != 'edited' || github.event.changes.base != null)");
  assert.equal(normalized(workflowConfig.jobs["stability-checks"].if), expensiveJobIf);
});

test("keeps the required smoke aggregate runnable for metadata edits", () => {
  assert.equal(normalized(workflowConfig.jobs.smoke.if), "${{ always() && github.repository == 'groktopus/proprio' }}");
  assert.equal(workflowConfig.jobs.smoke.name, undefined);
  assert.match(smokeStep.run, /if \[\[ \"\$METADATA_ONLY\" == true \]\]; then[\s\S]*?if ! node trusted\/scripts\/ci\/stability-smoke-metadata\.mjs; then\s+exit 1\s+fi[\s\S]*?exit 0/);

  assert.equal(testedShaExpression, "${{ github.event.pull_request.head.sha || github.sha }}");
  assert.equal(testedShaExpression.includes("github.event.pull_request.head.sha"), true);
  assert.equal(testedShaExpression.includes("github.sha"), true);
  assert.equal(testedShaForEvent({ pullRequestHeadSha: "pr-head", githubSha: "event-sha" }), "pr-head");
  assert.equal(testedShaForEvent({ pullRequestHeadSha: "", githubSha: "merge-group-sha" }), "merge-group-sha");
});

test("accepts successful prior smoke evidence for the exact PR, head, and base", () => {
  assert.deepEqual(latestPriorSmokeCheck([smokeCheckRun()], currentRun), { ok: true, checkRunId: 111 });
});

test("rejects the latest failed smoke result instead of falling back to an older success", () => {
  const olderSuccess = smokeCheckRun({ id: 1, created_at: "2026-11-30T00:00:00Z" });
  const latestFailure = smokeCheckRun({ id: 2, created_at: "2026-11-30T00:01:00Z", conclusion: "failure" });
  assert.deepEqual(latestPriorSmokeCheck([olderSuccess, latestFailure], currentRun), {
    ok: false,
    reason: "latest prior smoke check run is completed/failure",
  });
});

test("rejects missing prior smoke evidence", () => {
  assert.deepEqual(latestPriorSmokeCheck([], currentRun), {
    ok: false,
    reason: "no prior smoke check run for this pull request",
  });
});

test("rejects evidence associated with another PR", () => {
  const otherPullRequest = smokeCheckRun({
    pull_requests: [{ number: 407, head: { sha: headSha }, base: { sha: baseSha } }],
  });
  assert.deepEqual(latestPriorSmokeCheck([otherPullRequest], currentRun), {
    ok: false,
    reason: "no prior smoke check run for this pull request",
  });
});

test("rejects stale head or base evidence", () => {
  const staleHeadSha = "c".repeat(40);
  const staleHead = smokeCheckRun({
    id: 2,
    head_sha: staleHeadSha,
    pull_requests: [{ number: 406, head: { sha: staleHeadSha }, base: { sha: baseSha } }],
  });
  const staleBaseSha = "d".repeat(40);
  const staleBase = smokeCheckRun({
    id: 3,
    created_at: "2026-11-30T00:01:00Z",
    pull_requests: [{ number: 406, head: { sha: headSha }, base: { sha: staleBaseSha } }],
  });
  assert.equal(latestPriorSmokeCheck([staleHead], currentRun).ok, false);
  assert.equal(latestPriorSmokeCheck([staleBase], currentRun).ok, false);
});

test("rejects pending and cancelled latest smoke results", () => {
  const olderSuccess = smokeCheckRun({ id: 1, created_at: "2026-11-30T00:00:00Z" });
  const pending = smokeCheckRun({ id: 2, created_at: "2026-11-30T00:01:00Z", status: "in_progress", conclusion: null });
  const cancelled = smokeCheckRun({ id: 2, created_at: "2026-11-30T00:01:00Z", conclusion: "cancelled" });
  assert.equal(latestPriorSmokeCheck([olderSuccess, pending], currentRun).ok, false);
  assert.equal(latestPriorSmokeCheck([olderSuccess, cancelled], currentRun).ok, false);
});

test("rejects ambiguous latest runs that share a second-resolution timestamp", () => {
  const sameSecond = "2026-11-30T00:01:00Z";
  const success = smokeCheckRun({ id: 2, created_at: sameSecond });
  const failure = smokeCheckRun({ id: 3, created_at: sameSecond, conclusion: "failure" });
  const pending = smokeCheckRun({ id: 4, created_at: sameSecond, status: "in_progress", conclusion: null });
  const ambiguous = {
    ok: false,
    reason: "latest prior smoke check runs have an ambiguous timestamp",
  };

  assert.deepEqual(latestPriorSmokeCheck([success, failure], currentRun), ambiguous);
  assert.deepEqual(latestPriorSmokeCheck([failure, success], currentRun), ambiguous);
  assert.deepEqual(latestPriorSmokeCheck([success, pending], currentRun), ambiguous);
  assert.deepEqual(latestPriorSmokeCheck([pending, success], currentRun), ambiguous);
});

test("excludes the current workflow run even if its check run appears in the API response", () => {
  const olderSuccess = smokeCheckRun({ id: 111, created_at: "2026-11-30T00:00:00Z" });
  const currentPending = smokeCheckRun({
    id: 999,
    status: "in_progress",
    conclusion: null,
    created_at: "2026-11-30T00:01:00Z",
    details_url: "https://github.com/groktopus/proprio/actions/runs/9999/job/7777",
  });
  assert.deepEqual(latestPriorSmokeCheck([olderSuccess, currentPending], currentRun), {
    ok: true,
    checkRunId: 111,
  });
});

test("does not accept the current workflow run as prior evidence", () => {
  const currentSuccess = smokeCheckRun({
    id: 999,
    details_url: "https://github.com/groktopus/proprio/actions/runs/9999/job/7777",
  });
  assert.deepEqual(latestPriorSmokeCheck([currentSuccess], currentRun), {
    ok: false,
    reason: "no prior smoke check run for this pull request",
  });
});

test("fails closed when a matching check has no identifiable Actions run URL", () => {
  const checkWithoutUrl = smokeCheckRun({ details_url: null });
  assert.deepEqual(latestPriorSmokeCheck([checkWithoutUrl], currentRun), {
    ok: false,
    reason: "cannot identify the workflow run for prior smoke evidence",
  });
});
