import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";

const [expectedRevision, profilesPath, closurePinsPath] = process.argv.slice(2);
assert.match(expectedRevision ?? "", /^[0-9a-f]{40}$/, "Expected the checked-out full Git SHA");
assert.ok(profilesPath && closurePinsPath, "Expected checked-out Pi profile and closure pins");
const profiles = JSON.parse(readFileSync(profilesPath, "utf8"));
const closurePinsSource = readFileSync(closurePinsPath, "utf8");
const linuxClosurePin = /"linux-x64"\s*:\s*"([0-9a-f]{64})"/.exec(closurePinsSource)?.[1];
assert.match(linuxClosurePin ?? "", /^[0-9a-f]{64}$/, "Checked-out Pi Linux x64 closure pin is missing");

const packRoot = "/opt/proprio-runner/provider-pack";
const manifest = JSON.parse(readFileSync(join(packRoot, "provider-pack.json"), "utf8"));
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

function hashTree(root) {
  const digest = createHash("sha256");
  const visit = (directory, prefix = "") => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        digest.update(`directory\0${relative}\n`);
        visit(absolute, relative);
      } else if (entry.isFile()) {
        digest.update(`file\0${relative}\0sha256:${hash(readFileSync(absolute))}\n`);
      } else if (entry.isSymbolicLink()) {
        digest.update(`symlink\0${relative}\0${readlinkSync(absolute)}\n`);
      } else {
        throw new Error(`Unsupported Pi payload entry: ${relative}`);
      }
    }
  };
  visit(root);
  return `sha256:${digest.digest("hex")}`;
}

const piRoot = join(packRoot, pi.path);
assert.equal(hashTree(piRoot), pi.sha256, "Pi payload differs from the full provider-pack manifest");
const distribution = JSON.parse(readFileSync(join(piRoot, "pi-distribution.json"), "utf8"));
assert.equal(distribution.schema, "proprio.pi-distribution.v1");
assert.equal(distribution.target.platform, "linux");
assert.equal(distribution.target.architecture, "x64");
assert.equal(distribution.pins.runtime, profiles.profiles.pi.agentRuntimeVersion);
assert.equal(distribution.pins.wrapper, profiles.profiles.pi.agentServerVersion);
assert.equal(distribution.pins.nodeVersion, "24.21.0");
assert.equal(distribution.target.nodeVersion, distribution.pins.nodeVersion);
assert.equal(distribution.nativeClosureSha256, pi.closureDigest.slice("sha256:".length));
assert.equal(distribution.manifest.schema, "proprio.pi-runtime-files.v1");
assert.equal(distribution.manifest.node, "node/bin/node");
assert.equal(distribution.manifest.piEntrypoint, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
assert.equal(distribution.manifest.wrapperEntrypoint, "node_modules/pi-acp/dist/index.js");
const sortedPiFiles = [...distribution.manifest.files].sort((a, b) => a.path.localeCompare(b.path, "en"));
const piManifestDigest = `sha256:${hash(JSON.stringify({ ...distribution.manifest, files: sortedPiFiles }))}`;
assert.equal(distribution.manifestDigest, piManifestDigest, "Pi runtime manifest provenance digest is invalid");

const piRuntimeRoot = join(piRoot, distribution.runtimeRoot);
const piNode = join(piRuntimeRoot, distribution.manifest.node);
const piEntrypoint = join(piRuntimeRoot, "pi-entry.cjs");
for (const path of [piNode, piEntrypoint, join(piRuntimeRoot, distribution.manifest.piEntrypoint), join(piRuntimeRoot, distribution.manifest.wrapperEntrypoint)]) {
  assert.ok(lstatSync(path).isFile(), `Pi runtime entry is missing: ${path}`);
}
const nodeVersion = execFileSync(piNode, ["--version"], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
assert.equal(nodeVersion, `v${distribution.pins.nodeVersion}`);
const startup = spawnSync(piNode, [piEntrypoint], { encoding: "utf8", timeout: 20_000, input: "", stdio: ["pipe", "pipe", "pipe"] });
assert.equal(startup.status, 0, `Pi ACP entrypoint did not start cleanly: ${startup.stderr || startup.error || "no details"}`);
console.log(`Verified provider pack ${expectedRevision}; Pi ${pi.version} payload and ACP entrypoint passed.`);
