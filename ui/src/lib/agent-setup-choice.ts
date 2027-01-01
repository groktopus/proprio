type SetupDraft = { pauseReason?: unknown; adapterType?: unknown; metadata?: unknown };
export type PendingAgentSetupChoice =
  | { adapterType: "proprio_runner"; runnerProvider: "antigravity"; runner: "auto" }
  | { adapterType: "claude_local"; runnerProvider: "claude"; runner: "auto" | "legacy" };

/** Display and navigation intent only; never an execution configuration. */
export function pendingAgentSetupChoice(agent: SetupDraft | null | undefined): PendingAgentSetupChoice | undefined {
  if (agent?.pauseReason !== "setup" || !agent.metadata || typeof agent.metadata !== "object") return;
  const metadata = agent.metadata as Record<string, unknown>;
  if (agent.adapterType === "claude_local" && (metadata.setupRunnerChoice === "auto" || metadata.setupRunnerChoice === "legacy")) {
    return { adapterType: "claude_local", runnerProvider: "claude", runner: metadata.setupRunnerChoice };
  }
  if (metadata.setupAdapterPending !== true || !metadata.setupAdapterChoice || typeof metadata.setupAdapterChoice !== "object") return;
  const choice = metadata.setupAdapterChoice as Record<string, unknown>;
  if (choice.adapterType === "proprio_runner" && choice.runnerProvider === "antigravity" && choice.runner === "auto") {
    return { adapterType: "proprio_runner", runnerProvider: "antigravity", runner: "auto" };
  }
}

export function pendingAgentSetupDisplayAdapter(agent: SetupDraft | null | undefined): "antigravity_runtime" | undefined {
  return pendingAgentSetupChoice(agent)?.adapterType === "proprio_runner" ? "antigravity_runtime" : undefined;
}
