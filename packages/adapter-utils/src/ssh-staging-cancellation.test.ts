import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const children: Array<ReturnType<typeof spawn>> = [];
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: vi.fn((_file: string, _args: string[], options: Parameters<typeof actual.spawn>[2]) => {
      const child = actual.spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], options);
      children.push(child);
      return child;
    }),
  };
});

import { runSshCommand, syncDirectoryFromSsh, syncDirectoryToSsh } from "./ssh.js";

const roots: string[] = [];
const spec = {
  host: "fixture.invalid", username: "fixture", port: 22,
  remoteCwd: "/remote", remoteWorkspacePath: "/remote",
  privateKey: null, knownHosts: null, strictHostKeyChecking: false,
};

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  vi.clearAllMocks();
});

describe("SSH staging cancellation", () => {
  it.each(["upload", "download"] as const)("does not spawn a pre-aborted %s", async direction => {
    const controller = new AbortController();
    const reason = new DOMException("already stopped", "AbortError");
    controller.abort(reason);
    const root = await mkdtemp(path.join(os.tmpdir(), "ssh-abort-pre-"));
    roots.push(root);
    const localDir = path.join(root, "local");
    await mkdir(localDir);
    if (direction === "upload") await writeFile(path.join(localDir, "file"), "payload");
    const operation = direction === "upload"
      ? syncDirectoryToSsh({ spec, localDir, remoteDir: path.join(root, "remote"), signal: controller.signal })
      : syncDirectoryFromSsh({ spec, remoteDir: path.join(root, "remote"), localDir, signal: controller.signal });
    await expect(operation).rejects.toBe(reason);
    expect(vi.mocked(spawn)).not.toHaveBeenCalled();
  });

  it.each(["upload", "download"] as const)("kills both transport children and waits for exit on %s abort", async direction => {
    const controller = new AbortController();
    const root = await mkdtemp(path.join(os.tmpdir(), "ssh-abort-live-"));
    roots.push(root);
    const localDir = path.join(root, "local");
    await mkdir(localDir);
    if (direction === "upload") await writeFile(path.join(localDir, "file"), "payload");
    const operation = direction === "upload"
      ? syncDirectoryToSsh({ spec, localDir, remoteDir: path.join(root, "remote"), signal: controller.signal })
      : syncDirectoryFromSsh({ spec, remoteDir: path.join(root, "remote"), localDir, signal: controller.signal });
    await vi.waitFor(() => expect(children).toHaveLength(2));
    const reason = new DOMException("staging stopped", "AbortError");
    controller.abort(reason);
    await expect(operation).rejects.toBe(reason);
    expect(children.every(child => child.killed && (child.exitCode !== null || child.signalCode !== null))).toBe(true);
  });

  it("waits for an SSH command child that ignores SIGTERM before rejecting", async () => {
    const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const root = await mkdtemp(path.join(os.tmpdir(), "ssh-abort-ready-"));
    roots.push(root);
    const readyFile = path.join(root, "ready");
    let childReady: Promise<void> | undefined;
    vi.mocked(spawn).mockImplementationOnce((_file, _args, options) => {
      const child = actual.spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.argv[1], 'ready\\n'); setInterval(() => {}, 60000)", readyFile], options);
      children.push(child);
      childReady = vi.waitFor(async () => {
        await expect(readFile(readyFile, "utf8")).resolves.toBe("ready\n");
      });
      return child;
    });
    const controller = new AbortController();
    const reason = new DOMException("command stopped", "AbortError");
    const operation = runSshCommand(spec, "true", { signal: controller.signal });
    await vi.waitFor(() => expect(children).toHaveLength(1));
    // The child writes an explicit ready\n marker before the fake timers arm
    // the five-second escalation window. This removes signal-handler timing.
    await childReady;
    vi.useFakeTimers();
    try {
      controller.abort(reason);
      const rejected = expect(operation).rejects.toBe(reason);
      await vi.advanceTimersByTimeAsync(5_000);
      await rejected;
      expect(children[0]?.signalCode).toBe("SIGKILL");
    } finally {
      vi.useRealTimers();
    }
  });
});
