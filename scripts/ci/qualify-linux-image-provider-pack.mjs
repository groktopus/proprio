import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { hashTree, contained, resolveContainedFile, resolveContainedPath, runPiStartup } from "./provider-pack-qualification-utils.mjs";

const [expectedRevision, profilesPath, closurePinsPath] = process.argv.slice(2);
assert.match(expectedRevision ?? "", /^[0-9a-f]{40}$/, "Expected the checked-out full Git SHA");
assert.ok(profilesPath && closurePinsPath, "Expected checked-out Pi profile and closure pins");
const profiles = JSON.parse(readFileSync(profilesPath, "utf8"));
const closurePinsSource = readFileSync(closurePinsPath, "utf8");
const linuxClosurePin = /"linux-x64"\s*:\s*"([0-9a-f]{64})"/.exec(closurePinsSource)?.[1];
assert.match(linuxClosurePin ?? "", /^[0-9a-f]{64}$/, "Checked-out Pi Linux x64 closure pin is missing");

const packRoot = "/opt/proprio-runner/provider-pack";
assert.ok(lstatSync(packRoot).isDirectory(), "Provider-pack root must be a real directory");
const providerPackRoot = realpathSync(packRoot);
const packManifestPath = resolveContainedFile(providerPackRoot, providerPackRoot, "provider-pack.json", "Provider-pack manifest");
const manifest = JSON.parse(readFileSync(packManifestPath, "utf8"));
const canonicalJson = value => Array.isArray(value) ? `[${value.map(canonicalJson).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`
  : JSON.stringify(value);
const hash = value => createHash("sha256").update(value).digest("hex");

assert.equal(manifest.schema, "proprio-runner/remote-provider-pack/v1");
assert.equal(manifest.payload.runnerSourceRevision, expectedRevision, "Provider pack source revision differs from the checked-out commit");
assert.equal(manifest.digest, `sha256:${hash(canonicalJson(manifest.payload))}`, "Provider pack manifest digest is invalid");
assert.deepEqual(manifest.payload.target, { platform: "linux", architecture: "x64" });

const pi = manifest.payload.providers?.pi;
assert.ok(pi, "Provider pack has no qualified Pi payload");
assert.deepEqual(pi, {
  version: profiles.profiles.pi.agentRuntimeVersion,
  profileDigest: profiles.profiles.pi.commandDigest,
  closureDigest: `sha256:${linuxClosurePin}`,
  qualification: "qualified",
  path: "provider-assets/pi/linux-x64",
  sha256: pi.sha256,
});
assert.match(pi.sha256, /^sha256:[0-9a-f]{64}$/);
assert.deepEqual(manifest.payload.candidateProviders?.pi, pi, "Pi candidate provenance differs from the qualified Pi identity");

function nativeClosureEntries(root) {
  const entries = [];
  const visit = (directory, prefix = "") => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(path, relativePath);
      else if (entry.isFile()) {
        const stat = lstatSync(path);
        entries.push({
          path: relativePath,
          sha256: hash(readFileSync(path)),
          size: stat.size,
          executable: Boolean(stat.mode & 0o111),
        });
      } else {
        throw new Error(`Pi native closure contains a non-file entry: ${relativePath}`);
      }
    }
  };
  visit(root);
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return entries;
}

const piRoot = resolveContainedPath(providerPackRoot, providerPackRoot, pi.path, "Pi payload");
assert.equal(hashTree(piRoot, providerPackRoot), pi.sha256, "Pi payload differs from the full provider-pack manifest");
const distributionPath = resolveContainedFile(piRoot, piRoot, "pi-distribution.json", "Pi distribution metadata");
const distribution = JSON.parse(readFileSync(distributionPath, "utf8"));
assert.equal(distribution.schema, "proprio.pi-distribution.v1");
assert.equal(distribution.target.platform, "linux");
assert.equal(distribution.target.architecture, "x64");
assert.equal(distribution.pins.runtime, profiles.profiles.pi.agentRuntimeVersion);
assert.equal(distribution.pins.wrapper, profiles.profiles.pi.agentServerVersion);
assert.equal(distribution.pins.nodeVersion, "24.21.0");
assert.equal(distribution.target.nodeVersion, distribution.pins.nodeVersion);
assert.equal(distribution.nativeClosureSha256, pi.closureDigest.slice("sha256:".length));
assert.equal(distribution.manifest.schema, "proprio.pi-runtime-files.v1");
assert.equal(distribution.runtimeRoot, "runtime");
assert.equal(distribution.manifest.node, "node/bin/node");
assert.equal(distribution.manifest.piEntrypoint, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
assert.equal(distribution.manifest.wrapperEntrypoint, "node_modules/pi-acp/dist/index.js");
const sortedPiFiles = [...distribution.manifest.files].sort((a, b) => a.path.localeCompare(b.path, "en"));
const piManifestDigest = `sha256:${hash(JSON.stringify({ ...distribution.manifest, files: sortedPiFiles }))}`;
assert.equal(distribution.manifestDigest, piManifestDigest, "Pi runtime manifest provenance digest is invalid");

const piPayloadRoot = realpathSync(piRoot);
const runtimeRootPath = resolve(piPayloadRoot, distribution.runtimeRoot);
assert.ok(contained(piPayloadRoot, runtimeRootPath), "Pi runtime root escapes the Pi payload root");
const piRuntimeRoot = resolveContainedPath(piPayloadRoot, piPayloadRoot, distribution.runtimeRoot, "Pi runtime root");
assert.ok(contained(piPayloadRoot, piRuntimeRoot), "Resolved Pi runtime root escapes the Pi payload root");
assert.ok(lstatSync(piRuntimeRoot).isDirectory(), "Pi runtime root is not a directory");
const piNode = resolveContainedFile(piPayloadRoot, piRuntimeRoot, distribution.manifest.node, "Pi Node");
const piEntrypoint = resolveContainedFile(piPayloadRoot, piRuntimeRoot, "pi-entry.cjs", "Pi ACP entrypoint");
resolveContainedFile(piPayloadRoot, piRuntimeRoot, distribution.manifest.piEntrypoint, "Pi runtime entrypoint");
resolveContainedFile(piPayloadRoot, piRuntimeRoot, distribution.manifest.wrapperEntrypoint, "Pi wrapper entrypoint");
const installedNativeClosure = `sha256:${hash(JSON.stringify(nativeClosureEntries(piRuntimeRoot)))}`;
assert.equal(installedNativeClosure, `sha256:${linuxClosurePin}`, "Installed native Pi closure differs from the checked-out pin");
const nodeVersion = execFileSync(piNode, ["--version"], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
assert.equal(nodeVersion, `v${distribution.pins.nodeVersion}`);
const initializeRequestId = 1;
const initializeRequest = JSON.stringify({
  jsonrpc: "2.0",
  id: initializeRequestId,
  method: "initialize",
  params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "proprio-provider-pack-qualification", version: "1" } },
}) + "\n";
const startup = await runPiStartup({ executable: piNode, entrypoint: piEntrypoint, input: initializeRequest });
assert.equal(startup.status, 0, `Pi ACP entrypoint did not start cleanly: ${startup.stderr || "no details"}`);
const startupMessages = startup.stdout.split(/\r?\n/u).filter(Boolean).map(line => {
  try { return JSON.parse(line); } catch (error) { throw new Error(`Pi ACP emitted invalid JSON: ${line}`, { cause: error }); }
});
const initializeResponse = startupMessages.find(message => message?.id === initializeRequestId);
assert.ok(initializeResponse, "Pi ACP did not return the initialize response for the request ID");
assert.equal(initializeResponse.jsonrpc, "2.0");
assert.equal(initializeResponse.error, undefined, "Pi ACP initialize returned an error");
assert.equal(initializeResponse.result?.protocolVersion, 1, "Pi ACP initialize response is invalid");
console.log(`Verified provider pack ${expectedRevision}; Pi ${pi.version} payload and ACP entrypoint passed.`);
