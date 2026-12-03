import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { readExternalReleaseFile, testExternalReleaseContract } from "./test-external-release-contract.mjs";

// Pins the diagnostics wiring of the Docker leg of the release smoke.
//
// The smoke itself only runs post-merge, against a published artifact, so its
// own failures are the only signal it ever sends — and for a long time that
// signal arrived with no container logs attached: the workflow learned the
// container's name from the harness's output, which a failing harness never
// produced, and the harness ran the container with `--rm` so stopping it
// deleted the logs anyway. These assertions keep both halves fixed.

const repoRoot = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const scriptPath = join(repoRoot, "scripts", "docker-onboard-smoke.sh");
const bootstrapHelperPath = join(repoRoot, "scripts", "docker-onboard-smoke-bootstrap.sh");
const script = readFileSync(scriptPath, "utf8");
const bootstrapHelper = readFileSync(bootstrapHelperPath, "utf8");
const qualificationWorkflow = readFileSync(
  join(repoRoot, ".github", "workflows", "linux-source-qualification.yml"),
  "utf8",
);
const deployedAuditWorkflow = readFileSync(
  join(repoRoot, ".github", "workflows", "deployed-audit-reconstruction.yml"),
  "utf8",
);
function dockerSmokeJob() {
  const workflow = readExternalReleaseFile(".github/workflows/release-smoke.yml");
  return workflow.split(/^  smoke:$/m)[1] ?? "";
}

function runBootstrapWithStubs(t, { workspaceMode, hostDatabaseUrl = "" }) {
  const tempDir = mkdtempSync(join(tmpdir(), "proprio-onboard-bootstrap-test-"));
  const binDir = join(tempDir, "bin");
  mkdirSync(binDir);
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  const nodeLog = join(tempDir, "node-args.txt");
  const databaseLog = join(tempDir, "database-url.txt");
  const dockerLog = join(tempDir, "docker-args.txt");
  const inviteUrl = "https://localhost:3132/invite/pcp_bootstrap_fixture";
  const nodeStub = join(binDir, "node");
  const dockerStub = join(binDir, "docker");
  writeFileSync(
    nodeStub,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >"$BOOTSTRAP_NODE_LOG"\nprintf '%s\\n' "$DATABASE_URL" >"$BOOTSTRAP_DATABASE_LOG"\nprintf '%s\\n' '${inviteUrl}'\n`,
  );
  writeFileSync(
    dockerStub,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >"$BOOTSTRAP_DOCKER_LOG"\nprintf '%s\\n' '${inviteUrl}'\n`,
  );
  chmodSync(nodeStub, 0o755);
  chmodSync(dockerStub, 0o755);

  const result = spawnSync(
    "bash",
    ["-c", 'set -euo pipefail; source "$BOOTSTRAP_HELPER"; generate_bootstrap_invite_url'],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        BOOTSTRAP_HELPER: bootstrapHelperPath,
        BOOTSTRAP_NODE_LOG: nodeLog,
        BOOTSTRAP_DATABASE_LOG: databaseLog,
        BOOTSTRAP_DOCKER_LOG: dockerLog,
        REPO_ROOT: repoRoot,
        DATA_DIR: join(tempDir, "smoke data"),
        CONTAINER_NAME: "smoke-container",
        PROPRIO_VERSION: "0.3.0",
        PROPRIO_DEPLOYMENT_MODE: "authenticated",
        PROPRIO_DEPLOYMENT_EXPOSURE: "public",
        PROPRIO_PUBLIC_URL: "https://localhost:3132",
        SMOKE_BOOTSTRAP_CLI_FROM_WORKSPACE: workspaceMode ? "true" : "false",
        SMOKE_BOOTSTRAP_HOST_DATABASE_URL: hostDatabaseUrl,
      },
    },
  );

  return { databaseLog, dockerLog, inviteUrl, nodeLog, result };
}

test("smoke script is executable and parses", () => {
  accessSync(scriptPath, constants.X_OK);
  execFileSync("bash", ["-n", scriptPath]);
});

test("container name can be fixed by the caller", () => {
  // A name the caller chose is a name it still has when this script fails.
  assert.match(script, /CONTAINER_NAME="\$\{SMOKE_CONTAINER_NAME:-\$IMAGE_NAME\}"/);
  // And it is still sanitized into something Docker will accept.
  assert.match(script, /CONTAINER_NAME="\$\{CONTAINER_NAME\/\/\[\^a-zA-Z0-9_\.-\]\/-\}"/);
});

test("the container does not remove itself", () => {
  // `--rm` deletes the container the instant its process exits, so a crash
  // takes the logs with it before any cleanup can read them.
  assert.match(script, /^docker run -d \\$/m);
  assert.doesNotMatch(script, /docker run [^\n]*--rm/);
});

test("an optional disposable database URL reaches the smoke container", () => {
  assert.match(script, /SMOKE_DATABASE_URL="\$\{SMOKE_DATABASE_URL:-\}"/);
  assert.match(script, /if \[\[ -n "\$SMOKE_DATABASE_URL" \]\]; then/);
  assert.match(
    script,
    /DATABASE_RUN_ARGS=\(\s*--add-host "host\.docker\.internal:host-gateway"\s+-e "DATABASE_URL=\$SMOKE_DATABASE_URL"/,
  );
  assert.match(
    script,
    /\$\{DATABASE_RUN_ARGS\[@\]\+"\$\{DATABASE_RUN_ARGS\[@\]\}"\}/,
  );
});

test("an optional in-container runner API URL reaches the smoke container", () => {
  assert.match(script, /SMOKE_PROPRIO_API_URL="\$\{SMOKE_PROPRIO_API_URL:-\}"/);
  assert.match(script, /PROPRIO_API_RUN_ARGS=\(\)/);
  assert.match(script, /if \[\[ -n "\$SMOKE_PROPRIO_API_URL" \]\]; then[\s\S]*?PROPRIO_API_RUN_ARGS=\(-e "PROPRIO_API_URL=\$SMOKE_PROPRIO_API_URL"\)/);
  assert.match(
    script,
    /\$\{PROPRIO_API_RUN_ARGS\[@\]\+"\$\{PROPRIO_API_RUN_ARGS\[@\]\}"\}/,
  );
});

test("managed audit export scope passes only paired smoke settings to the container", () => {
  assert.match(script, /SMOKE_MANAGED_AUDIT_SOURCE_EPOCH="\$\{SMOKE_MANAGED_AUDIT_SOURCE_EPOCH:-\}"/);
  assert.match(script, /SMOKE_MANAGED_AUDIT_CAPTURE_FROM="\$\{SMOKE_MANAGED_AUDIT_CAPTURE_FROM:-\}"/);
  assert.match(script, /MANAGED_AUDIT_RUN_ARGS=\(\)/);
  assert.match(script, /if \[\[ -n "\$SMOKE_MANAGED_AUDIT_SOURCE_EPOCH" \|\| -n "\$SMOKE_MANAGED_AUDIT_CAPTURE_FROM" \]\]; then/);
  assert.match(script, /managed audit source epoch and capture start must be set together/);
  assert.match(script, /-e "PROPRIO_MANAGED_AUDIT_SOURCE_EPOCH=\$SMOKE_MANAGED_AUDIT_SOURCE_EPOCH"/);
  assert.match(script, /-e "PROPRIO_MANAGED_AUDIT_CAPTURE_FROM=\$SMOKE_MANAGED_AUDIT_CAPTURE_FROM"/);
  assert.match(script, /\$\{MANAGED_AUDIT_RUN_ARGS\[@\]\+"\$\{MANAGED_AUDIT_RUN_ARGS\[@\]\}"\}/);
  assert.match(deployedAuditWorkflow, /Configure run-scoped managed audit export window[\s\S]*?SMOKE_MANAGED_AUDIT_SOURCE_EPOCH=[\s\S]*?SMOKE_MANAGED_AUDIT_CAPTURE_FROM=/);
});

test("deployed audit uses the trusted launcher and verifies its internal API URL", () => {
  assert.match(deployedAuditWorkflow, /Build the exact candidate production image[\s\S]*?Use the trusted smoke launcher[\s\S]*?cp "\$GITHUB_WORKSPACE\/scripts\/docker-onboard-smoke\.sh" "\$RUNNER_TEMP\/candidate-source\/scripts\/docker-onboard-smoke\.sh"/);
  assert.match(deployedAuditWorkflow, /SMOKE_PROPRIO_API_URL: http:\/\/127\.0\.0\.1:3100/);
  assert.match(deployedAuditWorkflow, /Verify deployed runner and public API URLs[\s\S]*?printenv PROPRIO_API_URL[\s\S]*?printenv PROPRIO_PUBLIC_URL[\s\S]*?\/api\/health/);
  assert.match(deployedAuditWorkflow, /PROPRIO_MANAGED_AUDIT_SOURCE_EPOCH=\$\{sourceEpoch\}/);
  assert.match(deployedAuditWorkflow, /PROPRIO_MANAGED_AUDIT_CAPTURE_FROM=\$\{captureFrom\}/);
});

test("the smoke container gets a generated test-only auth secret", () => {
  assert.match(
    script,
    /SMOKE_AUTH_SECRET="\$\{SMOKE_AUTH_SECRET:-\$\(node -e 'process\.stdout\.write\(require\("node:crypto"\)\.randomBytes\(32\)\.toString\("hex"\)\)'\)\}"/,
  );
  assert.match(script, /-e "BETTER_AUTH_SECRET=\$SMOKE_AUTH_SECRET"/);
  assert.doesNotMatch(script, /BETTER_AUTH_SECRET="\$\{BETTER_AUTH_SECRET:-/);
});

test("the onboarding fixture binds browser auth to the first-admin bootstrap user", () => {
  const onboardingSpec = readFileSync(
    join(repoRoot, "tests", "e2e", "onboarding-inference-compose.spec.ts"),
    "utf8",
  );
  assert.match(script, /SMOKE_BOOTSTRAP_USER_ID="\$session_user_id"/);
  assert.match(script, /session_user_id" != "\$accepted_user_id/);
  assert.match(script, /SMOKE_BOOTSTRAP_USER_ID=%q/);
  assert.match(script, /api\/cli-auth\/me/);
  assert.match(script, /access_is_instance_admin" != "true/);
  assert.match(onboardingSpec, /headers: \{ origin: baseOrigin \}/);
  assert.equal((onboardingSpec.match(/page\.request\.post\(/g) ?? []).length, 1);
  assert.match(onboardingSpec, /session\.user\?\.id\)\.toBe\(bootstrapUserId\)/);
  assert.match(onboardingSpec, /isInstanceAdmin: true/);
  assert.ok(
    onboardingSpec.indexOf("expect(access).toMatchObject({ userId: bootstrapUserId, isInstanceAdmin: true })")
      < onboardingSpec.indexOf("const companyResponse = await sameOriginPost"),
    "the browser instance-admin authority must be checked before company creation",
  );
});

test("the Codex onboarding fixture trusts the local OpenAI validation mock", () => {
  const onboardingSpec = readFileSync(
    join(repoRoot, "tests", "e2e", "onboarding-inference-compose.spec.ts"),
    "utf8",
  );
  assert.match(script, /SMOKE_PROVIDER_MOCK" == "true" \|\| "\$SMOKE_ONBOARDING_CODEX_FIXTURE" == "true/);
  assert.match(script, /SMOKE_ONBOARDING_CODEX_FIXTURE" == "true"[\s\S]*?--add-host "api\.openai\.com:\$mock_ip"/);
  assert.match(script, /subjectAltName=DNS:api\.anthropic\.com,DNS:api\.openai\.com/);
  assert.match(script, /-e NODE_EXTRA_CA_CERTS=\/provider-mock\/ca\.pem/);
  assert.match(onboardingSpec, /synthetic key is validated by the local OpenAI endpoint mock/);
  assert.match(onboardingSpec, /inference is handled by the controlled Codex fixture/);
});

test("the opt-in public onboarding job provisions disposable PostgreSQL", () => {
  const [job = "", sourceAndRunnerJob = ""] = qualificationWorkflow
    .split(/^  onboarding-compose-acceptance:$/m)[1]
    ?.split(/^  source-and-runner:$/m) ?? [];
  assert.match(job, /services:\s+postgres:/);
  assert.match(job, /image: postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73/);
  assert.match(job, /--health-cmd "pg_isready -h 127\.0\.0\.1 -U proprio -d proprio"/);
  assert.match(job, /5432:5432/);
  assert.match(job, /SMOKE_DATABASE_URL: postgres:\/\/proprio:compose-smoke-password@host\.docker\.internal:5432\/proprio/);
  assert.match(job, /SMOKE_BOOTSTRAP_CLI_FROM_WORKSPACE: 'true'/);
  assert.match(job, /SMOKE_BOOTSTRAP_HOST_DATABASE_URL: postgres:\/\/proprio:compose-smoke-password@127\.0\.0\.1:5432\/proprio/);
  assert.match(job, /SMOKE_PROVIDER_MOCK: 'false'/);
  assert.match(sourceAndRunnerJob, /inputs\.onboarding_compose_acceptance/);
});

test("the qualification bootstrap uses the CLI from the checked-out workspace", () => {
  assert.match(script, /docker-onboard-smoke-bootstrap\.sh/);
  assert.match(bootstrapHelper, /node "\$REPO_ROOT\/cli\/node_modules\/tsx\/dist\/cli\.mjs"/);
  assert.match(bootstrapHelper, /"\$REPO_ROOT\/cli\/src\/index\.ts" auth bootstrap-ceo/);
  assert.match(bootstrapHelper, /DATABASE_URL=\$SMOKE_BOOTSTRAP_HOST_DATABASE_URL/);
  assert.match(
    qualificationWorkflow,
    /Retain onboarding Compose diagnostics[\s\S]*?if: always\(\)[\s\S]*?onboarding-compose\.log/,
  );
});

test("workspace bootstrap invokes the checked-out CLI with runner PostgreSQL", (t) => {
  const hostDatabaseUrl = "postgres://proprio:test-password@127.0.0.1:5432/proprio";
  const { databaseLog, inviteUrl, nodeLog, result } = runBootstrapWithStubs(t, {
    workspaceMode: true,
    hostDatabaseUrl,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), inviteUrl);
  assert.equal(readFileSync(databaseLog, "utf8").trim(), hostDatabaseUrl);
  assert.deepEqual(readFileSync(nodeLog, "utf8").trim().split("\n"), [
    join(repoRoot, "cli", "node_modules", "tsx", "dist", "cli.mjs"),
    join(repoRoot, "cli", "src", "index.ts"),
    "auth",
    "bootstrap-ceo",
    "--base-url",
    "https://localhost:3132",
  ]);
});

test("workspace bootstrap fails before invoking the CLI without runner PostgreSQL", (t) => {
  const { nodeLog, result } = runBootstrapWithStubs(t, { workspaceMode: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /workspace CLI requires SMOKE_BOOTSTRAP_HOST_DATABASE_URL/);
  assert.equal(existsSync(nodeLog), false);
});

test("container bootstrap fallback remains active when workspace mode is disabled", (t) => {
  const { dockerLog, inviteUrl, nodeLog, result } = runBootstrapWithStubs(t, { workspaceMode: false });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), inviteUrl);
  const dockerArgs = readFileSync(dockerLog, "utf8");
  assert.match(dockerArgs, /exec[\s\S]*smoke-container[\s\S]*npx --yes "proprio@\$\{PROPRIO_VERSION\}" auth bootstrap-ceo/);
  assert.equal(existsSync(nodeLog), false);
});

test("the public onboarding fixture uses a trusted local HTTPS proxy", () => {
  const job = qualificationWorkflow
    .split(/^  onboarding-compose-acceptance:$/m)[1]
    ?.split(/^  source-and-runner:$/m)[0] ?? "";
  assert.match(job, /PROPRIO_DEPLOYMENT_EXPOSURE: public/);
  assert.match(job, /PROPRIO_PUBLIC_URL: https:\/\/localhost:3132/);
  assert.match(job, /onboarding-test-ca\.crt/);
  assert.match(job, /update-ca-certificates/);
  assert.match(job, /libnss3-tools/);
  assert.match(job, /certutil -N --empty-password -d \"sql:\$HOME\/.pki\/nssdb\"/);
  assert.match(job, /certutil -A -d \"sql:\$HOME\/.pki\/nssdb\"[\s\S]*?-n proprio-onboarding-test[\s\S]*?-t \"C,,\"[\s\S]*?-i \"\$RUNNER_TEMP\/onboarding-test-ca\.crt\"/);
  assert.match(job, /Run authenticated Compose onboarding acceptance[\s\S]*?pnpm exec playwright test/);
  const nssCleanupStart = job.indexOf("name: Remove Chromium NSS trust");
  const nssCleanupEnd = job.indexOf("name: Retain onboarding Compose diagnostics");
  const nssCleanup = job.slice(nssCleanupStart, nssCleanupEnd);
  assert.match(nssCleanup, /if: always\(\)/);
  assert.match(nssCleanup, /certutil -D -d "\$database" -n proprio-onboarding-test/);
  assert.match(nssCleanup, /The disposable Chromium CA remains trusted after cleanup/);
  assert.doesNotMatch(job, /certutil -D[^\n]*\|\|\s*true/);
  const caImport = job.indexOf("certutil -A -d");
  const playwright = job.indexOf("pnpm exec playwright test");
  const caCleanup = job.indexOf("certutil -D -d");
  assert.ok(caImport >= 0 && caImport < playwright, "Chromium must trust the disposable CA before browser tests run");
  assert.ok(caCleanup > playwright, "the disposable CA must be removed after browser tests run");
  assert.match(job, /scripts\/onboarding-test-https-proxy\.mjs/);
  assert.match(job, /SMOKE_HTTPS_PROXY_KEY:/);
  assert.match(job, /NODE_EXTRA_CA_CERTS: \$\{\{ runner\.temp \}\}\/onboarding-test-ca\.crt/);
  assert.match(job, /Remove temporary HTTPS trust and proxy[\s\S]*?if: always\(\)/);
  assert.match(job, /onboarding-test-ca\.key[\s\S]*onboarding-localhost\.key[\s\S]*onboarding-localhost\.csr/);
  assert.doesNotMatch(job, /ignoreHTTPSErrors|--ignore-certificate-errors|rejectUnauthorized:\s*false/);
});

test("the HTTPS test proxy forwards only to loopback without disabling TLS checks", () => {
  const proxy = readFileSync(join(repoRoot, "scripts", "onboarding-test-https-proxy.mjs"), "utf8");
  assert.match(proxy, /createServer\(/);
  assert.match(proxy, /host: "127\.0\.0\.1"/);
  assert.match(proxy, /"x-forwarded-proto": "https"/);
  assert.match(proxy, /incoming\.url === "\/__proxy_health"/);
  assert.doesNotMatch(proxy, /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED/);
});

test("cleanup dumps the container logs before it tears the container down", () => {
  const cleanup = script.match(/^cleanup\(\) \{$[\s\S]*?^\}$/m)?.[0];
  assert.ok(cleanup, "cleanup() must exist");
  const dumpAt = cleanup.indexOf("dump_container_logs");
  const stopAt = cleanup.indexOf("docker stop");
  const removeAt = cleanup.indexOf("docker rm");
  assert.ok(dumpAt !== -1, "cleanup() must dump the container logs");
  assert.ok(stopAt !== -1, "cleanup() must still stop the container");
  assert.ok(
    removeAt !== -1,
    "cleanup() must remove the container now that it no longer removes itself",
  );
  assert.ok(
    dumpAt < stopAt && dumpAt < removeAt,
    "cleanup() must dump the logs before the teardown, or the teardown deletes them first",
  );
});

test("the log dump has a destination, and callers are told where it is", () => {
  assert.match(script, /SMOKE_LOG_FILE="\$\{SMOKE_LOG_FILE:-/);
  assert.match(script, /docker logs "\$CONTAINER_NAME" >"\$SMOKE_LOG_FILE"/);
  assert.match(script, /printf 'SMOKE_LOG_FILE=%q\\n' "\$SMOKE_LOG_FILE"/);
});

test("the log dump starts empty on every run", () => {
  // A caller that reuses one path — the default does, for a fixed container
  // name — must not be handed the previous run's logs as this run's evidence
  // when this run fails before a container exists.
  const truncateAt = script.search(/^\s*: >"\$SMOKE_LOG_FILE"/m);
  const dumpAt = script.indexOf("dump_container_logs() {");
  assert.ok(truncateAt !== -1, "the script must truncate SMOKE_LOG_FILE at startup");
  assert.ok(
    truncateAt < dumpAt,
    "the truncation must happen before anything can write the dump",
  );
});

testExternalReleaseContract("workflow fixes the container name before the harness runs", () => {
  const dockerJob = dockerSmokeJob();
  assert.match(dockerJob, /^    env:$/m);
  assert.match(dockerJob, /SMOKE_CONTAINER_NAME: release-smoke-onboard/);
  // Reading the name back out of the harness is the defect: a step that only
  // learns it on success cannot use it on failure.
  assert.doesNotMatch(dockerJob, /echo "SMOKE_CONTAINER_NAME=/);
  assert.match(dockerJob, /SMOKE_LOG_FILE="\$\{\{ runner\.temp \}\}\/docker-onboard-smoke\.log"/);
});

testExternalReleaseContract("workflow captures and uploads the logs unconditionally", () => {
  const dockerJob = dockerSmokeJob();
  const capture = dockerJob.split("- name: Capture Docker logs")[1] ?? "";
  assert.ok(capture, "the Capture Docker logs step must exist");
  assert.match(capture.split("- name:")[0], /if: always\(\)/);
  // No guard that a failing launch would leave false.
  assert.doesNotMatch(
    capture.split("- name:")[0],
    /\[\[ -n "\$\{SMOKE_CONTAINER_NAME:-\}" \]\]/,
  );

  const upload = dockerJob.split("- name: Upload diagnostics")[1] ?? "";
  assert.ok(upload, "the Upload diagnostics step must exist");
  assert.match(upload, /docker-onboard-smoke\.log/);
  assert.match(upload, /if-no-files-found: error/);
  // The metadata path is a literal, not a variable a failed launch never set.
  assert.doesNotMatch(upload, /\$\{\{ env\.SMOKE_METADATA_FILE \}\}/);
});
