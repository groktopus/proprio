import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { fetchStabilityWorkflowId, fetchWorkflowAttemptJobs, latestPriorSmokeCheck } from "./stability-smoke-metadata.mjs";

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
const smokeWorkflowPath = ".github/workflows/stability-smoke.yml";
const stabilityWorkflowId = 42;
const currentRun = {
  pullRequestNumber: 406,
  headSha,
  baseSha,
  currentRunId: "9999",
};

const latestPrior = (checkRuns, overrides = currentRun) => {
  const workflowRuns = new Map(checkRuns.map(run => {
    const workflowRunId = run.details_url?.match(/\/actions\/runs\/(\d+)(?:\/|$)/)?.[1];
    const workflowPath = run.workflowRunPath ?? smokeWorkflowPath;
    return [workflowRunId, {
      id: Number(workflowRunId),
      created_at: run.created_at,
      path: workflowPath,
      workflow_id: run.workflowId ?? (workflowPath === smokeWorkflowPath || workflowPath.startsWith(`${smokeWorkflowPath}@`) ? stabilityWorkflowId : stabilityWorkflowId + 1),
      run_attempt: run.workflowRunAttempt ?? 1,
    }];
  }).filter(([id]) => id));
  const workflowAttemptJobs = new Map();
  for (const run of checkRuns) {
    const workflowRunId = run.details_url?.match(/\/actions\/runs\/(\d+)(?:\/|$)/)?.[1];
    if (!workflowRunId) continue;
    const attempt = run.workflowRunAttempt ?? 1;
    const current = workflowAttemptJobs.get(workflowRunId);
    if (!current || attempt >= current[0]?.run_attempt) {
      workflowAttemptJobs.set(workflowRunId, [{
        id: run.id,
        name: "smoke",
        run_attempt: attempt,
        status: run.status,
        conclusion: run.conclusion,
      }]);
    }
  }
  return latestPriorSmokeCheck(checkRuns, {
    ...currentRun,
    stabilityWorkflowId,
    ...overrides,
    workflowRuns: overrides.workflowRuns ?? workflowRuns,
    workflowAttemptJobs: overrides.workflowAttemptJobs ?? workflowAttemptJobs,
  });
};

const smokeCheckRun = (overrides = {}) => ({
  id: 111,
  name: "smoke",
  app: { slug: "github-actions" },
  status: "completed",
  conclusion: "success",
  head_sha: headSha,
  created_at: "2026-11-30T00:00:00Z",
  details_url: `https://github.com/groktopus/proprio/actions/runs/${overrides.workflowRunId ?? overrides.id ?? 111}/job/5678`,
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
  assert.deepEqual(workflowConfig.jobs.smoke.permissions, { actions: "read", checks: "read", contents: "read" });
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
  assert.deepEqual(latestPrior([smokeCheckRun()], currentRun), { ok: true, checkRunId: 111 });
});

test("accepts a ref-qualified stability workflow path", () => {
  const refQualifiedSmoke = smokeCheckRun({ workflowRunPath: `${smokeWorkflowPath}@main` });
  assert.deepEqual(latestPrior([refQualifiedSmoke], currentRun), { ok: true, checkRunId: 111 });
});

test("accepts a ref-qualified stability workflow path whose ref contains @", () => {
  const refQualifiedSmoke = smokeCheckRun({ workflowRunPath: `${smokeWorkflowPath}@refs/heads/release@candidate` });
  assert.deepEqual(latestPrior([refQualifiedSmoke], currentRun), { ok: true, checkRunId: 111 });
});

test("does not accept a smoke check from an unrelated workflow", () => {
  const unrelatedSmoke = smokeCheckRun({ workflowRunPath: ".github/workflows/other.yml" });
  assert.deepEqual(latestPrior([unrelatedSmoke], currentRun), {
    ok: false,
    reason: "no prior smoke check run for this pull request",
  });
});

test("does not accept a ref-qualified unrelated workflow", () => {
  const unrelatedSmoke = smokeCheckRun({ workflowRunPath: ".github/workflows/other.yml@main" });
  assert.deepEqual(latestPrior([unrelatedSmoke], currentRun), {
    ok: false,
    reason: "no prior smoke check run for this pull request",
  });
});

test("does not accept a colliding stability workflow path with a different workflow ID", () => {
  const collision = smokeCheckRun({
    workflowRunPath: `${smokeWorkflowPath}@other.yml`,
    workflowId: stabilityWorkflowId + 1,
  });
  assert.deepEqual(latestPrior([collision], currentRun), {
    ok: false,
    reason: "no prior smoke check run for this pull request",
  });
});

test("ignores malformed ordering metadata for a known unrelated workflow", () => {
  const unrelated = smokeCheckRun({
    id: 112,
    created_at: "not-a-timestamp",
    workflowId: stabilityWorkflowId + 1,
  });
  const smoke = smokeCheckRun({ id: 111 });
  assert.deepEqual(latestPrior([unrelated, smoke], currentRun), { ok: true, checkRunId: 111 });
});

test("fails closed when a prior run has no identifiable workflow ID", () => {
  const candidate = smokeCheckRun({ id: 112 });
  const workflowRunId = "112";
  const workflowRuns = new Map([[workflowRunId, {
    id: 112,
    created_at: "2026-11-30T00:00:00Z",
    path: smokeWorkflowPath,
  }]]);
  assert.deepEqual(latestPrior([candidate], { workflowRuns }), {
    ok: false,
    reason: "prior Actions workflow run has invalid workflow identity metadata",
  });
});

test("resolves the unique canonical stability workflow ID by exact path", async () => {
  const fetchImpl = async url => {
    assert.equal(url.pathname, "/repos/groktopus/proprio/actions/workflows");
    return { ok: true, json: async () => ({ workflows: [
      { id: 17, path: ".github/workflows/other.yml" },
      { id: stabilityWorkflowId, path: smokeWorkflowPath },
      { id: 18, path: `${smokeWorkflowPath}@other.yml` },
    ] }) };
  };
  assert.equal(await fetchStabilityWorkflowId({
    apiUrl: "https://api.github.com",
    repository: "groktopus/proprio",
    token: "test-token",
    fetchImpl,
  }), stabilityWorkflowId);
});

test("orders evidence by the Actions workflow run when CheckRun created_at is null", () => {
  const checkRun = smokeCheckRun({ created_at: null, workflowRunId: 4321 });
  const workflowRuns = new Map([["4321", { id: 4321, created_at: "2026-11-30T00:03:00Z", path: smokeWorkflowPath, workflow_id: stabilityWorkflowId, run_attempt: 1 }]]);
  assert.deepEqual(latestPrior([checkRun], { workflowRuns }), { ok: true, checkRunId: 111 });
});

test("rejects the latest failed smoke result instead of falling back to an older success", () => {
  const olderSuccess = smokeCheckRun({ id: 1, created_at: "2026-11-30T00:02:00Z" });
  const latestFailure = smokeCheckRun({ id: 2, created_at: null, conclusion: "failure" });
  const workflowRuns = new Map([
    ["1", { id: 1, created_at: "2026-11-30T00:00:00Z", path: smokeWorkflowPath, workflow_id: stabilityWorkflowId, run_attempt: 1 }],
    ["2", { id: 2, created_at: "2026-11-30T00:01:00Z", path: smokeWorkflowPath, workflow_id: stabilityWorkflowId, run_attempt: 1 }],
  ]);
  assert.deepEqual(latestPrior([olderSuccess, latestFailure], { workflowRuns }), {
    ok: false,
    reason: "latest prior smoke check run is completed/failure",
  });
});

test("selects the failed smoke check from the latest attempt of a rerun", () => {
  const firstAttemptSuccess = smokeCheckRun({ id: 1001, workflowRunId: 7654, workflowRunAttempt: 1 });
  const secondAttemptFailure = smokeCheckRun({
    id: 1002,
    workflowRunId: 7654,
    workflowRunAttempt: 2,
    conclusion: "failure",
  });
  const workflowRuns = new Map([["7654", {
    id: 7654,
    workflow_id: stabilityWorkflowId,
    run_attempt: 2,
    created_at: "2026-11-30T00:05:00Z",
  }]]);
  const workflowAttemptJobs = new Map([["7654", [{
    id: 1002,
    name: "smoke",
    run_attempt: 2,
    status: "completed",
    conclusion: "failure",
  }]]]);

  assert.deepEqual(latestPrior([firstAttemptSuccess, secondAttemptFailure], { workflowRuns, workflowAttemptJobs }), {
    ok: false,
    reason: "latest prior smoke check run is completed/failure",
  });
});

test("accepts the smoke check from the latest successful rerun attempt", () => {
  const firstAttemptFailure = smokeCheckRun({ id: 1001, workflowRunId: 7655, workflowRunAttempt: 1, conclusion: "failure" });
  const secondAttemptSuccess = smokeCheckRun({ id: 1002, workflowRunId: 7655, workflowRunAttempt: 2 });
  const workflowRuns = new Map([["7655", {
    id: 7655,
    workflow_id: stabilityWorkflowId,
    run_attempt: 2,
    created_at: "2026-11-30T00:06:00Z",
  }]]);
  const workflowAttemptJobs = new Map([["7655", [{
    id: 1002,
    name: "smoke",
    run_attempt: 2,
    status: "completed",
    conclusion: "success",
  }]]]);

  assert.deepEqual(latestPrior([firstAttemptFailure, secondAttemptSuccess], { workflowRuns, workflowAttemptJobs }), {
    ok: true,
    checkRunId: 1002,
  });
});

test("fails closed when latest-attempt smoke job identity is absent or ambiguous", () => {
  const checkRun = smokeCheckRun({ id: 1002, workflowRunId: 7656, workflowRunAttempt: 2 });
  const workflowRuns = new Map([["7656", {
    id: 7656,
    workflow_id: stabilityWorkflowId,
    run_attempt: 2,
    created_at: "2026-11-30T00:07:00Z",
  }]]);
  const missingJob = new Map([["7656", [{ id: 1001, name: "smoke", run_attempt: 1 }]]]);
  const duplicateJobs = new Map([["7656", [
    { id: 1002, name: "smoke", run_attempt: 2 },
    { id: 1003, name: "smoke", run_attempt: 2 },
  ]]]);
  const expected = {
    ok: false,
    reason: "latest prior Actions workflow attempt has missing or ambiguous smoke job identity",
  };

  assert.deepEqual(latestPrior([checkRun], { workflowRuns, workflowAttemptJobs: missingJob }), expected);
  assert.deepEqual(latestPrior([checkRun], { workflowRuns, workflowAttemptJobs: duplicateJobs }), expected);
});

test("fetches all pages of jobs for the latest workflow attempt", async () => {
  const pages = [];
  const workflowRuns = new Map([["321", { run_attempt: 4 }]]);
  const fetchImpl = async url => {
    pages.push(Number(url.searchParams.get("page")));
    const page = Number(url.searchParams.get("page"));
    const jobs = page === 1
      ? Array.from({ length: 100 }, (_, index) => ({ id: index + 1 }))
      : [{ id: 101, name: "smoke", run_attempt: 4 }];
    return { ok: true, json: async () => ({ jobs }) };
  };
  const jobs = await fetchWorkflowAttemptJobs({
    apiUrl: "https://api.github.com",
    repository: "groktopus/proprio",
    workflowRuns,
    workflowRunIds: ["321"],
    token: "test-token",
    fetchImpl,
  });
  assert.deepEqual(pages, [1, 2]);
  assert.equal(jobs.get("321").length, 101);
});

test("rejects missing prior smoke evidence", () => {
  assert.deepEqual(latestPrior([], currentRun), {
    ok: false,
    reason: "no prior smoke check run for this pull request",
  });
});

test("rejects evidence associated with another PR", () => {
  const otherPullRequest = smokeCheckRun({
    pull_requests: [{ number: 407, head: { sha: headSha }, base: { sha: baseSha } }],
  });
  assert.deepEqual(latestPrior([otherPullRequest], currentRun), {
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
  assert.equal(latestPrior([staleHead], currentRun).ok, false);
  assert.equal(latestPrior([staleBase], currentRun).ok, false);
});

test("rejects pending and cancelled latest smoke results", () => {
  const olderSuccess = smokeCheckRun({ id: 1, created_at: "2026-11-30T00:00:00Z" });
  const pending = smokeCheckRun({ id: 2, created_at: "2026-11-30T00:01:00Z", status: "in_progress", conclusion: null });
  const cancelled = smokeCheckRun({ id: 2, created_at: "2026-11-30T00:01:00Z", conclusion: "cancelled" });
  assert.equal(latestPrior([olderSuccess, pending], currentRun).ok, false);
  assert.equal(latestPrior([olderSuccess, cancelled], currentRun).ok, false);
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

  assert.deepEqual(latestPrior([success, failure], currentRun), ambiguous);
  assert.deepEqual(latestPrior([failure, success], currentRun), ambiguous);
  assert.deepEqual(latestPrior([success, pending], currentRun), ambiguous);
  assert.deepEqual(latestPrior([pending, success], currentRun), ambiguous);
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
  assert.deepEqual(latestPrior([olderSuccess, currentPending], currentRun), {
    ok: true,
    checkRunId: 111,
  });
});

test("does not accept the current workflow run as prior evidence", () => {
  const currentSuccess = smokeCheckRun({
    id: 999,
    details_url: "https://github.com/groktopus/proprio/actions/runs/9999/job/7777",
  });
  assert.deepEqual(latestPrior([currentSuccess], currentRun), {
    ok: false,
    reason: "no prior smoke check run for this pull request",
  });
});

test("fails closed when a matching check has no identifiable Actions run URL", () => {
  const checkWithoutUrl = smokeCheckRun({ details_url: null });
  assert.deepEqual(latestPrior([checkWithoutUrl], currentRun), {
    ok: false,
    reason: "cannot identify the workflow run for prior smoke evidence",
  });
});
