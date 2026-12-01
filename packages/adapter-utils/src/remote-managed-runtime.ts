import path from "node:path";
import { randomUUID } from "node:crypto";
import { GIT_ARCHIVE_EXCLUDES, PROJECT_REPOSITORIES_DIR } from "./git-workspace-sync.js";
import {
  type SshRemoteExecutionSpec,
  prepareWorkspaceForSshExecution,
  runSshCommand,
  restoreWorkspaceFromSshExecution,
  syncDirectoryToSsh,
} from "./ssh.js";
import {
  mergeExcludes,
  referencedSourceIgnoreExcludeEntries,
  type SandboxAdditionalSource,
  type SandboxManagedRuntimeAssetRestoreContext,
} from "./sandbox-managed-runtime.js";
import { captureDirectorySnapshot, type DirectorySnapshot } from "./workspace-restore-merge.js";
import type { RuntimeProgressSink } from "./runtime-progress.js";

// The fixed heavy-directory excludes every referenced project drops,
// regardless of its ignore resolution. A `git`-resolved project additionally
// drops its own resolved ignored paths (see `referencedSourceIgnoreExcludeEntries`
// and the per-project merge below); an `other` project keeps only this set.
const REMOTE_ADDITIONAL_SOURCE_HEAVY_DIR_EXCLUDES = [
  "node_modules",
  "vendor",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".turbo",
  ".cache",
  ".git",
].flatMap((entry) => [entry, `${entry}/*`, `*/${entry}`, `*/${entry}/*`]);

export interface RemoteManagedRuntimeAsset {
  key: string;
  localDir: string;
  followSymlinks?: boolean;
  exclude?: string[];
  restore?: (ctx: SandboxManagedRuntimeAssetRestoreContext) => Promise<void>;
}

export interface PreparedRemoteManagedRuntime {
  spec: SshRemoteExecutionSpec;
  workspaceLocalDir: string;
  workspaceRemoteDir: string;
  runtimeRootDir: string;
  assetDirs: Record<string, string>;
  /**
   * Remote directory of each additional (referenced) project that staged
   * successfully, keyed by `projectId`. A project whose staging failed is
   * absent (per-project failure isolation).
   */
  additionalSourceDirs: Record<string, string>;
  disposeRuntime(): Promise<void>;
  restoreWorkspace(onProgress?: RuntimeProgressSink): Promise<void>;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

async function readRemoteFile(spec: SshRemoteExecutionSpec, remotePath: string): Promise<Buffer> {
  const missingMarker = "proprio:remote-file-missing";
  const missingExitCode = 44;
  const file = shellQuote(remotePath);
  const parent = shellQuote(path.posix.dirname(remotePath));
  /* Confirm the parent is searchable so a permission error cannot masquerade as absence. */
  const command = `if [ -d ${parent} ] && [ -x ${parent} ] && [ ! -e ${file} ]; then printf '%s\\n' '${missingMarker}'; exit ${missingExitCode}; fi; base64 < ${file}`;
  try {
    const result = await runSshCommand(spec, command, { maxBuffer: 1024 * 1024 });
    return Buffer.from(result.stdout.replace(/\s+/g, ""), "base64");
  } catch (error) {
    const failure = error as { code?: unknown; stdout?: unknown } | null;
    if (failure?.code === missingExitCode && typeof failure.stdout === "string" && failure.stdout.trim() === missingMarker) {
      throw Object.assign(new Error("Remote runtime file does not exist"), { code: "ENOENT" });
    }
    throw error;
  }
}

export function buildRemoteExecutionSessionIdentity(spec: SshRemoteExecutionSpec | null) {
  if (!spec) return null;
  return {
    transport: "ssh",
    ...(typeof spec.useHostAuth === "boolean" ? { useHostAuth: spec.useHostAuth } : {}),
    ...(spec.tailscaleIdentity ? { tailscaleIdentity: spec.tailscaleIdentity } : {}),
    host: spec.host,
    port: spec.port,
    username: spec.username,
    remoteCwd: spec.remoteCwd,
  } as const;
}

export function remoteExecutionSessionMatches(saved: unknown, current: SshRemoteExecutionSpec | null): boolean {
  const currentIdentity = buildRemoteExecutionSessionIdentity(current);
  if (!currentIdentity) return false;

  const parsedSaved = asObject(saved);
  return (
    asString(parsedSaved.transport) === currentIdentity.transport &&
    parsedSaved.useHostAuth === currentIdentity.useHostAuth &&
    asString(parsedSaved.tailscaleIdentity) === asString(currentIdentity.tailscaleIdentity) &&
    asString(parsedSaved.host) === currentIdentity.host &&
    asNumber(parsedSaved.port) === currentIdentity.port &&
    asString(parsedSaved.username) === currentIdentity.username &&
    asString(parsedSaved.remoteCwd) === currentIdentity.remoteCwd
  );
}

export async function prepareRemoteManagedRuntime(input: {
  spec: SshRemoteExecutionSpec;
  runId: string;
  adapterKey: string;
  workspaceLocalDir: string;
  workspaceRemoteDir?: string;
  syncWorkspace?: boolean;
  privateRuntime?: boolean;
  retainRuntime?: boolean;
  workspaceFileMode?: "all";
  workspaceExclude?: string[];
  assets?: RemoteManagedRuntimeAsset[];
  /** Referenced (additional) projects to stage as plain, read-only trees. */
  additionalSources?: SandboxAdditionalSource[];
  // Upload progress sink. Threaded for the byte-counting transport rewrite; the
  // child task wires it into the workspace/asset transfers.
  onProgress?: RuntimeProgressSink;
  /** Cancellation for staging; rollback and disposal intentionally ignore it. */
  signal?: AbortSignal;
}): Promise<PreparedRemoteManagedRuntime> {
  const baseWorkspaceRemoteDir = input.workspaceRemoteDir ?? input.spec.remoteCwd;
  const syncWorkspace = input.syncWorkspace !== false;
  input.signal?.throwIfAborted();
  // The persisted run ID can be reused by a retry. Give every staging attempt
  // a fresh owner directory so rollback can never delete a prior attempt's tree.
  const stagingAttemptId = randomUUID();
  const workspaceRemoteDir = syncWorkspace
    ? path.posix.join(
        baseWorkspaceRemoteDir,
        ".proprio-runtime",
        "runs",
        stagingAttemptId,
        "workspace",
      )
    : baseWorkspaceRemoteDir;
  let runtimeRootDir = path.posix.join(workspaceRemoteDir, ".proprio-runtime", input.adapterKey);
  // In-place SSH runs share the stable runtime root. Assets and referenced
  // projects still need an invocation-owned subtree so rollback can never
  // delete another run's files.
  const runOwnedRuntimeDir = !syncWorkspace && !input.privateRuntime
    ? path.posix.join(runtimeRootDir, "runs", randomUUID())
    : null;
  let privateRuntimeDir: string | null = null;
  const cleanupPrivateRuntime = async () => {
    const remoteDirs = [privateRuntimeDir, runOwnedRuntimeDir].filter((dir): dir is string => Boolean(dir));
    const errors: unknown[] = [];
    for (const remoteDir of remoteDirs) {
      try {
        await runSshCommand(input.spec, `rm -rf -- ${shellQuote(remoteDir)}`, { timeoutMs: 15_000 });
      } catch (error) {
        errors.push(error);
      }
    }
    if (privateRuntimeDir && !errors.length) privateRuntimeDir = null;
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "SSH runtime cleanup failed");
  };

  const assetDirs: Record<string, string> = {};
  const additionalSourceDirs: Record<string, string> = {};
  const partialAdditionalSourceDirs: Record<string, string> = {};
  const discardRemoteDirs = async (remoteDirs: Iterable<string>): Promise<unknown[]> => {
    const errors: unknown[] = [];
    for (const remoteDir of new Set(remoteDirs)) {
      try {
        await runSshCommand(input.spec, `rm -rf -- ${shellQuote(remoteDir)}`, { timeoutMs: 15_000 });
      } catch (error) {
        errors.push(error);
      }
    }
    return errors;
  };
  const discardPartialRemoteStage = async (): Promise<unknown[]> => {
    const dirs = syncWorkspace
      ? [workspaceRemoteDir]
      : input.privateRuntime
        ? []
        : runOwnedRuntimeDir
          ? [runOwnedRuntimeDir]
          : [
              ...Object.values(assetDirs),
              ...Object.values(additionalSourceDirs),
              ...Object.values(partialAdditionalSourceDirs),
            ];
    return discardRemoteDirs(dirs);
  };
  const rethrowAfterCleanup = async (stagingError: unknown): Promise<never> => {
    const cleanupErrors = await discardPartialRemoteStage();
    if (input.privateRuntime) {
      try {
        await cleanupPrivateRuntime();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [stagingError, ...cleanupErrors],
        "SSH remote staging cleanup failed",
        { cause: stagingError },
      );
    }
    throw stagingError;
  };

  let preparedWorkspace: Awaited<ReturnType<typeof prepareWorkspaceForSshExecution>> | null = null;
  try {
    preparedWorkspace = syncWorkspace
      ? await prepareWorkspaceForSshExecution({
        spec: input.spec,
        localDir: input.workspaceLocalDir,
        remoteDir: workspaceRemoteDir,
        onProgress: input.onProgress,
        workspaceFileMode: input.workspaceFileMode,
        workspaceExclude: input.workspaceExclude,
        signal: input.signal,
      })
      : null;
  } catch (error) {
    // Workspace preparation can fail after it has created a partial remote
    // tree. Never merge that partial/empty tree back onto the intact host
    // workspace; discard only the deterministic staging directory instead.
    await rethrowAfterCleanup(error);
  }
  const projectRepositories = preparedWorkspace?.repositories ?? [];
  let baselineSnapshot: DirectorySnapshot | null = null;
  const repositoryBaselines: Array<{ path: string; baselineSnapshot: DirectorySnapshot }> = [];
  try {
    baselineSnapshot = preparedWorkspace
      ? await captureDirectorySnapshot(input.workspaceLocalDir, {
          exclude: preparedWorkspace.gitBacked
            ? [
                ...GIT_ARCHIVE_EXCLUDES,
                ".proprio-runtime",
                ...(projectRepositories.length > 0 ? [PROJECT_REPOSITORIES_DIR] : preparedWorkspace.excludedPaths ?? []),
              ]
            : [".proprio-runtime", ...(preparedWorkspace.excludedPaths ?? []), ...(input.workspaceFileMode === "all" ? input.workspaceExclude ?? [] : [])],
        })
      : null;
    for (const repository of projectRepositories) {
      repositoryBaselines.push({
        path: repository,
        baselineSnapshot: await captureDirectorySnapshot(path.join(input.workspaceLocalDir, repository), {
          exclude: [...GIT_ARCHIVE_EXCLUDES, ".proprio-runtime"],
        }),
      });
    }
    // A signal can fire while the local baseline is being captured. Do not
    // enter remote asset staging or return a prepared runtime after that point.
    input.signal?.throwIfAborted();
  } catch (error) {
    await rethrowAfterCleanup(error);
  }

  try {
    const stagedAssetKeys = new Set<string>();
    if (input.privateRuntime) {
      // Let the tiny allocation command finish even if staging is cancelled so
      // a directory created remotely is observable and can be removed below.
      const result = await runSshCommand(input.spec, "umask 077; mktemp -d /tmp/proprio-ssh-runtime.XXXXXXXXXX", { timeoutMs: 15_000 });
      const directory = result.stdout.trim();
      if (!/^\/tmp\/proprio-ssh-runtime\.[A-Za-z0-9]+$/.test(directory)) throw new Error("SSH private runtime directory unavailable");
      runtimeRootDir = privateRuntimeDir = directory;
      if (input.signal?.aborted) {
        input.signal.throwIfAborted();
      }
    }
    for (const asset of input.assets ?? []) {
      if (!/^[A-Za-z0-9_-]+$/.test(asset.key)) throw new Error("Invalid SSH runtime asset key");
      if (stagedAssetKeys.has(asset.key)) throw new Error(`Duplicate SSH runtime asset key: ${asset.key}`);
      stagedAssetKeys.add(asset.key);
      const remoteDir = path.posix.join(runOwnedRuntimeDir ?? runtimeRootDir, "assets", asset.key);
      assetDirs[asset.key] = remoteDir;
      await syncDirectoryToSsh({
        spec: input.spec,
        localDir: asset.localDir,
        remoteDir,
        followSymlinks: asset.followSymlinks,
        exclude: asset.exclude,
        onProgress: input.onProgress,
        progressLabel: asset.key,
        signal: input.signal,
      });
    }
  } catch (error) {
    // Asset staging has not launched the provider. Preserve the intact local
    // workspace and discard only this run's partial remote staging tree.
    await rethrowAfterCleanup(error);
  }

  // Stage each referenced (additional) project as a plain, read-only tree in its
  // own `projects/<projectId>` namespace. Assets live under `assets/`, so a
  // project ID cannot collide with an asset key. Additional sources never get
  // the anchor's git-history/overlay semantics. Per-project failure
  // isolation: one project's failure logs a warning and is skipped; the run and
  // the other projects continue (no workspace restore, unlike an asset failure).
  const seenAdditionalSourceIds = new Set<string>();
  for (const source of input.additionalSources ?? []) {
    const { localPath, projectId, ignoreResolution } = source;
    if (seenAdditionalSourceIds.has(projectId)) {
      console.warn(`[proprio] Duplicate referenced project ${projectId}; skipping the later source.`);
      continue;
    }
    seenAdditionalSourceIds.add(projectId);
    try {
      if (!path.posix.isAbsolute(localPath)) {
        throw new Error(`additional source localPath is not an absolute path: ${localPath}`);
      }
      if (
        projectId.length === 0 ||
        projectId.includes("/") ||
        projectId.includes("\\") ||
        projectId.includes("..")
      ) {
        throw new Error(`additional source projectId is not a simple path segment: ${projectId}`);
      }
      // Fail closed: a project whose ignore resolution failed is not staged at
      // all — the existing per-project skip-and-warn path below handles it.
      if (ignoreResolution.kind === "failed") {
        throw new Error(`referenced project ignore resolution failed: ${ignoreResolution.reason}`);
      }
      const remoteDir = path.posix.join(runOwnedRuntimeDir ?? runtimeRootDir, "projects", projectId);
      partialAdditionalSourceDirs[projectId] = remoteDir;
      const exclude = mergeExcludes(
        REMOTE_ADDITIONAL_SOURCE_HEAVY_DIR_EXCLUDES,
        referencedSourceIgnoreExcludeEntries(ignoreResolution),
      );
      await syncDirectoryToSsh({
        spec: input.spec,
        localDir: localPath,
        remoteDir,
        exclude,
        onProgress: input.onProgress,
        progressLabel: `project-${projectId}`,
        signal: input.signal,
      });
      additionalSourceDirs[projectId] = remoteDir;
    } catch (error) {
      if (input.signal?.aborted) {
        await rethrowAfterCleanup(error);
      }
      const partialDir = partialAdditionalSourceDirs[projectId];
      if (partialDir) {
        const cleanupErrors = await discardRemoteDirs([partialDir]);
        if (cleanupErrors.length > 0) {
          console.warn(`[proprio] Failed to discard partial referenced project ${projectId} staging: ${String(cleanupErrors[0])}`);
        }
        delete partialAdditionalSourceDirs[projectId];
      }
      console.warn(
        `[proprio] Failed to stage referenced project ${projectId}; skipping it. ${String(error)}`,
      );
    }
  }

  try {
    // The final transfer can resolve just before cancellation. Check again so
    // an aborted run never returns a prepared runtime to the provider.
    input.signal?.throwIfAborted();
  } catch (error) {
    await rethrowAfterCleanup(error);
  }

  const restore = async (onProgress?: RuntimeProgressSink) => {
    let failure: unknown;
    try {
      if (preparedWorkspace && baselineSnapshot) await restoreWorkspaceFromSshExecution({
        spec: input.spec,
        localDir: input.workspaceLocalDir,
        remoteDir: workspaceRemoteDir,
        baselineSnapshot,
        restoreGitHistory: preparedWorkspace.gitBacked,
        onProgress,
        repositories: repositoryBaselines,
      });
    } catch (error) { failure = error; }
    for (const asset of input.assets ?? []) {
      if (!asset.restore) continue;
      try { await asset.restore({
        assetDir: assetDirs[asset.key] ?? path.posix.join(runtimeRootDir, "assets", asset.key),
        readFile: (remotePath) => readRemoteFile(input.spec, remotePath),
      }); } catch (error) { failure ??= error; }
    }
    if (!input.retainRuntime) {
      try { await cleanupPrivateRuntime(); } catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
  };
  let privateRestore: Promise<void> | undefined;

  return {
    spec: input.spec,
    workspaceLocalDir: input.workspaceLocalDir,
    workspaceRemoteDir,
    runtimeRootDir,
    assetDirs,
    additionalSourceDirs,
    disposeRuntime: cleanupPrivateRuntime,
    restoreWorkspace: (onProgress?: RuntimeProgressSink) => {
      if (!input.privateRuntime || input.retainRuntime) return restore(onProgress);
      return privateRestore ??= restore(onProgress);
    },
  };
}
