import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CommandRunner,
  installCommand,
  installGitPayload,
  removeGitStagingRoot,
  resolveGitHubRef,
  resolveGitInstallRequest,
  resolveGitInstallWorkspacePackages,
  resolveNpmInstallRequest,
  runCommandWithDiagnostics,
} from "../commands/install.js";
import { uninstallCommand } from "../commands/uninstall.js";
import { resolveProprioInstanceId } from "../config/home.js";
import {
  INSTALL_MANIFEST_VERSION,
  flipCurrentAtomic,
  initializeInstallStore,
  payloadPathFor,
  readInstallManifest,
  resolveInstallStorePaths,
  withInstallStoreLock,
  writeInstallManifestAtomic,
} from "../install-store.js";
import { resolveCliVersion } from "../version.js";
import { createGitCheckoutRunCommand } from "./fixtures/managed-git-checkout.js";
import { systemdServiceName } from "../services/service-manager.js";

const ORIGINAL_ENV = { ...process.env };

describe("managed install commands", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "proprio-install-command-"));
    process.env = {
      ...ORIGINAL_ENV,
      HOME: path.join(root, "home"),
      PROPRIO_HOME: path.join(root, "home", ".proprio"),
      PATH: path.join(root, "bin"),
      SHELL: "/bin/bash",
    };
    fs.mkdirSync(process.env.HOME!, { recursive: true });
    fs.mkdirSync(process.env.PATH!, { recursive: true });
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_TOKEN;
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...ORIGINAL_ENV };
    fs.rmSync(root, { recursive: true, force: true });
  });

  function stageFakeCorepack() {
    // Presence marker only. The Git packaging tests stub every command.
    const executable = path.join(process.env.PATH!, "corepack");
    fs.writeFileSync(executable, "#!/bin/sh\nexit 99\n", { mode: 0o700 });
    return executable;
  }

  it("selects stable, canary, and exact-version npm sources", () => {
    expect(resolveNpmInstallRequest({})).toEqual({ spec: "latest", channel: "latest" });
    expect(resolveNpmInstallRequest({ canary: true })).toEqual({ spec: "canary", channel: "canary" });
    expect(resolveNpmInstallRequest({ version: "2026.720.0" })).toEqual({
      spec: "2026.720.0",
      channel: "pinned",
    });
    expect(() => resolveNpmInstallRequest({ canary: true, version: "1.2.3" })).toThrow();
    expect(() => resolveNpmInstallRequest({ version: "latest" })).toThrow();
  });

  it.each([{}, { canary: true }, { version: "1.2.3" }])("rejects registry installation for %j", async (options) => {
    const runCommand = vi.fn<CommandRunner>();
    await expect(installCommand(options, { runCommand })).rejects.toThrow("registry installation and updates are disabled");
    expect(runCommand).not.toHaveBeenCalled();
    expect(fs.existsSync(resolveInstallStorePaths().cliRoot)).toBe(false);
  });

  it("resolves branch, tag, full SHA, and short SHA refs through GitHub", async () => {
    const repo = "example/proprio-fork";
    const sha = "a".repeat(40);
    const runCommand = vi.fn(async (_file: string, _args: string[]) => ({ stdout: JSON.stringify({ sha }), stderr: "" }));
    const refs = ["main", "v1.2.3", sha, sha.slice(0, 12)];
    for (const ref of refs) {
      await expect(resolveGitHubRef(repo, ref, runCommand)).resolves.toBe(sha);
    }
    expect(runCommand.mock.calls.map((call) => call[1].at(-1))).toEqual(
      refs.map((ref) => `https://api.github.com/repos/${repo}/commits/${ref}`),
    );
  });

  it("resolves an exact public SHA over isolated Git transport after anonymous API rate limiting", async () => {
    const sha = "c".repeat(40);
    process.env.HTTPS_PROXY = "http://qualification-proxy.invalid:8080";
    process.env.NODE_EXTRA_CA_CERTS = "/tmp/qualification-ca.pem";
    const runCommand = vi.fn(async (file: string, args: string[], options?: Parameters<CommandRunner>[2]) => {
      if (file === "curl") throw new Error("The requested URL returned error: 403");
      if (file === "git" && args.includes("fetch")) {
        expect(args).toContain("--filter=blob:none");
        expect(args).toContain("credential.helper=");
        expect(args).toContain("core.askPass=");
        expect(options?.env).toMatchObject({ GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "https" });
        expect(options?.env).toMatchObject({ HTTPS_PROXY: process.env.HTTPS_PROXY, NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS });
        expect(options?.env?.GIT_CONFIG_GLOBAL).toBe(os.devNull);
        expect(options?.env).not.toHaveProperty("GH_TOKEN");
        expect(options?.env).not.toHaveProperty("GITHUB_TOKEN");
        expect(options?.env?.HOME).toContain("proprio-public-ref-");
        return { stdout: "", stderr: "" };
      }
      if (file === "git" && args.at(-1) === "FETCH_HEAD^{commit}") {
        return { stdout: `${sha}\n`, stderr: "" };
      }
      return { stdout: "", stderr: "" };
    });

    await expect(resolveGitHubRef("groktopus/proprio", `${sha}^0`, runCommand)).resolves.toBe(sha);
    expect(runCommand.mock.calls.map(([file]) => file)).toEqual(["curl", "git", "git", "git"]);
    const fetch = runCommand.mock.calls[2]?.[1];
    expect(fetch).toContain("--depth=1");
    expect(fetch).toContain("https://github.com/groktopus/proprio.git");
    expect(fetch).toContain(sha);
  });

  it("does not use the public SHA fallback for named refs or authenticated requests", async () => {
    const runCommand = vi.fn(async () => { throw new Error("The requested URL returned error: 403"); });
    await expect(resolveGitHubRef("groktopus/proprio", "main", runCommand)).rejects.toThrow("returned error: 403");
    expect(runCommand).toHaveBeenCalledOnce();

    process.env.GH_TOKEN = "credential-present";
    await expect(resolveGitHubRef("groktopus/proprio", "d".repeat(40), runCommand)).rejects.toThrow("returned error: 403");
    expect(runCommand).toHaveBeenCalledTimes(2);
  });

  it("redacts the bearer token from the GitHub curl config when the request fails", async () => {
    const token = "diagnostic-github-token-secret";
    vi.stubEnv("GH_TOKEN", token);
    let configFile = "";
    const runCommand = vi.fn<CommandRunner>(async (file, args, options, diagnosticOptions) => {
      expect(file).toBe("curl");
      const configIndex = args.indexOf("--config");
      expect(configIndex).toBeGreaterThanOrEqual(0);
      configFile = args[configIndex + 1] ?? "";
      const config = fs.readFileSync(configFile, "utf8");
      expect(config).toContain(`Authorization: Bearer ${token}`);
      return runCommandWithDiagnostics(process.execPath, [
        "-e",
        "const fs = require('node:fs'); fs.writeSync(2, process.env.GH_TOKEN); fs.writeSync(2, fs.readFileSync(process.argv[1], 'utf8')); process.exit(23)",
        configFile,
      ], options, diagnosticOptions);
    });

    const error = await resolveGitHubRef("groktopus/proprio", "main", runCommand).then(
      () => { throw new Error("expected GitHub request to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    expect(error.message).toContain("[REDACTED]");
    expect(error.message).not.toContain(token);
    expect(error.message).toContain("code=23");
    expect(error.stderr).not.toContain(token);
    expect(error.stderr).toContain("[REDACTED]");
    expect(JSON.stringify(error)).not.toContain(token);
    expect(inspect(error)).not.toContain(token);
    expect(fs.existsSync(configFile)).toBe(false);
  });

  it("supports fork overrides and classifies SHA refs as pinned", () => {
    expect(resolveGitInstallRequest({ ref: "feature/test", repo: "HenkDz/proprio" })).toEqual({ repo: "HenkDz/proprio", ref: "feature/test", pinned: false });
    expect(resolveGitInstallRequest({ ref: "abcdef1" })).toEqual({ repo: "groktopus/proprio", ref: "abcdef1", pinned: true });
    expect(() => resolveGitInstallRequest({ repo: "HenkDz/proprio" })).toThrow("requires --ref");
  });

  it("requires explicit non-interactive consent before resolving git refs", async () => {
    const runCommand = vi.fn();

    await expect(installCommand({ ref: "master", repo: "HenkDz/proprio" }, { runCommand }))
      .rejects.toThrow("Re-run with --yes");

    expect(runCommand).not.toHaveBeenCalled();
  });

  it("reuses a SHA-keyed git payload without downloading or rebuilding", async () => {
    const sha = "b".repeat(40);
    const paths = resolveInstallStorePaths();
    const payloadPath = payloadPathFor(paths, "git", sha.slice(0, 12));
    const packageRoot = path.join(payloadPath, "node_modules", "proprio");
    fs.mkdirSync(path.join(packageRoot, "dist"), { recursive: true });
    fs.writeFileSync(path.join(packageRoot, "package.json"), JSON.stringify({ version: "0.3.1" }));
    fs.writeFileSync(path.join(packageRoot, "dist", "index.js"), "#!/usr/bin/env node\n");
    const runCommand = vi.fn(async (_file: string, _args: string[]) => ({ stdout: "0.3.1\n", stderr: "" }));
    await expect(installGitPayload("groktopus/proprio", sha, runCommand, paths)).resolves.toEqual({ payloadPath, reused: true, version: "0.3.1" });
    expect(runCommand).toHaveBeenCalledOnce();
    expect(runCommand.mock.calls[0]?.[0]).toBe(process.execPath);
  });

  it.each(["missing", "directory", "non-executable file"])(
    "stops Git-source install before archive fetch or managed-store writes when Corepack is %s",
    async (state) => {
      const corepack = path.join(process.env.PATH!, "corepack");
      if (state === "directory") fs.mkdirSync(corepack);
      if (state === "non-executable file") fs.writeFileSync(corepack, "", { mode: 0o600 });
      const paths = resolveInstallStorePaths();
      const fixture = createGitCheckoutRunCommand("e".repeat(40));
      const runCommand = vi.fn(async (file: string, args: string[], options?: Parameters<CommandRunner>[2]) =>
        path.basename(file) === "corepack" ? runCommandWithDiagnostics(file, args, options) : fixture(file, args, options));

      await expect(installCommand({ ref: "main", yes: true }, { runCommand }))
        .rejects.toThrow(/requires Corepack on PATH.*corepack --version/);
      expect(runCommand.mock.calls.map(([file, args]) => [file, args.at(-1)])).toEqual([
        ["curl", "https://api.github.com/repos/groktopus/proprio/commits/main"],
      ]);
      expect(fs.existsSync(paths.proprioHome)).toBe(false);
      expect(fs.existsSync(paths.shimPath)).toBe(false);
    },
  );

  it("rejects a missing Corepack before the uncached Git payload builder writes or downloads", async () => {
    const paths = resolveInstallStorePaths();
    const runCommand = vi.fn(async () => { throw new Error("Unexpected attempt to run a command"); });

    await expect(installGitPayload("groktopus/proprio", "f".repeat(40), runCommand, paths))
      .rejects.toThrow("Git-source installation requires Corepack on PATH");
    expect(runCommand).not.toHaveBeenCalled();
    expect(fs.existsSync(paths.proprioHome)).toBe(false);
  });

  it("retries transient ENOTEMPTY errors while removing a Git staging directory", async () => {
    const directoryNotEmpty = Object.assign(new Error("Directory not empty"), { code: "ENOTEMPTY" });
    const remove = vi.fn()
      .mockImplementationOnce(() => { throw directoryNotEmpty; })
      .mockImplementationOnce(() => { throw directoryNotEmpty; })
      .mockImplementationOnce(() => undefined);
    const wait = vi.fn(async () => undefined);

    await removeGitStagingRoot("/tmp/git-staging", { remove, wait });

    expect(remove).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls.map(([delayMs]) => delayMs)).toEqual([100, 200]);
  });

  it("stops retrying Git staging cleanup after the bounded ENOTEMPTY retries", async () => {
    const directoryNotEmpty = Object.assign(new Error("Directory not empty"), { code: "ENOTEMPTY" });
    const remove = vi.fn(() => { throw directoryNotEmpty; });
    const wait = vi.fn(async () => undefined);

    await expect(removeGitStagingRoot("/tmp/git-staging", { remove, wait })).rejects.toBe(directoryNotEmpty);

    expect(remove).toHaveBeenCalledTimes(4);
    expect(wait.mock.calls.map(([delayMs]) => delayMs)).toEqual([100, 200, 300]);
  });

  it("preserves both Git payload and staging cleanup errors", async () => {
    stageFakeCorepack();
    const primaryError = new Error("Archive extraction failed");
    const cleanupError = Object.assign(new Error("Staging directory remains"), { code: "EACCES" });
    const fixture = createGitCheckoutRunCommand("f".repeat(40));
    const runCommand: CommandRunner = (file, args, options) => file === "tar"
      ? Promise.reject(primaryError)
      : fixture(file, args, options);
    const removeStagingRoot = vi.fn(async () => { throw cleanupError; });

    const error = await installGitPayload(
      "groktopus/proprio",
      "f".repeat(40),
      runCommand,
      resolveInstallStorePaths(),
      { removeStagingRoot },
    ).catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(AggregateError);
    if (!(error instanceof AggregateError)) throw error;
    expect(error.errors).toEqual([primaryError, cleanupError]);
    expect(removeStagingRoot).toHaveBeenCalledOnce();
  });

  it("preserves filesystem resolution for symlink-relative PATH components", async () => {
    const usr = path.join(root, "usr");
    fs.mkdirSync(path.join(usr, "bin"), { recursive: true });
    fs.mkdirSync(path.join(usr, "local", "bin"), { recursive: true });
    const link = path.join(root, "merged-bin");
    fs.symlinkSync(path.join(usr, "bin"), link);
    process.env.PATH = path.join(usr, "local", "bin");
    const executable = stageFakeCorepack();
    process.env.PATH = `${link}/../local/bin`;

    const runCommand = createGitCheckoutRunCommand("9".repeat(40));
    await installCommand({ ref: "main", yes: true }, { runCommand });

    const corepackCalls = runCommand.mock.calls.filter(([file]) => path.basename(file) === "corepack");
    expect(corepackCalls).not.toHaveLength(0);
    for (const [file] of corepackCalls) {
      expect(path.isAbsolute(file)).toBe(true);
      expect(fs.realpathSync.native(file)).toBe(fs.realpathSync.native(executable));
    }
  });

  it("does not recreate the store if uninstall wins after cache discovery without Corepack", async () => {
    const sha = "8".repeat(40);
    const paths = resolveInstallStorePaths();
    const corepack = stageFakeCorepack();
    const fixture = createGitCheckoutRunCommand(sha);
    await installCommand({ ref: "main", yes: true }, { runCommand: fixture });
    fs.unlinkSync(corepack);

    const cachedPayload = payloadPathFor(paths, "git", sha.slice(0, 12));
    const exists = fs.existsSync.bind(fs);
    const withoutCorepack = createGitCheckoutRunCommand(sha);
    const observeCache = vi.spyOn(fs, "existsSync").mockImplementation((target) => {
      const present = exists(target);
      if (target === cachedPayload && present) {
        // Deterministically simulate the other process completing uninstall
        // immediately after this process observes the cache entry.
        fs.unlinkSync(paths.shimPath);
        fs.rmSync(paths.cliRoot, { recursive: true });
      }
      return present;
    });
    try {
      await expect(installCommand({ ref: "main", yes: true }, { runCommand: withoutCorepack }))
        .rejects.toThrow("requires Corepack on PATH");
    } finally {
      observeCache.mockRestore();
    }
    expect(withoutCorepack).toHaveBeenCalledOnce();
    expect(fs.existsSync(paths.cliRoot)).toBe(false);
    expect(fs.existsSync(paths.shimPath)).toBe(false);
  });

  it("installs a GitHub branch through codeload and reuses the resolved SHA", async () => {
    const corepack = stageFakeCorepack();
    const sha = "c".repeat(40);
    const runCommand = createGitCheckoutRunCommand(sha);
    await installCommand({ ref: "master", repo: "HenkDz/proprio", yes: true }, { runCommand });
    // An already-built payload can still be activated without Corepack.
    fs.unlinkSync(corepack);
    await installCommand({ ref: "master", repo: "HenkDz/proprio", yes: true }, { runCommand });
    const manifest = readInstallManifest(resolveInstallStorePaths());
    expect(manifest).toMatchObject({ source: "git", repo: "HenkDz/proprio", ref: "master", sha });
    expect(manifest?.payloadPath).toContain(path.join("git", sha.slice(0, 12)));
    expect(runCommand.mock.calls.filter(([command, args]) => command === "curl" && args.includes("--output"))).toHaveLength(1);
    expect(runCommand.mock.calls.filter(([command, args]) => command === corepack && args[1] === "install")).toHaveLength(1);
    expect(runCommand.mock.calls.filter(([command, args]) => command === corepack && args.includes("pack"))).toHaveLength(2);
    expect(runCommand.mock.calls.filter(([command, args]) => command === process.execPath && args[0]?.endsWith("prepare-bundled-package.mjs"))).toHaveLength(1);
    expect(runCommand.mock.calls.filter(([command, args]) => command === "npm" && args[0] === "pack")).toHaveLength(2);
    const installCall = runCommand.mock.calls.find(([command, args]) => command === "sh" && args[4] === "install");
    expect(installCall?.[1].filter((arg) => arg.endsWith(".tgz"))).toHaveLength(4);
  });

  it("prepares the UI and skills before staging the bundled server during a Git install", async () => {
    stageFakeCorepack();
    const runCommand = createGitCheckoutRunCommand("d".repeat(40), { bundleServerAssets: true });

    await expect(installCommand({ ref: "main", yes: true }, { runCommand })).resolves.toBeUndefined();

    const ui = runCommand.mock.calls.findIndex(([, args]) => args.includes("prepare:ui-dist"));
    const serverBundle = runCommand.mock.calls.findIndex(([, args]) =>
      args[0]?.endsWith("prepare-bundled-package.mjs") && path.basename(args[1]) === "server");
    expect(ui).toBeGreaterThan(-1);
    expect(serverBundle).toBeGreaterThan(ui);
    expect(readInstallManifest(resolveInstallStorePaths())?.sha).toBe("d".repeat(40));
  });

  it("upgrades an existing managed Git payload with the fixed source installer", async () => {
    stageFakeCorepack();
    const baseSha = "b".repeat(40);
    const nextSha = "d".repeat(40);
    await installCommand({ ref: "main", yes: true }, { runCommand: createGitCheckoutRunCommand(baseSha) });
    const paths = resolveInstallStorePaths();
    const instance = path.join(paths.proprioHome, "instances", "default");
    fs.mkdirSync(instance, { recursive: true });
    fs.writeFileSync(path.join(instance, "retained.txt"), "saved work");

    await installCommand({ ref: "main", yes: true }, {
      runCommand: createGitCheckoutRunCommand(nextSha, { bundleServerAssets: true }),
    });

    const manifest = readInstallManifest(paths);
    expect(manifest?.sha).toBe(nextSha);
    expect(manifest?.previous[0]?.sha).toBe(baseSha);
    expect(fs.readFileSync(path.join(instance, "retained.txt"), "utf8")).toBe("saved work");
  });

  it("does not activate a Git installation when UI preparation fails", async () => {
    stageFakeCorepack();
    const fixture = createGitCheckoutRunCommand("d".repeat(40), { bundleServerAssets: true });
    const runCommand: CommandRunner = (file, args, options) => args.includes("prepare:ui-dist")
      ? Promise.reject(new Error("UI preparation failed"))
      : fixture(file, args, options);

    await expect(installCommand({ ref: "main", yes: true }, { runCommand })).rejects.toThrow("UI preparation failed");

    const paths = resolveInstallStorePaths();
    expect(fs.existsSync(paths.manifestPath)).toBe(false);
    expect(fs.existsSync(paths.currentPath)).toBe(false);
    expect(fs.existsSync(paths.shimPath)).toBe(false);
  });

  it("builds git checkouts with NODE_ENV cleared so ambient production mode keeps devDependencies", async () => {
    const corepack = stageFakeCorepack();
    process.env.PATH = path.relative(process.cwd(), path.dirname(corepack));
    process.env.NODE_ENV = "production";
    const sha = "d".repeat(40);
    const runCommand = createGitCheckoutRunCommand(sha);
    await expect(installGitPayload("groktopus/proprio", sha, runCommand, resolveInstallStorePaths())).resolves.toMatchObject({ version: "0.3.1", reused: false });
    const corepackCalls = runCommand.mock.calls.filter(([file]) => path.basename(file) === "corepack");
    for (const [file] of corepackCalls) {
      expect(path.isAbsolute(file)).toBe(true);
      expect(fs.realpathSync.native(file)).toBe(fs.realpathSync.native(corepack));
    }
    const buildCalls = runCommand.mock.calls.filter(([file, args]) =>
      file === "bash" ||
      path.basename(file) === "corepack" ||
      (file === "npm" && args[0] === "pack") ||
      (file === process.execPath && args[0]?.endsWith("prepare-bundled-package.mjs")));
    expect(buildCalls).toHaveLength(9);
    for (const call of buildCalls) {
      const env = call[2]?.env;
      expect(env, `${call[0]} ${call[1].join(" ")} must run with an explicit env`).toBeDefined();
      expect(env, `${call[0]} ${call[1].join(" ")} must not inherit NODE_ENV`).not.toHaveProperty("NODE_ENV");
    }
    const uiPackCall = buildCalls.find(([file, , options]) => path.basename(file) === "corepack" && options?.env?.PROPRIO_RELEASE_REUSE_UI_DIST === "1");
    expect(uiPackCall).toBeDefined();
  });

  it("resolves the complete server workspace dependency closure in dependency order", () => {
    const checkout = path.join(root, "checkout");
    const packages = [
      { dir: "packages/shared", name: "@groktopus/shared", dependencies: {} },
      { dir: "packages/db", name: "@groktopus/db", dependencies: { "@groktopus/shared": "workspace:*" } },
      { dir: "server", name: "@groktopus/server", dependencies: { "@groktopus/db": "workspace:*" } },
    ];
    fs.mkdirSync(path.join(checkout, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(checkout, "scripts", "release-package-manifest.json"), JSON.stringify(packages.map(({ dir, name }) => ({ dir, name }))));
    for (const workspacePackage of packages) {
      fs.mkdirSync(path.join(checkout, workspacePackage.dir), { recursive: true });
      fs.writeFileSync(path.join(checkout, workspacePackage.dir, "package.json"), JSON.stringify({ name: workspacePackage.name, dependencies: workspacePackage.dependencies }));
    }

    expect(resolveGitInstallWorkspacePackages(checkout).map(({ name }) => name)).toEqual([
      "@groktopus/shared",
      "@groktopus/db",
      "@groktopus/server",
    ]);
  });

  it("reports bounded, redacted child-process diagnostics with safe child status", async () => {
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      "const fs = require('node:fs'); fs.writeSync(1, 'large-output-prefix'); fs.writeSync(1, 'x'.repeat(6000)); fs.writeSync(1, 'stdout-tail-marker'); fs.writeSync(2, 'API_TOKEN=diagnostic-secret\\nstderr-tail-marker'); process.exit(23)",
    ]).then(() => { throw new Error("expected command to fail"); }, (caught: unknown) => caught as Error & { code?: number; cause?: unknown });

    expect(error.message).toContain(`Command failed: ${path.basename(process.execPath)} -e`);
    expect(error.message).toContain("code=23");
    expect(error.message).toContain("stdout-tail-marker");
    expect(error.message).toContain("stderr-tail-marker");
    expect(error.message).not.toContain("large-output-prefix");
    expect(error.message).not.toContain("diagnostic-secret");
    expect(error.message.length).toBeLessThan(9_000);
    expect(error.code).toBe(23);
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain("diagnostic-secret");
    expect(inspect(error)).not.toContain("diagnostic-secret");

    const signaled = await runCommandWithDiagnostics(process.execPath, ["-e", "process.kill(process.pid, 'SIGTERM')"]).then(
      () => { throw new Error("expected signaled command to fail"); },
      (caught: unknown) => caught as Error & { signal?: string; cause?: unknown },
    );
    expect(signaled.message).toContain(`Command failed: ${path.basename(process.execPath)} -e`);
    expect(signaled.message).toContain("signal=SIGTERM");
    expect(signaled.message).toContain("code=unavailable");
    expect(signaled.signal).toBe("SIGTERM");
    expect(signaled.cause).toBeUndefined();
  });

  it("bounds credential assignment parsing for large delimiter-free output", async () => {
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      "const fs = require('node:fs'); fs.writeSync(1, 'x'.repeat(2_000_000)); process.exit(19)",
    ]).then(
      () => { throw new Error("expected large-output command to fail"); },
      (caught: unknown) => caught as Error,
    );

    expect(error.message).toContain("[truncated to last 4000 characters]");
    expect(error.message.length).toBeLessThan(9_000);
  });

  it("redacts known secrets before taking a bounded output tail", async () => {
    const secret = "cross-cutoff-secret-token";
    const leakedSuffix = secret.slice(10);
    const suffixLength = 4_000 + 10 - secret.length;
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      `const fs = require('node:fs'); fs.writeSync(2, 'x'.repeat(100) + ${JSON.stringify(secret)} + 'y'.repeat(${suffixLength})); process.exit(21)`,
    ], undefined, { knownSecrets: [secret] }).then(
      () => { throw new Error("expected command to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    expect(error.message).not.toContain(secret);
    expect(error.message).not.toContain(leakedSuffix);
    expect(error.stderr).not.toContain(secret);
    expect(error.stderr).not.toContain(leakedSuffix);
  });

  it("redacts complete Cookie and Set-Cookie header values", async () => {
    const cookieValues = ["session=alpha", "theme=dark", "csrf=omega", "sid=delta"];
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      `const fs = require('node:fs'); fs.writeSync(2, 'Cookie: ${cookieValues[0]}; ${cookieValues[1]}\\nSet-Cookie: ${cookieValues[2]}; ${cookieValues[3]}\\n'); process.exit(22)`,
    ]).then(
      () => { throw new Error("expected command to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    for (const cookie of cookieValues) {
      expect(error.message).not.toContain(cookie);
      expect(error.stderr).not.toContain(cookie);
    }
    expect(error.stderr).toContain("Cookie: [REDACTED]");
    expect(error.stderr).toContain("Set-Cookie: [REDACTED]");
  });

  it.each([
    ["Authorization: Basic diagnostic-header-basic-secret", "diagnostic-header-basic-secret"],
    ["Cookie: session=diagnostic-header-cookie-secret; theme=dark", "diagnostic-header-cookie-secret"],
  ])("redacts credential values printed without their header name", async (header, secret) => {
    vi.stubEnv("HEADER_OUTPUT_SECRET", secret);
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      "const fs = require('node:fs'); fs.writeSync(2, process.env.HEADER_OUTPUT_SECRET); process.exit(26)",
      "--",
      "--header",
      header,
    ]).then(
      () => { throw new Error("expected header-bearing command to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    expect(error.message).not.toContain(secret);
    expect(error.stderr).not.toContain(secret);
    expect(error.stderr).toContain("[REDACTED]");
  });

  it.each([
    ["Digest", "username=alice, realm=example, nonce=n, uri=/, response=diagnostic-digest-response-secret", "diagnostic-digest-response-secret"],
    ["Custom", "diagnostic-custom-scheme-token", "diagnostic-custom-scheme-token"],
  ])("omits stderr for Authorization %s components that may be echoed independently", async (scheme, value, secret) => {
    vi.stubEnv("HEADER_OUTPUT_SECRET", secret);
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      "const fs = require('node:fs'); fs.writeSync(2, process.env.HEADER_OUTPUT_SECRET); process.exit(26)",
      "--",
      "--header",
      `Authorization: ${scheme} ${value}`,
    ]).then(
      () => { throw new Error("expected header-bearing command to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    expect(error.message).not.toContain(secret);
    expect(error.stderr).not.toContain(secret);
    expect(error.stderr).toBe("[omitted for opaque credential source]");
  });

  it.each([
    { label: "separate --proxy-user", args: ["--proxy-user", "diagnostic-proxy-user:diagnostic-proxy-password"], secret: "diagnostic-proxy-password" },
    { label: "assigned --proxy-user", args: ["--proxy-user=diagnostic-proxy-user:diagnostic-proxy-password"], secret: "diagnostic-proxy-password" },
    { label: "separate --oauth2-bearer", args: ["--oauth2-bearer", "diagnostic-oauth2-bearer-secret"], secret: "diagnostic-oauth2-bearer-secret" },
    { label: "assigned --oauth2-bearer", args: ["--oauth2-bearer=diagnostic-oauth2-bearer-secret"], secret: "diagnostic-oauth2-bearer-secret" },
    { label: "separate --pass", args: ["--pass", "diagnostic-pass-secret"], secret: "diagnostic-pass-secret" },
    { label: "assigned --pass", args: ["--pass=diagnostic-pass-secret"], secret: "diagnostic-pass-secret" },
    { label: "separate --proxy-pass", args: ["--proxy-pass", "diagnostic-proxy-pass-secret"], secret: "diagnostic-proxy-pass-secret" },
    { label: "assigned --proxy-pass", args: ["--proxy-pass=diagnostic-proxy-pass-secret"], secret: "diagnostic-proxy-pass-secret" },
  ])("redacts bare credentials from curl $label diagnostics", async ({ args: credentialArgs, secret }) => {
    vi.stubEnv("FLAG_OUTPUT_SECRET", secret);
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      "const fs = require('node:fs'); fs.writeSync(2, process.env.FLAG_OUTPUT_SECRET); process.exit(26)",
      "--",
      ...credentialArgs,
    ]).then(
      () => { throw new Error("expected credential-bearing command to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    expect(error.message).not.toContain(secret);
    expect(error.stderr).not.toContain(secret);
    expect(error.stderr).toContain("[REDACTED]");
  });

  it.each([
    { label: "--netrc", args: ["--netrc"] },
    { label: "-n", args: ["-n"] },
    { label: "--netrc-optional", args: ["--netrc-optional"] },
    { label: "separate --netrc-file", args: ["--netrc-file", "/tmp/proprio-netrc"] },
    { label: "assigned --netrc-file", args: ["--netrc-file=/tmp/proprio-netrc"] },
  ])("omits stderr for curl $label credential sources", async ({ args: credentialArgs }) => {
    const secret = "diagnostic-netrc-secret";
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      `const fs = require('node:fs'); fs.writeSync(2, ${JSON.stringify(secret)}); process.exit(30)`,
      "--",
      ...credentialArgs,
      "https://example.invalid",
    ]).then(
      () => { throw new Error("expected netrc-bearing command to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    expect(error.message).not.toContain(secret);
    expect(error.stderr).toBe("[omitted for opaque credential source]");
  });

  it("does not treat curl -N as the netrc option", async () => {
    const diagnostic = "diagnostic-no-buffer-output";
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      `const fs = require('node:fs'); fs.writeSync(2, ${JSON.stringify(diagnostic)}); process.exit(32)`,
      "--",
      "-N",
    ]).then(
      () => { throw new Error("expected -N command to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    expect(error.stderr).toBe(diagnostic);
  });

  it.each([
    { label: "empty password", url: "https://diagnostic-uri-user:@host", secrets: ["diagnostic-uri-user"] },
    { label: "absent password", url: "https://diagnostic-uri-user@host", secrets: ["diagnostic-uri-user"] },
    { label: "SOCKS user and password", url: "socks5h://diagnostic-socks-user:diagnostic-socks-pass@host", secrets: ["diagnostic-socks-user", "diagnostic-socks-pass"] },
    { label: "percent-encoded SOCKS userinfo", url: "socks5h://diagnostic%2Buser:diagnostic%40pass@host", secrets: ["diagnostic+user", "diagnostic@pass"] },
  ])("redacts URI credentials from bare stderr and command context ($label)", async ({ url, secrets }) => {
    const echoed = secrets.join(" ");
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      `const fs = require('node:fs'); fs.writeSync(2, ${JSON.stringify(echoed)}); process.exit(31)`,
      "--",
      url,
    ]).then(
      () => { throw new Error("expected URI credential command to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    for (const secret of secrets) {
      expect(error.message).not.toContain(secret);
      expect(error.stderr).not.toContain(secret);
    }
    expect(error.message).toContain(url.replace(/:\/\/[^/@\s]*@/, "://[REDACTED]@"));
  });

  it.each([
    ["--header=Authorization: Basic diagnostic-inline-header-secret", "diagnostic-inline-header-secret"],
    ["--proxy-header=Cookie: session=diagnostic-inline-cookie-secret", "diagnostic-inline-cookie-secret"],
  ])("redacts bare credentials from inline header argument %s", async (headerArg, secret) => {
    vi.stubEnv("HEADER_OUTPUT_SECRET", secret);
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      "const fs = require('node:fs'); fs.writeSync(2, process.env.HEADER_OUTPUT_SECRET); process.exit(27)",
      "--",
      headerArg,
    ]).then(
      () => { throw new Error("expected inline header command to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    expect(error.message).not.toContain(secret);
    expect(error.stderr).not.toContain(secret);
    expect(error.stderr).toContain("[REDACTED]");
  });

  it("redacts a bare cookie printed to stderr when curl uses attached -H syntax", async () => {
    const secret = "diagnostic-attached-cookie-secret";
    vi.stubEnv("HEADER_OUTPUT_SECRET", secret);
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      "const fs = require('node:fs'); fs.writeSync(2, process.env.HEADER_OUTPUT_SECRET); process.exit(28)",
      "--",
      `-HCookie: session=${secret}`,
    ]).then(
      () => { throw new Error("expected attached-header command to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    expect(error.message).not.toContain(secret);
    expect(error.stderr).not.toContain(secret);
    expect(error.stderr).toContain("[REDACTED]");
  });

  it.each([
    { label: "separated --header", args: ["--header", "@/tmp/proprio-header-file"] },
    { label: "separated -H", args: ["-H", "@/tmp/proprio-header-file"] },
    { label: "inline --header", args: ["--header=@/tmp/proprio-header-file"] },
    { label: "inline --proxy-header", args: ["--proxy-header=@/tmp/proprio-header-file"] },
    { label: "attached -H", args: ["-H@/tmp/proprio-header-file"] },
  ])("omits stderr for curl $label file-backed headers", async ({ args: headerArgs }) => {
    const secret = "diagnostic-header-file-secret";
    vi.stubEnv("HEADER_OUTPUT_SECRET", secret);
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      "const fs = require('node:fs'); fs.writeSync(2, process.env.HEADER_OUTPUT_SECRET); process.exit(29)",
      "--",
      ...headerArgs,
    ]).then(
      () => { throw new Error("expected file-backed header command to fail"); },
      (caught: unknown) => caught as Error & { stderr?: string },
    );

    expect(error.message).not.toContain(secret);
    expect(error.stderr).not.toContain(secret);
    expect(error.stderr).toBe("[omitted for opaque credential source]");
  });

  it("caps redaction expansion in the final diagnostic and attached streams", async () => {
    const error = await runCommandWithDiagnostics(
      process.execPath,
      ["-e", "const fs = require('node:fs'); fs.writeSync(2, 'x'.repeat(6000)); process.exit(24)", "--token", "x"],
      undefined,
      { knownSecrets: ["x"] },
    ).then(
      () => { throw new Error("expected command to fail"); },
      (caught: unknown) => caught as Error & { stdout?: string; stderr?: string },
    );

    expect(error.message.length).toBeLessThanOrEqual(10_000);
    expect(error.stderr?.length).toBeLessThanOrEqual(4_080);
  });

  it("redacts secret flag values before and after their flag and omits credential-bearing stdout", async () => {
    const flagSecret = "opaque-option-secret";
    const bareSecret = "opaque-bare-secret-value";
    vi.stubEnv("BARE_OUTPUT_SECRET", bareSecret);
    vi.stubEnv("FLAG_OUTPUT_SECRET", flagSecret);
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      "const fs = require('node:fs'); fs.writeSync(1, process.env.BARE_OUTPUT_SECRET); fs.writeSync(2, process.env.FLAG_OUTPUT_SECRET); process.exit(17)",
      "--",
      flagSecret,
      "--token",
      flagSecret,
      `-u=${flagSecret}`,
    ]).then(
      () => { throw new Error("expected credential-bearing command to fail"); },
      (caught: unknown) => caught as Error & { code?: number; stderr?: string },
    );

    expect(error.message).toContain("--token [REDACTED]");
    expect(error.message).toContain("-u=[REDACTED]");
    expect(error.message).toContain("-- [REDACTED] --token [REDACTED]");
    expect(error.message).toContain("stdout tail:\n[omitted for credential-bearing command]");
    expect(error.message).not.toContain(flagSecret);
    expect(error.message).not.toContain(bareSecret);
    expect(error.code).toBe(17);
    expect(error.stderr).toContain("[REDACTED]");
    expect(JSON.stringify(error)).not.toContain(bareSecret);
    expect(JSON.stringify(error)).not.toContain(flagSecret);
    expect(inspect(error)).not.toContain(bareSecret);
    expect(inspect(error)).not.toContain(flagSecret);
  });

  it("omits command arguments if collecting known secrets exceeds the safety limit", async () => {
    const repeatedSecret = "repeated-secret-before-overflow";
    const tokenFlags = Array.from({ length: 64 }, (_, index) => ["--token", `opaque-overflow-secret-${index}`]).flat();
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      "process.exit(20)",
      "--",
      repeatedSecret,
      ...tokenFlags,
      "--token",
      repeatedSecret,
    ]).then(
      () => { throw new Error("expected secret overflow command to fail"); },
      (caught: unknown) => caught as Error,
    );

    expect(error.message).toContain("[argument context omitted: sensitive argument limit exceeded]");
    expect(error.message).not.toContain(repeatedSecret);
    expect(JSON.stringify(error)).not.toContain(repeatedSecret);
    expect(inspect(error)).not.toContain(repeatedSecret);
  });

  it("omits both output streams when a credential config is opaque to the runner", async () => {
    const bareSecret = "opaque-config-secret-value";
    vi.stubEnv("OPAQUE_CONFIG_SECRET", bareSecret);
    const error = await runCommandWithDiagnostics(process.execPath, [
      "-e",
      "const fs = require('node:fs'); fs.writeSync(1, process.env.OPAQUE_CONFIG_SECRET); fs.writeSync(2, process.env.OPAQUE_CONFIG_SECRET); process.exit(18)",
      "--",
      "--config",
      "/tmp/opaque-credential-config",
    ]).then(
      () => { throw new Error("expected opaque credential command to fail"); },
      (caught: unknown) => caught as Error & { stdout?: string; stderr?: string },
    );

    expect(error.message).toContain("stdout tail:\n[omitted for credential-bearing command]");
    expect(error.message).toContain("stderr tail:\n[omitted for opaque credential source]");
    expect(error.message).not.toContain(bareSecret);
    expect(error.stdout).toBe("[omitted for credential-bearing command]");
    expect(error.stderr).toBe("[omitted for opaque credential source]");
    expect(inspect(error)).not.toContain(bareSecret);
  });

  it.each(["--config=/tmp/opaque-credential-config", "-K", "-K/tmp/opaque-credential-config"])(
    "omits output streams for opaque curl config argument %s",
    async (configArg) => {
      const bareSecret = "opaque-curl-config-secret";
      vi.stubEnv("OPAQUE_CURL_CONFIG_SECRET", bareSecret);
      const args = [
        "-e",
        "const fs = require('node:fs'); fs.writeSync(1, process.env.OPAQUE_CURL_CONFIG_SECRET); fs.writeSync(2, process.env.OPAQUE_CURL_CONFIG_SECRET); process.exit(25)",
        "--",
        configArg,
      ];
      if (configArg === "-K") args.push("/tmp/opaque-credential-config");
      const error = await runCommandWithDiagnostics(process.execPath, args).then(
        () => { throw new Error("expected opaque curl config command to fail"); },
        (caught: unknown) => caught as Error & { stdout?: string; stderr?: string },
      );

      expect(error.stdout).toBe("[omitted for credential-bearing command]");
      expect(error.stderr).toBe("[omitted for opaque credential source]");
      expect(error.message).not.toContain(bareSecret);
    },
  );

  it("installs through the shim, reports provenance, and uninstalls without deleting user data", async () => {
    stageFakeCorepack();
    const sha = "d".repeat(40);
    const runCommand = createGitCheckoutRunCommand(sha);
    await installCommand({ ref: "main", yes: true }, { runCommand });

    const paths = resolveInstallStorePaths();
    const manifest = readInstallManifest(paths);
    const payloadPath = payloadPathFor(paths, "git", sha.slice(0, 12));
    expect(manifest).toMatchObject({
      source: "git", repo: "groktopus/proprio", ref: "main",
      sha, version: "0.3.1", channel: "pinned", payloadPath,
    });
    expect(fs.realpathSync(paths.currentPath)).toBe(fs.realpathSync(payloadPath));
    expect(fs.existsSync(paths.shimPath)).toBe(true);
    const entrypoint = path.join(payloadPath, "node_modules", "proprio", "dist", "index.js");
    expect(resolveCliVersion(entrypoint)).toContain(`managed git main; payload ${payloadPath}`);

    const userData = path.join(process.env.PROPRIO_HOME!, "instances", "default", "keep.txt");
    fs.mkdirSync(path.dirname(userData), { recursive: true });
    fs.writeFileSync(userData, "keep");
    const uninstallService = vi.fn(async () => {
      expect(fs.existsSync(paths.shimPath)).toBe(true);
    });
    await uninstallCommand({
      detectServiceManager: vi.fn(async () => ({
        supported: true as const,
        manager: {
          status: vi.fn(async () => ({ installed: true, active: true })),
          uninstall: uninstallService,
        } as never,
      })),
    });

    expect(uninstallService).toHaveBeenCalledOnce();
    expect(fs.existsSync(paths.cliRoot)).toBe(false);
    expect(fs.existsSync(paths.shimPath)).toBe(false);
    expect(fs.readFileSync(userData, "utf8")).toBe("keep");
  });

  it("refuses to remove the shared CLI while another instance service is installed", async () => {
    const paths = resolveInstallStorePaths();
    const otherUnitPath = path.join(process.env.HOME!, ".config", "systemd", "user", systemdServiceName("team-a"));
    fs.mkdirSync(path.dirname(otherUnitPath), { recursive: true });
    fs.writeFileSync(otherUnitPath, "unit");

    await expect(uninstallCommand({
      detectServiceManager: vi.fn(async () => ({
        supported: true as const,
        manager: { status: vi.fn(async () => ({ installed: false, active: false })) } as never,
      })),
      platform: "linux",
      userHomeDir: process.env.HOME!,
    })).rejects.toThrow("other instance services are installed");

    expect(fs.existsSync(paths.cliRoot)).toBe(false);
    expect(fs.existsSync(otherUnitPath)).toBe(true);
  });

  it("preserves the managed install when an existing systemd unit cannot be checked", async () => {
    const paths = resolveInstallStorePaths();
    fs.mkdirSync(path.dirname(paths.shimPath), { recursive: true });
    fs.writeFileSync(paths.shimPath, "managed shim");
    const unitPath = path.join(
      process.env.HOME!,
      ".config",
      "systemd",
      "user",
      systemdServiceName(resolveProprioInstanceId()),
    );
    fs.mkdirSync(path.dirname(unitPath), { recursive: true });
    fs.writeFileSync(unitPath, "unit");

    await expect(uninstallCommand({
      detectServiceManager: vi.fn(async () => ({
        supported: false as const,
        reason: "No usable systemd user manager was detected",
      })),
      platform: "linux",
      userHomeDir: process.env.HOME!,
    })).rejects.toThrow("Cannot verify or remove the background service");

    expect(fs.existsSync(paths.shimPath)).toBe(true);
    expect(fs.existsSync(unitPath)).toBe(true);
  });

  it("rejects a symlinked installs root before Git staging writes outside the store", async () => {
    stageFakeCorepack();
    const paths = resolveInstallStorePaths();
    const outside = path.join(root, "outside");
    fs.mkdirSync(paths.cliRoot, { recursive: true });
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, paths.installsRoot, "dir");
    const runCommand = createGitCheckoutRunCommand("d".repeat(40));

    await expect(installCommand({ ref: "main", yes: true }, { runCommand })).rejects.toThrow("non-directory install-store path");
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it("refuses to uninstall an unverified cli directory", async () => {
    const paths = resolveInstallStorePaths();
    const unrelatedFile = path.join(paths.cliRoot, "keep.txt");
    fs.mkdirSync(paths.cliRoot, { recursive: true });
    fs.writeFileSync(unrelatedFile, "keep");

    await expect(uninstallCommand()).rejects.toThrow("unverified install store");
    expect(fs.readFileSync(unrelatedFile, "utf8")).toBe("keep");
  });

  it("refuses to uninstall while another store mutation holds the lock", async () => {
    const paths = resolveInstallStorePaths();
    const payloadPath = payloadPathFor(paths, "npm", "2026.720.0");
    initializeInstallStore(paths);
    fs.mkdirSync(payloadPath, { recursive: true });
    flipCurrentAtomic(payloadPath, paths);
    writeInstallManifestAtomic({
      schemaVersion: INSTALL_MANIFEST_VERSION,
      source: "npm",
      version: "2026.720.0",
      channel: "latest",
      payloadPath,
      installedAt: "2026-07-22T18:00:00.000Z",
      previous: [],
    }, paths);

    const uninstall = vi.fn(async () => undefined);
    const detectServiceManager = vi.fn(async () => ({
      supported: true as const,
      manager: { status: async () => ({ installed: true, active: true }), uninstall } as never,
    }));
    await withInstallStoreLock(
      async () => {
        await expect(uninstallCommand({ detectServiceManager })).rejects.toThrow("already running");
        expect(uninstall).not.toHaveBeenCalled();
      },
      paths,
    );
    expect(fs.existsSync(paths.lockPath)).toBe(false);
  });

  it("refuses a symlinked git payload root before downloading", async () => {
    stageFakeCorepack();
    const paths = resolveInstallStorePaths(); initializeInstallStore(paths);
    const outside = path.join(root, "outside-git"); fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(paths.installsRoot, "git"));
    const runCommand = vi.fn(async () => ({ stdout: "", stderr: "" }));
    await expect(installGitPayload("groktopus/proprio", "4".repeat(40), runCommand, paths)).rejects.toThrow("unsafe payload root");
    expect(runCommand).not.toHaveBeenCalled();
  });

});
