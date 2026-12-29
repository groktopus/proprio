import { assertAgentInteraction } from "./agent-interaction-policy.js";
import { assertNoInitialAgentInteractionPermissions, preserveAgentInteractionPermissions } from "../lib/agent-interaction-permissions.js";
import { assertEphemeralAgentInstructions } from "./agent-instructions.js";
import { initializeDurableAgentFiles } from "./agent-file-durability.js";
import { notifyAttentionRetentionWork } from "./retention-work-notifications.js";
import { notifySkillVersionRetention, notifySkillVersionPinChange } from "./skill-version-retention-notifications.js";
import { agentAppearanceSchema, randomAgentAppearance } from "@groktopus/shared";
import { normalizeProprioRunnerAdapterConfig } from "@groktopus/adapter-utils/server-utils";
import { agents, toolConnectionInstalls, principalPermissionGrants, type Db } from "@groktopus/db";
import { eq } from "drizzle-orm";
import { conflict, unprocessable } from "../errors.js";
import { agentRecordQueries, isPlainRecord, configPatchFromApprovalPayload, normalizeRuntimeConfigForNewAgent,
  deduplicateAgentName, type CreateAgentData, type CreateAgentOptions, type AgentConfigurationPatch, type AgentHireRecord } from "../lib/agent-records.js";
import { CEO_HIRING_DENIAL_KEY, normalizeAgentPermissions, permissionsImplyLowTrust, NEW_STANDARD_AGENT_DEFAULT_GRANT_KEYS,
  newStandardAgentGrantScope } from "../lib/agent-permissions.js";
import { readBuiltInAgentMarker } from "../lib/built-in-agent-metadata.js";
import { secretService, assertClaudeOAuthBindingInvariant } from "./secrets.js";
import { agentCredentialService } from "./agent-credentials.js";
import { agentIdentityService } from "./agent-identity.js";
import { initializePrimaryAgent } from "./primary-agent.js";
import { agentRunnerTargetFingerprint, resolveAgentRunnerTaskDriverForCompany, resolveNewAgentRunnerForCompany, type RunnerTarget } from "./agent-runner-selection.js";
import { createAgentSetupRunnerProofContext, verifyAgentSetupRunnerProof } from "./agent-setup-runner-verification.js";
import { instanceSettingsService } from "./instance-settings.js";
import { assertProviderApiPlacementPolicy, isProviderApiSetupDraft, resolveProviderApiPlacement } from "./native-runtime/provider-api-placement.js";

export async function applyWarmRunnerLifecycleDefault(
  db: Db,
  companyId: string,
  adapterType: string,
  adapterConfig: Record<string, unknown>,
  defaultEnvironmentId: string | null | undefined,
  setupOnly = false,
): Promise<Record<string, unknown>> {
  const profile = { adapterType, adapterConfig };
  const providerApiDraft = setupOnly && isProviderApiSetupDraft(profile);
  const providerApi = providerApiDraft ? null : resolveProviderApiPlacement({ agent: profile });
  if (!providerApiDraft && !providerApi && adapterType === "proprio_runner"
    && !["openai_dot", "grok_bot", "muse"].includes(String(adapterConfig.provider))
    && (await resolveAgentRunnerTaskDriverForCompany(db, companyId, defaultEnvironmentId))?.warmTaskVersion === 1) {
    return { ...adapterConfig, lifecycleMode: "warm" };
  }
  return adapterConfig;
}

export async function prepareAgentHire(db: Db, companyId: string, input: CreateAgentData, options?: CreateAgentOptions): Promise<CreateAgentData> {
  assertNoInitialAgentInteractionPermissions(input.permissions);
  await assertAgentInteraction(db, { companyId, actorAgentId: options?.createdByAgentId, actorCompanyId: options?.createdByAgentCompanyId,
    operation: "mention", texts: [JSON.stringify(input), ...(options?.interactionTexts ?? [])], lock: "update" });
  await notifyAttentionRetentionWork(db, { companyId });
  const { runner, ...data } = input;
  let setupRunnerTarget: RunnerTarget | null = null;
  let setupEffectiveEnvironmentId: string | null = null;
  let setupEffectiveEnvironmentResolved = false;
  const setupRunnerChoice = options?.setupRunnerVerification?.runnerChoice ?? options?.setupRunnerChoice;
  const revalidateSetupSelection = Boolean(options?.setupAgentId);
  const selection = options?.runnerResolved && !revalidateSetupSelection
    ? { adapterType: data.adapterType ?? "process", adapterConfig: isPlainRecord(data.adapterConfig) ? data.adapterConfig : {} }
    : await resolveNewAgentRunnerForCompany(db, companyId, {
        ...data,
        adapterConfig: isPlainRecord(data.adapterConfig) ? data.adapterConfig : {},
        runner: setupRunnerChoice ?? runner,
        requireTargetResolution: revalidateSetupSelection,
        lockTargetInputs: Boolean(options?.setupRunnerVerification) && revalidateSetupSelection,
        ...(revalidateSetupSelection ? {
          onRunnerTarget: target => { setupRunnerTarget = target; },
          onEffectiveEnvironmentId: environmentId => {
            setupEffectiveEnvironmentId = environmentId;
            setupEffectiveEnvironmentResolved = true;
          },
        } : {}),
      });
  if (options?.setupRunnerVerification) {
    if (!options.setupAgentId) throw conflict("This setup's runner test is missing or stale. Keep the draft, then run Test again before hiring.", {
      code: "agent_setup_runner_verification_stale",
    });
    if (setupRunnerChoice !== options.setupRunnerVerification.runnerChoice
      || !revalidateSetupSelection || !setupRunnerTarget) {
      throw conflict("This setup's runner test is missing or stale. Keep the draft, then run Test again before hiring.", {
        code: "agent_setup_runner_verification_stale",
      });
    }
  }
  data.adapterType = selection.adapterType;
  data.adapterConfig = selection.adapterConfig;
  const { ensureManager, assertBuiltInAgentMetadataMutationAllowed } = agentRecordQueries(db);
  if (data.appearance?.customAvatarAssetId) throw unprocessable("Create the agent before uploading its avatar");
  assertBuiltInAgentMetadataMutationAllowed(null, data.metadata, options);
  if (data.reportsTo) {
    await ensureManager(companyId, data.reportsTo);
  }

  const existingAgents = await db
    .select({ id: agents.id, name: agents.name, status: agents.status })
    .from(agents)
    .where(eq(agents.companyId, companyId));
  const uniqueName = deduplicateAgentName(data.name, existingAgents.filter(agent => agent.id !== options?.setupAgentId));

  const role = data.role ?? "general";
  // Only the permissions control records a CEO hiring restriction.
  const requestedPermissions = data.permissions && typeof data.permissions === "object" && !Array.isArray(data.permissions)
    ? Object.fromEntries(Object.entries(data.permissions).filter(([key]) => key !== CEO_HIRING_DENIAL_KEY)) : data.permissions;
  const normalizedPermissions = normalizeAgentPermissions(requestedPermissions, { context: "create" });
  const runtimeConfig = normalizeRuntimeConfigForNewAgent(data.runtimeConfig);
  const adapterType = data.adapterType ?? "process";
  const rawAdapterConfig = isPlainRecord(data.adapterConfig)
    ? await secretService(db).normalizeAdapterConfigForPersistence(companyId, data.adapterConfig, { adapterType })
    : {};
  const normalizedAdapterConfig = normalizeProprioRunnerAdapterConfig(adapterType, rawAdapterConfig);
  const lifecycleEnvironmentId = setupEffectiveEnvironmentResolved
    ? setupEffectiveEnvironmentId
    : data.defaultEnvironmentId;
  const adapterConfig = await applyWarmRunnerLifecycleDefault(
    db,
    companyId,
    adapterType,
    normalizedAdapterConfig,
    lifecycleEnvironmentId,
    options?.setupOnly,
  );
  const prepared: CreateAgentData = { ...data, name: uniqueName,
    ...(options?.setupOnly && adapterType === "claude_local" && options.setupRunnerChoice
      ? { metadata: { ...(isPlainRecord(data.metadata) ? data.metadata : {}), setupRunnerChoice: options.setupRunnerChoice } }
      : {}),
    appearance: data.appearance == null ? randomAgentAppearance() : agentAppearanceSchema.parse(data.appearance),
    role, adapterType, adapterConfig, permissions: normalizedPermissions, runtimeConfig };
  if (options?.setupRunnerVerification && options.setupAgentId) {
    const context = await createAgentSetupRunnerProofContext(db, {
      companyId,
      setupAgentId: options.setupAgentId,
      actorUserId: options.setupRunnerVerification.actorUserId,
      runnerChoice: options.setupRunnerVerification.runnerChoice,
      adapterType,
      adapterConfig,
      accountBinding: isPlainRecord(runtimeConfig.aiConnection) ? runtimeConfig.aiConnection : null,
      defaultEnvironmentId: setupEffectiveEnvironmentResolved
        ? setupEffectiveEnvironmentId
        : typeof prepared.defaultEnvironmentId === "string" ? prepared.defaultEnvironmentId : null,
      target: setupRunnerTarget,
      secretOwnerUserId: options.setupRunnerVerification.secretOwnerUserId,
      lockDependencies: true,
    });
    if (!context || !verifyAgentSetupRunnerProof(options.setupRunnerVerification.proof, context)) {
      throw conflict("This setup's runner test is missing or stale. Keep the draft, then run Test again before hiring.", {
        code: "agent_setup_runner_verification_stale",
      });
    }
    if (setupRunnerTarget && setupEffectiveEnvironmentResolved) {
      options.setupRunnerTargetFingerprint = agentRunnerTargetFingerprint({
        effectiveEnvironmentId: setupEffectiveEnvironmentId,
        target: setupRunnerTarget,
      });
    }
  }
  const profile = { adapterType, adapterConfig };
  const providerApiDraft = options?.setupOnly === true && isProviderApiSetupDraft(profile);
  const providerApi = providerApiDraft ? null : resolveProviderApiPlacement({ agent: profile });
  if (providerApi) assertProviderApiPlacementPolicy(await instanceSettingsService(db).getGeneral());
  await agentCredentialService(db).enforceClaudeOAuthBindingClaim(db, {
    companyId, consume: true, environmentId: data.defaultEnvironmentId ?? null,
    childAdapterConfig: adapterConfig, claudeLogin: options?.claudeLogin,
    decision: assertClaudeOAuthBindingInvariant({ adapterType, nextConfig: adapterConfig }),
  });
  if (options?.setupAgentId) await notifySkillVersionRetention(db, companyId);
  return prepared;
}

export async function initializeAgentHire(txDb: Db, created: AgentHireRecord, options?: CreateAgentOptions) {
  const tx = txDb;
  const companyId = created.companyId;
  assertEphemeralAgentInstructions({ ...created, name: "" });
  await initializeDurableAgentFiles(txDb, created);
  await agentIdentityService(txDb).ensureAgentIdentity(companyId, created.id);
  // New standard agents receive the standard direct grants at activation.
  // Low-trust and bundled agents keep their explicit, narrower grants.
  if (!options?.setupOnly && created.status !== "pending_approval" && !permissionsImplyLowTrust(created.permissions) &&
      !readBuiltInAgentMarker(created.metadata)) {
    await tx.insert(principalPermissionGrants).values(
      NEW_STANDARD_AGENT_DEFAULT_GRANT_KEYS.map((permissionKey) => ({
        companyId,
        principalType: "agent" as const,
        principalId: created.id,
        permissionKey,
        scope: newStandardAgentGrantScope(permissionKey, created.id),
      })),
    ).onConflictDoNothing();
  }
  if (options?.aiConnectionInstall) {
    const install = options.aiConnectionInstall;
    const connectionIds = [...new Set([install.connectionId, ...(install.memberConnectionIds ?? [])])];
    await tx.insert(toolConnectionInstalls).values(connectionIds.map(connectionId => ({
      companyId, connectionId,
      targetType: "agent" as const, targetId: created.id,
      createdByUserId: install.createdByUserId,
    }))).onConflictDoNothing();
  }
  await agentCredentialService(txDb).syncAgentSecretBindings(created, txDb);
  if (!options?.setupOnly && options?.createdByUserId && !readBuiltInAgentMarker(created.metadata)) {
    await initializePrimaryAgent(txDb, companyId, options.createdByUserId, created.id);
  }
}

export async function prepareAgentHireApproval(txDb: Db, existing: AgentHireRecord, approvedPayload?: Record<string, unknown> | null): Promise<AgentConfigurationPatch> {
  const approvedPatch = approvedPayload ? configPatchFromApprovalPayload(approvedPayload) : {};
  const patch = { ...approvedPatch } as AgentConfigurationPatch;
  const effectiveAdapterType = typeof patch.adapterType === "string" ? patch.adapterType : existing.adapterType;
  const effectiveAdapterConfig = isPlainRecord(patch.adapterConfig) ? patch.adapterConfig
    : isPlainRecord(existing.adapterConfig) ? existing.adapterConfig : {};
  const expectedRunnerTargetFingerprint = existing.lifecycleOperation?.setupRunnerTargetFingerprint;
  if (effectiveAdapterType === "proprio_runner" || expectedRunnerTargetFingerprint) {
    let approvalRunnerTarget: RunnerTarget | null = null;
    let approvalEffectiveEnvironmentId: string | null = null;
    let approvalEffectiveEnvironmentResolved = false;
    const selection = await resolveNewAgentRunnerForCompany(txDb, existing.companyId, {
      adapterType: effectiveAdapterType,
      adapterConfig: effectiveAdapterConfig,
      runner: effectiveAdapterType === "proprio_runner" ? "proprio" : "legacy",
      defaultEnvironmentId: patch.defaultEnvironmentId === undefined
        ? existing.defaultEnvironmentId : patch.defaultEnvironmentId,
      requireTargetResolution: true,
      lockTargetInputs: Boolean(expectedRunnerTargetFingerprint),
      onRunnerTarget: target => { approvalRunnerTarget = target; },
      onEffectiveEnvironmentId: environmentId => {
        approvalEffectiveEnvironmentId = environmentId;
        approvalEffectiveEnvironmentResolved = true;
      },
    });
    if (expectedRunnerTargetFingerprint && (!approvalRunnerTarget || !approvalEffectiveEnvironmentResolved
      || agentRunnerTargetFingerprint({
        effectiveEnvironmentId: approvalEffectiveEnvironmentId,
        target: approvalRunnerTarget,
      }) !== expectedRunnerTargetFingerprint)) {
      throw conflict("The runner target verified during setup changed before approval. Keep the hire pending, restore the tested target, and retry approval.", {
        code: "agent_setup_runner_target_stale",
      });
    }
    if (effectiveAdapterType === "proprio_runner") {
      patch.adapterType = selection.adapterType;
      patch.adapterConfig = selection.adapterConfig;
      if ("defaultEnvironmentId" in selection) patch.defaultEnvironmentId = selection.defaultEnvironmentId;
    }
  }
  const hasApprovedAdapterConfig = Object.prototype.hasOwnProperty.call(patch, "adapterConfig") && isPlainRecord(patch.adapterConfig);
  if (
    Object.prototype.hasOwnProperty.call(patch, "adapterConfig") &&
    isPlainRecord(patch.adapterConfig)
  ) {
    const normalizedAdapterConfig = await secretService(txDb).normalizeAdapterConfigForPersistence(
      existing.companyId, patch.adapterConfig, { adapterType: (patch.adapterType ?? existing.adapterType) as string },
    );
    patch.adapterConfig = normalizeProprioRunnerAdapterConfig(
      (patch.adapterType ?? existing.adapterType) as string,
      normalizedAdapterConfig,
    );
  } else if (
    Object.prototype.hasOwnProperty.call(patch, "adapterType")
    && isPlainRecord(existing.adapterConfig)
  ) {
    patch.adapterConfig = normalizeProprioRunnerAdapterConfig(
      patch.adapterType as string,
      existing.adapterConfig,
    );
  }
  if (patch.permissions !== undefined) {
    // The pending-approval activation replays the original hire
    // request, so the new-agent creation default applies.
    patch.permissions = normalizeAgentPermissions(preserveAgentInteractionPermissions(existing.permissions, patch.permissions), { context: "create" });
  }
  if (hasApprovedAdapterConfig) {
    await agentCredentialService(txDb).enforceClaudeOAuthBindingClaim(txDb, {
      companyId: existing.companyId, consume: false, environmentId: null,
      childAdapterConfig: patch.adapterConfig,
      decision: assertClaudeOAuthBindingInvariant({ adapterType: patch.adapterType ?? existing.adapterType,
        nextConfig: patch.adapterConfig, priorConfig: existing.adapterConfig }),
    });
  }
  if (patch.adapterConfig !== undefined) await notifySkillVersionPinChange(txDb, existing.companyId, existing.adapterConfig ?? {}, patch.adapterConfig);
  assertEphemeralAgentInstructions({ ...existing, ...patch, name: "" });
  return patch;
}

export async function completeAgentHireApproval(txDb: Db, updated: AgentHireRecord, existing: AgentHireRecord) {
  const tx = txDb;
  await agentCredentialService(txDb).syncAgentSecretBindings(updated, txDb, existing.adapterConfig);
  if (!permissionsImplyLowTrust(updated.permissions) && !readBuiltInAgentMarker(updated.metadata)) {
    await tx.insert(principalPermissionGrants).values(
      NEW_STANDARD_AGENT_DEFAULT_GRANT_KEYS.map((permissionKey) => ({
        companyId: updated.companyId,
        principalType: "agent" as const,
        principalId: updated.id,
        permissionKey,
        scope: newStandardAgentGrantScope(permissionKey, updated.id),
      })),
    ).onConflictDoNothing();
  }
}
