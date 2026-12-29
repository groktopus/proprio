import { connectionIntentService } from "./connection-intents.js";
import { readAiConnectionConfigurationFailure } from "./ai-connection-configuration-failure.js";
import { logger } from "../middleware/logger.js";
import { createHash, createHmac } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { agents, aiConnectionPools, aiConnectionTaskPins, aiProviderDefaults, companies, companySecrets, connectionGrants, environments as environmentRows, instanceSettings, toolConnections, userSecretDefinitions, type Db } from "@groktopus/db";
import type { AdapterEnvironmentTestResult } from "@groktopus/adapter-utils";
import { ADAPTER_AUTH_MISSING_CHECK_CODE, agentHarnessType, aiRuntimeConnectionBindingSchema } from "@groktopus/shared";
import { isForbiddenConfigEnvKey, parseObject } from "@groktopus/adapter-utils/server-utils";
import { requireServerAdapter } from "../adapters/index.js";
import { agentEnvironmentTestService } from "./agent-environment-test.js";
import { aiConnectionRouterService } from "./ai-connection-router.js";
import { aiConnectionService } from "./ai-connections.js";
import { withManagedAiProbe, stripAiAuthBindings } from "./ai-connection-runtime.js";
import { PLUGIN_RUNNER_AI_CONNECTION_REQUIRED, pluginEnvironmentRunnerTaskDriver, pluginRunnerAiConnectionRequiredFailure } from "./plugin-runner-ai-connection.js";
import { environmentService } from "./environments.js";
import { secretService } from "./secrets.js";
import { instanceSettingsService } from "./instance-settings.js";
import { assertProviderApiPlacementPolicy, resolveProviderApiPlacement } from "./native-runtime/provider-api-placement.js";
import { museRunnerBroker } from "./muse-runner-broker.js";
import { RUNNER_REVISION_MISMATCH_CODE } from "./runner-revision-mismatch.js";
import { dotRunnerBroker } from "./dot-runner-broker.js";
import type { PluginWorkerManager } from "./plugin-worker-manager.js";
import type { LifecycleAgent } from "../modules/agent-lifecycle/index.js";
import { resolveDecisionSigningSecret } from "./decision-signing.js";
import { sandboxBinding } from "./environment-probe.js";
import type { SandboxTemplateIdentity } from "./sandbox-snapshot-qualification.js";
import { serverVersion } from "../version.js";
import { agentConfigurationRevision } from "../lib/agent-configuration-revision.js";
import { lockAgentOnboardingReadiness } from "../lib/agent-onboarding-readiness-lock.js";

/**
 * Digest of what a passed harness test proves: the agent's fully resolved
 * effective configuration (every value the test used, including cwd and
 * resolved credentials), the AI account and credential generation it selected,
 * its environment, and the runner image it ran in. It also carries the
 * authoritative agent configuration revision used for admission. Keyed with
 * the instance's
 * signing secret, so the stored value never verifies a guessed credential
 * offline. Null when the runner image has no immutable identity: such a pass
 * is never reused.
 */
export function harnessVerificationDigest(input: {
  adapterType: string; config: Record<string, unknown>; account: unknown; environmentId: string | null;
  runner: Record<string, unknown> | null; configurationRevision: string; runnerRevision: string | null;
  dependencyRevision: string;
}): string | null {
  if (!input.runner) return null;
  const runnerRevision = harnessRunnerRevisionHash(input.runnerRevision);
  const canonical = JSON.stringify({ v: 4, adapterType: input.adapterType, config: input.config, account: input.account ?? null,
    environmentId: input.environmentId, runner: input.runner, configurationRevision: input.configurationRevision, runnerRevision,
    dependencyRevision: input.dependencyRevision }, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : value);
  const proof = createHmac("sha256", resolveDecisionSigningSecret()).update("harness-verification-v4:").update(canonical).digest("hex");
  return `v4:hmac-sha256:${input.configurationRevision}:${runnerRevision}:${input.dependencyRevision}:${proof}`;
}

export function harnessRunnerRevisionHash(revision: string | null) {
  return createHash("sha256").update(revision ?? "none").digest("hex");
}

/** A saved-account probe without an immutable runner is checked through the
 * dependency snapshot fingerprint at the onboarding boundary. */
export function harnessVerificationAdmissionReceipt(configurationRevision: string, runnerRevision: string | null, dependencyRevision: string) {
  return `v4-admission-only:${configurationRevision}:${harnessRunnerRevisionHash(runnerRevision)}:${dependencyRevision}`;
}

export function hasCurrentHarnessVerificationProof(agent: typeof agents.$inferSelect, runnerRevisionHash: string | undefined, dependencyRevision: string): boolean {
  const match = /^v4:hmac-sha256:([a-f0-9]{64}):([a-f0-9]{64}):([a-f0-9]{64}):[a-f0-9]{64}$/.exec(agent.harnessVerifiedDigest ?? "");
  const admissionOnly = /^v4-admission-only:([a-f0-9]{64}):([a-f0-9]{64}):([a-f0-9]{64})$/.exec(agent.harnessVerifiedDigest ?? "");
  const revision = agentConfigurationRevision(agent);
  const runnerMatches = runnerRevisionHash === undefined || match?.[2] === runnerRevisionHash || admissionOnly?.[2] === runnerRevisionHash;
  return (match?.[1] === revision || admissionOnly?.[1] === revision) && runnerMatches
    && (match?.[3] === dependencyRevision || admissionOnly?.[3] === dependencyRevision);
}

export type HarnessVerificationDependencySnapshot = {
  grants: Array<{ id: string; updatedAt: Date; refs: unknown; status: string; kind: string; subjectUserId: string | null }>;
  connections: Array<{ id: string; updatedAt: Date; refs: unknown; config: unknown; externalCredential: unknown;
    connectionPurpose: string; credentialSource: string; credentialPolicy: string; enabled: boolean; status: string; healthStatus: string }>;
  secrets: Array<{ id: string; updatedAt: Date; latestVersion: number; aiSessionEpoch: number }>;
  userSecrets: Array<{ ownerUserId: string | null; key: string;
    definition: { id: string; status: string; updatedAt: Date } | null;
    value: { id: string; status: string; latestVersion: number; aiSessionEpoch: number; updatedAt: Date } | null }>;
  defaults: Array<{ provider: string; userId: string; grantId: string | null; updatedAt: Date }>;
  environment: { id: string; driver: string; updatedAt: Date; config: unknown; envVars: unknown } | null;
  sandboxBinding: Awaited<ReturnType<typeof sandboxBinding>>;
  customImageTemplateIdentity: SandboxTemplateIdentity;
  router: { poolId: string; revision: number; updatedAt: Date; config: unknown; selection: unknown; member: unknown; pinnedMember: unknown } | null;
};

function referencedSecretIds(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(referencedSecretIds);
  const record = value as Record<string, unknown>;
  return [
    ...(record.type === "secret_ref" && typeof record.secretId === "string" ? [record.secretId] : []),
    ...Object.values(record).flatMap(referencedSecretIds),
  ];
}

function referencedUserSecretKeys(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(referencedUserSecretKeys);
  const record = value as Record<string, unknown>;
  return [
    ...(record.type === "user_secret_ref" && typeof record.key === "string" ? [record.key] : []),
    ...Object.values(record).flatMap(referencedUserSecretKeys),
  ];
}

/** Read the persisted inputs used to admit onboarding chat. */
export async function readHarnessVerificationDependencies(
  db: Db,
  input: { companyId: string; binding: Record<string, unknown> | null; environmentId: string | null; lockRows?: boolean;
    routerSelection?: { poolId: string; memberId: string } | null; agentId?: string; lifecycleTaskKey?: string;
    adapterConfig?: unknown; secretOwnerUserId?: string | null; lockUserSecrets?: boolean },
): Promise<HarnessVerificationDependencySnapshot> {
  const routerPoolId = input.binding?.mode === "router" ? String(input.binding.connectionId ?? "") : "";
  const routerPoolQuery = routerPoolId
    ? db.select({ id: aiConnectionPools.id, revision: aiConnectionPools.revision, updatedAt: aiConnectionPools.updatedAt,
      config: aiConnectionPools.config }).from(aiConnectionPools).where(and(
      eq(aiConnectionPools.companyId, input.companyId), eq(aiConnectionPools.id, routerPoolId),
    )).limit(1)
    : null;
  const poolRows = routerPoolQuery
    ? input.lockRows ? await routerPoolQuery.for("share") : await routerPoolQuery
    : [];
  const poolMemberBindings = poolRows[0]?.config && Array.isArray(poolRows[0].config.members)
    ? poolRows[0].config.members.flatMap(member => member && typeof member === "object" && "binding" in member
      && member.binding && typeof member.binding === "object"
      ? [member.binding as { connectionId?: unknown; grantId?: unknown }] : [])
    : [];
  const memberConnectionIds = [...new Set(poolMemberBindings.flatMap(member => typeof member.connectionId === "string" ? [member.connectionId] : []))];
  const memberGrantIds = [...new Set(poolMemberBindings.flatMap(member => typeof member.grantId === "string" ? [member.grantId] : []))];
  const grantQuery = db.select({ id: connectionGrants.id, updatedAt: connectionGrants.updatedAt, refs: connectionGrants.credentialSecretRefs,
    status: connectionGrants.status, kind: connectionGrants.kind, subjectUserId: connectionGrants.subjectUserId })
    .from(connectionGrants).where(input.binding?.mode === "router" && memberGrantIds.length
      ? and(eq(connectionGrants.companyId, input.companyId), inArray(connectionGrants.id, memberGrantIds))
      : input.binding?.grantId
      ? and(eq(connectionGrants.companyId, input.companyId), eq(connectionGrants.id, String(input.binding.grantId)))
      : eq(connectionGrants.companyId, input.companyId));
  const connectionQuery = db.select({ id: toolConnections.id, updatedAt: toolConnections.updatedAt, refs: toolConnections.credentialSecretRefs,
    config: toolConnections.config, externalCredential: toolConnections.externalCredential, connectionPurpose: toolConnections.connectionPurpose,
    credentialSource: toolConnections.credentialSource, credentialPolicy: toolConnections.credentialPolicy, enabled: toolConnections.enabled,
    status: toolConnections.status, healthStatus: toolConnections.healthStatus })
    .from(toolConnections).where(input.binding?.mode === "router" && memberConnectionIds.length
      ? and(eq(toolConnections.companyId, input.companyId), inArray(toolConnections.id, [...memberConnectionIds, routerPoolId]))
      : input.binding?.connectionId
      ? and(eq(toolConnections.companyId, input.companyId), eq(toolConnections.id, String(input.binding.connectionId)))
      : eq(toolConnections.companyId, input.companyId));
  const defaultQuery = input.binding?.grantId ? null
    : db.select({ provider: aiProviderDefaults.provider, userId: aiProviderDefaults.userId,
      grantId: aiProviderDefaults.grantId, updatedAt: aiProviderDefaults.updatedAt })
      .from(aiProviderDefaults).where(eq(aiProviderDefaults.companyId, input.companyId));
  const environmentQuery = input.environmentId
    ? db.select({ id: environmentRows.id, driver: environmentRows.driver, updatedAt: environmentRows.updatedAt,
      config: environmentRows.config, envVars: environmentRows.envVars })
      .from(environmentRows).where(eq(environmentRows.id, input.environmentId)).limit(1)
    : null;
  const routerPinQuery = routerPoolId && input.agentId && input.lifecycleTaskKey
    ? db.select({ selection: aiConnectionTaskPins.selection, member: aiConnectionTaskPins.member }).from(aiConnectionTaskPins).where(and(
      eq(aiConnectionTaskPins.companyId, input.companyId), eq(aiConnectionTaskPins.poolId, routerPoolId),
      eq(aiConnectionTaskPins.agentId, input.agentId), eq(aiConnectionTaskPins.taskKey, input.lifecycleTaskKey),
    )).limit(1)
    : null;
  const [grants, connections, defaults, environment, pinRows] = await Promise.all([
    input.lockRows ? grantQuery.for("share") : grantQuery,
    input.lockRows ? connectionQuery.for("share") : connectionQuery,
    defaultQuery ? input.lockRows ? defaultQuery.for("share") : defaultQuery
      : Promise.resolve([] as Array<{ provider: string; userId: string; grantId: string | null; updatedAt: Date }>),
    environmentQuery ? (input.lockRows ? environmentQuery.for("share") : environmentQuery).then(rows => rows[0] ?? null)
      : Promise.resolve(null),
    routerPinQuery ? (input.lockRows ? routerPinQuery.for("share") : routerPinQuery) : Promise.resolve([]),
  ]);
  const secretIds = [...new Set([
    ...[...grants, ...connections].flatMap(row =>
      (Array.isArray(row.refs) ? row.refs : []).flatMap(ref => ref && typeof ref === "object" && "secretId" in ref
        ? [String(ref.secretId)] : [])),
    ...referencedSecretIds(input.adapterConfig),
    ...referencedSecretIds(environment?.config),
    ...referencedSecretIds(environment?.envVars),
  ])];
  const secretQuery = secretIds.length
    ? db.select({ id: companySecrets.id, updatedAt: companySecrets.updatedAt,
      latestVersion: companySecrets.latestVersion, aiSessionEpoch: companySecrets.aiSessionEpoch })
      .from(companySecrets).where(and(eq(companySecrets.companyId, input.companyId), inArray(companySecrets.id, secretIds)))
    : null;
  const secrets = secretQuery
    ? input.lockRows ? await secretQuery.for("share") : await secretQuery
    : [];
  const userSecretKeys = [...new Set([
    ...referencedUserSecretKeys(input.adapterConfig),
    ...referencedUserSecretKeys(environment?.envVars),
  ])].sort();
  const userSecretDefinitionQuery = userSecretKeys.length
    ? db.select({
      id: userSecretDefinitions.id,
      key: userSecretDefinitions.key,
      status: userSecretDefinitions.status,
      updatedAt: userSecretDefinitions.updatedAt,
    }).from(userSecretDefinitions).where(and(
      eq(userSecretDefinitions.companyId, input.companyId),
      inArray(userSecretDefinitions.key, userSecretKeys),
      isNull(userSecretDefinitions.deletedAt),
    ))
    : null;
  const lockUserSecretRows = input.lockUserSecrets ?? input.lockRows ?? false;
  // Definition-before-value is the lock order for this snapshot. FOR UPDATE
  // also blocks the FK key-share lock needed to insert an absent owner value.
  const userSecretDefinitionsRows = userSecretDefinitionQuery
    ? lockUserSecretRows && input.secretOwnerUserId
      ? await userSecretDefinitionQuery.for("update")
      : lockUserSecretRows ? await userSecretDefinitionQuery.for("share") : await userSecretDefinitionQuery
    : [];
  const definitionIds = userSecretDefinitionsRows.map(row => row.id);
  const userSecretValueQuery = input.secretOwnerUserId && definitionIds.length
    ? db.select({
      id: companySecrets.id,
      userSecretDefinitionId: companySecrets.userSecretDefinitionId,
      status: companySecrets.status,
      latestVersion: companySecrets.latestVersion,
      aiSessionEpoch: companySecrets.aiSessionEpoch,
      updatedAt: companySecrets.updatedAt,
    }).from(companySecrets).where(and(
      eq(companySecrets.companyId, input.companyId),
      eq(companySecrets.scope, "user"),
      eq(companySecrets.ownerUserId, input.secretOwnerUserId),
      inArray(companySecrets.userSecretDefinitionId, definitionIds),
      isNull(companySecrets.deletedAt),
    ))
    : null;
  const userSecretValues = userSecretValueQuery
    ? lockUserSecretRows ? await userSecretValueQuery.for("share") : await userSecretValueQuery
    : [];
  const userSecrets = userSecretKeys.map(key => {
    const definition = userSecretDefinitionsRows.find(row => row.key === key);
    const value = definition ? userSecretValues.find(row => row.userSecretDefinitionId === definition.id) : null;
    return {
      ownerUserId: input.secretOwnerUserId ?? null,
      key,
      definition: definition ? { id: definition.id, status: definition.status, updatedAt: definition.updatedAt } : null,
      value: value ? {
        id: value.id,
        status: value.status,
        latestVersion: value.latestVersion,
        aiSessionEpoch: value.aiSessionEpoch,
        updatedAt: value.updatedAt,
      } : null,
    };
  });
  const sandboxEnvironment = environment?.driver === "sandbox"
    ? await environmentService(db).getById(environment.id)
    : null;
  let customImageTemplateIdentity: SandboxTemplateIdentity = null;
  const sandboxImageBinding = sandboxEnvironment
    ? await sandboxBinding(db, sandboxEnvironment, input.companyId, identity => { customImageTemplateIdentity = identity; })
      .catch(() => null)
    : null;
  const pool = poolRows[0];
  const pin = pinRows[0];
  const selectedMemberId = input.routerSelection?.memberId
    ?? (pin?.selection && typeof pin.selection === "object" && "memberId" in pin.selection ? String(pin.selection.memberId) : null);
  const members = pool?.config && typeof pool.config === "object" && "members" in pool.config && Array.isArray(pool.config.members)
    ? pool.config.members as Array<{ id?: unknown }> : [];
  const member = selectedMemberId ? members.find(candidate => candidate.id === selectedMemberId) ?? null : null;
  const router = pool ? { poolId: pool.id, revision: pool.revision, updatedAt: pool.updatedAt, config: pool.config,
    selection: pin?.selection ?? input.routerSelection ?? null, member: member ?? (input.routerSelection || pin ? null : undefined),
    pinnedMember: pin?.member ?? null } : null;
  return {
    grants, connections, secrets, userSecrets, defaults, environment: environment ?? null,
    sandboxBinding: sandboxImageBinding, customImageTemplateIdentity, router,
  };
}

function canonicalHarnessVerificationValue(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item) && !(item instanceof Date)
    ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : item) ?? "null";
}

export function harnessVerificationDependencyRevision(snapshot: HarnessVerificationDependencySnapshot): string {
  const canonical = canonicalHarnessVerificationValue({
    grants: [...snapshot.grants].sort((a, b) => a.id.localeCompare(b.id)),
    connections: [...snapshot.connections].sort((a, b) => a.id.localeCompare(b.id)),
    secrets: [...snapshot.secrets].sort((a, b) => a.id.localeCompare(b.id)),
    userSecrets: [...snapshot.userSecrets].sort((a, b) => a.key.localeCompare(b.key)),
    defaults: [...snapshot.defaults].sort((a, b) => a.provider.localeCompare(b.provider) || a.userId.localeCompare(b.userId)),
    environment: snapshot.environment,
    sandboxBinding: snapshot.sandboxBinding,
    customImageTemplateIdentity: snapshot.customImageTemplateIdentity,
    router: snapshot.router,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

/** Router-backed proofs are valid only for the member pinned by lifecycle and still present unchanged in the pool. */
export function hasCurrentHarnessRouterSelection(snapshot: HarnessVerificationDependencySnapshot): boolean {
  if (!snapshot.router) return true;
  const router = snapshot.router as { poolId: string; config: unknown; selection: unknown; member: unknown; pinnedMember: unknown };
  if (!router.selection || typeof router.selection !== "object" || !("memberId" in router.selection)) return false;
  const selection = router.selection as { poolId?: unknown; memberId?: unknown; binding?: unknown };
  const member = router.member as { id?: unknown; binding?: unknown } | null;
  const pinnedMember = router.pinnedMember as { id?: unknown; binding?: unknown } | null;
  const config = router.config as { members?: unknown } | null;
  if (selection.poolId !== router.poolId || !member || !pinnedMember
    || member.id !== selection.memberId || pinnedMember.id !== selection.memberId
    || !Array.isArray(config?.members)) return false;
  const currentMember = config.members.find(value => value && typeof value === "object" && "id" in value && value.id === selection.memberId);
  return Boolean(currentMember && JSON.stringify(currentMember) === JSON.stringify(member)
    && JSON.stringify(pinnedMember) === JSON.stringify(member)
    && JSON.stringify(selection.binding) === JSON.stringify(member.binding));
}

export type AgentHarnessVerificationHooks = {
  afterProofDependenciesValidated?: () => Promise<void>;
};

export function assertHarnessTestPassed(result: AdapterEnvironmentTestResult) {
  const verified = result.checks.some(check => check.level === "info" &&
    (/hello_probe_(passed|succeeded)$/.test(check.code) || check.code === "ai_connection_api_key_reverified" || check.code === "copilot_metadata_verified"
      || (result.adapterType === "proprio_runner" && check.code === "cursor_cloud_account_ready")));
  const authenticationFailed = result.checks.some(check =>
    check.code === ADAPTER_AUTH_MISSING_CHECK_CODE || check.code === "COPILOT_AUTH_REQUIRED" || /_hello_probe_auth_required$/.test(check.code));
  const incomplete = !verified && (result.status === "warn" || result.checks.some(check => check.code.includes("hello_probe")));
  if (result.status === "fail" || authenticationFailed || incomplete) {
    const has = (suffix: string) => result.checks.some(check => check.code.endsWith(suffix));
    const code = result.checks.some(check => check.code === PLUGIN_RUNNER_AI_CONNECTION_REQUIRED) ? PLUGIN_RUNNER_AI_CONNECTION_REQUIRED
      : result.checks.some(check => check.code === RUNNER_REVISION_MISMATCH_CODE) ? RUNNER_REVISION_MISMATCH_CODE
      : result.checks.some(check => check.level === "error" && check.retryable === true) ? "test_environment_unavailable"
      : authenticationFailed ? "harness_auth_failed"
      : has("_hello_probe_model_unavailable") || has("_model_invalid") ? "harness_model_unavailable"
      : has("_command_unresolvable") ? "harness_command_unavailable"
      : has("_cwd_invalid") ? "harness_cwd_invalid"
      : has("_hello_probe_timed_out") ? "harness_probe_timed_out"
      : has("_hello_probe_unexpected_output") ? "harness_probe_unexpected_output"
      : "harness_test_failed";
    throw Object.assign(new Error("The harness test failed"), { code });
  }
}

export function agentHarnessVerificationService(db: Db, manager: PluginWorkerManager, hooks: AgentHarnessVerificationHooks = {}) {
  const tests = agentEnvironmentTestService(db, manager);
  const secrets = secretService(db);
  const environments = environmentService(db);
  async function verify(snapshot: LifecycleAgent): Promise<"complete" | "pending" | "waiting"> {
    const [agent] = await db.select().from(agents).where(and(eq(agents.id, snapshot.id), eq(agents.lifecycleVersion, snapshot.lifecycleVersion)));
    if (!agent) return "pending";
    if (agent.adapterType === "proprio_runner" && ["openai_dot", "grok_bot"].includes(String(agent.adapterConfig.provider))) {
      const binding = await dotRunnerBroker(db).bindingForAgent(agent.companyId, agent.id);
      return binding?.status === "ready" && binding.wakeVerified && binding.id === agent.adapterConfig[agent.adapterConfig.provider === "grok_bot" ? "externalBindingId" : "dotBindingId"] ? "complete" : "pending";
    }
    if (agent.adapterType === "proprio_runner" && agent.adapterConfig.provider === "muse") {
      const binding = await museRunnerBroker(db).bindingForAgent(agent.companyId,agent.id);
      // A successful read of these external facts has no retry deadline. The
      // real confirmation/configuration producer rechecks this phase durably.
      return binding?.status === "ready" && binding.paired && binding.receiverDetected && binding.backgroundReplyVerified && binding.id === agent.adapterConfig.museBindingId ? "complete" : "waiting";
    }
    const providerApi = resolveProviderApiPlacement({ agent });
    if (providerApi) assertProviderApiPlacementPolicy(await instanceSettingsService(db).getGeneral());
    const [company] = await db.select().from(companies).where(eq(companies.id, agent.companyId));
    const responsibleUserId = agent.lifecycleOperation?.responsibleUserId ?? company.defaultResponsibleUserId;
    const context = { consumerType: "agent" as const, consumerId: agent.id, actorType: "system" as const,
      actorId: "agent-lifecycle", responsibleUserId };
    const persistedBinding = agent.runtimeConfig.aiConnection ? aiRuntimeConnectionBindingSchema.parse(agent.runtimeConfig.aiConnection) : undefined;
    let binding = persistedBinding;
    let config = agent.adapterConfig;
    let routerSelection: { poolId: string; memberId: string } | null = null;
    const lifecycleTaskKey = agent.lifecycleOperation?.id ? `lifecycle:${agent.lifecycleOperation.id}` : null;
    if (binding?.mode === "router") {
      if (!lifecycleTaskKey) throw Object.assign(new Error("The lifecycle router selection is unavailable"), { code: "ai_connection_router_selection_changed" });
      const selected = await aiConnectionRouterService(db, manager).resolve({ companyId: agent.companyId,
        poolId: binding.connectionId, agentId: agent.id, userId: responsibleUserId,
        adapterType: agent.adapterType, taskKey: lifecycleTaskKey });
      routerSelection = { poolId: selected.poolId, memberId: selected.memberId };
      binding = selected.binding;
      config = { ...config, ...selected.runtimeConfig };
    }
    if (binding) config = { ...config, env: stripAiAuthBindings(config.env) };
    const dependencyAdapterConfig = config;
    const environmentId = providerApi ? null : await tests.resolveAdapterTestEnvironmentId(agent.companyId, agent.defaultEnvironmentId,
      agent.adapterType === "proprio_runner" && dependencyAdapterConfig.provider === "acpx" && dependencyAdapterConfig.acpxAgent === "copilot");
    const initialDependencies = await db.transaction(tx => readHarnessVerificationDependencies(tx as unknown as Db, {
      companyId: agent.companyId,
      binding: persistedBinding ? persistedBinding as unknown as Record<string, unknown> : null,
      environmentId,
      routerSelection, agentId: agent.id, lifecycleTaskKey: lifecycleTaskKey ?? undefined,
      adapterConfig: dependencyAdapterConfig, secretOwnerUserId: responsibleUserId,
    }), { isolationLevel: "repeatable read" });
    const capturedEnvironment = initialDependencies.environment;
    let resolvedEnvironmentRevision: Date | null = capturedEnvironment && capturedEnvironment.driver !== "local"
      ? capturedEnvironment.updatedAt : null;
    config = (await secrets.resolveAdapterConfigForRuntime(agent.companyId, config, context, { adapterType: agent.adapterType })).config;
    let runner: Record<string, unknown> | null = providerApi ? { kind: "provider_api" } : { kind: "local", version: serverVersion };
    if (environmentId) {
      await tests.assertAdapterTestEnvironmentForCompany(agent.companyId, environmentId, agent.adapterType);
      const environment = await environments.getById(environmentId);
      if (environment && environment.driver !== "local") {
        const image = environment.driver === "sandbox" ? initialDependencies.sandboxBinding : null;
        // Only an immutable image digest names the image a test ran in; a snapshot
        // name may be re-pointed without the allocation pinning it, so it never counts.
        const immutable = image && "image" in image;
        runner = immutable ? { kind: "sandbox", environmentId, ...image } : null;
      } else if (environment && (await instanceSettingsService(db).getExperimental()).enableManagedSandboxOnly === true) {
        // The test runs in the managed sandbox instead, whose image is not named here.
        runner = null;
      }
      // Run admission refuses these agents before any lease, so verification must too.
      const preconfiguredHome = agent.adapterType === "proprio_runner" && config.homeMode === "preconfigured";
      if (agent.adapterType === "proprio_runner" && environment && (preconfiguredHome || !binding)
        && await pluginEnvironmentRunnerTaskDriver(db, environment)) throw pluginRunnerAiConnectionRequiredFailure(preconfiguredHome);
      const env = Object.fromEntries(Object.entries(binding ? stripAiAuthBindings(environment?.envVars) : parseObject(environment?.envVars))
        .filter(([key]) => !isForbiddenConfigEnvKey(key)));
      const resolved = await secrets.resolveEnvBindings(agent.companyId, env,
        { ...context, consumerType: "environment", consumerId: environmentId });
      config = { ...config, env: { ...resolved.env, ...parseObject(config.env) } };
    }
    const selectAccount = () => aiConnectionService(db).select({
      companyId: agent.companyId, userId: responsibleUserId, agentId: agent.id,
      adapterType: agent.adapterType, model: config.model, runnerProvider: config.provider,
      acpxAgent: config.acpxAgent, binding: binding!,
    });
    const selected = binding ? await selectAccount() : null;
    // The account and credential generation the binding selected, never the
    // credential: the selected connection and grant, and the current version
    // (and AI session epoch) of every secret its credential reads. Timestamps
    // that change on every use are left out, so a pass stays reusable.
    const connection = selected?.connection;
    const selectedBindingRevision = selected ? JSON.stringify({
      connectionId: selected.attribution.connectionId,
      grantId: selected.attribution.grantId,
      connectionUpdatedAt: selected.connection.updatedAt.toISOString(),
      grantUpdatedAt: selected.grant.updatedAt.toISOString(),
      connectionCredentialSecretRefs: selected.connection.credentialSecretRefs ?? [],
      grantCredentialSecretRefs: selected.grant.credentialSecretRefs ?? [],
    }) : null;
    const credentialRefs = [...(connection?.credentialSecretRefs ?? []), ...(selected?.grant?.credentialSecretRefs ?? [])];
    const credentialSecretIds = [...new Set(credentialRefs.map(ref => ref.secretId))];
    const readCredentialVersions = async () => credentialSecretIds.length ? await db.select({ id: companySecrets.id,
      latestVersion: companySecrets.latestVersion, aiSessionEpoch: companySecrets.aiSessionEpoch })
      .from(companySecrets).where(and(eq(companySecrets.companyId, agent.companyId), inArray(companySecrets.id, credentialSecretIds)))
      .then(rows => rows.sort((a, b) => a.id.localeCompare(b.id))) : [];
    const accountWith = (credentialVersions: Awaited<ReturnType<typeof readCredentialVersions>>) => selected ? { ...selected.attribution,
      credentialSecretRefs: credentialRefs, externalCredential: connection?.externalCredential ?? null,
      credentialVersions } : null;
    const credentialVersions = await readCredentialVersions();
    if (!hasCurrentHarnessRouterSelection(initialDependencies)) {
      throw Object.assign(new Error("The selected AI connection pool member changed"), { code: "ai_connection_router_selection_changed" });
    }
    // A configuration that already passed in this runner image is verified:
    // a restart or a return to verifying never boots another test sandbox.
    // A local probe without a managed AI connection can use the host's own
    // credentials (environment variables, a CLI login) that no saved
    // configuration names, so such a pass is never reused.
    if (runner?.kind === "local" && !binding) runner = null;
    const unboundHostProbe = agent.adapterType !== "process" && !binding && runner === null;
    if (unboundHostProbe && agentHarnessType(agent.adapterType, config) === "codex_local") {
      throw Object.assign(new Error("A saved Codex AI connection is required"), { code: "harness_saved_ai_connection_required" });
    }
    const runnerRevision = resolvedEnvironmentRevision?.toISOString() ?? null;
    const configurationRevision = agentConfigurationRevision(agent);
    const digest = harnessVerificationDigest({ adapterType: agent.adapterType, config, account: accountWith(credentialVersions), environmentId, runner,
      configurationRevision, runnerRevision, dependencyRevision: harnessVerificationDependencyRevision(initialDependencies) });
    if (digest && agent.harnessVerifiedDigest === digest) return "complete";
    const target = providerApi
      ? { executionTarget: null, environmentName: null, fallbackChecks: [], release: async (_status?: "released" | "failed") => {} }
      : await tests.resolveAdapterTestExecutionContext({
        agentId: agent.id, companyId: agent.companyId, adapterType: agent.adapterType, environmentId,
        ...(capturedEnvironment?.driver === "sandbox"
          ? { expectedCustomImageTemplateIdentity: initialDependencies.customImageTemplateIdentity }
          : {}),
      });
    let status: "released" | "failed" = "failed";
    // A holder, so the account the probe callback records survives control-flow narrowing.
    const probed: { account: { connectionId: string; grantId: string } | null } = { account: null };
    try {
      if (target.fallbackChecks.length) throw Object.assign(new Error("The test environment is unavailable"), { code: "test_environment_unavailable" });
      const input = { companyId: agent.companyId, adapterType: agent.adapterType, config,
        executionTarget: target.executionTarget, environmentName: target.environmentName };
      const result = binding ? await withManagedAiProbe(db, { ...input, agentId: agent.id, responsibleUserId, binding },
        managed => {
          // The account this probe actually uses; the recorded digest must describe it.
          probed.account = { connectionId: managed.attribution.connectionId, grantId: managed.attribution.grantId };
          return tests.testManagedEnvironment(agent.adapterType, { ...input, config: managed.config }, binding!, managed, agent.id);
        })
        : await requireServerAdapter(agent.adapterType).testEnvironment(input);
      assertHarnessTestPassed(result);
      status = "released";
      // A passing subscription probe can save the credential it refreshed, which
      // advances the version but keeps the AI session epoch; a person's rotation
      // bumps the epoch. Record the generation the probe left, unless any epoch
      // moved: then the pass is not recorded and the next check tests again.
      // The managed probe selects the account again when it starts. Record the
      // pass only for the account it actually tested.
      const sameAccount = !selected || (probed.account?.connectionId === selected.attribution.connectionId
        && probed.account?.grantId === selected.attribution.grantId);
      let proofRecorded = false;
      if (!unboundHostProbe && sameAccount) {
        // Revalidate and persist one locked dependency snapshot. The stored
        // revision fingerprint catches a dependency change even if a caller
        // supplied an older updatedAt value.
        proofRecorded = await db.transaction(async tx => {
          await lockAgentOnboardingReadiness(tx, agent.id);
          const [latestAgent] = await tx.select().from(agents)
            .where(and(eq(agents.id, agent.id), eq(agents.lifecycleVersion, snapshot.lifecycleVersion))).for("share");
          if (!latestAgent || agentConfigurationRevision(latestAgent) !== configurationRevision) return false;

          if (!providerApi) {
            const txDb = tx as unknown as Db;
            await instanceSettingsService(txDb).get();
            await tx.select({ id: instanceSettings.id }).from(instanceSettings)
              .where(eq(instanceSettings.singletonKey, "default")).for("share");
            const currentEnvironmentId = await agentEnvironmentTestService(txDb, manager)
              .resolveAdapterTestEnvironmentId(agent.companyId, agent.defaultEnvironmentId,
                agent.adapterType === "proprio_runner" && dependencyAdapterConfig.provider === "acpx"
                  && dependencyAdapterConfig.acpxAgent === "copilot");
            if (currentEnvironmentId !== environmentId) return false;
          }

          const dependencies = await readHarnessVerificationDependencies(tx as unknown as Db, {
            companyId: agent.companyId,
            binding: persistedBinding ? persistedBinding as unknown as Record<string, unknown> : null,
            environmentId,
            routerSelection, agentId: agent.id, lifecycleTaskKey: lifecycleTaskKey ?? undefined,
            adapterConfig: dependencyAdapterConfig, secretOwnerUserId: responsibleUserId, lockRows: true, lockUserSecrets: true,
          });
          if (!hasCurrentHarnessRouterSelection(dependencies)) return false;
          const latestRunnerRevision = dependencies.environment?.driver === "local" ? null
            : dependencies.environment?.updatedAt.toISOString() ?? null;
          const runnerStable = runnerRevision === latestRunnerRevision;
          const sandboxBindingStable = canonicalHarnessVerificationValue(dependencies.sandboxBinding)
              === canonicalHarnessVerificationValue(initialDependencies.sandboxBinding)
            && canonicalHarnessVerificationValue(dependencies.customImageTemplateIdentity)
              === canonicalHarnessVerificationValue(initialDependencies.customImageTemplateIdentity);
          const environmentStable = !environmentId
            || canonicalHarnessVerificationValue(dependencies.environment) === canonicalHarnessVerificationValue(initialDependencies.environment);
          const routerStable = JSON.stringify(dependencies.router) === JSON.stringify(initialDependencies.router);
          const currentSelection = selected
            ? await aiConnectionService(tx as unknown as Db).select({
              companyId: agent.companyId, userId: responsibleUserId, agentId: agent.id,
              adapterType: agent.adapterType, model: config.model, runnerProvider: config.provider,
              acpxAgent: config.acpxAgent, binding: binding!,
            })
            : null;
          const sameBindingRevision = !selected || Boolean(currentSelection && JSON.stringify({
            connectionId: currentSelection.attribution.connectionId,
            grantId: currentSelection.attribution.grantId,
            connectionUpdatedAt: currentSelection.connection.updatedAt.toISOString(),
            grantUpdatedAt: currentSelection.grant.updatedAt.toISOString(),
            connectionCredentialSecretRefs: currentSelection.connection.credentialSecretRefs ?? [],
            grantCredentialSecretRefs: currentSelection.grant.credentialSecretRefs ?? [],
          }) === selectedBindingRevision);
          const currentVersions = dependencies.secrets.filter(row => credentialSecretIds.includes(row.id))
            .sort((a, b) => a.id.localeCompare(b.id));
          const sameCredentialEpochs = currentVersions.length === credentialVersions.length && currentVersions.every((row, index) =>
            row.id === credentialVersions[index]!.id && row.aiSessionEpoch === credentialVersions[index]!.aiSessionEpoch);
          const initialDependencySecrets = [...initialDependencies.secrets].sort((a, b) => a.id.localeCompare(b.id));
          const currentDependencySecrets = [...dependencies.secrets].sort((a, b) => a.id.localeCompare(b.id));
          const sameDependencySecretRevisions = initialDependencySecrets.length === currentDependencySecrets.length
            && initialDependencySecrets.every((before, index) => {
              const current = currentDependencySecrets[index];
              return current?.id === before.id
                && current.aiSessionEpoch === before.aiSessionEpoch
                && current.latestVersion === before.latestVersion;
            });
          const sameUserSecretRevisions = JSON.stringify(initialDependencies.userSecrets) === JSON.stringify(dependencies.userSecrets);
          if (!sameCredentialEpochs || !sameDependencySecretRevisions || !sameUserSecretRevisions || !sameBindingRevision
            || !runnerStable || !sandboxBindingStable || !environmentStable || !routerStable) return false;

          const dependencyRevision = harnessVerificationDependencyRevision(dependencies);
          const verifiedVersions = currentVersions.map(({ id, latestVersion, aiSessionEpoch }) => ({ id, latestVersion, aiSessionEpoch }));
          const verifiedDigest = digest
            ? harnessVerificationDigest({ adapterType: agent.adapterType, config,
              account: accountWith(verifiedVersions), environmentId, runner, configurationRevision,
              runnerRevision, dependencyRevision })
            : harnessVerificationAdmissionReceipt(configurationRevision, runnerRevision, dependencyRevision);
          if (!verifiedDigest) return false;
          await hooks.afterProofDependenciesValidated?.();
          // Record the pass before the lifecycle step completes, so a restart
          // in between reuses it instead of testing again.
          const [stored] = await tx.update(agents).set({ harnessVerifiedDigest: verifiedDigest, harnessVerifiedAt: new Date() })
            .where(and(eq(agents.id, agent.id), eq(agents.lifecycleVersion, snapshot.lifecycleVersion)))
            .returning({ id: agents.id });
          return Boolean(stored);
        // Template promotion locks the environment row but does not update it.
        // READ COMMITTED lets the post-lock binding read see a promotion that
        // completed while this transaction waited for that row.
        }, { isolationLevel: "read committed" });
      }
      // A host-only CLI may have authenticated as any account and exposes no
      // persisted identity or rotation revision. Keep onboarding in verification
      // until it has a saved binding whose dependencies can be fenced.
      if (unboundHostProbe) return "waiting";
      return proofRecorded ? "complete" : "pending";
    } finally { await target.release(status); }
  }
  return { async verify(snapshot: LifecycleAgent) {
    try { return await verify(snapshot); }
    catch (error) {
      if (readAiConnectionConfigurationFailure(error)) await connectionIntentService(db)
        .requestForQueuedAgentSetup(snapshot.companyId, snapshot.id)
        .catch(() => logger.warn({ agentId: snapshot.id }, "Could not attach queued agent setup connection request"));
      throw error;
    }
  } };
}
