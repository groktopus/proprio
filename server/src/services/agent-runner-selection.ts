import { assertProviderApiPlacementPolicy, managedCursorApiDefaultEnabled, resolveProviderApiPlacement } from "./native-runtime/provider-api-placement.js";
import { eq } from "drizzle-orm";
import { environments, instanceSettings, type Db } from "@groktopus/db";
import { agentHarnessType, proprioRunnerProfileForHarness, isEnvironmentDriverSupportedForAdapter, proprioRunnerSupportsPlatform, type AgentRunnerChoice, type AgentRunnerAvailability } from "@groktopus/shared";
import { normalizeLegacyRunnerProvider, PROPRIO_RUNNER_DEFAULT_MODELS } from "@groktopus/adapter-utils";
import { resolveClaudeModel } from "@groktopus/adapter-claude-local";
import { DEFAULT_GROK_LOCAL_MODEL } from "@groktopus/adapter-grok-local";
import { findActiveServerAdapter, hasActiveAdapterOverride, waitForExternalAdapters } from "../adapters/registry.js";
import { getDisabledAdapterTypes } from "./adapter-plugin-store.js";
import { adapterSettingsService, effectiveDisabledAdapterTypes } from "./adapter-settings.js";
import { listServerAdapters } from "../adapters/registry.js";
import { isCloudManagedInstance } from "./cloud-instance.js";
import { claudeRunnerUnsupportedSettings, ProprioRunnerProviderProfileError, resolveProprioRunnerNativeProviderInput } from "./native-runtime/provider-profile.js";
import { conflict, forbidden, unprocessable } from "../errors.js";
import { parseEnvironmentDriverConfig, resolveSandboxProviderSecretRefPaths } from "./environment-config.js";
import { localAgentRunnerTarget } from "../lib/agent-runner-platform.js";
import { normalizeClaudeRunnerOptions, type AgentConfigurationWarning } from "@groktopus/shared";
import { usesManagedCloudSandboxImage, type SandboxTemplateIdentity } from "./sandbox-snapshot-qualification.js";
import {
  environmentCustomImageTemplateMatchesBaseConfig,
  resolveEnvironmentCustomImageRuntimeConfigBinding,
} from "./environment-custom-image-runtime.js";
import type { ExecutionPolicy } from "./execution-allowlist.js";
import { pluginEnvironmentRunnerTaskDriver } from "./plugin-runner-ai-connection.js";
import { signDecisionSpec } from "./decision-signing.js";

export type RunnerTarget = {
  driver: string; platform?: string; architecture?: string; libc?: "glibc" | "musl" | "unknown"; glibcVersion?: string;
  environmentConfigFingerprint?: string;
  /** A plugin environment whose driver declares Runner task execution. It runs agents only through Proprio Runner. */
  runnerTasks?: boolean;
  managedCloudImage?: boolean;
  customImageTemplateIdentity?: SandboxTemplateIdentity;
  warmTaskVersion?: 1;
  executionMode?: ExecutionPolicy["executionMode"];
};
export function agentRunnerTargetFingerprint(input: { effectiveEnvironmentId: string | null; target: RunnerTarget }) {
  return signDecisionSpec({ effectiveEnvironmentId: input.effectiveEnvironmentId, target: input.target });
}
export interface AgentRunnerSelection {
  adapterType?: string | null;
  disabledTypes?: string[];
  adapterConfig?: Record<string, unknown>;
  runner?: AgentRunnerChoice;
  target?: RunnerTarget;
  onRunnerTarget?: (target: RunnerTarget) => void;
  /** New setup paths resolve the selected target even when the stored adapter is already native. */
  requireTargetResolution?: boolean;
  /** The selected runner target may differ from the saved environment override. */
  onEffectiveEnvironmentId?: (environmentId: string | null) => void;
  /** Existing agents keep their persisted native choice; this is not a new selection. */
  preservePersistedNative?: boolean;
  /** Lock the policy and selected environment rows before resolving at a write boundary. */
  lockTargetInputs?: boolean;
  /** Server-owned inactive setup drafts may precede model selection. Never use for a hire or run. */
  setupOnly?: boolean;
  onConfigurationWarnings?: (warnings: AgentConfigurationWarning[]) => void;
}

function localDisabledTypes(): string[] {
  if (isCloudManagedInstance()) throw new Error("Managed runner selection requires a fresh adapter settings snapshot");
  return effectiveDisabledAdapterTypes(getDisabledAdapterTypes(), () => listServerAdapters().map((adapter) => adapter.type));
}

function runnerAdaptersAvailable(harness: string, driver: string, disabledTypes: string[]): boolean {
  const disabled = new Set(disabledTypes);
  return !!proprioRunnerProfileForHarness(harness)
    && !disabled.has(harness) && !disabled.has("proprio_runner")
    && !!findActiveServerAdapter(harness) && !!findActiveServerAdapter("proprio_runner")
    && !hasActiveAdapterOverride(harness) && !hasActiveAdapterOverride("proprio_runner")
    && isEnvironmentDriverSupportedForAdapter("proprio_runner", driver);
}

export function agentRunnerAvailability(harness: string, target: RunnerTarget = localAgentRunnerTarget(), disabledTypes: string[] = localDisabledTypes()): AgentRunnerAvailability {
  if (harness === "cursor_cloud") {
    if (target.executionMode === "kubernetes") return { supportedRunners: [], defaultRunner: "legacy" };
    const controller = localAgentRunnerTarget();
    const supported = runnerAdaptersAvailable(harness, "local", disabledTypes)
      && proprioRunnerSupportsPlatform(harness, controller.platform, controller.architecture, controller.libc, controller.glibcVersion);
    const legacy = isEnvironmentDriverSupportedForAdapter(harness, target.driver);
    return { supportedRunners: [...(supported ? ["proprio" as const] : []), ...(legacy ? ["legacy" as const] : [])],
      defaultRunner: legacy || !supported ? "legacy" : "proprio" };
  }
  if (target.driver === "unavailable") return { supportedRunners: [], defaultRunner: "legacy" };
  if (target.driver === "ssh") return { supportedRunners: ["legacy"], defaultRunner: "legacy" };
  if (target.runnerTasks || target.managedCloudImage) {
    return runnerAdaptersAvailable(harness, target.driver, disabledTypes)
      ? { supportedRunners: target.runnerTasks ? ["proprio"] : ["proprio", "legacy"], defaultRunner: "proprio" }
      : { supportedRunners: ["legacy"], defaultRunner: "legacy" };
  }
  const supported = runnerAdaptersAvailable(harness, target.driver, disabledTypes)
    && (target.driver !== "sandbox" || Boolean(target.platform && target.architecture
      && (target.platform !== "linux" || (target.libc === "glibc" && target.glibcVersion))))
    && (["claude_local", "grok_local"].includes(harness)
      ? !!target.platform && proprioRunnerSupportsPlatform(harness, target.platform, target.architecture ?? "", target.libc, target.glibcVersion)
      : !target.platform || proprioRunnerSupportsPlatform(harness, target.platform, target.architecture ?? "", target.libc, target.glibcVersion));
  const automatic = supported && !(harness === "claude_local" && target.driver === "ssh" && target.platform === "darwin");
  return { supportedRunners: supported ? ["proprio", "legacy"] : ["legacy"], defaultRunner: automatic ? "proprio" : "legacy" };
}

function incompatible(fields: string[]): never {
  throw unprocessable(`Proprio Runner cannot honor these settings: ${fields.join(", ")}. Remove them before retrying.`, { code: "agent_runner_config_incompatible", fields });
}

function resolveGrokRunnerConfig(config: Record<string, unknown>): Record<string, unknown> {
  const unsupported = ["extraArgs", "args", "permissionMode", "maxTurns"]
    .filter(key => config[key] !== undefined && config[key] !== "" && config[key] !== 0 && !(Array.isArray(config[key]) && config[key].length === 0));
  if (config.command && config.command !== "grok") unsupported.push("command");
  if (config.alwaysApprove !== undefined && config.alwaysApprove !== true) unsupported.push("alwaysApprove");
  if (config.disableWebSearch !== undefined && typeof config.disableWebSearch !== "boolean") unsupported.push("disableWebSearch");
  if (config.model !== undefined && typeof config.model !== "string") unsupported.push("model");
  if (unsupported.length) incompatible(unsupported);
  const translated = { ...config };
  const effort = config.reasoningEffort ?? config.modelReasoningEffort ?? config.effort;
  for (const key of ["command", "extraArgs", "args", "alwaysApprove", "maxTurns", "permissionMode", "reasoningEffort", "modelReasoningEffort", "effort"]) delete translated[key];
  return { ...translated, provider: "acpx", acpxAgent: "grok", disableWebSearch: config.disableWebSearch ?? true,
    model: typeof config.model === "string" && config.model.trim() && config.model.trim() !== DEFAULT_GROK_LOCAL_MODEL ? config.model.trim() : "grok-4.7",
    ...(effort === undefined || effort === "" ? {} : { reasoningEffort: effort }),
    acpxPermissionMode: config.acpxPermissionMode ?? "approve-all", lifecycleMode: config.lifecycleMode ?? "per_turn" };
}

function resolvePiRunnerConfig(config: Record<string, unknown>): Record<string, unknown> {
  const unsupported = ["extraArgs", "args", "modelReasoningEffort", "reasoningEffort", "effort"]
    .filter(key => config[key] !== undefined && config[key] !== "" && !(Array.isArray(config[key]) && config[key].length === 0));
  if (config.command && config.command !== "pi") unsupported.push("command");
  if (config.model !== undefined && typeof config.model !== "string") unsupported.push("model");
  if (config.stdoutLogMode !== undefined && config.stdoutLogMode !== "compact") unsupported.push("stdoutLogMode");
  const thinking = config.piThinkingLevel ?? config.thinking;
  if (thinking !== undefined && !["off", "low", "high", "max"].includes(String(thinking))) unsupported.push("thinking");
  if (config.piThinkingLevel !== undefined && config.thinking !== undefined && config.piThinkingLevel !== config.thinking) unsupported.push("thinking", "piThinkingLevel");
  if (unsupported.length) incompatible(unsupported);
  const translated = { ...config };
  for (const key of ["command", "extraArgs", "args", "thinking", "stdoutLogMode"]) delete translated[key];
  return {
    ...translated,
    provider: "acpx", acpxAgent: "pi",
    model: typeof config.model === "string" ? config.model.trim() : "",
    piThinkingLevel: thinking ?? "low",
    acpxPermissionMode: config.acpxPermissionMode ?? "approve-all",
    lifecycleMode: config.lifecycleMode ?? "per_turn",
  };
}

function resolveOpenCodeRunnerConfig(config: Record<string, unknown>): Record<string, unknown> {
  const unsupported = ["extraArgs", "args", "variant", "modelReasoningEffort", "reasoningEffort", "effort"]
    .filter(key => config[key] !== undefined && config[key] !== "" && !(Array.isArray(config[key]) && config[key].length === 0));
  if (config.command && config.command !== "opencode") unsupported.push("command");
  // Legacy false inherits local OpenCode permission rules, which the isolated Runner cannot retain.
  if (config.dangerouslySkipPermissions !== undefined && config.dangerouslySkipPermissions !== true) unsupported.push("dangerouslySkipPermissions");
  if (config.model !== undefined && typeof config.model !== "string") unsupported.push("model");
  if (unsupported.length) incompatible(unsupported);
  const translated = { ...config };
  for (const key of ["command", "extraArgs", "args", "variant", "modelReasoningEffort", "reasoningEffort", "effort", "dangerouslySkipPermissions"]) delete translated[key];
  return {
    ...translated,
    provider: "opencode",
    model: typeof config.model === "string" ? config.model.trim() : "",
    opencodePermissionMode: config.opencodePermissionMode ?? "allow",
    // Absent means the product default: warm on a local target (native-lifecycle.ts).
    ...(config.lifecycleMode === undefined ? {} : { lifecycleMode: config.lifecycleMode }),
  };
}

function resolveClaudeRunnerConfig(config: Record<string, unknown>): Record<string, unknown> {
  const translated = { ...config };
  const legacyPermission = [config.permissionMode, config.acpPermissionMode].find(value => typeof value === "string" && value.trim()) as string | undefined;
  if (legacyPermission !== undefined) {
    const mode = legacyPermission.trim();
    if (!["approve-all", "approve-reads", "deny-all"].includes(mode)
      || (config.acpxPermissionMode !== undefined && config.acpxPermissionMode !== mode)) incompatible(["permissionMode", "acpPermissionMode"]);
    translated.acpxPermissionMode = mode;
  }
  for (const key of ["permissionMode", "acpPermissionMode"]) {
    if (config[key] !== undefined && typeof config[key] !== "string") incompatible([key]);
    delete translated[key];
  }
  const unsupported = claudeRunnerUnsupportedSettings(translated);
  const effort = config.modelReasoningEffort ?? config.reasoningEffort ?? config.effort;
  if (config.model !== undefined && typeof config.model !== "string") unsupported.push("model");
  if (unsupported.length) incompatible(unsupported);
  for (const key of ["engine", "command", "mode", "acpMode", "nonInteractivePermissions", "acpNonInteractivePermissions", "dangerouslySkipPermissions", "chrome", "maxTurnsPerRun", "effort", "reasoningEffort"]) delete translated[key];
  const env = config.env && typeof config.env === "object" ? config.env as Record<string, unknown> : {};
  const modelEnv = { ...env };
  if (!(typeof config.model === "string" && config.model.trim())) {
    for (const key of ["ANTHROPIC_MODEL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "ANTHROPIC_BEDROCK_BASE_URL"]) {
      const binding = env[key];
      if (binding === undefined || typeof binding === "string") continue;
      if (binding && typeof binding === "object" && "type" in binding && binding.type === "plain"
        && "value" in binding && typeof binding.value === "string") modelEnv[key] = binding.value;
      else incompatible([`env.${key}`]);
    }
  }
  const model = resolveClaudeModel(config.model, modelEnv);
  if (!model) incompatible(["model"]);
  return { ...translated, ...(effort === undefined || effort === "" ? {} : { modelReasoningEffort: effort }), provider: "acpx", acpxAgent: "claude", model, acpxPermissionMode: translated.acpxPermissionMode ?? "approve-all", ...(config.lifecycleMode === undefined ? {} : { lifecycleMode: config.lifecycleMode }) };
}

export function resolveNewAgentRunner(input: AgentRunnerSelection): { adapterType: string; adapterConfig: Record<string, unknown> } {
  const result = resolveAgentRunner(input);
  if (result.adapterType === "proprio_runner" && agentHarnessType(result.adapterType, result.adapterConfig) === "claude_local") {
    const normalized = normalizeClaudeRunnerOptions(input.adapterConfig ?? {});
    result.adapterConfig = normalizeClaudeRunnerOptions(result.adapterConfig).config;
    input.onConfigurationWarnings?.(normalized.warnings);
  }
  return result;
}

function resolveAgentRunner(input: AgentRunnerSelection): { adapterType: string; adapterConfig: Record<string, unknown> } {
  const adapterType = input.adapterType ?? "process";
  let config = { ...input.adapterConfig };
  const disabledTypes = input.disabledTypes ?? localDisabledTypes();
  const harness = agentHarnessType(adapterType, config);
  const native = adapterType === "proprio_runner";
  const profile = proprioRunnerProfileForHarness(harness);
  const preservingNative = native && input.preservePersistedNative === true;
  const nativeRunnerUnavailableForSsh = !preservingNative && input.target?.driver === "ssh"
    && harness !== "cursor_cloud"
    && (native || input.runner === "proprio");
  const nativeChoiceOnSsh = input.runner === "proprio"
    || (native && input.runner === undefined)
    || (native && !profile && input.runner === "auto");
  if (profile && disabledTypes.includes(harness)) throw unprocessable(`${harness === "grok_local" ? "Grok Build" : harness === "pi_local" ? "Pi" : harness === "opencode_local" ? "OpenCode" : harness === "claude_local" ? "Claude" : "Codex"} is disabled on this instance. Enable its adapter or choose another harness.`, { code: "agent_runner_unavailable" });
  if (native && !preservingNative && disabledTypes.includes("proprio_runner")) throw unprocessable("Proprio Runner is disabled on this instance. Choose another runner.", { code: "agent_runner_unavailable" });
  if (nativeRunnerUnavailableForSsh && nativeChoiceOnSsh) throw unprocessable(
    "Proprio Runner is unavailable for SSH environments until remote runtime readiness can be verified. Choose Legacy Runner or a supported non-SSH environment.",
    { code: "agent_runner_unavailable" },
  );
  if (preservingNative) return { adapterType, adapterConfig: normalizeLegacyRunnerProvider(config) };
  if (native && input.target === undefined && input.runner === undefined) {
    return { adapterType, adapterConfig: normalizeLegacyRunnerProvider(config) };
  }
  // ACPX-native-only harnesses (for example Copilot) have no legacy profile
  // mapping. Resolve their environment first, then preserve their native form
  // only on non-SSH targets.
  if (native && !profile && input.runner !== "legacy") return { adapterType, adapterConfig: normalizeLegacyRunnerProvider(config) };
  const availability = agentRunnerAvailability(harness, input.target, disabledTypes);
  const choice = input.runner ?? (native ? "proprio" : "auto");
  const useNative = choice === "proprio" || (choice === "auto" && harness !== "cursor_cloud" && availability.defaultRunner === "proprio");
  if (!useNative) {
    if (harness === "cursor_cloud") {
      if (!native) {
        if (choice !== "legacy" && !availability.supportedRunners.includes("legacy")) throw unprocessable(
          "Automatic Cursor selection is unavailable for this environment. Choose a supported runner in Advanced.",
          { code: "agent_runner_unavailable" },
        );
        return { adapterType, adapterConfig: config };
      }
      if (config.lifecycleMode !== undefined && config.lifecycleMode !== "per_turn") incompatible(["lifecycleMode"]);
      for (const [current, legacy] of [["cloudEnvType", "runtimeEnvType"], ["cloudEnvName", "runtimeEnvName"], ["repoRef", "repoStartingRef"], ["prUrl", "repoPullRequestUrl"]]) {
        if (config[current] !== undefined) config[legacy] = config[current];
        delete config[current];
      }
      if (config.cursorCloudTimeoutMs !== undefined) incompatible(["cursorCloudTimeoutMs"]);
      for (const key of ["provider", "lifecycleMode", "idleTimeoutMs"]) delete config[key];
      return { adapterType: "cursor_cloud", adapterConfig: config };
    }
    if (harness === "grok_local") {
      if (!native) return { adapterType, adapterConfig: config };
      if (config.acpxPermissionMode !== undefined && config.acpxPermissionMode !== "approve-all") incompatible(["acpxPermissionMode"]);
      if (config.lifecycleMode !== undefined && config.lifecycleMode !== "per_turn") incompatible(["lifecycleMode"]);
      const effort = config.modelReasoningEffort ?? config.reasoningEffort ?? config.effort;
      for (const key of ["provider", "acpxAgent", "acpxPermissionMode", "lifecycleMode", "idleTimeoutMs", "modelReasoningEffort", "effort"]) delete config[key];
      return { adapterType: "grok_local", adapterConfig: { ...config, disableWebSearch: config.disableWebSearch ?? false, ...(effort === undefined ? {} : { reasoningEffort: effort }) } };
    }
    if (harness === "pi_local") {
      if (!native) return { adapterType, adapterConfig: config };
      const thinking = config.thinking ?? config.piThinkingLevel ?? "low";
      const unsupported = [
        ...(config.acpxPermissionMode !== undefined && config.acpxPermissionMode !== "approve-all" ? ["acpxPermissionMode"] : []),
        ...(config.lifecycleMode !== undefined && config.lifecycleMode !== "per_turn" ? ["lifecycleMode"] : []),
        ...(config.acpxSessionMode !== undefined ? ["acpxSessionMode"] : []),
        ...(!["off", "minimal", "low", "medium", "high", "xhigh"].includes(String(thinking)) ? [config.thinking !== undefined ? "thinking" : "piThinkingLevel"] : []),
      ];
      if (unsupported.length) throw unprocessable(`Legacy Pi cannot honor these settings: ${unsupported.join(", ")}. Keep Proprio Runner or explicitly choose compatible settings.`, { code: "agent_runner_config_incompatible", fields: unsupported });
      for (const key of ["provider", "acpxAgent", "acpxPermissionMode", "acpxSessionMode", "piThinkingLevel", "lifecycleMode", "idleTimeoutMs"]) delete config[key];
      return { adapterType: "pi_local", adapterConfig: { ...config, thinking } };
    }
    if (harness === "opencode_local") {
      if (!native) return { adapterType, adapterConfig: config };
      if (config.opencodePermissionMode !== undefined && config.opencodePermissionMode !== "allow") incompatible(["opencodePermissionMode"]);
      if (config.lifecycleMode !== undefined && config.lifecycleMode !== "per_turn") incompatible(["lifecycleMode"]);
      for (const key of ["provider", "opencodePermissionMode", "lifecycleMode", "idleTimeoutMs"]) delete config[key];
      return { adapterType: "opencode_local", adapterConfig: { ...config, dangerouslySkipPermissions: true } };
    }
    if (harness === "claude_local") {
      if (!native) return { adapterType, adapterConfig: config };
      if (config.acpxPermissionMode !== undefined && config.acpxPermissionMode !== "approve-all") incompatible(["acpxPermissionMode"]);
      if (config.lifecycleMode !== undefined && config.lifecycleMode !== "per_turn") incompatible(["lifecycleMode"]);
      const effort = config.modelReasoningEffort ?? config.reasoningEffort ?? config.effort;
      for (const key of ["provider", "acpxAgent", "acpxPermissionMode", "lifecycleMode", "idleTimeoutMs", "modelReasoningEffort", "reasoningEffort"]) delete config[key];
      if (effort !== undefined) config.effort = effort;
      return { adapterType: "claude_local", adapterConfig: { ...config, dangerouslySkipPermissions: config.dangerouslySkipPermissions ?? true } };
    }
    if (!native && harness !== "codex_local") return { adapterType, adapterConfig: config };
    if (!native && !["codexPermissionMode", "lifecycleMode", "idleTimeoutMs"].some(key => config[key] !== undefined)) return { adapterType, adapterConfig: config };
    if (harness !== "codex_local") throw unprocessable("This native harness does not have a runner override in this release.", { code: "agent_runner_unavailable" });
    if (config.codexPermissionMode !== undefined && config.codexPermissionMode !== "never") incompatible(["codexPermissionMode"]);
    if (config.lifecycleMode !== undefined && config.lifecycleMode !== "per_turn") incompatible(["lifecycleMode"]);
    for (const key of ["provider", "codexPermissionMode", "opencodePermissionMode", "acpxPermissionMode", "lifecycleMode", "idleTimeoutMs"]) delete config[key];
    return { adapterType: "codex_local", adapterConfig: { ...config, dangerouslyBypassApprovalsAndSandbox: config.dangerouslyBypassApprovalsAndSandbox ?? true } };
  }
  if (!availability.supportedRunners.includes("proprio")) throw unprocessable(input.target?.driver === "ssh"
    ? "Proprio Runner is unavailable for SSH environments until remote runtime readiness can be verified. Choose Legacy Runner or a supported non-SSH environment."
    : input.target?.driver === "sandbox"
    ? "Proprio Runner is unavailable for this sandbox. Choose an immutable OCI image digest and run its environment connection probe to qualify the OS, architecture and libc."
    : "Proprio Runner is unavailable for this harness and environment. Choose a supported harness or environment.", { code: "agent_runner_unavailable" });
  if (native) return { adapterType, adapterConfig: normalizeLegacyRunnerProvider(config) };
  if (harness === "cursor_cloud") {
    const unsupported = ["promptTemplate", "bootstrapPromptTemplate"].filter(key => typeof config[key] === "string" && config[key].trim());
    if (unsupported.length) incompatible(unsupported);
    for (const [legacy, current] of [["runtimeEnvType", "cloudEnvType"], ["runtimeEnvName", "cloudEnvName"], ["repoStartingRef", "repoRef"], ["repoPullRequestUrl", "prUrl"]]) {
      if (config[legacy] !== undefined) {
        if (config[current] !== undefined && config[current] !== config[legacy]) incompatible([legacy, current]);
        config[current] = config[legacy];
      }
      delete config[legacy];
    }
    config = { ...config, provider: "cursor_cloud", lifecycleMode: "per_turn" };
    if (input.setupOnly && !config.model) return { adapterType: "proprio_runner", adapterConfig: config };
    try { resolveProprioRunnerNativeProviderInput({ backend: "cursor_cloud_api", adapterConfig: config }); }
    catch (error) {
      if (error instanceof ProprioRunnerProviderProfileError) throw unprocessable(error.message, { code: error.code });
      throw error;
    }
    return { adapterType: "proprio_runner", adapterConfig: config };
  }
  if (harness === "grok_local") {
    config = resolveGrokRunnerConfig(config);
    try { resolveProprioRunnerNativeProviderInput({ backend: "acpx_runtime", adapterConfig: config }); }
    catch (error) {
      if (error instanceof ProprioRunnerProviderProfileError) throw unprocessable(error.message, { code: error.code });
      throw error;
    }
    return { adapterType: "proprio_runner", adapterConfig: config };
  }
  if (harness === "pi_local") {
    config = resolvePiRunnerConfig(config);
    if (input.setupOnly && !config.model) return { adapterType: "proprio_runner", adapterConfig: config };
    if (typeof config.model !== "string" || !/^[^/\s]+\/\S+$/.test(config.model)) throw unprocessable("Pi requires an explicit provider/model. Select a model before testing or hiring.", { code: "agent_runner_config_incompatible", fields: ["model"] });
    try { resolveProprioRunnerNativeProviderInput({ backend: "acpx_runtime", adapterConfig: config }); }
    catch (error) {
      if (error instanceof ProprioRunnerProviderProfileError) throw unprocessable(error.message, { code: error.code });
      throw error;
    }
    return { adapterType: "proprio_runner", adapterConfig: config };
  }
  if (harness === "opencode_local") {
    config = resolveOpenCodeRunnerConfig(config);
    if (input.setupOnly && !config.model) return { adapterType: "proprio_runner", adapterConfig: config };
    try { resolveProprioRunnerNativeProviderInput({ backend: "opencode_server", adapterConfig: config }); }
    catch (error) {
      if (error instanceof ProprioRunnerProviderProfileError) throw unprocessable(error.message, { code: error.code });
      throw error;
    }
    return { adapterType: "proprio_runner", adapterConfig: config };
  }
  if (harness === "claude_local") {
    config = resolveClaudeRunnerConfig(config);
    try { resolveProprioRunnerNativeProviderInput({ backend: "acpx_runtime", adapterConfig: config }); }
    catch (error) {
      if (error instanceof ProprioRunnerProviderProfileError) throw unprocessable(error.message, { code: error.code });
      throw error;
    }
    return { adapterType: "proprio_runner", adapterConfig: config };
  }
  const aliasSources = new Map<string, string>();
  for (const [canonical, alias] of [
    ["agentCommand", "acpAgentCommand"], ["stateDir", "acpStateDir"],
    ["mode", "acpMode"], ["permissionMode", "acpPermissionMode"],
    ["nonInteractivePermissions", "acpNonInteractivePermissions"],
  ]) {
    if (config[alias] === undefined) continue;
    const canonicalValue = typeof config[canonical] === "string" ? config[canonical].trim() : "";
    const aliasValue = typeof config[alias] === "string" ? config[alias].trim() : "";
    if (canonicalValue || aliasValue) {
      config[canonical] = canonicalValue || aliasValue;
      if (!canonicalValue) aliasSources.set(canonical, alias);
    } else if (config[alias] !== null && typeof config[alias] !== "string") incompatible([alias]);
    else if (typeof config[canonical] === "string") delete config[canonical];
    delete config[alias];
  }
  if (config.acpWarmHandleIdleMs !== undefined) {
    if (config.warmHandleIdleMs == null && config.acpWarmHandleIdleMs != null) {
      config.warmHandleIdleMs = config.acpWarmHandleIdleMs;
      aliasSources.set("warmHandleIdleMs", "acpWarmHandleIdleMs");
    }
    delete config.acpWarmHandleIdleMs;
  }
  const unsupported = ["agentCommand", "stateDir", "warmHandleIdleMs", "extraArgs", "args", "search", "fastMode", "variant", "filesystemScope", "filesystemExtraPaths", "filesystemSandboxCommand", "networkScope", "networkAllowlist", "permissionMode", "maxTurns", "disableWebSearch", "outputInactivityTimeoutMs", "terminalResultCleanupGraceMs"]
    .filter(key => config[key] !== undefined && config[key] !== false && config[key] !== "" && config[key] !== 0 && !(Array.isArray(config[key]) && config[key].length === 0));
  if (config.command && config.command !== "codex") unsupported.push("command");
  if (config.mode && config.mode !== "persistent") unsupported.push("mode");
  if (config.engine && config.engine !== "cli" && config.engine !== "acp") unsupported.push("engine");
  if (config.nonInteractivePermissions && config.nonInteractivePermissions !== "deny") unsupported.push("nonInteractivePermissions");
  if (config.dangerouslyBypassApprovalsAndSandbox === false) unsupported.push("dangerouslyBypassApprovalsAndSandbox");
  if (config.dangerouslyBypassSandbox === false) unsupported.push("dangerouslyBypassSandbox");
  if (unsupported.length) incompatible(unsupported.map(field => aliasSources.get(field) ?? field));
  const env = config.env && typeof config.env === "object" && !Array.isArray(config.env)
    ? config.env as Record<string, unknown> : {};
  const network = env.PROPRIO_CODEX_ACP_NETWORK_ACCESS;
  const binding = network && typeof network === "object" && !Array.isArray(network)
    ? network as Record<string, unknown> : null;
  if (config.engine !== "cli" && (network === "false"
    || (binding?.type === "plain" && binding.value === "false")
    || binding?.type === "secret_ref" || binding?.type === "user_secret_ref")) {
    incompatible(["env.PROPRIO_CODEX_ACP_NETWORK_ACCESS"]);
  }
  const effort = config.modelReasoningEffort ?? config.reasoningEffort ?? config.effort;
  for (const key of ["engine", "command", "extraArgs", "args", "agentCommand", "mode", "nonInteractivePermissions", "stateDir", "warmHandleIdleMs", "dangerouslyBypassApprovalsAndSandbox", "dangerouslyBypassSandbox", "fastMode", "reasoningEffort", "effort"]) delete config[key];
  if (config.model !== undefined && typeof config.model !== "string") incompatible(["model"]);
  config = { ...config, provider: "codex", model: typeof config.model === "string" && config.model.trim() ? config.model.trim() : PROPRIO_RUNNER_DEFAULT_MODELS.codex, codexPermissionMode: config.codexPermissionMode ?? "never", ...(config.lifecycleMode === undefined ? {} : { lifecycleMode: config.lifecycleMode }), ...(effort === undefined ? {} : { modelReasoningEffort: effort }) };
  try { resolveProprioRunnerNativeProviderInput({ backend: "codex_app_server", adapterConfig: config }); }
  catch (error) {
    if (error instanceof ProprioRunnerProviderProfileError) throw unprocessable(error.message, { code: error.code });
    throw error;
  }
  return { adapterType: "proprio_runner", adapterConfig: config };
}

export async function resolveNewAgentRunnerForCompany(db: Db, companyId: string, input: AgentRunnerSelection & { defaultEnvironmentId?: string | null }) {
  if (input.lockTargetInputs) await lockRunnerTargetPolicy(db);
  const disabledTypes = await adapterSettingsService(db).getDisabledTypes();
  input = { ...input, disabledTypes };
  const cursor = agentHarnessType(input.adapterType ?? "process", input.adapterConfig) === "cursor_cloud";
  const nativeCursor = cursor && input.runner !== "legacy"
    && (input.adapterType === "proprio_runner" || input.runner === "proprio");
  const cursorSetupDefault = cursor && input.setupOnly === true
    && (input.runner === undefined || input.runner === "auto");
  if (nativeCursor || cursorSetupDefault) {
    const { instanceSettingsService } = await import("./instance-settings.js");
    const settings = await instanceSettingsService(db).get();
    // Only a held new setup may adopt the API-only managed default. Existing
    // legacy agents still require an explicit conversion decision.
    const useSetupDefault = cursorSetupDefault && managedCursorApiDefaultEnabled(settings.experimental);
    if (nativeCursor || useSetupDefault) {
      if (disabledTypes.includes("cursor_cloud") || disabledTypes.includes("proprio_runner")) {
        throw unprocessable("Cursor Cloud is disabled on this instance. Enable its adapter or choose another harness.", { code: "agent_runner_unavailable" });
      }
      assertProviderApiPlacementPolicy(settings.general ?? {});
      const target = localAgentRunnerTarget();
      input.onRunnerTarget?.(target);
      input.onEffectiveEnvironmentId?.(null);
      const selected = resolveNewAgentRunner({ ...input, ...(useSetupDefault ? { runner: "proprio" as const } : {}), target });
      try { if (!input.setupOnly) resolveProviderApiPlacement({ agent: selected }); }
      catch (error) {
        if (error instanceof ProprioRunnerProviderProfileError) throw unprocessable(error.message, { code: error.code });
        throw error;
      }
      return { ...selected, defaultEnvironmentId: null };
    }
  }
  const native = input.adapterType === "proprio_runner";
  const preservingNative = native && input.preservePersistedNative === true;
  const newNativeChoice = native && input.runner !== "legacy";
  if ((preservingNative && !input.requireTargetResolution) || (input.runner === "legacy" && !input.requireTargetResolution)
    || (!input.requireTargetResolution && !newNativeChoice
      && !proprioRunnerProfileForHarness(agentHarnessType(input.adapterType ?? "process", input.adapterConfig)))) {
    return resolveNewAgentRunner(input);
  }
  const resolvedTarget = input.lockTargetInputs
    ? await resolveLockedRunnerTargetForCompany(db, companyId, input.defaultEnvironmentId, input.disabledTypes)
    : await resolveRunnerTarget(db, companyId, input.defaultEnvironmentId, input.disabledTypes);
  const { target, effectiveEnvironmentId } = resolvedTarget;
  input.onEffectiveEnvironmentId?.(effectiveEnvironmentId);
  input.onRunnerTarget?.(target);
  return resolveNewAgentRunner({ ...input, target });
}

async function lockRunnerTargetPolicy(db: Db) {
  if (!("nestedIndex" in db)) throw new Error("Runner target write fences require a database transaction");
  const { instanceSettingsService } = await import("./instance-settings.js");
  await instanceSettingsService(db).get();
  const [settings] = await db.select({ id: instanceSettings.id }).from(instanceSettings)
    .where(eq(instanceSettings.singletonKey, "default")).for("share");
  if (!settings) throw new Error("Runner target policy row is unavailable");
}

async function resolveRunnerTarget(
  db: Db,
  companyId: string,
  defaultEnvironmentId?: string | null,
  disabledTypes?: string[],
) {
  let effectiveEnvironmentId: string | null = null;
  const target = await resolveAgentRunnerTargetForCompany(db, companyId, defaultEnvironmentId, disabledTypes,
    environmentId => { effectiveEnvironmentId = environmentId; });
  return { target, effectiveEnvironmentId };
}

async function resolveLockedRunnerTargetForCompany(
  db: Db,
  companyId: string,
  defaultEnvironmentId?: string | null,
  disabledTypes?: string[],
) {
  let resolved = await resolveRunnerTarget(db, companyId, defaultEnvironmentId, disabledTypes);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const environmentId = resolved.effectiveEnvironmentId;
    if (!environmentId) return resolved;
    await db.select({ id: environments.id }).from(environments).where(eq(environments.id, environmentId)).for("share");
    const current = await resolveRunnerTarget(db, companyId, defaultEnvironmentId, disabledTypes);
    if (current.effectiveEnvironmentId === environmentId) return current;
    resolved = current;
  }
  throw conflict("The runner target changed while saving. Refresh the selection and retry.", {
    code: "agent_runner_target_changed",
  });
}

export async function resolveAgentRunnerTargetForCompany(
  db: Db,
  companyId: string,
  defaultEnvironmentId?: string | null,
  disabledTypes?: string[],
  onEffectiveEnvironmentId?: (environmentId: string | null) => void,
): Promise<RunnerTarget> {
  await waitForExternalAdapters();
  const { environment, driver, executionMode } = await resolveAgentRunnerEnvironmentForCompany(db, companyId, defaultEnvironmentId);
  onEffectiveEnvironmentId?.(environment?.id ?? null);
  const withPolicy = (value: RunnerTarget): RunnerTarget => ({
    ...value,
    ...(environment ? {
      environmentConfigFingerprint: signDecisionSpec({
        driver: environment.driver,
        config: environment.config,
      }),
    } : {}),
    ...(executionMode ? { executionMode } : {}),
  });
  let target: RunnerTarget = driver === "local" ? localAgentRunnerTarget()
    : { driver };
  if (driver === "plugin" && environment) {
    const taskDriver = await pluginEnvironmentRunnerTaskDriver(db, environment);
    if (taskDriver) target = { driver, runnerTasks: true, ...(taskDriver.warmTaskVersion === 1 ? { warmTaskVersion: 1 as const } : {}) };
  }
  if (driver === "sandbox" && environment) {
    const { environmentCustomImageService } = await import("./environment-custom-images.js");
    const template = await environmentCustomImageService(db).getActiveTemplate({
      environmentId: environment.id,
      provider: typeof environment.config.provider === "string" ? environment.config.provider : null,
    });
    let customImageTemplateIdentity: SandboxTemplateIdentity = null;
    let templateResolutionFailed = false;
    if (template?.templateRef) {
      try {
        const parsed = parseEnvironmentDriverConfig(environment);
        if (parsed.driver === "sandbox" && await environmentCustomImageTemplateMatchesBaseConfig({
          template,
          baseConfig: parsed.config,
          secretRefExcludePaths: await resolveSandboxProviderSecretRefPaths(db, template.provider),
        })) {
          customImageTemplateIdentity = {
            id: template.id,
            capturedAt: template.capturedAt ? new Date(template.capturedAt).toISOString() : null,
            templateKind: template.templateKind,
            bindingField: resolveEnvironmentCustomImageRuntimeConfigBinding(template).field,
          };
        }
      } catch {
        templateResolutionFailed = true;
      }
    }
    if (templateResolutionFailed) return withPolicy({ driver, customImageTemplateIdentity: null });
    if (usesManagedCloudSandboxImage(environment, customImageTemplateIdentity)) {
      return withPolicy({ driver, managedCloudImage: true, customImageTemplateIdentity: null });
    }
    const { readSandboxPlatformQualification } = await import("./environment-probe.js");
    const qualified = await readSandboxPlatformQualification(db, environment, companyId);
    target = { driver, customImageTemplateIdentity, ...(qualified ?? {}) };
  }
  return withPolicy(target);
}

export async function resolveAgentRunnerEnvironmentForCompany(db: Db, companyId: string, defaultEnvironmentId?: string | null) {
  const resolved = await resolveAgentEnvironmentForCompany(db, companyId, defaultEnvironmentId);
  if (resolved.environment?.driver === "sandbox" && resolved.environment.config?.provider === "fake") throw unprocessable("The fake sandbox provider cannot execute runs.");
  return resolved;
}

// Hiring defaults inspect capabilities without probing or qualifying an already selected runner.
export async function resolveAgentRunnerTaskDriverForCompany(db: Db, companyId: string, defaultEnvironmentId?: string | null) {
  const { environment, driver } = await resolveAgentEnvironmentForCompany(db, companyId, defaultEnvironmentId);
  return driver === "plugin" && environment ? pluginEnvironmentRunnerTaskDriver(db, environment) : undefined;
}

async function resolveAgentEnvironmentForCompany(db: Db, companyId: string, defaultEnvironmentId?: string | null) {
  const { instanceSettingsService } = await import("./instance-settings.js");
  const { environmentService } = await import("./environments.js");
  const settings = await instanceSettingsService(db).get();
  const executionMode = settings.general?.executionMode;
  const envs = environmentService(db);
  const environmentId = defaultEnvironmentId ?? settings.defaultEnvironmentId;
  let environment = environmentId ? await envs.getById(environmentId) : null;
  if (settings.experimental?.enableManagedSandboxOnly && (!environment || environment.driver === "local")) {
    environment = await envs.findManagedSandboxEnvironment(companyId);
    if (!environment) throw unprocessable("The managed sandbox is unavailable. Restore Proprio Sandbox and retry.", {
      code: "managed_sandbox_unavailable", ...(executionMode ? { executionMode } : {}),
    });
  }
  if (settings.general?.executionMode === "kubernetes") {
    environment = await envs.findKubernetesEnvironment(companyId);
    if (!environment) return { environment: null, driver: "sandbox", executionMode };
  }
  if (environmentId && !environment) throw unprocessable("Environment not found.");
  if (environment) {
    const boundCompanyIds = await envs.listBoundCompanyIds(environment.id);
    if (boundCompanyIds.length > 0 && !boundCompanyIds.includes(companyId)) throw forbidden("The selected environment belongs to another company.", { code: "environment_company_mismatch" });
    if (environment.status === "archived") throw unprocessable("Environment is archived.");
  }
  return { environment, driver: environment?.driver ?? "local", executionMode };
}

