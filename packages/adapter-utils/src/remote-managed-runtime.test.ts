import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const {
  prepareWorkspaceForSshExecution,
  restoreWorkspaceFromSshExecution,
  runSshCommand,
  syncDirectoryToSsh,
} = vi.hoisted(() => ({
  prepareWorkspaceForSshExecution: vi.fn(async () => ({ gitBacked: false })),
  restoreWorkspaceFromSshExecution: vi.fn(async () => undefined),
  runSshCommand: vi.fn(async (_spec?: unknown, _command?: string, _options?: unknown) => ({
    stdout: Buffer.from('{"token":"remote"}\n').toString("base64"),
    stderr: "",
  })),
  syncDirectoryToSsh: vi.fn(async (_input: { localDir: string; remoteDir?: string; signal?: AbortSignal }) => undefined),
}));

vi.mock("./ssh.js", () => ({
  prepareWorkspaceForSshExecution,
  restoreWorkspaceFromSshExecution,
  runSshCommand,
  syncDirectoryToSsh,
}));

import { prepareRemoteManagedRuntime } from "./remote-managed-runtime.js";
import { resolveReferencedSourceIgnore } from "./sandbox-managed-runtime.js";
import { setExpensiveWorkspaceGitExecutor } from "./git-workspace-sync.js";

describe("remote managed runtime", () => {
  const cleanupDirs: string[] = [];

  it("stages all files over SSH without Git or cache exclusions and restores the same baseline", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-plain-"));
    cleanupDirs.push(root);
    await mkdir(path.join(root, "node_modules"));
    await writeFile(path.join(root, ".gitignore"), "node_modules/\n");
    await writeFile(path.join(root, "node_modules", "personal.bin"), Buffer.from([0, 255, 1]));
    const prepared = await prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app",
        privateKey: "PRIVATE KEY", knownHosts: "KNOWN HOSTS", strictHostKeyChecking: true },
      runId: "plain", adapterKey: "test", workspaceLocalDir: root,
      workspaceFileMode: "all", workspaceExclude: ["explicitly-excluded"],
    });
    expect(prepareWorkspaceForSshExecution).toHaveBeenCalledWith(expect.objectContaining({
      localDir: root, remoteDir: prepared.workspaceRemoteDir, workspaceFileMode: "all", workspaceExclude: ["explicitly-excluded"],
    }));
    await prepared.restoreWorkspace();
    expect(restoreWorkspaceFromSshExecution).toHaveBeenCalledWith(expect.objectContaining({
      restoreGitHistory: false, baselineSnapshot: expect.objectContaining({
        exclude: [".proprio-runtime", "explicitly-excluded"],
        entries: expect.any(Map),
      }),
    }));
    const args = vi.mocked(restoreWorkspaceFromSshExecution).mock.calls[0] as unknown as [{ baselineSnapshot: { entries: Map<string, unknown> } }];
    expect(args[0].baselineSnapshot.entries.has("node_modules/personal.bin")).toBe(true);
  });

  it("discards partial remote workspace staging without touching intact local files", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-workspace-abort-"));
    cleanupDirs.push(root);
    await writeFile(path.join(root, "intact.txt"), "keep me");
    const controller = new AbortController();
    const reason = new DOMException("workspace stage stopped", "AbortError");
    prepareWorkspaceForSshExecution.mockImplementationOnce(async () => {
      controller.abort(reason);
      throw reason;
    });
    await expect(prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app", privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "workspace-abort", adapterKey: "test", workspaceLocalDir: root, signal: controller.signal,
    })).rejects.toBe(reason);
    expect(restoreWorkspaceFromSshExecution).not.toHaveBeenCalled();
    expect(runSshCommand).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/^rm -rf -- '\/app\/\.proprio-runtime\/runs\/[^/]+\/workspace'$/u), expect.objectContaining({ timeoutMs: 15_000 }));
    expect(await readFile(path.join(root, "intact.txt"), "utf8")).toBe("keep me");
  });

  it("uses a distinct workspace staging owner when retrying the same run ID", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-workspace-retry-"));
    cleanupDirs.push(root);
    prepareWorkspaceForSshExecution
      .mockImplementationOnce(async (...args: unknown[]) => {
        const remoteDir = (args[0] as { remoteDir: string }).remoteDir;
        await mkdir(remoteDir, { recursive: true });
        await writeFile(path.join(remoteDir, "owner.txt"), "prior attempt", "utf8");
        return { gitBacked: false };
      })
      .mockImplementationOnce(async (...args: unknown[]) => {
        const remoteDir = (args[0] as { remoteDir: string }).remoteDir;
        await mkdir(remoteDir, { recursive: true });
        await writeFile(path.join(remoteDir, "owner.txt"), "retry", "utf8");
        throw new Error("retry workspace staging failed");
      });
    runSshCommand.mockImplementation(async (_spec, command) => {
      const result = await promisify(execFile)("sh", ["-c", command ?? "true"]);
      return { stdout: result.stdout, stderr: "" };
    });

    const input = {
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: root, remoteCwd: root, privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "retry-same-run-id", adapterKey: "test", workspaceLocalDir: root,
    };
    const prior = await prepareRemoteManagedRuntime(input);
    const firstAttemptDir = prior.workspaceRemoteDir;
    expect(await readFile(path.join(firstAttemptDir, "owner.txt"), "utf8")).toBe("prior attempt");

    await expect(prepareRemoteManagedRuntime(input)).rejects.toThrow("retry workspace staging failed");
    const secondAttemptDir = ((prepareWorkspaceForSshExecution.mock.calls[1] as unknown as [{ remoteDir: string }])[0]).remoteDir;
    expect(secondAttemptDir).not.toBe(firstAttemptDir);
    expect(await readFile(path.join(firstAttemptDir, "owner.txt"), "utf8")).toBe("prior attempt");
    await expect(readFile(path.join(secondAttemptDir, "owner.txt"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("discards partial asset staging without restoring the intact local workspace", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-asset-failure-"));
    cleanupDirs.push(root);
    await writeFile(path.join(root, "intact.txt"), "keep me");
    syncDirectoryToSsh.mockRejectedValueOnce(new Error("asset upload failed"));

    await expect(prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app", privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "asset-failure", adapterKey: "test", workspaceLocalDir: root,
      assets: [{ key: "home", localDir: root }],
    })).rejects.toThrow("asset upload failed");
    expect(restoreWorkspaceFromSshExecution).not.toHaveBeenCalled();
    expect(runSshCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/^rm -rf -- '\/app\/\.proprio-runtime\/runs\/[^/]+\/workspace'$/u),
      expect.objectContaining({ timeoutMs: 15_000 }),
    );
    expect(await readFile(path.join(root, "intact.txt"), "utf8")).toBe("keep me");
  });

  it.each(["failure", "cancel"] as const)("preserves the stable runtime tree on in-place staging %s", async outcome => {
    const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-stable-runtime-"));
    cleanupDirs.push(root);
    const stableRoot = path.join(root, ".proprio-runtime", "codex");
    await mkdir(stableRoot, { recursive: true });
    const retained = path.join(stableRoot, "prior-run.json");
    await writeFile(retained, "prior owner", "utf8");
    const controller = new AbortController();
    const reason = new DOMException("in-place staging stopped", "AbortError");
    const stagingFailure = new Error("in-place asset upload failed");
    runSshCommand.mockImplementation(async (_spec, command) => {
      const result = await promisify(execFile)("sh", ["-c", command ?? "true"]);
      return { stdout: result.stdout, stderr: result.stderr };
    });
    if (outcome === "failure") {
      syncDirectoryToSsh.mockRejectedValueOnce(stagingFailure);
    } else {
      syncDirectoryToSsh.mockImplementationOnce(async () => {
        controller.abort(reason);
      });
    }

    const prepare = prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: root, remoteCwd: root, privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "in-place", adapterKey: "codex", workspaceLocalDir: root, workspaceRemoteDir: root,
      syncWorkspace: false, assets: [{ key: "home", localDir: root }],
      ...(outcome === "cancel" ? { signal: controller.signal } : {}),
    });
    if (outcome === "failure") await expect(prepare).rejects.toBe(stagingFailure);
    else await expect(prepare).rejects.toBe(reason);

    const stagedAssetCall = syncDirectoryToSsh.mock.calls[0];
    expect(stagedAssetCall).toBeDefined();
    const stagedAssetDir = (stagedAssetCall![0] as { remoteDir: string }).remoteDir;
    expect(stagedAssetDir).toMatch(new RegExp(`^${stableRoot.replaceAll("/", "\\/")}\\/runs\\/[^/]+\\/assets\\/home$`));
    expect(await readFile(retained, "utf8")).toBe("prior owner");
    expect(runSshCommand).toHaveBeenCalledWith(expect.anything(), `rm -rf -- '${path.posix.dirname(path.posix.dirname(stagedAssetDir))}'`, expect.objectContaining({ timeoutMs: 15_000 }));
  });

  it("rejects unsafe asset keys before staging in an in-place runtime", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-asset-key-"));
    cleanupDirs.push(root);
    await expect(prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app", privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "unsafe-key", adapterKey: "codex", workspaceLocalDir: root, syncWorkspace: false,
      assets: [{ key: "../prior-owner", localDir: root }],
    })).rejects.toThrow("Invalid SSH runtime asset key");
    expect(syncDirectoryToSsh).not.toHaveBeenCalled();
  });

  it("cleans the invocation-owned root and preserves the primary staging failure", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-cleanup-failure-"));
    cleanupDirs.push(root);
    const stagingFailure = new Error("second asset upload failed");
    const cleanupFailure = new Error("first remote cleanup failed");
    syncDirectoryToSsh
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(stagingFailure);
    runSshCommand
      .mockRejectedValueOnce(cleanupFailure)
      .mockResolvedValueOnce({ stdout: "", stderr: "" });

    await expect(prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app", privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "cleanup-failure", adapterKey: "test", workspaceLocalDir: root, syncWorkspace: false,
      assets: [{ key: "first", localDir: root }, { key: "second", localDir: root }],
    })).rejects.toMatchObject({
      cause: stagingFailure,
      errors: [stagingFailure, cleanupFailure],
    });
    expect(runSshCommand).toHaveBeenCalledTimes(1);
    expect(runSshCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/^rm -rf -- '\/app\/\.proprio-runtime\/test\/runs\/[0-9a-f-]+'$/),
      expect.objectContaining({ timeoutMs: 15_000 }),
    );
  });

  it("discards the remote stage when cancellation wins after baseline capture", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-baseline-abort-"));
    cleanupDirs.push(root);
    await writeFile(path.join(root, "intact.txt"), "keep me");
    const controller = new AbortController();
    const reason = new DOMException("baseline capture stopped", "AbortError");
    prepareWorkspaceForSshExecution.mockImplementationOnce(async () => {
      controller.abort(reason);
      return { gitBacked: false };
    });

    await expect(prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app", privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "baseline-abort", adapterKey: "test", workspaceLocalDir: root,
      assets: [{ key: "home", localDir: root }], signal: controller.signal,
    })).rejects.toBe(reason);
    expect(syncDirectoryToSsh).not.toHaveBeenCalled();
    expect(restoreWorkspaceFromSshExecution).not.toHaveBeenCalled();
    expect(runSshCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/^rm -rf -- '\/app\/\.proprio-runtime\/runs\/[^/]+\/workspace'$/u),
      expect.objectContaining({ timeoutMs: 15_000 }),
    );
    expect(await readFile(path.join(root, "intact.txt"), "utf8")).toBe("keep me");
  });

  it("discards the remote stage when cancellation wins after the final asset transfer", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-final-abort-"));
    cleanupDirs.push(root);
    await writeFile(path.join(root, "intact.txt"), "keep me");
    const controller = new AbortController();
    const reason = new DOMException("final transfer stopped", "AbortError");
    syncDirectoryToSsh.mockImplementationOnce(async () => {
      controller.abort(reason);
    });

    await expect(prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app", privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "final-abort", adapterKey: "test", workspaceLocalDir: root,
      assets: [{ key: "home", localDir: root }], signal: controller.signal,
    })).rejects.toBe(reason);
    expect(restoreWorkspaceFromSshExecution).not.toHaveBeenCalled();
    expect(runSshCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/^rm -rf -- '\/app\/\.proprio-runtime\/runs\/[^/]+\/workspace'$/u),
      expect.objectContaining({ timeoutMs: 15_000 }),
    );
    expect(await readFile(path.join(root, "intact.txt"), "utf8")).toBe("keep me");
  });

  it("cleans a private runtime allocated just before staging aborts", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-runtime-abort-"));
    cleanupDirs.push(root);
    const controller = new AbortController();
    const reason = new DOMException("runtime stage stopped", "AbortError");
    runSshCommand.mockImplementationOnce(async () => {
      controller.abort(reason);
      return { stdout: "/tmp/proprio-ssh-runtime.justcreated\n", stderr: "" };
    });
    await expect(prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app", privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "runtime-abort", adapterKey: "test", workspaceLocalDir: root, syncWorkspace: false,
      privateRuntime: true, signal: controller.signal,
    })).rejects.toBe(reason);
    expect(runSshCommand).toHaveBeenCalledWith(expect.anything(), "rm -rf -- '/tmp/proprio-ssh-runtime.justcreated'", expect.objectContaining({ timeoutMs: 15_000 }));
  });

  it("preserves an abort as the primary error when private cleanup fails", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-runtime-cleanup-failure-"));
    cleanupDirs.push(root);
    const controller = new AbortController();
    const reason = new DOMException("runtime stage stopped", "AbortError");
    const cleanupFailure = new Error("private runtime cleanup failed");
    runSshCommand
      .mockImplementationOnce(async () => {
        controller.abort(reason);
        return { stdout: "/tmp/proprio-ssh-runtime.justcreated\n", stderr: "" };
      })
      .mockRejectedValueOnce(cleanupFailure);

    await expect(prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app", privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "runtime-cleanup-failure", adapterKey: "test", workspaceLocalDir: root, syncWorkspace: false,
      privateRuntime: true, signal: controller.signal,
    })).rejects.toMatchObject({
      cause: reason,
      errors: [reason, cleanupFailure],
    });
  });


  afterEach(async () => {
    vi.clearAllMocks();
    syncDirectoryToSsh.mockReset().mockResolvedValue(undefined);
    runSshCommand.mockReset().mockResolvedValue({ stdout: Buffer.from('{"token":"remote"}\n').toString("base64"), stderr: "" });
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      if (!dir) continue;
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it("isolates managed credentials for overlapping in-place SSH runs and removes each private runtime after copy-back", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-credentials-"));
    cleanupDirs.push(rootDir);
    const homeDir = path.join(rootDir, "selected-account");
    await mkdir(homeDir);
    await writeFile(path.join(homeDir, "auth.json"), '{"account":"selected-agent"}');
    runSshCommand.mockResolvedValueOnce({ stdout: "/tmp/proprio-ssh-runtime.first\n", stderr: "" })
      .mockResolvedValueOnce({ stdout: "/tmp/proprio-ssh-runtime.second\n", stderr: "" });
    const restore = vi.fn(async () => {});
    const input = {
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app", privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "first", adapterKey: "codex", workspaceLocalDir: rootDir, syncWorkspace: false, privateRuntime: true,
      assets: [{ key: "home", localDir: homeDir, restore }],
    };
    const first = await prepareRemoteManagedRuntime(input);
    const second = await prepareRemoteManagedRuntime({ ...input, runId: "second" });
    expect(first.runtimeRootDir).toBe("/tmp/proprio-ssh-runtime.first");
    expect(second.runtimeRootDir).toBe("/tmp/proprio-ssh-runtime.second");
    expect(first.assetDirs.home).not.toBe(second.assetDirs.home);
    await Promise.all([first.restoreWorkspace(), first.restoreWorkspace()]);
    await first.restoreWorkspace();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith(expect.objectContaining({ assetDir: "/tmp/proprio-ssh-runtime.first/assets/home" }));
    expect(runSshCommand).toHaveBeenCalledWith(expect.anything(), "rm -rf -- '/tmp/proprio-ssh-runtime.first'", expect.anything());
    expect(runSshCommand.mock.calls.some(call => call[1] === "rm -rf -- '/tmp/proprio-ssh-runtime.second'")).toBe(false);
    expect(prepareWorkspaceForSshExecution).not.toHaveBeenCalled();
    await second.restoreWorkspace();
  });

  it("retains an ACP credential home across turns until its session owner disposes it", async () => {
    runSshCommand.mockResolvedValueOnce({ stdout: "/tmp/proprio-ssh-runtime.retained\n", stderr: "" });
    const restore = vi.fn(async () => {});
    const runtime = await prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app", privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "retained", adapterKey: "codex", workspaceLocalDir: "/unused", syncWorkspace: false,
      privateRuntime: true, retainRuntime: true, assets: [{ key: "home", localDir: "/fixture", restore }],
    });
    await runtime.restoreWorkspace();
    await runtime.restoreWorkspace();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(runSshCommand).not.toHaveBeenCalledWith(expect.anything(), expect.stringContaining("rm -rf"), expect.anything());
    await runtime.disposeRuntime();
    await runtime.disposeRuntime();
    expect(runSshCommand.mock.calls.filter(call => call[1]?.includes("rm -rf"))).toHaveLength(1);
  });

  it.each(["staging", "refresh"])("removes a private credential home after a %s failure", async phase => {
    runSshCommand.mockResolvedValueOnce({ stdout: "/tmp/proprio-ssh-runtime.failed\n", stderr: "" });
    if (phase === "staging") syncDirectoryToSsh.mockRejectedValueOnce(new Error("staging failed"));
    const prepare = prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: "/app", remoteCwd: "/app", privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "failed", adapterKey: "codex", workspaceLocalDir: "/unused", syncWorkspace: false, privateRuntime: true,
      assets: [{ key: "home", localDir: "/fixture", restore: async () => { throw new Error("refresh failed"); } }],
    });
    if (phase === "staging") await expect(prepare).rejects.toThrow("staging failed");
    else await expect((await prepare).restoreWorkspace()).rejects.toThrow("refresh failed");
    expect(runSshCommand).toHaveBeenCalledWith(expect.anything(), "rm -rf -- '/tmp/proprio-ssh-runtime.failed'", expect.anything());
  });

  it("restores runtime assets without restoring an in-place SSH workspace", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "proprio-remote-runtime-assets-only-"));
    cleanupDirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const homeDir = path.join(rootDir, "home");
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(homeDir, { recursive: true });
    await writeFile(path.join(homeDir, "auth.json"), '{"token":"host"}\n', "utf8");

    let restoredAuth = "";
    const prepared = await prepareRemoteManagedRuntime({
      spec: {
        host: "127.0.0.1",
        port: 2222,
        username: "fixture",
        remoteWorkspacePath: "/app",
        remoteCwd: "/app",
        privateKey: "PRIVATE KEY",
        knownHosts: "KNOWN HOSTS",
        strictHostKeyChecking: true,
      },
      runId: "run-in-place",
      adapterKey: "codex",
      workspaceLocalDir: workspaceDir,
      workspaceRemoteDir: "/app",
      syncWorkspace: false,
      assets: [
        {
          key: "home",
          localDir: homeDir,
          restore: async ({ assetDir, readFile }) => {
            restoredAuth = (await readFile(path.posix.join(assetDir, "auth.json"))).toString("utf8");
          },
        },
      ],
    });

    expect(prepareWorkspaceForSshExecution).not.toHaveBeenCalled();
    expect(syncDirectoryToSsh).toHaveBeenCalledWith(expect.objectContaining({
      localDir: homeDir,
      remoteDir: prepared.assetDirs.home,
    }));

    await prepared.restoreWorkspace();

    expect(restoreWorkspaceFromSshExecution).not.toHaveBeenCalled();
    expect(runSshCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining(`base64 < '${prepared.assetDirs.home}/auth.json'`),
      { maxBuffer: 1024 * 1024 },
    );
    expect(restoredAuth).toBe('{"token":"remote"}\n');
  });

  it.each(["missing", "missing with SSH warning", "present", "read failure", "connection failure"])(
    "preserves SSH file-read error semantics for %s files",
    async outcome => {
      const root = await mkdtemp(path.join(os.tmpdir(), "proprio-ssh-file-read-"));
      cleanupDirs.push(root);
      const remoteCwd = path.join(root, "remote's workspace");
      const content = Buffer.from([0, 255, 1, 10]);
      const transportError = Object.assign(new Error("fixture SSH connection failed"), { code: 255 });
      runSshCommand.mockImplementationOnce(async (_spec, command) => {
        if (outcome === "connection failure") throw transportError;
        const script = outcome === "read failure"
          ? `base64() { printf '%s\\n' 'fixture read failure' >&2; return 44; }; ${command}`
          : outcome === "missing with SSH warning"
            ? `printf '%s\\n' 'fixture SSH host-key warning' >&2; ${command}`
            : command!;
        return promisify(execFile)("sh", ["-c", script!]);
      });
      let bytes: Buffer | undefined;
      const prepared = await prepareRemoteManagedRuntime({
        spec: { host: "ssh.example.test", port: 22, username: "agent", remoteWorkspacePath: remoteCwd,
          remoteCwd, privateKey: null, knownHosts: null, strictHostKeyChecking: true },
        runId: "read-file", adapterKey: "codex", workspaceLocalDir: root, workspaceRemoteDir: remoteCwd,
        syncWorkspace: false,
        assets: [{ key: "home", localDir: root, restore: async ({ assetDir, readFile }) => {
          bytes = await readFile(path.posix.join(assetDir, "auth.json"));
        } }],
      });
      const stagedAssetDir = prepared.assetDirs.home;
      await mkdir(stagedAssetDir, { recursive: true });
      if (!outcome.startsWith("missing")) await writeFile(path.join(stagedAssetDir, "auth.json"), content);
      if (outcome === "present") {
        await prepared.restoreWorkspace();
        expect(bytes).toEqual(content);
      } else if (outcome.startsWith("missing")) {
        await expect(prepared.restoreWorkspace()).rejects.toMatchObject({ code: "ENOENT" });
      } else if (outcome === "connection failure") {
        await expect(prepared.restoreWorkspace()).rejects.toBe(transportError);
      } else {
        await expect(prepared.restoreWorkspace()).rejects.toMatchObject({ code: 44, stderr: "fixture read failure\n" });
      }
    },
  );

  it("stages each additional project into its own isolated SSH dir, isolating one failure", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "proprio-remote-runtime-additional-"));
    cleanupDirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const firstDir = path.join(rootDir, "referenced-first");
    const secondDir = path.join(rootDir, "referenced-second");
    const brokenDir = path.join(rootDir, "referenced-broken");
    await mkdir(workspaceDir, { recursive: true });

    // The transfer rejects only for the broken project's directory.
    syncDirectoryToSsh.mockImplementation(async (input: { localDir: string }) => {
      if (input.localDir === brokenDir) throw new Error("ssh transfer failed");
      return undefined;
    });

    const prepared = await prepareRemoteManagedRuntime({
      spec: {
        host: "127.0.0.1",
        port: 2222,
        username: "fixture",
        remoteWorkspacePath: "/app",
        remoteCwd: "/app",
        privateKey: "PRIVATE KEY",
        knownHosts: "KNOWN HOSTS",
        strictHostKeyChecking: true,
      },
      runId: "run-additional",
      adapterKey: "codex",
      workspaceLocalDir: workspaceDir,
      workspaceRemoteDir: "/app",
      syncWorkspace: false,
      additionalSources: [
        { localPath: firstDir, projectId: "first", ignoreResolution: { kind: "other" } },
        { localPath: brokenDir, projectId: "broken", ignoreResolution: { kind: "other" } },
        { localPath: secondDir, projectId: "second", ignoreResolution: { kind: "other" } },
      ],
    });

    // Each healthy project staged into its OWN isolated dir under the runtime
    // root; the broken one is skipped, not fatal.
    expect(Object.keys(prepared.additionalSourceDirs).sort()).toEqual(["first", "second"]);
    expect(prepared.additionalSourceDirs.first).toMatch(/^\/app\/\.proprio-runtime\/codex\/runs\/[^/]+\/projects\/first$/);
    expect(prepared.additionalSourceDirs.second).toMatch(/^\/app\/\.proprio-runtime\/codex\/runs\/[^/]+\/projects\/second$/);
    expect(prepared.additionalSourceDirs.first).toContain("/runs/");
    expect(prepared.additionalSourceDirs.second).toContain("/runs/");
    expect(prepared.additionalSourceDirs.broken).toBeUndefined();
    expect(syncDirectoryToSsh).toHaveBeenCalledWith(expect.objectContaining({
      localDir: firstDir,
      remoteDir: prepared.additionalSourceDirs.first,
    }));
    expect(syncDirectoryToSsh).toHaveBeenCalledWith(expect.objectContaining({
      localDir: secondDir,
      remoteDir: prepared.additionalSourceDirs.second,
    }));
  });

  it("cleans a non-abort partial additional-source upload without deleting other staged data", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "proprio-remote-runtime-additional-partial-"));
    cleanupDirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const healthyDir = path.join(rootDir, "referenced-healthy");
    const brokenDir = path.join(rootDir, "referenced-broken");
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(healthyDir, { recursive: true });
    await mkdir(brokenDir, { recursive: true });
    const partialMarker = "partial upload";
    syncDirectoryToSsh.mockImplementation(async (input) => {
      const remoteDir = input.remoteDir!;
      await mkdir(remoteDir, { recursive: true });
      await writeFile(path.join(remoteDir, "marker"), partialMarker, "utf8");
      if (input.localDir === brokenDir) throw new Error("referenced upload failed");
    });
    runSshCommand.mockImplementation(async (_spec, command) => {
      const result = await promisify(execFile)("sh", ["-c", command ?? "true"]);
      return { stdout: result.stdout, stderr: result.stderr };
    });

    const prepared = await prepareRemoteManagedRuntime({
      spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: rootDir, remoteCwd: rootDir, privateKey: null, knownHosts: null, strictHostKeyChecking: true },
      runId: "additional-partial", adapterKey: "codex", workspaceLocalDir: workspaceDir,
      workspaceRemoteDir: rootDir, syncWorkspace: false,
      additionalSources: [
        { localPath: healthyDir, projectId: "healthy", ignoreResolution: { kind: "other" } },
        { localPath: brokenDir, projectId: "broken", ignoreResolution: { kind: "other" } },
      ],
    });

    const brokenCall = syncDirectoryToSsh.mock.calls.find(call => call[0].localDir === brokenDir);
    expect(brokenCall).toBeDefined();
    const brokenRemoteDir = (brokenCall![0] as { remoteDir: string }).remoteDir;
    const healthyRemoteDir = prepared.additionalSourceDirs.healthy;
    expect(prepared.additionalSourceDirs).toEqual({ healthy: expect.any(String) });
    await expect(readFile(path.join(brokenRemoteDir, "marker"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(healthyRemoteDir, "marker"), "utf8")).toBe(partialMarker);
    expect(runSshCommand).toHaveBeenCalledWith(expect.anything(), `rm -rf -- '${brokenRemoteDir}'`, expect.objectContaining({ timeoutMs: 15_000 }));
    await prepared.disposeRuntime();
  });

  it("keeps an asset when an additional source has the same display-name prefix", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "proprio-remote-runtime-path-collision-"));
    cleanupDirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const assetDirLocal = path.join(rootDir, "asset");
    const sourceDirLocal = path.join(rootDir, "source");
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(assetDirLocal, { recursive: true });
    await mkdir(sourceDirLocal, { recursive: true });
    syncDirectoryToSsh.mockReset().mockImplementation(async (input) => {
      const remoteDir = input.remoteDir!;
      await mkdir(remoteDir, { recursive: true });
      await writeFile(path.join(remoteDir, "marker"), input.localDir, "utf8");
      if (input.localDir === sourceDirLocal) throw new Error("source upload failed");
    });
    runSshCommand.mockReset().mockImplementation(async (_spec, command) => {
      const result = await promisify(execFile)("sh", ["-c", command ?? "true"]);
      return { stdout: result.stdout, stderr: "" };
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const prepared = await prepareRemoteManagedRuntime({
        spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: rootDir, remoteCwd: rootDir, privateKey: null, knownHosts: null, strictHostKeyChecking: true },
        runId: "path-collision", adapterKey: "codex", workspaceLocalDir: workspaceDir,
        workspaceRemoteDir: rootDir, syncWorkspace: false,
        assets: [{ key: "project-foo", localDir: assetDirLocal }],
        additionalSources: [{ localPath: sourceDirLocal, projectId: "foo", ignoreResolution: { kind: "other" } }],
      });

      const assetDir = prepared.assetDirs["project-foo"];
      const sourceCall = syncDirectoryToSsh.mock.calls.find(call => call[0].localDir === sourceDirLocal);
      expect(sourceCall).toBeDefined();
      const sourceDir = (sourceCall![0] as { remoteDir: string }).remoteDir;
      expect(assetDir).not.toBe(sourceDir);
      expect(assetDir).toMatch(/\/assets\/project-foo$/u);
      expect(sourceDir).toMatch(/\/projects\/foo$/u);
      expect(prepared.additionalSourceDirs.foo).toBeUndefined();
      expect(await readFile(path.join(assetDir, "marker"), "utf8")).toBe(assetDirLocal);
      await expect(readFile(path.join(sourceDir, "marker"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      await prepared.disposeRuntime();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("does not let a duplicate additional source ID remove its successful first stage", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "proprio-remote-runtime-duplicate-source-"));
    cleanupDirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const firstSourceDir = path.join(rootDir, "first-source");
    const duplicateSourceDir = path.join(rootDir, "duplicate-source");
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(firstSourceDir, { recursive: true });
    await mkdir(duplicateSourceDir, { recursive: true });
    syncDirectoryToSsh.mockReset().mockImplementation(async (input) => {
      const remoteDir = input.remoteDir!;
      await mkdir(remoteDir, { recursive: true });
      await writeFile(path.join(remoteDir, "marker"), input.localDir, "utf8");
    });
    runSshCommand.mockReset().mockImplementation(async (_spec, command) => {
      const result = await promisify(execFile)("sh", ["-c", command ?? "true"]);
      return { stdout: result.stdout, stderr: "" };
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const prepared = await prepareRemoteManagedRuntime({
        spec: { host: "127.0.0.1", port: 2222, username: "fixture", remoteWorkspacePath: rootDir, remoteCwd: rootDir, privateKey: null, knownHosts: null, strictHostKeyChecking: true },
        runId: "duplicate-source-id", adapterKey: "codex", workspaceLocalDir: workspaceDir,
        workspaceRemoteDir: rootDir, syncWorkspace: false,
        additionalSources: [
          { localPath: firstSourceDir, projectId: "shared", ignoreResolution: { kind: "other" } },
          { localPath: duplicateSourceDir, projectId: "shared", ignoreResolution: { kind: "other" } },
        ],
      });

      expect(syncDirectoryToSsh).toHaveBeenCalledTimes(1);
      expect(prepared.additionalSourceDirs.shared).toMatch(/\/projects\/shared$/u);
      expect(await readFile(path.join(prepared.additionalSourceDirs.shared, "marker"), "utf8")).toBe(firstSourceDir);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Duplicate referenced project shared"));
      await prepared.disposeRuntime();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("skips an additional project whose localPath is not absolute", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "proprio-remote-runtime-relative-"));
    cleanupDirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const healthyDir = path.join(rootDir, "referenced-healthy");
    await mkdir(workspaceDir, { recursive: true });

    const prepared = await prepareRemoteManagedRuntime({
      spec: {
        host: "127.0.0.1",
        port: 2222,
        username: "fixture",
        remoteWorkspacePath: "/app",
        remoteCwd: "/app",
        privateKey: "PRIVATE KEY",
        knownHosts: "KNOWN HOSTS",
        strictHostKeyChecking: true,
      },
      runId: "run-relative",
      adapterKey: "codex",
      workspaceLocalDir: workspaceDir,
      workspaceRemoteDir: "/app",
      syncWorkspace: false,
      additionalSources: [
        { localPath: "relative/referenced", projectId: "relative", ignoreResolution: { kind: "other" } },
        { localPath: healthyDir, projectId: "healthy", ignoreResolution: { kind: "other" } },
      ],
    });

    // The relative-path project never reaches the transfer and is skipped; the
    // absolute-path project still stages.
    expect(Object.keys(prepared.additionalSourceDirs)).toEqual(["healthy"]);
    expect(syncDirectoryToSsh).not.toHaveBeenCalledWith(expect.objectContaining({
      localDir: "relative/referenced",
    }));
  });

  it("passes a project's resolved Git-ignored paths to the SSH exclude list, escaped", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "proprio-remote-runtime-ignore-"));
    cleanupDirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const projectDir = path.join(rootDir, "referenced-project");
    await mkdir(workspaceDir, { recursive: true });

    await prepareRemoteManagedRuntime({
      spec: {
        host: "127.0.0.1",
        port: 2222,
        username: "fixture",
        remoteWorkspacePath: "/app",
        remoteCwd: "/app",
        privateKey: "PRIVATE KEY",
        knownHosts: "KNOWN HOSTS",
        strictHostKeyChecking: true,
      },
      runId: "run-ignore",
      adapterKey: "codex",
      workspaceLocalDir: workspaceDir,
      workspaceRemoteDir: "/app",
      syncWorkspace: false,
      additionalSources: [
        {
          localPath: projectDir,
          projectId: "proj",
          ignoreResolution: { kind: "git", ignoredPaths: ["secret.env", "build", "weird[1].txt"] },
        },
      ],
    });

    const call = syncDirectoryToSsh.mock.calls.find((entry) => entry[0].localDir === projectDir);
    expect(call).toBeDefined();
    const exclude = (call![0] as { exclude?: string[] }).exclude ?? [];
    // The resolved ignored paths ride the exclude list, glob-escaped, on top of
    // the fixed heavy-directory excludes the SSH lane already applies.
    expect(exclude).toContain("secret.env");
    expect(exclude).toContain("build");
    expect(exclude).toContain("weird\\[1].txt");
    expect(exclude).toContain("node_modules");
  });

  it("skips a project whose ignore resolution failed without ever calling syncDirectoryToSsh for it", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "proprio-remote-runtime-failed-"));
    cleanupDirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const healthyDir = path.join(rootDir, "referenced-healthy");
    const failedDir = path.join(rootDir, "referenced-failed");
    await mkdir(workspaceDir, { recursive: true });

    const prepared = await prepareRemoteManagedRuntime({
      spec: {
        host: "127.0.0.1",
        port: 2222,
        username: "fixture",
        remoteWorkspacePath: "/app",
        remoteCwd: "/app",
        privateKey: "PRIVATE KEY",
        knownHosts: "KNOWN HOSTS",
        strictHostKeyChecking: true,
      },
      runId: "run-failed",
      adapterKey: "codex",
      workspaceLocalDir: workspaceDir,
      workspaceRemoteDir: "/app",
      syncWorkspace: false,
      additionalSources: [
        { localPath: healthyDir, projectId: "healthy", ignoreResolution: { kind: "other" } },
        { localPath: failedDir, projectId: "failed", ignoreResolution: { kind: "failed", reason: "git status timed out" } },
      ],
    });

    // Fail closed: the failed project never reaches the transfer at all — no
    // bytes are sent for it — while the healthy project still stages.
    expect(Object.keys(prepared.additionalSourceDirs)).toEqual(["healthy"]);
    expect(syncDirectoryToSsh).not.toHaveBeenCalledWith(expect.objectContaining({ localDir: failedDir }));
  });

  it("never leaks a raw absolute path into the remote per-project staging warning", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "proprio-remote-runtime-redact-"));
    cleanupDirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const failedDir = path.join(rootDir, "referenced-failed");
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(failedDir, { recursive: true });

    // A raw toplevel string that makes `failedDir` a non-descendant, carrying
    // a sensitive absolute path — exactly the shape a caught Git diagnostic
    // could embed. `resolveReferencedSourceIgnore` is the single choke point
    // that must reduce it to the fixed category before anything downstream
    // (here, the remote lane's warning) ever sees it.
    const sensitivePath = "/srv/alice/project";
    let ignoreResolution;
    try {
      setExpensiveWorkspaceGitExecutor(async (input) => {
        if (input.operation === "referenced_source.toplevel") {
          return { stdout: `${sensitivePath}\n`, stderr: "" };
        }
        return { stdout: "", stderr: "" };
      });
      ignoreResolution = await resolveReferencedSourceIgnore(failedDir);
    } finally {
      setExpensiveWorkspaceGitExecutor(null);
    }
    expect(ignoreResolution.kind).toBe("failed");

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await prepareRemoteManagedRuntime({
        spec: {
          host: "127.0.0.1",
          port: 2222,
          username: "fixture",
          remoteWorkspacePath: "/app",
          remoteCwd: "/app",
          privateKey: "PRIVATE KEY",
          knownHosts: "KNOWN HOSTS",
          strictHostKeyChecking: true,
        },
        runId: "run-redact",
        adapterKey: "codex",
        workspaceLocalDir: workspaceDir,
        workspaceRemoteDir: "/app",
        syncWorkspace: false,
        additionalSources: [{ localPath: failedDir, projectId: "failed", ignoreResolution }],
      });

      const warnedText = warnSpy.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(warnedText).toContain("failed");
      expect(warnedText).not.toContain(sensitivePath);
      expect(warnedText).not.toContain(failedDir);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
