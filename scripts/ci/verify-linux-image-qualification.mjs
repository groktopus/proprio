#!/usr/bin/env node
import { readFileSync } from "node:fs";

function fail(message) {
  console.error(`Linux image qualification evidence rejected: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const metadataOnly = args[0] === "--validate-run";
const [runPath, jobsPath, qualificationPath] = metadataOnly ? args.slice(1) : args;
if (!runPath || !jobsPath || (!metadataOnly && !qualificationPath)) {
  fail(`expected run, jobs, and ${metadataOnly ? "no additional" : "qualification record"} JSON paths`);
}

const expectedRunId = process.env.QUALIFICATION_RUN_ID ?? "";
const expectedAttempt = process.env.QUALIFICATION_ATTEMPT ?? "";
const expectedSourceSha = process.env.SOURCE_SHA ?? "";
const expectedDigest = process.env.CANDIDATE_DIGEST ?? "";
if (!/^[1-9][0-9]*$/.test(expectedRunId) || !/^[1-9][0-9]*$/.test(expectedAttempt)) {
  fail("run ID and attempt must be positive integers");
}
if (!/^[0-9a-f]{40}$/.test(expectedSourceSha)) fail("source SHA must be a lowercase commit SHA");
if (!/^sha256:[0-9a-f]{64}$/.test(expectedDigest)) fail("candidate digest must be a sha256 OCI digest");

let run;
let jobs;
let qualification;
try {
  run = JSON.parse(readFileSync(runPath, "utf8"));
  jobs = JSON.parse(readFileSync(jobsPath, "utf8"));
} catch (error) {
  fail(`qualification evidence is unreadable JSON: ${error instanceof Error ? error.message : String(error)}`);
}

const runId = Number(expectedRunId);
const attempt = Number(expectedAttempt);
if (run.id !== runId
  || run.path !== ".github/workflows/linux-image-release.yml"
  || run.event !== "workflow_dispatch"
  || run.status !== "completed"
  || run.conclusion !== "success"
  || run.run_attempt !== attempt
  || run.head_branch !== "main"
  || run.head_sha !== expectedSourceSha
  || run.repository?.full_name !== "groktopus/proprio"
  || run.head_repository?.full_name !== "groktopus/proprio") {
  fail("run must be a successful latest main-branch dispatch of the exact source SHA and attempt");
}
if (!Array.isArray(jobs) || !jobs.some(job => job.name === "Qualify the candidate digest in Compose"
  && job.status === "completed" && job.conclusion === "success")) {
  fail("the run has no successful Compose candidate qualification job");
}
if (metadataOnly) {
  console.log(`Verified qualification run metadata ${runId} attempt ${attempt}: ${expectedSourceSha}`);
  process.exit(0);
}

try {
  qualification = JSON.parse(readFileSync(qualificationPath, "utf8"));
} catch (error) {
  fail(`qualification record is unreadable JSON: ${error instanceof Error ? error.message : String(error)}`);
}

const qualificationShape = qualification && typeof qualification === "object" && !Array.isArray(qualification)
  ? Object.keys(qualification).sort().join(",") : "";
if (qualificationShape !== "attempt,digest,run_id,source_sha"
  && qualificationShape !== "attempt,digest,prior_digest,run_id,source_sha") {
  fail("qualification record has an unexpected shape");
}
if (!/^[0-9a-f]{40}$/.test(qualification.source_sha)
  || !Number.isSafeInteger(qualification.run_id) || qualification.run_id < 1
  || !Number.isSafeInteger(qualification.attempt) || qualification.attempt < 1
  || !/^sha256:[0-9a-f]{64}$/.test(qualification.digest)
  || Object.hasOwn(qualification, "prior_digest")
    && (typeof qualification.prior_digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(qualification.prior_digest)
      || qualification.prior_digest === qualification.digest)) {
  fail("qualification record has invalid source, run, attempt, or digest fields");
}
if (qualification.source_sha !== expectedSourceSha
  || qualification.run_id !== runId
  || qualification.attempt !== attempt
  || qualification.digest !== expectedDigest) {
  fail("qualification record does not match the requested source, run, attempt, and digest");
}

console.log(`Verified qualification run ${runId} attempt ${attempt}: ${expectedSourceSha} ${qualification.digest}`);
