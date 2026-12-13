import type { DeploymentMode, DeploymentExposure } from "@groktopus/shared";

/** Same server-host boundary as local stdio runtimes. */
export interface LocalAiLoginPolicy {
  deploymentMode?: DeploymentMode;
  deploymentExposure?: DeploymentExposure;
  trustedLocalStdioRuntimeHost?: string | null;
  enableLocalCodexSubscriptionLogin?: boolean;
}

export function supportsLocalAiLogin(options: LocalAiLoginPolicy) {
  return options.deploymentMode !== "authenticated" || options.deploymentExposure !== "public" || Boolean(
    options.trustedLocalStdioRuntimeHost ?? process.env.PROPRIO_TRUSTED_MCP_RUNTIME_HOST ?? process.env.PROPRIO_TOOL_RUNTIME_TRUSTED_HOST,
  );
}

/** An operator can opt into the isolated Codex device flow without enabling local MCP. */
export function supportsLocalCodexLogin(options: LocalAiLoginPolicy) {
  return supportsLocalAiLogin(options) ||
    (options.enableLocalCodexSubscriptionLogin ?? process.env.PROPRIO_ENABLE_LOCAL_CODEX_SUBSCRIPTION_LOGIN === "true");
}
