import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { contained, hashTree, resolveContainedPath, runPiStartup } from "./provider-pack-qualification-utils.mjs";

test("provider-pack qualification rejects payload and metadata symlinks outside the pack", async () => {
  const root = await mkdtemp(join(tmpdir(), "proprio-pack-links-"));
  try {
    const pack = join(root, "pack");
    const outside = join(root, "outside");
    const payload = join(pack, "provider-assets", "pi", "linux-x64");
    await mkdir(payload, { recursive: true });
    await mkdir(outside);
    await writeFile(join(outside, "payload.txt"), "outside\n");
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
      args: ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
      input: "",
      timeoutMs: 100,
      killGraceMs: 50,
    }),
    /startup exceeded its 100ms deadline/,
  );
  assert.ok(Date.now() - started < 2_000, "startup timeout did not enforce a hard deadline");
});
