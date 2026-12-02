import { stdin, stdout } from "node:process";
import { pathToFileURL } from "node:url";

const candidateSha = /^[a-f0-9]{40}$/;
const repositoryName = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;
const branchRef = /^refs\/heads\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const utcTimestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const checkFreshnessMs = 7 * 24 * 60 * 60 * 1000;
const terminalCheckFailures = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale"]);
const checkIdentity = ({ name, appId }) => JSON.stringify([name, appId]);

function utcTimestamp(value) {
  if (typeof value !== "string" || !utcTimestampPattern.test(value)) return NaN;
  const timestamp = new Date(value);
  const canonical = value.length === 20 ? `${value.slice(0, -1)}.000Z` : value;
  return Number.isFinite(timestamp.getTime()) && timestamp.toISOString() === canonical ? timestamp.getTime() : NaN;
}

function isCurrentEvidence(evidence, candidate, acceptedEvidence) {
  const attemptId = acceptedEvidence?.attemptId;
  if (!evidence || typeof attemptId !== "string" || !attemptId.trim() || evidence.attemptId !== attemptId ||
    evidence.requestId !== candidate.requestId ||
    evidence.repository !== candidate.repository || evidence.sha !== candidate.sha) return false;
  const observedAt = utcTimestamp(evidence.observedAt);
  const receivedAt = utcTimestamp(acceptedEvidence.receivedAt);
  return observedAt >= utcTimestamp(candidate.requestedAt) &&
    observedAt <= receivedAt && receivedAt <= utcTimestamp(candidate.deadline);
}

function couldMatchCheck(run, check, sha) {
  const name = run?.name;
  const appId = run?.appId;
  const headSha = run?.headSha;
  if (typeof name === "string" && name.trim() && name !== check.name) return false;
  if (Number.isSafeInteger(appId) && appId > 0 && appId !== check.appId) return false;
  return typeof headSha !== "string" || !candidateSha.test(headSha) || headSha === sha;
}

function validateCandidate(candidate) {
  if (!candidate || typeof candidate.requestId !== "string" || !candidate.requestId.trim() ||
    typeof candidate.repository !== "string" || !repositoryName.test(candidate.repository) ||
    typeof candidate.targetRef !== "string" || !branchRef.test(candidate.targetRef) ||
    candidate.targetRef.includes("..") || candidate.targetRef.split("/").some(part => part.startsWith(".") || part.endsWith(".lock")) ||
    candidate.targetRef.endsWith(".") ||
    typeof candidate.sha !== "string" || !candidateSha.test(candidate.sha)) {
    throw new Error("A request ID, canonical owner/repository, full target branch ref, and exact commit SHA are required");
  }
  const start = utcTimestamp(candidate.requestedAt);
  const end = utcTimestamp(candidate.deadline);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    throw new Error("The request timestamp and deadline must define a valid time window");
  }
}

// The caller supplies observations from its read-only repository/CI sources.
// An agent's label or prose is never accepted as a check conclusion.
export function evaluateReleaseReadiness({ candidate, repositoryEvidence, checkEvidence, checkListingComplete, checkRunFilter, requestState }) {
  validateCandidate(candidate);
  if (requestState === "stopped" || requestState === "superseded") return { disposition: "withheld", missing: [], failed: [] };
  if (requestState !== "active") throw new Error("An authoritative active, stopped or superseded request state is required");

  const missing = [];
  const failed = [];
  const acceptedEvidence = candidate.acceptedEvidence;
  if (!isCurrentEvidence(repositoryEvidence, candidate, acceptedEvidence?.repository) ||
    repositoryEvidence.status !== "reviewed") {
    missing.push("repository_review");
  }
  const rulesets = checkEvidence?.policySources?.rulesets;
  const classic = checkEvidence?.policySources?.classic;
  if (!isCurrentEvidence(checkEvidence, candidate, acceptedEvidence?.requiredChecks) ||
    checkEvidence.targetRef !== candidate.targetRef ||
    checkEvidence.policyStatus !== "verified" || rulesets?.targetRef !== candidate.targetRef ||
    classic?.targetRef !== candidate.targetRef || !Array.isArray(rulesets.requiredChecks) ||
    !Array.isArray(rulesets.unsupportedCiRules) ||
    rulesets.unsupportedCiRules.some(rule => typeof rule !== "string" || !rule.trim()) ||
    !Array.isArray(classic.requiredChecks) ||
    !Array.isArray(checkEvidence.checkRuns)) {
    missing.push("required_check_policy");
    return { disposition: "unverified", missing, failed };
  }
  missing.push(...rulesets.unsupportedCiRules.map(rule => `required_ci_rule:${rule}`));
  if (checkListingComplete !== true || checkRunFilter !== "all") {
    missing.push("check_run_listing");
    return { disposition: "unverified", missing, failed };
  }
  const { legacyStatusContexts, legacyStatusListingComplete } = checkEvidence;
  const legacyListingVerified = legacyStatusListingComplete === true && Array.isArray(legacyStatusContexts) &&
    legacyStatusContexts.every(context => typeof context === "string" && context.trim());
  if (!legacyListingVerified) {
    missing.push("commit_status_listing");
  }

  const requirements = [...rulesets.requiredChecks, ...classic.requiredChecks];
  if (requirements.length === 0 || requirements.some(row => !row || typeof row.name !== "string" || !row.name.trim() ||
    !Number.isSafeInteger(row.appId) || row.appId < 1 ||
    (row.allowNeutral !== undefined && typeof row.allowNeutral !== "boolean") ||
    (row.allowSkipped !== undefined && typeof row.allowSkipped !== "boolean"))) {
    missing.push("required_check_policy");
    return { disposition: "unverified", missing, failed };
  }
  const required = new Map();
  for (const check of requirements) {
    const identity = checkIdentity(check);
    const previous = required.get(identity);
    required.set(identity, previous ? { ...check,
      allowNeutral: previous.allowNeutral === true && check.allowNeutral === true,
      allowSkipped: previous.allowSkipped === true && check.allowSkipped === true,
    } : check);
  }
  const legacyContexts = legacyListingVerified ? new Set(legacyStatusContexts) : new Set();
  const observedAt = utcTimestamp(checkEvidence.observedAt);
  for (const [identity, check] of required) {
    const matches = checkEvidence.checkRuns.filter(run => couldMatchCheck(run, check, candidate.sha));
    const [run] = matches;
    const completedAt = utcTimestamp(run?.completedAt);
    if (matches.length !== 1 || !run || run.headSha !== candidate.sha ||
      checkIdentity(run) !== identity || run.status !== "completed" ||
      !(completedAt <= observedAt && completedAt >= observedAt - checkFreshnessMs)) {
      missing.push(identity);
      continue;
    }
    if (run.conclusion === "success" ||
      (run.conclusion === "neutral" && check.allowNeutral) ||
      (run.conclusion === "skipped" && check.allowSkipped)) {
      if (legacyContexts.has(check.name)) missing.push(identity);
      continue;
    }
    if (terminalCheckFailures.has(run.conclusion)) failed.push(identity);
    else missing.push(identity);
  }

  return {
    disposition: failed.length > 0 ? "not_ready" : missing.length > 0 ? "unverified" : "ready",
    missing,
    failed,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    stdin.setEncoding("utf8");
    let body = "";
    for await (const chunk of stdin) {
      body += chunk;
      if (body.length > 1_000_000) throw new Error("Pilot evidence exceeds 1,000,000 characters");
    }
    stdout.write(`${JSON.stringify(evaluateReleaseReadiness(JSON.parse(body)))}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "Invalid readiness evidence"}\n`);
    process.exitCode = 1;
  }
}
