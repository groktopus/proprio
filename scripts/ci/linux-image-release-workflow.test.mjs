import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(new URL("../../.github/workflows/linux-image-release.yml", import.meta.url), "utf8");
const qualification = readFileSync(new URL("./qualify-linux-image-provider-pack.mjs", import.meta.url), "utf8");
const qualificationUtils = readFileSync(new URL("./provider-pack-qualification-utils.mjs", import.meta.url), "utf8");

test("Linux image provider-pack qualification is opt-in and pins only the checked-out revision", () => {
  assert.match(workflow, /build_provider_pack:\n\s+description:.*#412[\s\S]*?type: boolean\n\s+default: false/);
  assert.match(workflow, /build_args=\(\)\n\s+if \[\[ "\$BUILD_PROVIDER_PACK" == "true" \]\]; then\n\s+build_args\+=\(--build-arg "PROPRIO_BUILD_COMMIT=\$GITHUB_SHA"\)\n\s+fi/);
  assert.ok(workflow.includes('            "${build_args[@]}" .'));
  assert.doesNotMatch(workflow, /inputs\.[A-Za-z0-9_]*sha|inputs\.[A-Za-z0-9_]*commit/i);
  assert.match(workflow, /if \[\[ "\$BUILD_PROVIDER_PACK" == "true" \]\]; then\n\s+docker run[\s\S]*?qualify-linux-image-provider-pack\.mjs "\$GITHUB_SHA"/);
  assert.match(workflow, /src=\$PWD\/packages\/proprio-runner\/acpx-profiles\.json/);
  assert.match(workflow, /src=\$PWD\/packages\/proprio-runner\/src\/drivers\/acpx\/pi-closure-pins\.ts/);
  assert.match(qualification, /runnerSourceRevision, expectedRevision/);
  assert.match(qualification, /hashTree\(piRoot, providerPackRoot\), pi\.sha256/);
  assert.match(qualification, /assertNativeClosureDigest\(piRuntimeRoot/);
  assert.match(qualification, /realpathSync/);
  assert.match(qualification, /Resolved Pi runtime root escapes the Pi payload root/);
  assert.match(qualificationUtils, /provider-pack root/);
  assert.match(qualification, /resolveContainedPath\(providerPackRoot, providerPackRoot, pi\.path/);
  assert.match(qualification, /resolveContainedFile\(piRoot, piRoot, "pi-distribution\.json"/);
  assert.match(qualification, /runPiStartup/);
  assert.match(qualificationUtils, /child\.kill\("SIGKILL"\)/);
  assert.match(qualificationUtils, /dangling symlink/);
  assert.match(qualificationUtils, /must not be a symlink/);
  assert.match(qualificationUtils, /nlink !== 1/);
  assert.match(qualificationUtils, /parseInitializeResponse/);
  assert.match(qualification, /method: "initialize"/);
  assert.match(qualification, /parseInitializeResponse\(startup\.stdout, initializeRequestId\)/);
  assert.match(qualificationUtils, /message\?\.id === requestId/);
  assert.match(qualificationUtils, /initialize response is invalid/);
  assert.match(qualification, /candidateProviders\?\.pi, pi/);
  assert.match(qualification, /profiles\.profiles\.pi\.commandDigest/);
  assert.match(qualification, /linuxClosurePin/);
});
