import { isAgentStatusInvokable } from "@groktopus/shared";
import type { agents } from "@groktopus/db";
import { NativeRuntimeEligibilityError, resolveNativeRuntimeMode } from "./native-runtime/runtime-mode.js";

const directGitHubShellAdapters = new Set([
  "codex_local", "claude_local", "cursor", "gemini_local", "grok_local", "hermes_local",
  "kimi_local", "opencode_local", "pi_local",
]);

/** Legacy adapters that execute shell commands in a Proprio-managed workspace. */
export function supportsDirectGitHubShellAdapter(adapterType: string) {
  return directGitHubShellAdapters.has(adapterType);
}

/** Native session backends whose shell commands can use the scoped GitHub broker. */
export function supportsNativeGitBackend(backend: string | null) {
  return backend === "codex_app_server" || backend === "opencode_server" || backend === "acpx_runtime";
}

export function supportsNativeGitAgent(agent: typeof agents.$inferSelect | undefined, enabled: boolean) {
  if (!agent || !isAgentStatusInvokable(agent.status)) return false;
  // Existing Codex agents use the legacy shell boundary and remain eligible
  // without changing their runtime configuration.
  if (agent.adapterType === "codex_local") return true;
  try {
    const runtime = resolveNativeRuntimeMode({
      enabled, runtimeConfig: agent.runtimeConfig, adapterConfig: agent.adapterConfig,
      agent: { ...agent, status: "running" }, issue: { id: agent.id, workMode: "standard" },
      target: null, workspaceId: null,
    });
    return runtime.kind === "native" && supportsNativeGitBackend(runtime.profile.backend);
  } catch (error) {
    if (!(error instanceof NativeRuntimeEligibilityError)) throw error;
    return false;
  }
}

export function supportsGitHubShellAgent(agent: typeof agents.$inferSelect | undefined, enableNativeRunner: boolean) {
  return Boolean(agent && isAgentStatusInvokable(agent.status)
    && (supportsDirectGitHubShellAdapter(agent.adapterType) || supportsNativeGitAgent(agent, enableNativeRunner)));
}

export type GitHubRepositoryPermission = "read" | "write" | "admin" | "none" | null;
export type GitHubRepositoryCapabilities = {
  contents: GitHubRepositoryPermission;
  pullRequests: GitHubRepositoryPermission;
} | null;

export function githubPermissionCovers(
  available: GitHubRepositoryPermission,
  required: "read" | "write",
) {
  return available === "admin" || available === "write" || (required === "read" && available === "read");
}
