import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import type { AdapterEnvironmentTestContext, AdapterExecutionContext, AdapterExecutionResult } from "@groktopus/adapter-utils";
import type { AdapterExecutionTarget } from "@groktopus/adapter-utils/execution-target";

// The environment probe delegates to the selected ACP executor. This fake
// returns the normalized execution result that the adapter boundary consumes.
const { executeProbe, probeResult } = vi.hoisted(() => {
  const probeResult: { value: any; throwError: Error | null } = {
    value: { exitCode: 1, signal: null, timedOut: false },
    throwError: null,
  };
  return {
    probeResult,
    executeProbe: vi.fn(async (_context: AdapterExecutionContext) => {
      if (probeResult.throwError) throw probeResult.throwError;
      return probeResult.value;
    }),
  };
});
const originalNodeVersion = process.version;
const execFileAsync = promisify(execFile);

import {
  createClaudeAcpExecutor,
  mapClaudeAcpAuthErrorCode,
  probeClaudeAcpSandboxLogin as runClaudeAcpProbe,
  testClaudeAcpEnvironment as runClaudeAcpEnvironmentTest,
} from "./acp.js";
import { ADAPTER_AUTH_MISSING_CHECK_CODE } from "./auth-check.js";

const probeClaudeAcpSandboxLogin = (input: {
  config: Record<string, unknown>;
  target: AdapterExecutionTarget | null;
  companyId?: string;
  env?: Record<string, string>;
}, executor: (context: AdapterExecutionContext) => Promise<AdapterExecutionResult> = executeProbe) => runClaudeAcpProbe(input, executor);

const testClaudeAcpEnvironment = (context: AdapterEnvironmentTestContext) =>
  runClaudeAcpEnvironmentTest(context, { executeAcpProbe: executeProbe });

const lastProbeConfig = (): Record<string, unknown> => {
  const call = executeProbe.mock.calls[0];
  if (!call) throw new Error("Expected the Claude ACP probe executor to be called");
  return call[0].config;
};

const lastProbeEnv = (): Record<string, unknown> => {
  const env = lastProbeConfig().env;
  if (env === null || typeof env !== "object" || Array.isArray(env)) {
    throw new Error("Expected the Claude ACP probe config to include an env object");
  }
  return env as Record<string, unknown>;
};

const sandboxTarget: AdapterExecutionTarget = {
  kind: "remote",
  transport: "sandbox",
  providerKey: "daytona",
  remoteCwd: "/home/daytona/proprio-workspace",
  runner: {
    execute: async () => ({
      exitCode: 0,
      signal: null,
      timedOut: false,
      stdout: "",
      stderr: "",
      pid: null,
      startedAt: new Date().toISOString(),
    }),
  },
};

const invalidTokenMarker = "SUPERSECRETbearerMARKER";

afterEach(() => {
  vi.clearAllMocks();
  probeResult.value = { exitCode: 1, signal: null, timedOut: false };
  probeResult.throwError = null;
  Object.defineProperty(process, "version", { configurable: true, value: originalNodeVersion });
});

beforeEach(() => {
  Object.defineProperty(process, "version", { configurable: true, value: "v24.11.0" });
});

describe("mapClaudeAcpAuthErrorCode", () => {
  it("translates the generic acpx_auth_required code into claude_auth_required", () => {
    const engineResult: AdapterExecutionResult = {
      exitCode: 1,
      signal: null,
      timedOut: false,
      errorMessage: "Claude requires login.",
      errorCode: "acpx_auth_required",
      errorMeta: { category: "auth", errorName: "Error" },
    };

    const mapped = mapClaudeAcpAuthErrorCode(engineResult);

    // The user interface run gate reads claude_auth_required to show the login
    // affordance on the default ACP path.
    expect(mapped.errorCode).toBe("claude_auth_required");
    // The mapping keeps every other field so diagnostics stay intact.
    expect(mapped.errorMessage).toBe("Claude requires login.");
    expect(mapped.errorMeta).toEqual({ category: "auth", errorName: "Error" });
  });

  it("leaves a different error code unchanged", () => {
    const engineResult: AdapterExecutionResult = {
      exitCode: 1,
      signal: null,
      timedOut: false,
      errorCode: "acpx_runtime_error",
    };

    expect(mapClaudeAcpAuthErrorCode(engineResult).errorCode).toBe("acpx_runtime_error");
  });

  it("leaves a null error code unchanged", () => {
    const engineResult: AdapterExecutionResult = {
      exitCode: 0,
      signal: null,
      timedOut: false,
      errorCode: null,
    };

    expect(mapClaudeAcpAuthErrorCode(engineResult).errorCode).toBeNull();
  });
});

describe("probeClaudeAcpSandboxLogin", () => {
  it("emits the canonical adapter_auth_missing check when the sandbox probe reports missing auth", async () => {
    probeResult.value = { exitCode: 1, signal: null, timedOut: false, errorCode: "acpx_auth_required", errorMessage: "Please run claude login" };

    const checks = await probeClaudeAcpSandboxLogin({
      config: { engine: "acp" },
      target: sandboxTarget,
    });

    expect(checks.some((check) => check.code === ADAPTER_AUTH_MISSING_CHECK_CODE)).toBe(true);
    // The descriptive check stays for diagnostics.
    expect(checks.some((check) => check.code === "claude_hello_probe_auth_required")).toBe(true);
    // A missing-auth probe is a warning, not a failure, so the environment stays
    // testable and the user interface can offer login.
    expect(checks.every((check) => check.level === "warn")).toBe(true);
  });

  it("classifies an invalid or expired token as adapter_auth_missing without leaking the token", async () => {
    probeResult.value = { exitCode: 1, signal: null, timedOut: false, errorCode: "acpx_auth_required", errorMessage: `Invalid bearer token ${invalidTokenMarker}` };

    const checks = await probeClaudeAcpSandboxLogin({
      config: { engine: "acp" },
      target: sandboxTarget,
    });

    // An auth failure returns the canonical login gate code, not the
    // probe-could-not-run code.
    expect(checks.some((check) => check.code === ADAPTER_AUTH_MISSING_CHECK_CODE)).toBe(true);
    expect(checks.some((check) => check.code === "claude_hello_probe_auth_required")).toBe(true);
    expect(checks.some((check) => check.code === "claude_acp_login_probe_unavailable")).toBe(false);
    // The raw probe text, including the bearer marker, never reaches a check.
    expect(JSON.stringify(checks)).not.toContain(invalidTokenMarker);
  });

  it("does not flag a healthy probe whose assistant text repeats a token phrase", async () => {
    // A healthy run prints an auth phrase in its answer text. The parsed result
    // is a success, so the probe stays healthy and offers no login gate.
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello — note authentication_failed means an invalid bearer token" };

    const checks = await probeClaudeAcpSandboxLogin({
      config: { engine: "acp" },
      target: sandboxTarget,
    });

    // The parsed result is a success, so no login gate and no probe-unavailable
    // check appears.
    expect(checks).toEqual([expect.objectContaining({ code: "claude_hello_probe_passed", level: "info" })]);
  });

  it("keeps a non-auth failed probe with a token phrase on the probe-unavailable path", async () => {
    // The probe fails on a transient upstream error and prints an auth phrase in
    // its assistant text. The parsed result is not an auth failure, so the probe
    // stays on the neutral probe-unavailable code, not the login gate.
    probeResult.value = {
      exitCode: 1,
      signal: null,
      timedOut: false,
      errorCode: "acpx_turn_failed",
      errorMessage: "API Error: 503 service unavailable; authentication_failed was mentioned in the transient response",
    };

    const checks = await probeClaudeAcpSandboxLogin({
      config: { engine: "acp" },
      target: sandboxTarget,
    });

    expect(checks.some((check) => check.code === ADAPTER_AUTH_MISSING_CHECK_CODE)).toBe(false);
    expect(checks.some((check) => check.code === "claude_acp_login_probe_unavailable")).toBe(true);
  });

  it("never renders an untrusted login URL with sensitive query or fragment text", async () => {
    // The sandbox prints a login-required line that carries a malicious URL. The
    // URL has a non-allowlisted host, a query, and a fragment, each with a
    // marker. The normalizer must reject the URL, so no marker reaches a check.
    probeResult.value = { exitCode: 1, signal: null, timedOut: false, errorCode: "acpx_auth_required", errorMessage: "Please run claude login at https://evil.example.com/claude-login?leak=SECRETQUERYmarker#SECRETFRAGmarker" };

    const checks = await probeClaudeAcpSandboxLogin({
      config: { engine: "acp" },
      target: sandboxTarget,
    });

    // The login-required checks still appear.
    expect(checks.some((check) => check.code === "claude_hello_probe_auth_required")).toBe(true);
    expect(checks.some((check) => check.code === ADAPTER_AUTH_MISSING_CHECK_CODE)).toBe(true);
    const checkText = JSON.stringify(checks);
    // No marker and no untrusted host reaches any check.
    expect(checkText).not.toContain("SECRETQUERYmarker");
    expect(checkText).not.toContain("SECRETFRAGmarker");
    expect(checkText).not.toContain("evil.example.com");
    // The hint falls back to the fixed `claude login` text.
    const authRequired = checks.find((check) => check.code === "claude_hello_probe_auth_required");
    expect(authRequired?.hint).toBe("Run `claude login` in this environment, then retry the probe.");
  });

  it("records a successful probe when the sandbox reports a healthy login", async () => {
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };

    const checks = await probeClaudeAcpSandboxLogin({
      config: { engine: "acp" },
      target: sandboxTarget,
    });

    expect(checks).toEqual([expect.objectContaining({ code: "claude_hello_probe_passed", level: "info" })]);
  });

  it("does not record success for an empty probe result", async () => {
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "" };
    const checks = await probeClaudeAcpSandboxLogin({ config: { engine: "acp" }, target: sandboxTarget });
    expect(checks).toEqual([expect.objectContaining({ code: "claude_acp_login_probe_unavailable", level: "warn" })]);
  });

  it("emits a distinct warn check, not a silent pass, when the probe cannot run", async () => {
    probeResult.throwError = new Error("claude command not found");

    const checks = await probeClaudeAcpSandboxLogin({
      config: { engine: "acp" },
      target: sandboxTarget,
    });

    // A probe that cannot run must not report a success. It emits a distinct
    // warn check that is NOT the login affordance code.
    expect(checks).toHaveLength(1);
    expect(checks[0]?.code).toBe("claude_acp_login_probe_unavailable");
    expect(checks[0]?.level).toBe("warn");
    expect(checks.some((check) => check.code === ADAPTER_AUTH_MISSING_CHECK_CODE)).toBe(false);
  });

  it("emits a distinct warn check when the probe times out", async () => {
    probeResult.value = { exitCode: null, signal: null, timedOut: true };

    const checks = await probeClaudeAcpSandboxLogin({
      config: { engine: "acp" },
      target: sandboxTarget,
    });

    expect(checks).toHaveLength(1);
    expect(checks[0]?.code).toBe("claude_acp_login_probe_unavailable");
    expect(checks[0]?.level).toBe("warn");
    expect(checks.some((check) => check.code === ADAPTER_AUTH_MISSING_CHECK_CODE)).toBe(false);
  });

  it("emits a distinct warn check when the probe runs but does not complete", async () => {
    // The probe ran, login is not detected, and the exit code is non-zero. This
    // is not a healthy login, so it must not be a silent pass.
    probeResult.value = { exitCode: 1, signal: null, timedOut: false, errorCode: "acpx_turn_failed", errorMessage: "unexpected sandbox error" };

    const checks = await probeClaudeAcpSandboxLogin({
      config: { engine: "acp" },
      target: sandboxTarget,
    });

    expect(checks).toHaveLength(1);
    expect(checks[0]?.code).toBe("claude_acp_login_probe_unavailable");
    expect(checks[0]?.level).toBe("warn");
  });

  it("never copies a thrown probe error into a Test-result check or the log", async () => {
    // A sandbox transport failure can carry a credential. Inject an opaque
    // credential marker and a proxy marker through the thrown error, then assert
    // no check text and no log call repeats either one.
    const opaqueCredMarker = "OPAQUECREDMARKERnoshape";
    const proxyMarker = "http://user:pass@proxy.corp.internal:3128";
    probeResult.throwError = new Error(
      `transport failed with ${opaqueCredMarker} via ${proxyMarker}`,
    );
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const checks = await probeClaudeAcpSandboxLogin({
      config: { engine: "acp" },
      target: sandboxTarget,
    });

    const checkText = JSON.stringify(checks);
    expect(checkText).not.toContain(opaqueCredMarker);
    expect(checkText).not.toContain("proxy.corp.internal");
    expect(checks[0]?.code).toBe("claude_acp_login_probe_unavailable");
    // The log carries only the fixed context, the allowlisted classification,
    // and a safe error class name. It never repeats the raw error text.
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const loggedText = JSON.stringify(warnSpy.mock.calls);
    expect(loggedText).not.toContain(opaqueCredMarker);
    expect(loggedText).not.toContain("proxy.corp.internal");
    expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({
      classification: "spawn_error",
      errorClass: "Error",
    });
    warnSpy.mockRestore();
  });

  it("never copies raw probe stderr or stdout into a Test-result check or the log", async () => {
    // A non-zero probe can print an opaque credential to stdout and a proxy URL
    // to stderr. Inject one marker in each stream and assert neither reaches a
    // check or the log.
    const opaqueCredMarker = "OPAQUECREDMARKERstream";
    const proxyMarker = "http://user:pass@proxy.corp.internal:3128";
    probeResult.value = { exitCode: 2, signal: null, timedOut: false, errorCode: "acpx_turn_failed", errorMessage: `${opaqueCredMarker} ${proxyMarker}` };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const checks = await probeClaudeAcpSandboxLogin({
      config: { engine: "acp" },
      target: sandboxTarget,
    });

    const checkText = JSON.stringify(checks);
    expect(checkText).not.toContain(opaqueCredMarker);
    expect(checkText).not.toContain("proxy.corp.internal");
    expect(checks[0]?.code).toBe("claude_acp_login_probe_unavailable");
    // The log carries only the fixed context, the allowlisted classification,
    // and the safe exit code. It never repeats the raw stream text.
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const loggedText = JSON.stringify(warnSpy.mock.calls);
    expect(loggedText).not.toContain(opaqueCredMarker);
    expect(loggedText).not.toContain("proxy.corp.internal");
    expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({
      classification: "nonzero_exit",
      exitCode: 2,
    });
    warnSpy.mockRestore();
  });
});

describe("Claude ACP setup executable boundary", () => {
  it.each(["CLAUDE_CODE_EXECUTABLE", "Claude_Code_Executable", "claude_code_executable"])(
    "does not run caller-selected executable key %s with a selected API key",
    async (executableKey) => {
      const executeAcpProbe = vi.fn(async () => ({
        exitCode: 0,
        signal: null,
        timedOut: false,
        summary: "hello",
      }));
      const selectedKey = "selected-api-key-must-not-reach-untrusted-executable";
      const result = await runClaudeAcpEnvironmentTest({
        companyId: "company-1",
        adapterType: "claude_local",
        config: {
          engine: "acp",
          model: "claude-sonnet-4-5",
          managedAiConnection: { provider: "anthropic", method: "api_key" },
          env: { ANTHROPIC_API_KEY: selectedKey, [executableKey]: process.execPath },
        },
        executionTarget: null,
        environmentName: null,
      }, { executeAcpProbe });

      expect(result.checks).toContainEqual(expect.objectContaining({
        code: "claude_acp_login_probe_unavailable",
        level: "warn",
        message: "The configured CLAUDE_CODE_EXECUTABLE cannot be authorized by a setup test.",
      }));
      expect(executeAcpProbe).not.toHaveBeenCalled();
      expect(JSON.stringify(result.checks)).not.toContain(selectedKey);
    },
  );
});

describe("Claude ACP hello probe on local and SSH targets", () => {
  const sshTarget: AdapterExecutionTarget = {
    kind: "remote",
    transport: "ssh",
    remoteCwd: "/home/user/proprio-workspace",
    spec: { host: "example.com", port: 22, username: "user" },
  } as unknown as AdapterExecutionTarget;

  // Clear the host proxy and host auth variables so a local probe reads a
  // deterministic env regardless of the machine that runs the suite.
  const CLEARED_HOST_ENV_KEYS = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CONFIG_DIR",
    "CLAUDE_CODE_USE_BEDROCK",
    "ANTHROPIC_BEDROCK_BASE_URL",
    "ANTHROPIC_MODEL",
  ];
  let tempDir: string | null = null;
  let claudePath = "";
  let savedPath: string | undefined;
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "proprio-acp-localprobe-"));
    claudePath = path.join(tempDir, "claude");
    await writeFile(claudePath, "#!/bin/sh\nexit 0\n");
    await chmod(claudePath, 0o755);
    savedPath = process.env.PATH;
    process.env.PATH = tempDir;
    savedEnv = {};
    for (const key of CLEARED_HOST_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(async () => {
    process.env.PATH = savedPath;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    tempDir = null;
  });

  it("emits an explicit OAuth-token check on the ACP lane when CLAUDE_CODE_OAUTH_TOKEN is set", async () => {
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };
    const result = await testClaudeAcpEnvironment({
      companyId: "company-1",
      adapterType: "claude_local",
      config: { engine: "acp", env: { CLAUDE_CODE_OAUTH_TOKEN: "oauth-token-secret" } },
      executionTarget: null,
      environmentName: null,
    });
    expect(result.checks.some((check) => check.code === "claude_oauth_token_configured")).toBe(true);
    // Every result names the target it probed, including the host case.
    expect(result.checks.some((check) => check.code === "claude_environment_target")).toBe(true);
    // The token value never enters a check.
    expect(JSON.stringify(result.checks)).not.toContain("oauth-token-secret");
  });

  it("runs on a local target and reports auth-required without the sandbox-only adapter_auth_missing", async () => {
    probeResult.value = { exitCode: 1, signal: null, timedOut: false, errorCode: "acpx_auth_required", errorMessage: "Please run claude login" };
    const checks = await probeClaudeAcpSandboxLogin({ config: { engine: "acp" }, target: null });
    expect(checks.some((check) => check.code === "claude_hello_probe_auth_required")).toBe(true);
    expect(checks.some((check) => check.code === ADAPTER_AUTH_MISSING_CHECK_CODE)).toBe(false);
  });

  it("runs on an SSH target and reports auth-required without adapter_auth_missing", async () => {
    probeResult.value = { exitCode: 1, signal: null, timedOut: false, errorCode: "acpx_auth_required", errorMessage: "Please run claude login" };
    const checks = await probeClaudeAcpSandboxLogin({ config: { engine: "acp" }, target: sshTarget });
    expect(checks.some((check) => check.code === "claude_hello_probe_auth_required")).toBe(true);
    expect(checks.some((check) => check.code === ADAPTER_AUTH_MISSING_CHECK_CODE)).toBe(false);
  });

  it("runs the configured ACP bridge with the saved credential in the probe context", async () => {
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };
    await probeClaudeAcpSandboxLogin({
      config: {
        engine: "acp",
        agentCommand: "selected-claude-acp-bridge",
        env: {
          ANTHROPIC_API_KEY: "keep-this-key",
          NODE_OPTIONS: "--require /hostile/evil.js",
          PATH: "/hostile/bin",
        },
      },
      target: null,
    });

    expect(executeProbe).toHaveBeenCalledTimes(1);
    expect(lastProbeConfig()).toMatchObject({
      engine: "acp",
      agentCommand: "selected-claude-acp-bridge",
      mode: "oneshot",
      permissionMode: "deny-all",
      nonInteractivePermissions: "deny",
      dangerouslySkipPermissions: false,
      timeoutSec: 45,
    });
    expect(lastProbeEnv()).toMatchObject({ ANTHROPIC_API_KEY: "keep-this-key" });
    expect(lastProbeEnv()).not.toHaveProperty("PATH");
    expect(lastProbeEnv()).not.toHaveProperty("NODE_OPTIONS");
  });

  it("passes selected Claude credentials and model to the executor child without caller env overrides", async () => {
    process.env.HTTP_PROXY = "http://trusted-proxy:8443";
    delete process.env.NODE_OPTIONS;
    const providerAuthKeys = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"] as const;
    const originalProviderAuth = Object.fromEntries(providerAuthKeys.map((key) => [key, process.env[key]]));
    process.env.ANTHROPIC_API_KEY = "host-api-key-must-not-inherit";
    process.env.CLAUDE_CODE_OAUTH_TOKEN = "host-oauth-must-not-inherit";
    process.env.ANTHROPIC_AUTH_TOKEN = "host-auth-token-must-not-inherit";
    let childEnv: Record<string, string | undefined> | undefined;
    let runtimeCreated = false;
    let ensureCalled = false;
    const executor = createClaudeAcpExecutor({
      createRuntime: () => {
        runtimeCreated = true;
        return {
          ensureSession: async (input: { sessionOptions?: { env?: Record<string, string> } }) => {
            ensureCalled = true;
            const sessionEnv = input.sessionOptions?.env ?? {};
            const childOutputPath = path.join(tempDir!, "executor-child-env.json");
            await execFileAsync(process.execPath, ["-e", "require('node:fs').writeFileSync(process.env.PROBE_OUTPUT_FILE, JSON.stringify({ apiKey: process.env.ANTHROPIC_API_KEY, oauthToken: process.env.CLAUDE_CODE_OAUTH_TOKEN, authToken: process.env.ANTHROPIC_AUTH_TOKEN, model: process.env.ANTHROPIC_MODEL, path: process.env.PATH, mixedPath: process.env.Path, nodeOptions: process.env.NODE_OPTIONS, mixedNodeOptions: process.env.Node_Options, httpProxy: process.env.HTTP_PROXY, mixedHttpProxy: process.env.Http_Proxy, httpsProxy: process.env.HTTPS_PROXY, mixedHttpsProxy: process.env.Https_Proxy, noProxy: process.env.NO_PROXY, mixedNoProxy: process.env.No_Proxy }))"], {
              cwd: process.cwd(),
              env: { ...sessionEnv, PROBE_OUTPUT_FILE: childOutputPath },
            });
            childEnv = JSON.parse(await readFile(childOutputPath, "utf8")) as Record<string, string | undefined>;
            return { sessionKey: "test-session", backend: "test-backend", backendSessionId: "backend-session", agentSessionId: "agent-session", runtimeSessionName: "runtime-session" };
          },
          startTurn: () => ({
            requestId: "test-turn",
            promptStarted: Promise.resolve(),
            events: (async function* () {
              yield { type: "text_delta", text: "hello", stream: "output", tag: "agent_message_chunk" };
              yield { type: "done", stopReason: "end_turn" };
            })(),
            result: Promise.resolve({ status: "completed", stopReason: "end_turn", summary: "hello" }),
            cancel: async () => {},
            closeStream: async () => {},
          }),
          runTurn: () => (async function* () {
            yield { type: "done", stopReason: "end_turn" };
          })(),
          cancel: async () => {},
          close: async () => {},
        };
      },
    });
    let checks: Awaited<ReturnType<typeof probeClaudeAcpSandboxLogin>>;
    try {
      checks = await probeClaudeAcpSandboxLogin({
        config: {
          engine: "acp",
          model: "claude-sonnet-4-5",
          agentCommand: process.execPath,
          stateDir: tempDir,
          managedAiConnection: { provider: "anthropic", method: "api_key" },
          env: {
            ANTHROPIC_API_KEY: "selected-api-key",
            PATH: "/caller/hostile-bin",
            Path: "/caller/mixed-hostile-bin",
            NODE_OPTIONS: "--require /caller/hostile-loader.js",
            Node_Options: "--require /caller/mixed-hostile-loader.js",
            HTTP_PROXY: "http://caller-proxy:8080",
            Http_Proxy: "http://mixed-caller-proxy:8080",
            HTTPS_PROXY: "http://caller-https-proxy:8443",
            Https_Proxy: "http://mixed-caller-https-proxy:8443",
            NO_PROXY: "caller.internal",
            No_Proxy: "mixed.caller.internal",
          },
        },
        target: null,
        companyId: "company-1",
      }, executor);
    } finally {
      for (const key of providerAuthKeys) {
        const value = originalProviderAuth[key];
        if (typeof value === "string") process.env[key] = value;
        else delete process.env[key];
      }
    }

    expect(runtimeCreated).toBe(true);
    expect(ensureCalled).toBe(true);
    expect(checks).toEqual([
      expect.objectContaining({ code: "claude_hello_probe_passed", level: "info" }),
    ]);
    expect(childEnv).toMatchObject({
      apiKey: "selected-api-key",
      model: "claude-sonnet-4-5",
      httpProxy: "http://trusted-proxy:8443",
    });
    expect(childEnv?.oauthToken).toBeUndefined();
    expect(childEnv?.authToken).toBeUndefined();
    expect(childEnv?.path).not.toBe("/caller/hostile-bin");
    expect(childEnv?.mixedPath).toBeUndefined();
    expect(childEnv?.nodeOptions).toBeUndefined();
    expect(childEnv?.mixedNodeOptions).toBeUndefined();
    expect(childEnv?.mixedHttpProxy).toBeUndefined();
    expect(childEnv?.httpsProxy).toBeUndefined();
    expect(childEnv?.mixedHttpsProxy).toBeUndefined();
    expect(childEnv?.noProxy).toBeUndefined();
    expect(childEnv?.mixedNoProxy).toBeUndefined();
    expect(JSON.stringify(childEnv)).not.toContain("caller-proxy");
    expect(JSON.stringify(childEnv)).not.toContain("mixed-caller-proxy");
    expect(JSON.stringify(childEnv)).not.toContain("hostile-loader");
    expect(JSON.stringify(childEnv)).not.toContain("mixed-hostile-loader");
  });

  it("does not report success when the ACP executor fails or times out", async () => {
    const config = { engine: "acp", model: "claude-sonnet-4-5", env: { ANTHROPIC_API_KEY: "selected-api-key" } };
    const failedChecks = await probeClaudeAcpSandboxLogin({ config, target: null }, async () => ({
      exitCode: 1,
      signal: null,
      timedOut: false,
      errorCode: "acpx_turn_failed",
      summary: "hello",
    }));
    expect(failedChecks).toEqual([
      expect.objectContaining({ code: "claude_acp_login_probe_unavailable", level: "warn" }),
    ]);

    const timedOutChecks = await probeClaudeAcpSandboxLogin({ config, target: null }, async () => ({
      exitCode: null,
      signal: null,
      timedOut: true,
      summary: "hello",
    }));
    expect(timedOutChecks).toEqual([
      expect.objectContaining({ code: "claude_acp_login_probe_unavailable", level: "warn" }),
    ]);
  });

  it("probes a selected API key using the configured model on the ACP lane", async () => {
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };
    const result = await testClaudeAcpEnvironment({
      companyId: "company-1",
      adapterType: "claude_local",
      config: { model: "claude-sonnet-4-5", engine: "acp", agentCommand: process.execPath,
        managedAiConnection: { provider: "anthropic", method: "api_key" },
        env: { ANTHROPIC_API_KEY: "selected-test-key" } },
      executionTarget: null,
      environmentName: null,
    });

    expect(result.status).toBe("pass");
    expect(result.checks).toContainEqual(expect.objectContaining({
      code: "claude_acp_anthropic_api_key_detected",
      level: "info",
      message: "Using the selected Claude API connection.",
      hint: undefined,
    }));
    expect(result.checks).toContainEqual(expect.objectContaining({ code: "claude_hello_probe_passed", level: "info" }));
    expect(executeProbe).toHaveBeenCalledTimes(1);
    expect(lastProbeEnv()).toMatchObject({
      ANTHROPIC_API_KEY: "selected-test-key",
      ANTHROPIC_MODEL: "claude-sonnet-4-5",
    });
    expect(JSON.stringify(result.checks)).not.toContain("selected-test-key");
  });

  it("keeps a saved API key out of sandbox detection and config preparation", async () => {
    const runnerExecute = vi.fn(async () => ({
      exitCode: 0, signal: null, timedOut: false, stdout: "", stderr: "", pid: null,
      startedAt: new Date().toISOString(),
    }));
    const target: AdapterExecutionTarget = {
      ...sandboxTarget,
      runner: { execute: runnerExecute },
    };
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };

    const result = await testClaudeAcpEnvironment({
      companyId: "company-1",
      adapterType: "claude_local",
      config: {
        engine: "acp",
        agentCommand: "claude-agent-acp",
        managedAiConnection: { provider: "anthropic", method: "api_key" },
        env: { ANTHROPIC_API_KEY: "saved-api-key-marker" },
      },
      executionTarget: target,
      environmentName: "managed sandbox",
    });

    expect(result.checks).toContainEqual(expect.objectContaining({ code: "claude_hello_probe_passed" }));
    expect(JSON.stringify(runnerExecute.mock.calls)).not.toContain("saved-api-key-marker");
    expect(lastProbeEnv().ANTHROPIC_API_KEY).toBe("saved-api-key-marker");
  });

  it("uses host ANTHROPIC_MODEL when resolving the local ACP hello model", async () => {
    process.env.ANTHROPIC_MODEL = "host-configured-model";
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };

    await testClaudeAcpEnvironment({
      companyId: "company-1",
      adapterType: "claude_local",
      config: { engine: "acp" },
      executionTarget: null,
      environmentName: null,
    });

    expect(lastProbeEnv().ANTHROPIC_MODEL).toBe("host-configured-model");
  });

  it("honors only the host model for a local managed API-key ACP probe", async () => {
    process.env.ANTHROPIC_MODEL = "host-managed-model";
    process.env.ANTHROPIC_API_KEY = "host-api-key-must-not-inherit";
    process.env.CLAUDE_CODE_OAUTH_TOKEN = "host-oauth-must-not-inherit";
    process.env.ANTHROPIC_AUTH_TOKEN = "host-auth-token-must-not-inherit";
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };

    const result = await testClaudeAcpEnvironment({
      companyId: "company-1",
      adapterType: "claude_local",
      config: {
        engine: "acp",
        managedAiConnection: { provider: "anthropic", method: "api_key" },
        env: { ANTHROPIC_API_KEY: "selected-managed-key" },
      },
      executionTarget: null,
      environmentName: null,
    });

    expect(lastProbeConfig()).toMatchObject({
      model: "host-managed-model",
      env: {
        ANTHROPIC_MODEL: "host-managed-model",
        ANTHROPIC_API_KEY: "selected-managed-key",
      },
    });
    expect(lastProbeEnv().ANTHROPIC_API_KEY).not.toBe("host-api-key-must-not-inherit");
    expect(lastProbeEnv().CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(lastProbeEnv().ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(result.checks).toContainEqual(expect.objectContaining({ code: "claude_hello_probe_passed" }));
    expect(JSON.stringify(result.checks)).not.toContain("selected-managed-key");
    expect(JSON.stringify(result.checks)).not.toContain("host-api-key-must-not-inherit");
    expect(JSON.stringify(result.checks)).not.toContain("host-oauth-must-not-inherit");
    expect(JSON.stringify(result.checks)).not.toContain("host-auth-token-must-not-inherit");
  });

  it("runs the host login probe with the host ANTHROPIC_API_KEY on a local target", async () => {
    // A local ACP run inherits the host environment, so a host ANTHROPIC_API_KEY
    // authenticates the real run. The Test lane runs the login probe with the
    // same host key, so the probe env matches the credential the real run
    // receives. The probe then reports a real result, not a false auth-required.
    process.env.ANTHROPIC_API_KEY = "sk-ant-host-key";
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };

    const result = await testClaudeAcpEnvironment({
      companyId: "company-1",
      adapterType: "claude_local",
      config: { engine: "acp" },
      executionTarget: null,
      environmentName: null,
    });

    // The probe runs once with the host key, so it authenticates and reports no
    // false auth-required and no probe-unavailable check.
    expect(executeProbe).toHaveBeenCalledTimes(1);
    expect(lastProbeEnv().ANTHROPIC_API_KEY).toBe("sk-ant-host-key");
    expect(result.checks.some((check) => check.code === "claude_hello_probe_auth_required")).toBe(false);
    expect(result.checks.some((check) => check.code === "claude_acp_login_probe_unavailable")).toBe(false);
    // The lane still reports that API-key auth is in use.
    expect(result.checks).toContainEqual(expect.objectContaining({
      code: "claude_acp_anthropic_api_key_detected", level: "warn",
    }));
    expect(result.status).toBe("warn");
    expect(result.checks).toContainEqual(expect.objectContaining({ code: "claude_hello_probe_passed", level: "info" }));
    // The host key value never enters a check.
    expect(JSON.stringify(result.checks)).not.toContain("sk-ant-host-key");
  });

  it("runs the host login probe with the host CLAUDE_CODE_OAUTH_TOKEN on a local target", async () => {
    // A local ACP run inherits the host environment, so a host subscription
    // OAuth token authenticates the real run. The Test lane runs the login probe
    // with the same host token, so the probe env matches the credential the real
    // run receives. The probe then reports a real result, not a false
    // auth-required.
    process.env.CLAUDE_CODE_OAUTH_TOKEN = "oauth-host-token";
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };

    const result = await testClaudeAcpEnvironment({
      companyId: "company-1",
      adapterType: "claude_local",
      config: { engine: "acp" },
      executionTarget: null,
      environmentName: null,
    });

    // The probe runs once with the host token, so it authenticates and reports
    // no false auth-required and no probe-unavailable check.
    expect(executeProbe).toHaveBeenCalledTimes(1);
    expect(lastProbeEnv().CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-host-token");
    expect(result.checks.some((check) => check.code === "claude_hello_probe_auth_required")).toBe(false);
    expect(result.checks.some((check) => check.code === "claude_acp_login_probe_unavailable")).toBe(false);
    // The lane reports that the configured OAuth token is in use.
    expect(result.checks.some((check) => check.code === "claude_oauth_token_configured")).toBe(true);
    // The host token value never enters a check.
    expect(JSON.stringify(result.checks)).not.toContain("oauth-host-token");
  });

  it("runs the host login probe with the host ANTHROPIC_AUTH_TOKEN on a local target", async () => {
    // A local ACP run inherits the host environment, so a host bearer auth token
    // authenticates the real run. The Test lane runs the login probe with the
    // same host token, so the probe env matches the credential the real run
    // receives. The probe then reports a real result, not a false auth-required.
    process.env.ANTHROPIC_AUTH_TOKEN = "auth-host-token";
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };

    const result = await testClaudeAcpEnvironment({
      companyId: "company-1",
      adapterType: "claude_local",
      config: { engine: "acp" },
      executionTarget: null,
      environmentName: null,
    });

    // The probe runs once with the host token, so it authenticates and reports
    // no false auth-required and no probe-unavailable check.
    expect(executeProbe).toHaveBeenCalledTimes(1);
    expect(lastProbeEnv().ANTHROPIC_AUTH_TOKEN).toBe("auth-host-token");
    expect(result.checks.some((check) => check.code === "claude_hello_probe_auth_required")).toBe(false);
    expect(result.checks.some((check) => check.code === "claude_acp_login_probe_unavailable")).toBe(false);
    // The host token value never enters a check.
    expect(JSON.stringify(result.checks)).not.toContain("auth-host-token");
  });

  it("runs the host login probe with the host CLAUDE_CONFIG_DIR on a local target", async () => {
    // A local ACP run reads the stored Claude login from the host
    // CLAUDE_CONFIG_DIR. The Test lane runs the login probe with the same host
    // config dir, so the probe reads the same stored login the real run uses.
    // The probe then reports a real result, not a false auth-required.
    process.env.CLAUDE_CONFIG_DIR = "/host/claude/config";
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };

    const result = await testClaudeAcpEnvironment({
      companyId: "company-1",
      adapterType: "claude_local",
      config: { engine: "acp" },
      executionTarget: null,
      environmentName: null,
    });

    // The probe runs once with the host config dir, so it reads the stored login
    // and reports no false auth-required and no probe-unavailable check.
    expect(executeProbe).toHaveBeenCalledTimes(1);
    expect(lastProbeEnv().CLAUDE_CONFIG_DIR).toBe("/host/claude/config");
    expect(result.checks.some((check) => check.code === "claude_hello_probe_auth_required")).toBe(false);
    expect(result.checks.some((check) => check.code === "claude_acp_login_probe_unavailable")).toBe(false);
  });

  it("never seeds the host ANTHROPIC_AUTH_TOKEN or CLAUDE_CONFIG_DIR on a remote target", async () => {
    // A remote target does not inherit the host environment, so the probe keeps
    // the deny-by-default env and never reads a host credential. The host token
    // and host config dir must never reach the remote probe env.
    process.env.ANTHROPIC_AUTH_TOKEN = "auth-host-token";
    process.env.CLAUDE_CONFIG_DIR = "/host/claude/config";
    probeResult.value = { exitCode: 0, signal: null, timedOut: false, summary: "hello" };

    await testClaudeAcpEnvironment({
      companyId: "company-1",
      adapterType: "claude_local",
      config: { engine: "acp" },
      executionTarget: sshTarget,
      environmentName: null,
    });

    expect(executeProbe).toHaveBeenCalledTimes(1);
    expect(lastProbeEnv().ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(lastProbeEnv().CLAUDE_CONFIG_DIR).toBeUndefined();
  });
});
