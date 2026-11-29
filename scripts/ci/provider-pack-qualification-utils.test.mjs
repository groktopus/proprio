import assert from "node:assert/strict";
import { link, mkdtemp, mkdir, readFile, rm, symlink, truncate, unlink, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { assertNativeClosureDigest, assertRuntimeManifestMatches, contained, hashTree, nativeClosureDigest, parseInitializeResponse, resolveContainedDirectory, resolveContainedFile, resolveContainedPath, runPiStartup, runtimeManifestEntries } from "./provider-pack-qualification-utils.mjs";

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

test("Pi startup escalates a SIGTERM-ignoring child to SIGKILL", { skip: process.platform !== "linux" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "proprio-pack-startup-"));
  const marker = join(root, "descendant.pid");
  let descendantPid;
  const isAlive = pid => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const stateStart = stat.lastIndexOf(") ");
      return stateStart < 0 || stat[stateStart + 2] !== "Z";
    } catch (error) { return error?.code !== "ENOENT"; }
  };
  const started = Date.now();
  try {
    await assert.rejects(
      () => runPiStartup({
        executable: process.execPath,
        entrypoint: "-e",
        args: ["-e", "const { spawn } = require('node:child_process'); const fs = require('node:fs'); const marker = process.env.PROPRIO_TEST_MARKER; const descendant = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\"], { env: process.env, stdio: ['ignore', 'inherit', 'inherit'] }); fs.writeFileSync(marker, String(descendant.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
        env: { ...process.env, PROPRIO_TEST_MARKER: marker },
        input: "",
        timeoutMs: 1_000,
        killGraceMs: 50,
      }),
      /startup exceeded its 1000ms deadline/,
    );
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try { descendantPid = Number(await readFile(marker, "utf8")); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 10)); }
    }
    assert.ok(Number.isInteger(descendantPid) && descendantPid > 0, "descendant PID marker was not written");
    for (let attempt = 0; attempt < 30 && isAlive(descendantPid); attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(isAlive(descendantPid), false, "the descendant holding the stdio pipes survived timeout cleanup");
    assert.ok(Date.now() - started < 2_000, "startup timeout did not enforce a hard deadline");
  } finally {
    if (descendantPid && isAlive(descendantPid)) {
      try { process.kill(descendantPid, "SIGKILL"); } catch {}
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("Pi startup terminates descendants after the leader exits on SIGTERM", { skip: process.platform !== "linux" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "proprio-pack-startup-leader-exit-"));
  const marker = join(root, "descendant.pid");
  let descendantPid;
  const isAlive = pid => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const stateStart = stat.lastIndexOf(") ");
      return stateStart < 0 || stat[stateStart + 2] !== "Z";
    } catch (error) { return error?.code !== "ENOENT"; }
  };
  try {
    await assert.rejects(
      () => runPiStartup({
        executable: process.execPath,
        entrypoint: "-e",
        args: ["-e", "const { spawn } = require('node:child_process'); const fs = require('node:fs'); const marker = process.env.PROPRIO_TEST_MARKER; const descendant = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\"], { env: process.env, stdio: 'ignore' }); fs.writeFileSync(marker, String(descendant.pid)); process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000);"],
        env: { ...process.env, PROPRIO_TEST_MARKER: marker },
        input: "",
        timeoutMs: 1_000,
        killGraceMs: 50,
      }),
      /startup exceeded its 1000ms deadline/,
    );
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try { descendantPid = Number(await readFile(marker, "utf8")); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 10)); }
    }
    assert.ok(Number.isInteger(descendantPid) && descendantPid > 0, "descendant PID marker was not written");
    for (let attempt = 0; attempt < 30 && isAlive(descendantPid); attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(isAlive(descendantPid), false, "the descendant survived after its leader exited on SIGTERM");
  } finally {
    if (descendantPid && isAlive(descendantPid)) {
      try { process.kill(descendantPid, "SIGKILL"); } catch {}
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("Pi startup terminates a separate-group descendant inheriting output pipes", { skip: process.platform !== "linux" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "proprio-pack-startup-separate-group-"));
  const marker = join(root, "descendant.pid");
  let descendantPid;
  const isAlive = pid => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const stateStart = stat.lastIndexOf(") ");
      return stateStart < 0 || stat[stateStart + 2] !== "Z";
    } catch (error) { return error?.code !== "ENOENT"; }
  };
  try {
    await assert.rejects(
      () => runPiStartup({
        executable: process.execPath,
        entrypoint: "-e",
        args: ["-e", "const { spawn } = require('node:child_process'); const fs = require('node:fs'); const marker = process.env.PROPRIO_TEST_MARKER; const descendant = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\"], { detached: true, env: process.env, stdio: ['ignore', 'inherit', 'inherit'] }); fs.writeFileSync(marker, String(descendant.pid)); process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000);"],
        env: { ...process.env, PROPRIO_TEST_MARKER: marker },
        input: "",
        timeoutMs: 1_000,
        killGraceMs: 50,
      }),
      /startup exceeded its 1000ms deadline/,
    );
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try { descendantPid = Number(await readFile(marker, "utf8")); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 10)); }
    }
    assert.ok(Number.isInteger(descendantPid) && descendantPid > 0, "descendant PID marker was not written");
    for (let attempt = 0; attempt < 30 && isAlive(descendantPid); attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(isAlive(descendantPid), false, "the separate-group descendant survived timeout cleanup");
  } finally {
    if (descendantPid && isAlive(descendantPid)) {
      try { process.kill(descendantPid, "SIGKILL"); } catch {}
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("bundled Node version probe has the same hard deadline", { skip: process.platform !== "linux" }, async () => {
  await assert.rejects(
    () => runPiStartup({
      executable: process.execPath,
      args: ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);", "--", "--version"],
      input: "",
      timeoutMs: 100,
      killGraceMs: 50,
    }),
    /startup exceeded its 100ms deadline/,
  );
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

test("runtime manifest qualification matches actual files and rejects drift", async () => {
  const root = await mkdtemp(join(tmpdir(), "proprio-pack-manifest-"));
  try {
    const file = join(root, "node");
    await writeFile(file, "native\n");
    const expected = runtimeManifestEntries(root);
    assert.deepEqual(assertRuntimeManifestMatches(root, expected), expected);
    await writeFile(file, "tampered\n");
    assert.throws(() => assertRuntimeManifestMatches(root, expected), /does not match the installed files/);
    await writeFile(file, "native\n");
    await unlink(file);
    assert.throws(() => assertRuntimeManifestMatches(root, expected), /does not match the installed files/);
    await writeFile(file, "native\n");
    await writeFile(join(root, "unexpected"), "extra\n");
    assert.throws(() => assertRuntimeManifestMatches(root, expected), /does not match the installed files/);
    await unlink(join(root, "unexpected"));
    assert.throws(() => assertRuntimeManifestMatches(root, [{ ...expected[0], sha256: `sha256:${"0".repeat(64)}` }]), /does not match the installed files/);
    const tooMany = Array.from({ length: 100_001 }, (_, index) => ({ path: `file-${index}`, kind: "file", sha256: `sha256:${"0".repeat(64)}` }));
    assert.throws(() => assertRuntimeManifestMatches(root, tooMany), /100000-entry bound/);
    assert.throws(() => assertRuntimeManifestMatches(root, [expected[0], expected[0]]), /invalid or duplicated/);
    assert.throws(() => assertRuntimeManifestMatches(root, [{ ...expected[0], extra: true }]), /schema is invalid/);
    const oversized = join(root, "oversized");
    await writeFile(oversized, "");
    await truncate(oversized, 512 * 1024 * 1024 + 1);
    assert.throws(() => runtimeManifestEntries(root), /512 MiB verification limit/);
    assert.throws(() => hashTree(root), /512 MiB verification limit/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runtime inventory rejects a symlink whose lexical target escapes then normalizes back inside", async () => {
  const root = await mkdtemp(join(tmpdir(), "proprio-pack-symlink-normalization-"));
  const alias = join(dirname(root), `${basename(root)}-alias`);
  try {
    const file = join(root, "node");
    await writeFile(file, "native\n");
    await symlink(root, alias);
    await symlink(`../${basename(alias)}/node`, join(root, "normalized-link"));
    assert.throws(() => runtimeManifestEntries(root), /lexically/);
    assert.throws(() => hashTree(root), /lexically/);
  } finally {
    await unlink(alias).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

test("Pi startup bounds captured output", { skip: process.platform !== "linux" }, async () => {
  await assert.rejects(
    () => runPiStartup({
      executable: process.execPath,
      args: ["-e", "process.stdout.write('x'.repeat(2 * 1024 * 1024)); setInterval(() => {}, 1000);", "--", "--version"],
      input: "",
      timeoutMs: 100,
      killGraceMs: 50,
    }),
    error => {
      assert.ok(Buffer.byteLength(error.stdout, "utf8") <= 1024 * 1024);
      assert.ok(Buffer.byteLength(error.stderr, "utf8") <= 1024 * 1024);
      return true;
    },
  );
});

test("Pi startup rejects output overflow even after a valid response", { skip: process.platform !== "linux" }, async () => {
  await assert.rejects(
    () => runPiStartup({
      executable: "/bin/sh",
      args: ["-c", "printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":1}}'; head -c 2097152 /dev/zero"],
      input: "",
      timeoutMs: 1_000,
      killGraceMs: 50,
    }),
    /startup output exceeded its 1048576-byte capture limit/,
  );
});

test("Pi startup terminates a late separate-group descendant", { skip: process.platform !== "linux" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "proprio-pack-startup-late-descendant-"));
  const marker = join(root, "descendant.pid");
  let descendantPid;
  const isAlive = pid => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const stateStart = stat.lastIndexOf(") ");
      return stateStart < 0 || stat[stateStart + 2] !== "Z";
    } catch (error) { return error?.code !== "ENOENT"; }
  };
  try {
    await assert.rejects(
      () => runPiStartup({
        executable: process.execPath,
        entrypoint: "-e",
        args: ["-e", "const { spawn } = require('node:child_process'); const fs = require('node:fs'); const marker = process.env.PROPRIO_TEST_MARKER; setTimeout(() => { const descendant = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\"], { detached: true, env: process.env, stdio: 'ignore' }); fs.writeFileSync(marker, String(descendant.pid)); }, 100); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
        env: { ...process.env, PROPRIO_TEST_MARKER: marker },
        input: "",
        timeoutMs: 50,
        killGraceMs: 250,
      }),
      /startup exceeded its 50ms deadline/,
    );
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try { descendantPid = Number(await readFile(marker, "utf8")); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 10)); }
    }
    assert.ok(Number.isInteger(descendantPid) && descendantPid > 0, "late descendant PID marker was not written");
    for (let attempt = 0; attempt < 30 && isAlive(descendantPid); attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(isAlive(descendantPid), false, "the late separate-group descendant survived timeout cleanup");
  } finally {
    if (descendantPid && isAlive(descendantPid)) {
      try { process.kill(descendantPid, "SIGKILL"); } catch {}
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("Pi startup terminates a separate-group descendant created by a worker thread", { skip: process.platform !== "linux" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "proprio-pack-startup-thread-descendant-"));
  const marker = join(root, "descendant.pid");
  let descendantPid;
  const isAlive = pid => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const stateStart = stat.lastIndexOf(") ");
      return stateStart < 0 || stat[stateStart + 2] !== "Z";
    } catch (error) { return error?.code !== "ENOENT"; }
  };
  try {
    await assert.rejects(
      () => runPiStartup({
        executable: process.execPath,
        entrypoint: "-e",
        args: ["-e", "const { Worker } = require('node:worker_threads'); const worker = new Worker(`const { parentPort, workerData } = require('node:worker_threads'); const { spawn } = require('node:child_process'); const fs = require('node:fs'); setTimeout(() => { const descendant = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\"], { detached: true, env: process.env, stdio: 'ignore' }); fs.writeFileSync(workerData.marker, String(descendant.pid)); }, 100);`, { eval: true, workerData: { marker: process.env.PROPRIO_TEST_MARKER } }); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
        env: { ...process.env, PROPRIO_TEST_MARKER: marker },
        input: "",
        timeoutMs: 50,
        killGraceMs: 250,
      }),
      /startup exceeded its 50ms deadline/,
    );
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try { descendantPid = Number(await readFile(marker, "utf8")); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 10)); }
    }
    assert.ok(Number.isInteger(descendantPid) && descendantPid > 0, "worker descendant PID marker was not written");
    for (let attempt = 0; attempt < 30 && isAlive(descendantPid); attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(isAlive(descendantPid), false, "the worker-created descendant survived timeout cleanup");
  } finally {
    if (descendantPid && isAlive(descendantPid)) {
      try { process.kill(descendantPid, "SIGKILL"); } catch {}
    }
    await rm(root, { recursive: true, force: true });
  }
});
