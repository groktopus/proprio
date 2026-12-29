import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  normalizeAgentSetupRunnerProofInputs,
  isExactPiHelloSetupWarning,
  sameAgentSetupRunnerProofContextAfterManagedRefresh,
  signAgentSetupRunnerProof,
  verifyAgentSetupRunnerProof,
  type AgentSetupRunnerProofContext,
} from "./agent-setup-runner-verification.js";
import { signDecisionSpec } from "./decision-signing.js";

const context: AgentSetupRunnerProofContext = {
  version: 1,
  companyId: "company-1",
  setupAgentId: "agent-1",
  actorUserId: "operator-1",
  runnerChoice: "auto",
  backend: "proprio",
  adapterType: "proprio_runner",
  harness: "codex_local",
  model: "gpt-5.6",
  defaultEnvironmentId: null,
  adapterConfigFingerprint: "v1.hmac-sha256:config",
  accountFingerprint: "v1.hmac-sha256:account",
  qualificationFingerprint: "v1.hmac-sha256:target",
  dependencyFingerprint: "v1.hmac-sha256:dependencies",
  stableDependencyFingerprint: "v1.hmac-sha256:stable-dependencies",
};

beforeEach(() => vi.stubEnv("PROPRIO_DECISION_SIGNING_SECRET", "setup-runner-proof-test-key-0123456789"));
afterEach(() => vi.unstubAllEnvs());

describe("agent setup runner proof", () => {
  it("grants Pi proof authority only for an exact-model hello with model discovery as the sole warning", () => {
    const config = { provider: "acpx", acpxAgent: "pi", model: "openrouter/anthropic/claude-sonnet-4.5" };
    const exact = {
      adapterType: "proprio_runner",
      status: "warn" as const,
      testedAt: "now",
      checks: [
        { code: "pi_model_configured", level: "info" as const, message: `Configured model: ${config.model}` },
        { code: "pi_hello_probe_passed", level: "info" as const, message: "Pi hello probe succeeded." },
        { code: "pi_models_discovery_failed", level: "warn" as const, message: "Model discovery failed." },
      ],
    };
    expect(isExactPiHelloSetupWarning("proprio_runner", config, exact)).toBe(true);
    expect(isExactPiHelloSetupWarning("proprio_runner", config, {
      ...exact,
      checks: [...exact.checks, { code: "other_warning", level: "warn" as const, message: "Incomplete check." }],
    })).toBe(false);
    expect(isExactPiHelloSetupWarning("proprio_runner", config, {
      ...exact,
      checks: exact.checks.map(check => check.code === "pi_model_configured"
        ? { ...check, message: "Configured model: openrouter/other/model" } : check),
    })).toBe(false);
  });

  it("treats an empty managed environment override as omitted", () => {
    const input = {
      adapterType: "claude_local",
      accountBinding: null,
      environment: null,
    };

    expect(normalizeAgentSetupRunnerProofInputs({
      ...input,
      adapterConfig: {},
    })).toEqual(normalizeAgentSetupRunnerProofInputs({
      ...input,
      adapterConfig: { env: {} },
    }));
    expect(normalizeAgentSetupRunnerProofInputs({
      ...input,
      adapterConfig: { env: { ANTHROPIC_BASE_URL: "https://gateway.example" } },
    }).adapterConfig).toEqual({ env: { ANTHROPIC_BASE_URL: "https://gateway.example" } });
  });

  it("fingerprints the managed AI config after removing saved auth environment overrides", () => {
    const input = {
      adapterType: "proprio_runner",
      accountBinding: { provider: "openrouter", method: "api_key", mode: "responsible_user" },
      environment: null,
    };
    const adapterConfig = {
      provider: "acpx",
      acpxAgent: "pi",
      model: "openrouter/anthropic/claude-sonnet-4.5",
      env: {
        OPENROUTER_API_KEY: { type: "secret_ref", secretId: "stale-local-key" },
        ANTHROPIC_BASE_URL: "https://gateway.example",
      },
    };

    const persisted = normalizeAgentSetupRunnerProofInputs({ ...input, adapterConfig });
    const probe = normalizeAgentSetupRunnerProofInputs({
      ...input,
      adapterConfig: { ...adapterConfig, env: { ANTHROPIC_BASE_URL: "https://gateway.example" } },
    });

    expect(persisted).toEqual(probe);
    expect(persisted.adapterConfig).toEqual({
      provider: "acpx",
      acpxAgent: "pi",
      model: "openrouter/anthropic/claude-sonnet-4.5",
      env: { ANTHROPIC_BASE_URL: "https://gateway.example" },
    });
  });

  it.each([
    {
      useHostAuth: true,
      expectedHomeMode: "preconfigured",
      expectedAccountBinding: null,
    },
    {
      useHostAuth: false,
      expectedHomeMode: "isolated",
      expectedAccountBinding: { provider: "openai", method: "api_key", mode: "responsible_user" },
    },
  ])("normalizes SSH proof inputs from saved host-auth policy: $useHostAuth", ({ useHostAuth, expectedHomeMode, expectedAccountBinding }) => {
    const accountBinding = { provider: "openai", method: "api_key", mode: "responsible_user" };
    expect(normalizeAgentSetupRunnerProofInputs({
      adapterType: "proprio_runner",
      adapterConfig: { provider: "codex", model: "gpt-5.6" },
      accountBinding,
      environment: { driver: "ssh", config: { useHostAuth } },
    })).toEqual({
      adapterConfig: { provider: "codex", model: "gpt-5.6", homeMode: expectedHomeMode },
      accountBinding: expectedAccountBinding,
    });
  });

  it("binds the signed test to the server-owned setup context without exposing credentials", () => {
    const secret = "provider-secret-that-must-not-escape";
    const contextWithCredentialFingerprints = {
      ...context,
      adapterConfigFingerprint: signDecisionSpec({ apiKey: secret }),
      accountFingerprint: signDecisionSpec({ credentialId: secret }),
    };
    const proof = signAgentSetupRunnerProof(contextWithCredentialFingerprints, {
      performed: "account_model",
      backend: "proprio",
      outcome: "passed",
    });
    const encodedPayload = proof.split(".")[0]!;
    const payload = Buffer.from(encodedPayload, "base64url").toString("utf8");

    expect(verifyAgentSetupRunnerProof(proof, contextWithCredentialFingerprints)).toBe(true);
    expect(payload).not.toContain(secret);
    expect(JSON.parse(payload).context).not.toHaveProperty("adapterConfig");
    expect(verifyAgentSetupRunnerProof(proof, { ...context, adapterConfigFingerprint: "v1.hmac-sha256:changed" })).toBe(false);
    expect(verifyAgentSetupRunnerProof(`${proof}tampered`, context)).toBe(false);
  });

  it.each([
    ["runner choice", { runnerChoice: "legacy" }],
    ["backend", { backend: "legacy" }],
    ["harness", { harness: "claude_local" }],
    ["model", { model: "gpt-5.5" }],
    ["environment", { defaultEnvironmentId: "environment-1" }],
    ["adapter configuration", { adapterConfigFingerprint: "v1.hmac-sha256:changed" }],
    ["account", { accountFingerprint: "v1.hmac-sha256:changed" }],
    ["qualification", { qualificationFingerprint: "v1.hmac-sha256:changed" }],
    ["dependency revision", { dependencyFingerprint: "v1.hmac-sha256:changed" }],
  ] as const)("rejects stale %s context", (_label, changed) => {
    const proof = signAgentSetupRunnerProof(context, {
      performed: "account_model",
      backend: "proprio",
      outcome: "passed",
    });

    expect(verifyAgentSetupRunnerProof(proof, { ...context, ...changed })).toBe(false);
  });

  it("does not allow a failed setup test to authorize hire", () => {
    const proof = signAgentSetupRunnerProof(context, {
      performed: "runner_test",
      backend: "proprio",
      outcome: "failed",
    });

    expect(verifyAgentSetupRunnerProof(proof, context)).toBe(false);
  });

  it("accepts only an observed managed secret refresh with the same session epoch", () => {
    const refreshed = { ...context, dependencyFingerprint: "v1.hmac-sha256:refreshed" };
    expect(sameAgentSetupRunnerProofContextAfterManagedRefresh(context, refreshed)).toBe(true);
    expect(sameAgentSetupRunnerProofContextAfterManagedRefresh(context, {
      ...refreshed, stableDependencyFingerprint: "v1.hmac-sha256:external-rotation",
    })).toBe(false);
    expect(sameAgentSetupRunnerProofContextAfterManagedRefresh(context, {
      ...refreshed, model: "changed-model",
    })).toBe(false);
  });

  it.each([
    { performed: "account_model", outcome: "warning" },
    { performed: "account_model", outcome: "not_run" },
    { performed: "pool_readiness", outcome: "not_run" },
    { performed: "metadata_readiness", outcome: "passed" },
    { performed: "environment_readiness", outcome: "not_run" },
  ] as const)("does not allow non-authoritative $performed/$outcome evidence to authorize hire", verification => {
    const proof = signAgentSetupRunnerProof({
      ...context,
      backend: "legacy",
    }, {
      ...verification,
      backend: "legacy",
    });

    expect(verifyAgentSetupRunnerProof(proof, { ...context, backend: "legacy" })).toBe(false);
  });
});
