import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(new URL("../../.github/workflows/stability-smoke.yml", import.meta.url), "utf8");

const runsExpensiveJobs = ({ eventName, action, baseChange }) =>
  eventName !== "pull_request" || action !== "edited" || baseChange !== null;

const smokeCheckName = ({ eventName, action, baseChange }) =>
  !runsExpensiveJobs({ eventName, action, baseChange }) ? "stability-metadata-edit" : "smoke";

const satisfiesRequiredSmoke = ({ name, sha }, testedSha) => name === "smoke" && sha === testedSha;

test("skips expensive lanes for title and body edits", () => {
  for (const changes of [{ title: { from: "old" } }, { body: { from: "old" } }]) {
    assert.equal(runsExpensiveJobs({ eventName: "pull_request", action: "edited", baseChange: changes.base ?? null }), false, JSON.stringify(changes));
  }
  assert.match(workflow, /METADATA_ONLY: \$\{\{ github\.event_name == 'pull_request' && github\.event\.action == 'edited' && github\.event\.changes\.base == null \}\}/);
  assert.match(workflow, /Pull-request title\/body edit only; the existing smoke result/);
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

  const gate = "github.repository == 'groktopus/proprio' &&\n      (github.event_name != 'pull_request' ||\n       github.event.action != 'edited' ||\n       github.event.changes.base != null)";
  assert.equal(workflow.match(new RegExp(gate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))?.length, 2);
});

test("keeps the required smoke aggregate runnable for metadata edits", () => {
  assert.match(workflow, /smoke:\n    name: >-/);
  assert.match(workflow, /if: \$\{\{ always\(\) && github\.repository == 'groktopus\/proprio' \}\}/);
  assert.match(workflow, /name: >-\n      \$\{\{ github\.event_name == 'pull_request' &&[\s\S]*?'stability-metadata-edit' \|\| 'smoke' \}\}/);
  assert.match(workflow, /if \[\[ \"\$METADATA_ONLY\" == true \]\]; then[\s\S]*?exit 0/);

  const metadataEvent = { eventName: "pull_request", action: "edited", baseChange: null };
  const normalEvent = { eventName: "pull_request", action: "synchronize", baseChange: null };
  assert.equal(smokeCheckName(metadataEvent), "stability-metadata-edit");
  assert.equal(smokeCheckName(normalEvent), "smoke");
  assert.equal(satisfiesRequiredSmoke({ name: smokeCheckName(metadataEvent), sha: "same-head" }, "same-head"), false);
  assert.equal(satisfiesRequiredSmoke({ name: "smoke", sha: "same-head" }, "same-head"), true);
  assert.equal(satisfiesRequiredSmoke({ name: "smoke", sha: "different-head" }, "same-head"), false);

  const gate = workflow.split("      - name: Require smoke tests and applicable qualification\n")[1]
    .split("        run: |\n")[1];
  const result = spawnSync("bash", ["-e", "-c", gate], {
    env: { ...process.env, METADATA_ONLY: "true", TESTED_SHA: "unchanged-head" },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
});
