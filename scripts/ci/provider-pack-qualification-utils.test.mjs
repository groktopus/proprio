import assert from "node:assert/strict";
import { link, mkdtemp, mkdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertNativeClosureDigest, contained, hashTree, nativeClosureDigest, parseInitializeResponse, resolveContainedDirectory, resolveContainedFile, resolveContainedPath, runPiStartup } from "./provider-pack-qualification-utils.mjs";

test("provider-pack qualification rejects payload and metadata symlinks outside the pack", async () => {
  const root = await mkdtemp(join(tmpdir(), "proprio-pack-links-"));
  try {
    const pack = join(root, "pack");
    const outside = join(root, "outside");
    const payload = join(pack, "provider-assets", "pi", "linux-x64");
    await mkdir(payload, { recursive: true });
    await mkdir(outside);
    await writeFile(join(outside, "payload.txt"), "outside\n");
    await writeFile(join(payload, "metadata-target.json"), "inside\n");
    await symlink(join(payload, "metadata-target.json"), join(payload, "pi-distribution.json"));
    assert.throws(
      () => resolveContainedFile(payload, payload, "pi-distribution.json", "Pi distribution metadata"),
      /regular non-symlink file/,
    );
    await unlink(join(payload, "pi-distribution.json"));
    await symlink(outside, join(pack, "provider-assets", "pi", "escape"));
    assert.throws(
      () => resolveContainedPath(pack, pack, "provider-assets/pi/escape", "Pi payload"),
      /escapes the provider-pack root/,
    );

    await symlink(join(outside, "payload.txt"), join(payload, "pi-distribution.json"));
    assert.ok(contained(pack, pack));
    assert.throws(
      () => hashTree(payload, pack),
      /escapes the provider-pack root/,
    );
    assert.throws(
      () => resolveContainedPath(payload, payload, "pi-distribution.json", "Pi distribution metadata"),
      /escapes the provider-pack root/,
    );
    await unlink(join(payload, "pi-distribution.json"));
    await symlink(join(outside, "missing.json"), join(payload, "pi-distribution.json"));
    assert.throws(() => hashTree(payload, pack), /missing or dangling/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Pi startup escalates a SIGTERM-ignoring child to SIGKILL", async () => {
  const started = Date.now();
  await assert.rejects(
    () => runPiStartup({
      executable: process.execPath,
      entrypoint: "-e",
      args: ["-e", "const { spawn } = require('node:child_process'); spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] }); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
      input: "",
      timeoutMs: 100,
      killGraceMs: 50,
    }),
    /startup exceeded its 100ms deadline/,
  );
  assert.ok(Date.now() - started < 2_000, "startup timeout did not enforce a hard deadline");
});

test("qualification rejects a symlinked runtime root", async () => {
  const root = await mkdtemp(join(tmpdir(), "proprio-pack-runtime-link-"));
  try {
    const target = join(root, "target");
    await mkdir(target);
    await symlink(target, join(root, "runtime"));
    assert.throws(
      () => resolveContainedDirectory(root, root, "runtime", "Pi runtime root"),
      /must not be a symlink/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native closure digest matches exact files and rejects mismatches, links, and hardlinks", async () => {
  const root = await mkdtemp(join(tmpdir(), "proprio-pack-closure-"));
  try {
    const binary = join(root, "node");
    await writeFile(binary, "native bytes\n");
    const expected = nativeClosureDigest(root);
    assert.equal(assertNativeClosureDigest(root, expected), expected);
    await writeFile(binary, "tampered bytes\n");
    assert.throws(() => assertNativeClosureDigest(root, expected), /differs from the checked-out pin/);
    await writeFile(binary, "native bytes\n");
    await symlink(binary, join(root, "link"));
    assert.throws(() => nativeClosureDigest(root), /contains a non-file entry/);
    await unlink(join(root, "link"));
    await link(binary, join(root, "hardlink"));
    assert.throws(() => nativeClosureDigest(root), /regular single-link file/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ACP initialize qualification requires a matching valid response", () => {
  const valid = JSON.stringify({ jsonrpc: "2.0", id: 7, result: { protocolVersion: 1 } });
  assert.deepEqual(parseInitializeResponse(valid, 7), { protocolVersion: 1 });
  assert.throws(() => parseInitializeResponse(valid, 8), /request ID/);
  assert.throws(() => parseInitializeResponse(JSON.stringify({ jsonrpc: "2.0", id: 7, result: { protocolVersion: 2 } }), 7), /response is invalid/);
  assert.throws(() => parseInitializeResponse(JSON.stringify({ jsonrpc: "2.0", id: 7, error: { code: -1 } }), 7), /returned an error/);
});
