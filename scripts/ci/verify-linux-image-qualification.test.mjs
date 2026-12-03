import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const command = fileURLToPath(new URL("./verify-linux-image-qualification.mjs", import.meta.url));
const workflow = fileURLToPath(new URL("../../.github/workflows/linux-image-release.yml", import.meta.url));
const sourceSha = "c".repeat(40);
const digest = `sha256:${"a".repeat(64)}`;
const run = () => ({
  id: 123456,
  path: ".github/workflows/linux-image-release.yml",
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "success",
  run_attempt: 2,
  head_branch: "main",
  head_sha: sourceSha,
  repository: { full_name: "groktopus/proprio" },
  head_repository: { full_name: "groktopus/proprio" },
});
const jobs = () => [{ name: "Qualify the candidate digest in Compose", status: "completed", conclusion: "success" }];
const metadata = () => ({ source_sha: sourceSha, run_id: 123456, attempt: 2, digest });

function verify(t, { runValue = run(), jobsValue = jobs(), metadataValue = metadata(), env = {} } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "proprio-image-qualification-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const paths = ["run.json", "jobs.json", "qualification.json"].map(name => path.join(dir, name));
  for (const [index, value] of [runValue, jobsValue, metadataValue].entries()) {
    writeFileSync(paths[index], JSON.stringify(value));
  }
  return spawnSync(process.execPath, [command, ...paths], {
    encoding: "utf8",
    env: {
      ...process.env,
      QUALIFICATION_RUN_ID: "123456",
      QUALIFICATION_ATTEMPT: "2",
      SOURCE_SHA: sourceSha,
      CANDIDATE_DIGEST: digest,
      ...env,
    },
  });
}

test("accepts only a successful exact main qualification attempt and its tested digest", t => {
  const result = verify(t);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /123456 attempt 2/);
});

test("accepts the exact writer shape when a prior image digest is present", t => {
  const priorDigest = `sha256:${"b".repeat(64)}`;
  const result = verify(t, { metadataValue: { ...metadata(), prior_digest: priorDigest } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("rejects qualification evidence from a different source, ref, workflow, run, or attempt", t => {
  const cases = [
    { ...run(), id: 654321 },
    { ...run(), path: ".github/workflows/other.yml" },
    { ...run(), event: "push" },
    { ...run(), status: "in_progress", conclusion: null },
    { ...run(), conclusion: "failure" },
    { ...run(), run_attempt: 1 },
    { ...run(), head_branch: "release" },
    { ...run(), head_sha: "d".repeat(40) },
    { ...run(), head_repository: { full_name: "fork/proprio" } },
  ];
  for (const runValue of cases) assert.notEqual(verify(t, { runValue }).status, 0);
});

test("requires a successful Compose qualification job", t => {
  assert.notEqual(verify(t, { jobsValue: [] }).status, 0);
  assert.notEqual(verify(t, { jobsValue: [{ ...jobs()[0], conclusion: "failure" }] }).status, 0);
});

test("requires the qualification record digest to match the selected candidate", t => {
  assert.notEqual(verify(t, { metadataValue: { ...metadata(), digest: `sha256:${"b".repeat(64)}` } }).status, 0);
});

test("requires every qualification record identity field to match", t => {
  for (const field of ["source_sha", "run_id", "attempt"]) {
    const value = { ...metadata(), [field]: field === "source_sha" ? "d".repeat(40) : 999999 };
    assert.notEqual(verify(t, { metadataValue: value }).status, 0, field);
  }
});

test("accepts only a valid optional prior digest and exact four- or five-key shape", t => {
  for (const prior_digest of [null, "", 123, digest, "sha512:" + "b".repeat(64), `sha256:${"B".repeat(64)}`]) {
    assert.notEqual(verify(t, { metadataValue: { ...metadata(), prior_digest } }).status, 0, String(prior_digest));
  }
  assert.notEqual(verify(t, { metadataValue: { ...metadata(), unexpected: true } }).status, 0);
  assert.notEqual(verify(t, { metadataValue: { ...metadata(), prior_digest: digest, unexpected: true } }).status, 0);
});

test("validates run metadata without reading a qualification artifact", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "proprio-image-qualification-metadata-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runPath = path.join(dir, "run.json");
  const jobsPath = path.join(dir, "jobs.json");
  writeFileSync(runPath, JSON.stringify({ ...run(), head_sha: "d".repeat(40) }));
  writeFileSync(jobsPath, JSON.stringify(jobs()));
  const result = spawnSync(process.execPath, [command, "--validate-run", runPath, jobsPath], {
    encoding: "utf8",
    env: {
      ...process.env,
      QUALIFICATION_RUN_ID: "123456",
      QUALIFICATION_ATTEMPT: "2",
      SOURCE_SHA: sourceSha,
      CANDIDATE_DIGEST: digest,
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /exact source SHA/);
});

test("checks run metadata before requesting the qualification artifact", () => {
  const source = readFileSync(workflow, "utf8");
  const promotionStep = source.match(/- name: Verify the exact prior qualification[\s\S]*?(?=\n      - name:|\n  [a-z_]+:|$)/)?.[0];
  assert.ok(promotionStep, "promotion verification step exists");
  const validateRun = promotionStep.indexOf("verify-linux-image-qualification.mjs --validate-run");
  const artifactLookup = promotionStep.indexOf("/artifacts?per_page=100");
  assert.ok(validateRun >= 0, "metadata-only verifier call exists");
  assert.ok(artifactLookup > validateRun, "artifact lookup follows metadata validation");
  assert.match(promotionStep, /artifact_name="linux-image-qualification-\$QUALIFICATION_ATTEMPT"/);
  assert.match(promotionStep, /size_in_bytes/);
  assert.match(promotionStep, /-le 65536/);
  assert.match(promotionStep, /qualification\.json/);
  assert.doesNotMatch(promotionStep, /linux-image-build-/);
  assert.doesNotMatch(promotionStep, /unzip -q .* -d/);
  const promoteStep = source.match(/- name: Promote only the matching signed digest[\s\S]*?(?=\n      - name:|\n  [a-z_]+:|$)/)?.[0];
  assert.ok(promoteStep, "promotion step exists");
  assert.match(promoteStep, /qualified_digest=.*qualification\.json/);
  assert.match(promoteStep, /promote-linux-image\.sh "\$SOURCE_SHA" "\$CANDIDATE_DIGEST" "\$qualified_digest"/);
  assert.doesNotMatch(promoteStep, /promote-linux-image\.sh "\$SOURCE_SHA" "\$CANDIDATE_DIGEST" "\$CANDIDATE_DIGEST"/);
});

test("rejects malformed exact-candidate inputs", t => {
  assert.notEqual(verify(t, { env: { QUALIFICATION_ATTEMPT: "0" } }).status, 0);
  assert.notEqual(verify(t, { env: { SOURCE_SHA: "not-a-sha" } }).status, 0);
  assert.notEqual(verify(t, { env: { CANDIDATE_DIGEST: "latest" } }).status, 0);
});
