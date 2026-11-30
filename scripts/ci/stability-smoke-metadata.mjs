import { fileURLToPath } from "node:url";
import path from "node:path";

const CHECK_RUNS_PER_PAGE = 100;
const STABILITY_SMOKE_WORKFLOW_PATH = ".github/workflows/stability-smoke.yml";

export function latestPriorSmokeCheck(checkRuns, {
  pullRequestNumber,
  headSha,
  baseSha,
  currentRunId,
  stabilityWorkflowId,
  workflowRuns,
  workflowAttemptJobs,
}) {
  if (!Number.isInteger(Number(pullRequestNumber)) || Number(pullRequestNumber) < 1) {
    return { ok: false, reason: "invalid pull request number" };
  }
  if (!Array.isArray(checkRuns)) return { ok: false, reason: "check runs are unavailable" };
  if (![headSha, baseSha].every(sha => /^[a-f0-9]{40}$/i.test(sha ?? ""))) {
    return { ok: false, reason: "invalid head or base SHA" };
  }
  if (!/^\d+$/.test(String(currentRunId))) {
    return { ok: false, reason: "invalid current workflow run identity" };
  }
  if (!Number.isInteger(stabilityWorkflowId) || stabilityWorkflowId < 1) {
    return { ok: false, reason: "stability workflow identity is unavailable" };
  }

  const matchingRuns = checkRuns.filter(run => {
    if (run.name !== "smoke" || run.app?.slug !== "github-actions") return false;
    if (!Array.isArray(run.pull_requests) || !run.pull_requests.some(pr => pr.number === Number(pullRequestNumber))) return false;
    return true;
  });

  const matchingRunsWithIds = matchingRuns.map(run => ({ run, workflowRunId: workflowRunIdFromDetailsUrl(run.details_url) }));
  if (matchingRunsWithIds.some(entry => !entry.workflowRunId)) {
    return { ok: false, reason: "cannot identify the workflow run for prior smoke evidence" };
  }

  const priorRuns = matchingRunsWithIds
    .filter(entry => entry.workflowRunId !== String(currentRunId))
    .map(entry => ({ ...entry, workflowRun: workflowRuns?.get(entry.workflowRunId) }));
  if (priorRuns.some(entry => !Number.isInteger(entry.workflowRun?.workflow_id) || entry.workflowRun.workflow_id < 1)) {
    return { ok: false, reason: "prior Actions workflow run has invalid workflow identity metadata" };
  }
  const smokeWorkflowRuns = [...new Map(priorRuns
    .filter(entry => entry.workflowRun.workflow_id === stabilityWorkflowId)
    .map(entry => [entry.workflowRunId, entry])).values()];
  if (smokeWorkflowRuns.some(entry => entry.workflowRun.id !== Number(entry.workflowRunId) ||
      !Number.isFinite(Date.parse(entry.workflowRun.created_at ?? "")) ||
      !Number.isInteger(entry.workflowRun.run_attempt) || entry.workflowRun.run_attempt < 1)) {
    return { ok: false, reason: "prior Actions workflow run has invalid ordering metadata" };
  }
  smokeWorkflowRuns.sort((a, b) => Date.parse(b.workflowRun.created_at) - Date.parse(a.workflowRun.created_at));
  const latestEntry = smokeWorkflowRuns[0];
  if (!latestEntry) return { ok: false, reason: "no prior smoke check run for this pull request" };
  if (smokeWorkflowRuns[1] && Date.parse(smokeWorkflowRuns[1].workflowRun.created_at) === Date.parse(latestEntry.workflowRun.created_at)) {
    return { ok: false, reason: "latest prior smoke check runs have an ambiguous timestamp" };
  }

  const latestWorkflowRunId = latestEntry.workflowRunId;
  const latestAttemptJobs = workflowAttemptJobs?.get(latestWorkflowRunId);
  if (!Array.isArray(latestAttemptJobs)) {
    return { ok: false, reason: "latest prior Actions workflow attempt has invalid job metadata" };
  }
  const smokeJobs = latestAttemptJobs.filter(job => job.name === "smoke" && job.run_attempt === latestEntry.workflowRun.run_attempt);
  if (smokeJobs.length !== 1 || !Number.isInteger(smokeJobs[0]?.id) || smokeJobs[0].id < 1) {
    return { ok: false, reason: "latest prior Actions workflow attempt has missing or ambiguous smoke job identity" };
  }
  const checkRunsForSmokeJob = matchingRunsWithIds.filter(entry =>
    entry.workflowRunId === latestWorkflowRunId && Number(entry.run.id) === smokeJobs[0].id);
  if (checkRunsForSmokeJob.length !== 1) {
    return { ok: false, reason: "latest prior Actions workflow attempt has no unique smoke check run" };
  }

  const latest = checkRunsForSmokeJob[0].run;
  const pullRequest = latest.pull_requests.find(pr => pr.number === Number(pullRequestNumber));
  if (
    latest.head_sha !== headSha ||
    pullRequest?.head?.sha !== headSha ||
    pullRequest?.base?.sha !== baseSha
  ) {
    return { ok: false, reason: "latest prior smoke check run used a different head or base" };
  }
  if (latest.status !== "completed" || latest.conclusion !== "success") {
    return { ok: false, reason: `latest prior smoke check run is ${latest.status}/${latest.conclusion ?? "unknown"}` };
  }

  return { ok: true, checkRunId: latest.id };
}

function workflowRunIdFromDetailsUrl(detailsUrl) {
  if (typeof detailsUrl !== "string") return null;
  try {
    const pathname = new URL(detailsUrl).pathname;
    return pathname.match(/\/actions\/runs\/(\d+)(?:\/|$)/)?.[1] ?? null;
  } catch {
    return null;
  }
}

export async function fetchSmokeCheckRuns({ apiUrl, repository, headSha, token, fetchImpl = fetch }) {
  const allRuns = [];
  const apiRoot = apiUrl.endsWith("/") ? apiUrl : `${apiUrl}/`;
  const repositoryPath = repository.split("/").map(encodeURIComponent).join("/");
  for (let page = 1; ; page += 1) {
    const url = new URL(`repos/${repositoryPath}/commits/${encodeURIComponent(headSha)}/check-runs`, apiRoot);
    url.searchParams.set("filter", "all");
    url.searchParams.set("check_name", "smoke");
    url.searchParams.set("per_page", String(CHECK_RUNS_PER_PAGE));
    url.searchParams.set("page", String(page));

    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!response.ok) throw new Error(`GitHub checks API returned HTTP ${response.status}`);

    const payload = await response.json();
    if (!Array.isArray(payload.check_runs)) throw new Error("GitHub checks API returned an invalid response");
    allRuns.push(...payload.check_runs);
    if (payload.check_runs.length < CHECK_RUNS_PER_PAGE) return allRuns;
  }
}

export async function fetchWorkflowRuns({ apiUrl, repository, workflowRunIds, token, fetchImpl = fetch }) {
  const apiRoot = apiUrl.endsWith("/") ? apiUrl : `${apiUrl}/`;
  const repositoryPath = repository.split("/").map(encodeURIComponent).join("/");
  const workflowRuns = new Map();
  for (const workflowRunId of workflowRunIds) {
    const url = new URL(`repos/${repositoryPath}/actions/runs/${encodeURIComponent(workflowRunId)}`, apiRoot);
    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!response.ok) throw new Error(`GitHub workflow runs API returned HTTP ${response.status}`);

    const workflowRun = await response.json();
    workflowRuns.set(String(workflowRunId), workflowRun);
  }
  return workflowRuns;
}

export async function fetchWorkflowAttemptJobs({ apiUrl, repository, workflowRuns, workflowRunIds, token, fetchImpl = fetch }) {
  const apiRoot = apiUrl.endsWith("/") ? apiUrl : `${apiUrl}/`;
  const repositoryPath = repository.split("/").map(encodeURIComponent).join("/");
  const workflowAttemptJobs = new Map();
  for (const workflowRunId of workflowRunIds) {
    const workflowRun = workflowRuns.get(String(workflowRunId));
    if (!Number.isInteger(workflowRun?.run_attempt) || workflowRun.run_attempt < 1) {
      throw new Error(`GitHub workflow run ${workflowRunId} has an invalid run attempt`);
    }
    const jobs = [];
    for (let page = 1; ; page += 1) {
      const url = new URL(`repos/${repositoryPath}/actions/runs/${encodeURIComponent(workflowRunId)}/attempts/${workflowRun.run_attempt}/jobs`, apiRoot);
      url.searchParams.set("per_page", String(CHECK_RUNS_PER_PAGE));
      url.searchParams.set("page", String(page));
      const response = await fetchImpl(url, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
      if (!response.ok) throw new Error(`GitHub workflow jobs API returned HTTP ${response.status}`);

      const payload = await response.json();
      if (!Array.isArray(payload.jobs)) throw new Error("GitHub workflow jobs API returned an invalid response");
      jobs.push(...payload.jobs);
      if (payload.jobs.length < CHECK_RUNS_PER_PAGE) break;
    }
    workflowAttemptJobs.set(String(workflowRunId), jobs);
  }
  return workflowAttemptJobs;
}

export async function fetchStabilityWorkflowId({ apiUrl, repository, token, fetchImpl = fetch }) {
  const apiRoot = apiUrl.endsWith("/") ? apiUrl : `${apiUrl}/`;
  const repositoryPath = repository.split("/").map(encodeURIComponent).join("/");
  const matches = [];
  for (let page = 1; ; page += 1) {
    const url = new URL(`repos/${repositoryPath}/actions/workflows`, apiRoot);
    url.searchParams.set("per_page", String(CHECK_RUNS_PER_PAGE));
    url.searchParams.set("page", String(page));
    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!response.ok) throw new Error(`GitHub workflows API returned HTTP ${response.status}`);

    const payload = await response.json();
    if (!Array.isArray(payload.workflows)) throw new Error("GitHub workflows API returned an invalid response");
    matches.push(...payload.workflows.filter(workflow => workflow.path === STABILITY_SMOKE_WORKFLOW_PATH));
    if (payload.workflows.length < CHECK_RUNS_PER_PAGE) break;
  }

  if (matches.length !== 1 || !Number.isInteger(matches[0]?.id) || matches[0].id < 1) {
    throw new Error("GitHub workflows API did not return a unique stability smoke workflow identity");
  }
  return matches[0].id;
}

async function main() {
  const {
    GITHUB_API_URL: apiUrl,
    GITHUB_REPOSITORY: repository,
    GITHUB_TOKEN: token,
    PR_NUMBER: pullRequestNumber,
    HEAD_SHA: headSha,
    BASE_SHA: baseSha,
    CURRENT_RUN_ID: currentRunId,
  } = process.env;

  if (!apiUrl || !/^[\w.-]+\/[\w.-]+$/.test(repository ?? "") || !token) {
    throw new Error("GitHub checks API context is incomplete");
  }

  const checkRuns = await fetchSmokeCheckRuns({ apiUrl, repository, headSha, token });
  const stabilityWorkflowId = await fetchStabilityWorkflowId({ apiUrl, repository, token });
  const matchingRunIds = new Set(checkRuns
    .filter(run => run.name === "smoke" && run.app?.slug === "github-actions")
    .filter(run => Array.isArray(run.pull_requests) && run.pull_requests.some(pr => pr.number === Number(pullRequestNumber)))
    .map(run => workflowRunIdFromDetailsUrl(run.details_url))
    .filter(id => id && id !== String(currentRunId)));
  const workflowRuns = await fetchWorkflowRuns({ apiUrl, repository, workflowRunIds: matchingRunIds, token });
  const canonicalWorkflowRunIds = [...new Set([...workflowRuns]
    .filter(([, workflowRun]) => workflowRun.workflow_id === stabilityWorkflowId)
    .map(([workflowRunId]) => workflowRunId))];
  const workflowAttemptJobs = await fetchWorkflowAttemptJobs({
    apiUrl,
    repository,
    workflowRuns,
    workflowRunIds: canonicalWorkflowRunIds,
    token,
  });
  const result = latestPriorSmokeCheck(checkRuns, {
    pullRequestNumber,
    headSha,
    baseSha,
    currentRunId,
    stabilityWorkflowId,
    workflowRuns,
    workflowAttemptJobs,
  });
  if (!result.ok) throw new Error(`Refusing metadata-only smoke success: ${result.reason}`);

  console.log(`Prior smoke check ${result.checkRunId} passed for PR #${pullRequestNumber} at the unchanged head and base.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
