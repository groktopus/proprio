import { and, eq, inArray, isNull } from "drizzle-orm";
import { companySecrets, userSecretDefinitions, type Db } from "@groktopus/db";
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
  stableDependencyFingerprint: string;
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

function collectSecretIds(value: unknown, ids: Set<string>): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectSecretIds(item, ids);
    return;
  }
  const record = value as Record<string, unknown>;
  if ((record.type === "secret_ref" || record.type === "user_secret_ref")
    && typeof record.secretId === "string") {
    ids.add(record.secretId);
  }
  for (const item of Object.values(record)) collectSecretIds(item, ids);
}

function collectUserSecretKeys(value: unknown, keys: Set<string>): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectUserSecretKeys(item, keys);
    return;
  }
  const record = value as Record<string, unknown>;
  if (record.type === "user_secret_ref" && typeof record.key === "string") keys.add(record.key);
  for (const item of Object.values(record)) collectUserSecretKeys(item, keys);
}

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
  return agentHarnessType(adapterType, adapterConfig) === "pi_local"
    && model.length > 0
    && result.status === "warn"
    && warnings.length === 1
    && warnings[0]?.code === "pi_models_discovery_failed"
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
  const dependencies = await readHarnessVerificationDependencies(db, {
    companyId: input.companyId,
    binding: input.accountBinding,
    environmentId: input.defaultEnvironmentId,
    agentId: input.setupAgentId,
    lockRows: input.lockDependencies,
  });
  if (input.environmentSnapshot !== undefined
    && signDecisionSpec(input.environmentSnapshot) !== signDecisionSpec(dependencies.environment)) return null;
  const effective = normalizeAgentSetupRunnerProofInputs({
    adapterType: input.adapterType,
    adapterConfig: input.adapterConfig,
    accountBinding: input.accountBinding,
    environment: dependencies.environment,
  });
  const secretIds = new Set<string>();
  collectSecretIds(effective.adapterConfig, secretIds);
  collectSecretIds(dependencies.environment?.config, secretIds);
  collectSecretIds(dependencies.environment?.envVars, secretIds);
  const extraSecretVersions = secretIds.size
    ? await db.select({
      id: companySecrets.id,
      latestVersion: companySecrets.latestVersion,
      aiSessionEpoch: companySecrets.aiSessionEpoch,
      updatedAt: companySecrets.updatedAt,
    }).from(companySecrets).where(and(
      eq(companySecrets.companyId, input.companyId),
      inArray(companySecrets.id, [...secretIds]),
    )).then(rows => rows.sort((left, right) => left.id.localeCompare(right.id)))
    : [];
  const userSecretKeys = new Set<string>();
  collectUserSecretKeys(effective.adapterConfig, userSecretKeys);
  collectUserSecretKeys(dependencies.environment?.envVars, userSecretKeys);
  const secretOwnerUserId = input.secretOwnerUserId === undefined ? input.actorUserId : input.secretOwnerUserId;
  const userSecretRows = userSecretKeys.size
    ? await db.select({
      key: userSecretDefinitions.key,
      definitionId: userSecretDefinitions.id,
      definitionStatus: userSecretDefinitions.status,
      definitionUpdatedAt: userSecretDefinitions.updatedAt,
      secretId: companySecrets.id,
      secretStatus: companySecrets.status,
      latestVersion: companySecrets.latestVersion,
      aiSessionEpoch: companySecrets.aiSessionEpoch,
      secretUpdatedAt: companySecrets.updatedAt,
    }).from(userSecretDefinitions).leftJoin(companySecrets, and(
      eq(companySecrets.companyId, userSecretDefinitions.companyId),
      eq(companySecrets.userSecretDefinitionId, userSecretDefinitions.id),
      eq(companySecrets.scope, "user"),
      eq(companySecrets.ownerUserId, secretOwnerUserId ?? ""),
      isNull(companySecrets.deletedAt),
    )).where(and(
      eq(userSecretDefinitions.companyId, input.companyId),
      inArray(userSecretDefinitions.key, [...userSecretKeys]),
      isNull(userSecretDefinitions.deletedAt),
    )).then(rows => rows.sort((left, right) => left.key.localeCompare(right.key)))
    : [];
  const userSecretRevisions = [...userSecretKeys].sort().map(key => {
    const row = userSecretRows.find(candidate => candidate.key === key);
    return {
      ownerUserId: secretOwnerUserId,
      key,
      definition: row ? {
        id: row.definitionId,
        status: row.definitionStatus,
        updatedAt: row.definitionUpdatedAt,
      } : null,
      value: row?.secretId ? {
        id: row.secretId,
        status: row.secretStatus,
        latestVersion: row.latestVersion,
        aiSessionEpoch: row.aiSessionEpoch,
        updatedAt: row.secretUpdatedAt,
      } : null,
    };
  });
  const stableDependencies = {
    dependencies: {
      ...dependencies,
      secrets: dependencies.secrets.map(({ id, aiSessionEpoch }) => ({ id, aiSessionEpoch })),
    },
    extraSecretVersions,
    userSecretRevisions,
  };
  // Convert database Date instances before signing; signDecisionSpec's canonical form is for JSON values.
  const stableDependencyFingerprint = signDecisionSpec(JSON.parse(JSON.stringify(stableDependencies)) as unknown);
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
    dependencyFingerprint: signDecisionSpec({
      revision: harnessVerificationDependencyRevision(dependencies),
      extraSecretVersions,
      userSecretRevisions,
    }),
    stableDependencyFingerprint,
  };
}

export function sameAgentSetupRunnerProofContext(
  left: AgentSetupRunnerProofContext,
  right: AgentSetupRunnerProofContext,
): boolean {
  return signDecisionSpec({ domain: `${PROOF_DOMAIN}:context`, context: left })
    === signDecisionSpec({ domain: `${PROOF_DOMAIN}:context`, context: right });
}

export function sameAgentSetupRunnerProofContextAfterManagedRefresh(
  left: AgentSetupRunnerProofContext,
  right: AgentSetupRunnerProofContext,
): boolean {
  if (left.stableDependencyFingerprint !== right.stableDependencyFingerprint) return false;
  const { dependencyFingerprint: _leftDependency, ...leftStable } = left;
  const { dependencyFingerprint: _rightDependency, ...rightStable } = right;
  return signDecisionSpec({ domain: `${PROOF_DOMAIN}:context`, context: leftStable })
    === signDecisionSpec({ domain: `${PROOF_DOMAIN}:context`, context: rightStable });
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
