import type { Db } from "@groktopus/db";
import { agentHarnessType, type AgentRunnerChoice, type AdapterEnvironmentTestResult, type AdapterEnvironmentTestStatus } from "@groktopus/shared";
import {
  harnessVerificationDependencyRevision,
  readHarnessVerificationDependencies,
  type HarnessVerificationDependencySnapshot,
} from "./agent-harness-verification.js";
import { stripAiAuthBindings } from "./ai-connection-runtime.js";
import { signDecisionSpec, verifyDecisionSpec } from "./decision-signing.js";
import type { RunnerTarget } from "./agent-runner-selection.js";

export type AgentSetupVerificationPerformed =
  | "runner_test"
  | "account_model"
  | "pool_readiness"
  | "metadata_readiness"
  | "environment_readiness";

export type AgentSetupVerification = {
  performed: AgentSetupVerificationPerformed;
  backend: "proprio" | "legacy";
  outcome: "passed" | "warning" | "failed" | "not_run";
};

export type AgentSetupRunnerProofContext = {
  version: 1;
  companyId: string;
  setupAgentId: string;
  actorUserId: string;
  runnerChoice: AgentRunnerChoice;
  backend: "proprio" | "legacy";
  adapterType: string;
  harness: string;
  model: string | null;
  defaultEnvironmentId: string | null;
  adapterConfigFingerprint: string;
  accountFingerprint: string;
  qualificationFingerprint: string;
  dependencyFingerprint: string;
};

export function normalizeAgentSetupRunnerProofInputs(input: {
  adapterType: string;
  adapterConfig: Record<string, unknown>;
  accountBinding: Record<string, unknown> | null;
  environment: { driver: string; config: unknown } | null;
}): { adapterConfig: Record<string, unknown>; accountBinding: Record<string, unknown> | null } {
  const adapterConfig = { ...input.adapterConfig };
  if (input.accountBinding) {
    const effectiveEnv = stripAiAuthBindings(adapterConfig.env);
    if (Object.keys(effectiveEnv).length > 0) adapterConfig.env = effectiveEnv;
    else delete adapterConfig.env;
  }
  const adapterEnv = adapterConfig.env;
  if (adapterEnv && typeof adapterEnv === "object" && !Array.isArray(adapterEnv) && Object.keys(adapterEnv).length === 0) {
    delete adapterConfig.env;
  }
  const environmentConfig = input.environment?.config && typeof input.environment.config === "object"
    ? input.environment.config as Record<string, unknown>
    : {};
  const ssh = input.environment?.driver === "ssh";
  return {
    adapterConfig: {
      ...adapterConfig,
      ...(input.adapterType === "proprio_runner" && ssh
        ? { homeMode: environmentConfig.useHostAuth === false ? "isolated" : "preconfigured" }
        : {}),
    },
    accountBinding: ssh && environmentConfig.useHostAuth !== false ? null : input.accountBinding,
  };
}

type AgentSetupRunnerProofPayload = {
  version: 1;
  context: AgentSetupRunnerProofContext;
  verification: AgentSetupVerification;
};

const PROOF_DOMAIN = "agent-setup-runner-verification-v1";
const PERFORMED_VALUES = new Set<AgentSetupVerificationPerformed>([
  "runner_test",
  "account_model",
  "pool_readiness",
  "metadata_readiness",
  "environment_readiness",
]);
const OUTCOME_VALUES = new Set<AgentSetupVerification["outcome"]>([
  "passed",
  "warning",
  "failed",
  "not_run",
]);

export function adapterSetupVerification(
  performed: AgentSetupVerificationPerformed,
  adapterType: string,
  status: AdapterEnvironmentTestStatus,
  outcomeOverride?: AgentSetupVerification["outcome"],
): AgentSetupVerification {
  return {
    performed,
    backend: adapterType === "proprio_runner" ? "proprio" : "legacy",
    outcome: outcomeOverride ?? (status === "pass" ? "passed" : status === "warn" ? "warning" : "failed"),
  };
}

export function isAuthoritativeAgentSetupVerification(verification: AgentSetupVerification): boolean {
  return verification.outcome === "passed"
    && (verification.performed === "account_model" || verification.performed === "runner_test");
}

export function isExactPiHelloSetupWarning(
  adapterType: string,
  adapterConfig: Record<string, unknown>,
  result: AdapterEnvironmentTestResult,
): boolean {
  const model = typeof adapterConfig.model === "string" ? adapterConfig.model.trim() : "";
  const warnings = result.checks.filter(check => check.level === "warn");
  const warningCodes = new Set(warnings.map(check => check.code));
  const recognizedDiscoveryWarning = warnings.length === 1
    && warningCodes.has("pi_models_discovery_failed");
  const recognizedEmptyCatalogWarnings = warnings.length === 2
    && warningCodes.size === 2
    && warningCodes.has("pi_models_empty")
    && warningCodes.has("pi_model_not_found");
  return agentHarnessType(adapterType, adapterConfig) === "pi_local"
    && model.length > 0
    && result.status === "warn"
    && (recognizedDiscoveryWarning || recognizedEmptyCatalogWarnings)
    && result.checks.every(check => check.level !== "error")
    && result.checks.some(check => check.code === "pi_model_configured" && check.message === `Configured model: ${model}`)
    && result.checks.some(check => check.code === "pi_hello_probe_passed" && check.level === "info");
}

export async function createAgentSetupRunnerProofContext(
  db: Db,
  input: {
    companyId: string;
    setupAgentId: string;
    actorUserId: string;
    runnerChoice: AgentRunnerChoice;
    adapterType: string;
    adapterConfig: Record<string, unknown>;
    accountBinding: Record<string, unknown> | null;
    defaultEnvironmentId: string | null;
    target: RunnerTarget | null;
    secretOwnerUserId?: string | null;
    environmentSnapshot?: HarnessVerificationDependencySnapshot["environment"] | null;
    lockDependencies?: boolean;
  },
): Promise<AgentSetupRunnerProofContext | null> {
  const dependencyInput = {
    companyId: input.companyId,
    binding: input.accountBinding,
    environmentId: input.defaultEnvironmentId,
    agentId: input.setupAgentId,
    lockRows: input.lockDependencies,
  };
  const environmentDependencies = await readHarnessVerificationDependencies(db, dependencyInput);
  if (input.environmentSnapshot !== undefined
    && signDecisionSpec(input.environmentSnapshot) !== signDecisionSpec(environmentDependencies.environment)) return null;
  const effective = normalizeAgentSetupRunnerProofInputs({
    adapterType: input.adapterType,
    adapterConfig: input.adapterConfig,
    accountBinding: input.accountBinding,
    environment: environmentDependencies.environment,
  });
  const secretOwnerUserId = input.secretOwnerUserId === undefined ? input.actorUserId : input.secretOwnerUserId;
  const dependencies = await readHarnessVerificationDependencies(db, {
    ...dependencyInput,
    adapterConfig: effective.adapterConfig,
    secretOwnerUserId,
  });
  if (signDecisionSpec(environmentDependencies.environment) !== signDecisionSpec(dependencies.environment)) return null;
  const model = input.adapterConfig.model;
  return {
    version: 1,
    companyId: input.companyId,
    setupAgentId: input.setupAgentId,
    actorUserId: input.actorUserId,
    runnerChoice: input.runnerChoice,
    backend: input.adapterType === "proprio_runner" ? "proprio" : "legacy",
    adapterType: input.adapterType,
    harness: agentHarnessType(input.adapterType, input.adapterConfig),
    model: typeof model === "string" && model.trim() ? model.trim() : null,
    defaultEnvironmentId: input.defaultEnvironmentId,
    adapterConfigFingerprint: signDecisionSpec({ adapterType: input.adapterType, adapterConfig: effective.adapterConfig }),
    accountFingerprint: signDecisionSpec(effective.accountBinding),
    qualificationFingerprint: signDecisionSpec(input.runnerChoice === "legacy" ? null : input.target),
    dependencyFingerprint: signDecisionSpec({ revision: harnessVerificationDependencyRevision(dependencies) }),
  };
}

export function sameAgentSetupRunnerProofContext(
  left: AgentSetupRunnerProofContext,
  right: AgentSetupRunnerProofContext,
): boolean {
  return signDecisionSpec({ domain: `${PROOF_DOMAIN}:context`, context: left })
    === signDecisionSpec({ domain: `${PROOF_DOMAIN}:context`, context: right });
}

export function signAgentSetupRunnerProof(
  context: AgentSetupRunnerProofContext,
  verification: AgentSetupVerification,
): string {
  const payload: AgentSetupRunnerProofPayload = { version: 1, context, verification };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = signDecisionSpec({ domain: PROOF_DOMAIN, payload });
  return `${encoded}.${signature}`;
}

export function verifyAgentSetupRunnerProof(
  proof: unknown,
  context: AgentSetupRunnerProofContext,
): boolean {
  if (typeof proof !== "string" || proof.length > 16_384) return false;
  const separator = proof.indexOf(".");
  if (separator <= 0 || separator === proof.length - 1) return false;
  try {
    const payload = JSON.parse(Buffer.from(proof.slice(0, separator), "base64url").toString("utf8")) as AgentSetupRunnerProofPayload;
    if (payload.version !== 1 || !payload.verification
      || !PERFORMED_VALUES.has(payload.verification.performed)
      || !OUTCOME_VALUES.has(payload.verification.outcome)
      || !["proprio", "legacy"].includes(payload.verification.backend)
      || payload.verification.backend !== context.backend
      || !isAuthoritativeAgentSetupVerification(payload.verification)) return false;
    const expected: AgentSetupRunnerProofPayload = {
      version: 1,
      context,
      verification: payload.verification,
    };
    return verifyDecisionSpec({ domain: PROOF_DOMAIN, payload: expected }, proof.slice(separator + 1));
  } catch {
    return false;
  }
}
