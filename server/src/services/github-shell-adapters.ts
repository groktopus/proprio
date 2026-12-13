const directGitHubShellAdapters = new Set([
  "codex_local", "claude_local", "cursor", "gemini_local", "grok_local", "hermes_local",
  "kimi_local", "opencode_local", "pi_local",
]);

/** Legacy adapters that execute shell commands in a Proprio-managed workspace. */
export function supportsDirectGitHubShellAdapter(adapterType: string) {
  return directGitHubShellAdapters.has(adapterType);
}
