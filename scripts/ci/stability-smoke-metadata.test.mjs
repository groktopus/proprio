import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";

const workflow = readFileSync(new URL("../../.github/workflows/stability-smoke.yml", import.meta.url), "utf8");
const workflowConfig = parse(workflow);
const normalized = value => value.replace(/\s+/g, " ").trim();
const smokeNameExpression = normalized(workflowConfig.jobs.smoke.name);
const testedShaExpression = normalized(workflowConfig.env.TESTED_SHA);
const expensiveJobIf = normalized(workflowConfig.jobs["route-durable-work"].if);
const smokeStep = workflowConfig.jobs.smoke.steps[0];

const runsExpensiveJobs = ({ eventName, action, baseChange }) =>
  eventName !== "pull_request" || action !== "edited" || baseChange !== null;

const smokeCheckName = ({ eventName, action, baseChange }) =>
  !runsExpensiveJobs({ eventName, action, baseChange }) ? "stability-metadata-edit" : "smoke";

const satisfiesRequiredSmoke = ({ name, sha }, testedSha) => name === "smoke" && sha === testedSha;
const testedShaForEvent = ({ pullRequestHeadSha, githubSha }) => pullRequestHeadSha || githubSha;

test("skips expensive lanes for title and body edits", () => {
  for (const changes of [{ title: { from: "old" } }, { body: { from: "old" } }]) {
    assert.equal(runsExpensiveJobs({ eventName: "pull_request", action: "edited", baseChange: changes.base ?? null }), false, JSON.stringify(changes));
  }
  assert.equal(normalized(workflowConfig.jobs.smoke.steps[0].env.METADATA_ONLY), "${{ github.event_name == 'pull_request' && github.event.action == 'edited' && github.event.changes.base == null }}");
  assert.match(smokeStep.run, /Pull-request title\/body edit only; the existing smoke result/);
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
    assert.equal(smokeCheckName(event), "smoke", JSON.stringify(event));
  }

  assert.equal(expensiveJobIf, "github.repository == 'groktopus/proprio' && (github.event_name != 'pull_request' || github.event.action != 'edited' || github.event.changes.base != null)");
  assert.equal(normalized(workflowConfig.jobs["stability-checks"].if), expensiveJobIf);
});

test("keeps the required smoke aggregate runnable for metadata edits", () => {
  assert.equal(normalized(workflowConfig.jobs.smoke.if), "${{ always() && github.repository == 'groktopus/proprio' }}");
  assert.equal(smokeNameExpression, "${{ github.event_name == 'pull_request' && github.event.action == 'edited' && github.event.changes.base == null && 'stability-metadata-edit' || 'smoke' }}");
  assert.match(smokeStep.run, /if \[\[ \"\$METADATA_ONLY\" == true \]\]; then[\s\S]*?exit 0/);

  const metadataEvent = { eventName: "pull_request", action: "edited", baseChange: null };
  const normalEvent = { eventName: "pull_request", action: "synchronize", baseChange: null };
  assert.equal(smokeCheckName(metadataEvent), "stability-metadata-edit");
  assert.equal(smokeCheckName(normalEvent), "smoke");
  assert.equal(satisfiesRequiredSmoke({ name: smokeCheckName(metadataEvent), sha: "same-head" }, "same-head"), false);
  assert.equal(satisfiesRequiredSmoke({ name: "smoke", sha: "same-head" }, "same-head"), true);
  assert.equal(satisfiesRequiredSmoke({ name: "smoke", sha: "different-head" }, "same-head"), false);

  assert.equal(testedShaExpression, "${{ github.event.pull_request.head.sha || github.sha }}");
  assert.equal(testedShaExpression.includes("github.event.pull_request.head.sha"), true);
  assert.equal(testedShaExpression.includes("github.sha"), true);
  assert.equal(testedShaForEvent({ pullRequestHeadSha: "pr-head", githubSha: "event-sha" }), "pr-head");
  assert.equal(testedShaForEvent({ pullRequestHeadSha: "", githubSha: "merge-group-sha" }), "merge-group-sha");

  const result = spawnSync("bash", ["-e", "-c", smokeStep.run], {
    env: { ...process.env, METADATA_ONLY: "true", TESTED_SHA: "unchanged-head" },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
});
