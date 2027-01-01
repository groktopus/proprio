import { describe, expect, it } from "vitest";
import { pendingAgentSetupChoice, pendingAgentSetupDisplayAdapter } from "./agent-setup-choice";

const choice = { adapterType: "proprio_runner", runnerProvider: "antigravity", runner: "auto" } as const;
describe("held agent setup choice", () => {
  it("retains only the recognized display and navigation intent", () => {
    const draft = { pauseReason: "setup", metadata: { setupAdapterPending: true, setupAdapterChoice: { ...choice, env: "must not project" } } };
    expect(pendingAgentSetupChoice(draft)).toEqual(choice);
    expect(pendingAgentSetupDisplayAdapter(draft)).toBe("antigravity_runtime");
  });
  it.each(["auto", "legacy"] as const)("restores Claude's saved %s runner intent without changing its adapter", runner => {
    const draft = { pauseReason: "setup", adapterType: "claude_local", metadata: { setupRunnerChoice: runner } };
    expect(pendingAgentSetupChoice(draft)).toEqual({ adapterType: "claude_local", runnerProvider: "claude", runner });
    expect(pendingAgentSetupDisplayAdapter(draft)).toBeUndefined();
  });
  it.each([
    { pauseReason: null, metadata: { setupAdapterPending: true, setupAdapterChoice: choice } },
    { pauseReason: "setup", metadata: { setupAdapterPending: false, setupAdapterChoice: choice } },
    { pauseReason: "setup", metadata: { setupAdapterPending: true, setupAdapterChoice: { ...choice, runnerProvider: "unknown" } } },
  ])("does not override an active or unrecognized agent ($pauseReason)", draft => {
    expect(pendingAgentSetupChoice(draft)).toBeUndefined();
    expect(pendingAgentSetupDisplayAdapter(draft)).toBeUndefined();
  });
});
