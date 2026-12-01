import assert from "node:assert/strict";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { assertRuntimeManifestMatches, parseInitializeResponse, resolveContainedDirectory, resolveContainedFile, resolveContainedPath, runPiStartup } from "./provider-pack-qualification-utils.mjs";

assert.equal(process.platform, "linux", "Provider-pack startup probe requires Linux");
assert.equal(process.arch, "x64", "Provider-pack startup probe requires Linux amd64");
const packRoot = "/opt/proprio-runner/provider-pack";
assert.ok(lstatSync(packRoot).isDirectory(), "Provider-pack root must be a real directory");
const providerPackRoot = realpathSync(packRoot);
const manifestPath = resolveContainedFile(providerPackRoot, providerPackRoot, "provider-pack.json", "Provider-pack manifest");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
assert.equal(manifest.schema, "proprio-runner/remote-provider-pack/v1");
const pi = manifest.payload.providers?.pi;
assert.ok(pi, "Provider pack has no Pi payload");
const piRoot = resolveContainedPath(providerPackRoot, providerPackRoot, pi.path, "Pi payload");
const distributionPath = resolveContainedFile(piRoot, piRoot, "pi-distribution.json", "Pi distribution metadata");
const distribution = JSON.parse(readFileSync(distributionPath, "utf8"));
assert.equal(distribution.schema, "proprio.pi-distribution.v1");
assert.equal(distribution.runtimeRoot, "runtime");
assert.equal(distribution.manifest.node, "node/bin/node");
const runtimeRoot = resolveContainedDirectory(piRoot, piRoot, distribution.runtimeRoot, "Pi runtime root");
assertRuntimeManifestMatches(runtimeRoot, distribution.manifest.files);
const nodeManifestEntry = distribution.manifest.files.find(entry => entry.path === distribution.manifest.node);
assert.ok(nodeManifestEntry, "Pi runtime manifest has no Node entry");
assert.equal(nodeManifestEntry.kind, "file", "Pi runtime manifest Node entry is not a file");
const piNode = resolveContainedFile(runtimeRoot, runtimeRoot, nodeManifestEntry.path, "Pi Node");
const piEntrypoint = resolveContainedFile(piRoot, runtimeRoot, "pi-entry.cjs", "Pi ACP entrypoint");
const requestId = 1;
const request = JSON.stringify({
  jsonrpc: "2.0",
  id: requestId,
  method: "initialize",
  params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "proprio-provider-pack-startup", version: "1" } },
}) + "\n";
const startup = await runPiStartup({
  executable: piNode,
  entrypoint: piEntrypoint,
  input: request,
  env: { PROPRIO_ACPX_ISOLATED_CONTEXT: "1" },
});
assert.equal(startup.status, 0, `Pi ACP entrypoint did not start cleanly: ${startup.stderr || "no details"}`);
parseInitializeResponse(startup.stdout, requestId);
console.log(`Pi ACP startup passed for ${pi.version}.`);
