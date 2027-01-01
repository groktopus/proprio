// @vitest-environment jsdom
import { sampleHarnesses } from "@/test-support/harness-availability";
import { act } from "react";
import { PROPRIO_RUNNER_ACPX_PROFILES } from "@groktopus/adapter-utils";
import { describe, expect, it, vi } from "vitest";
import { queryKeys } from "@/lib/queryKeys";
import { ApiError } from "@/api/client";
import {
  api, envApi, settings, secrets, state, managedApi, adapterApi,
  root, container, cache, settle, click, fill, render, connect, pass,
  renderCurrentParams,
} from "./NewAgent.test-support";

describe("New agent setup", () => {
  it.each([
    ["claude_local", "Claude", "plugin"], ["codex_local", "OpenAI", "plugin"],
    ["claude_local", "Claude", "sandbox"], ["codex_local", "OpenAI", "sandbox"],
    ["claude_local", "Claude", "kubernetes"], ["codex_local", "OpenAI", "kubernetes"],
  ] as const)("connects an inherited %s draft through the saved %s account under %s policy", async (adapter, provider, policy) => {
    const id = "00000000-0000-4000-8000-000000000093";
    const draft = { id, companyId: "company-1", name: "Atlas", role: "general", adapterType: "proprio_runner",
      adapterConfig: adapter === "claude_local" ? { provider: "acpx", acpxAgent: "claude" } : { provider: "codex" },
      runtimeConfig: {}, lifecycleState: "paused", pauseReason: "setup", defaultEnvironmentId: null, status: "paused" };
    state.params = new URLSearchParams({ name: "Atlas", adapterType: adapter, runner: "auto", setupAgentId: id });
    api.get.mockResolvedValue(draft);
    api.update.mockImplementation(async (_id, patch) => ({ ...draft, ...patch }));
    settings.get.mockResolvedValue({ defaultEnvironmentId: "remote" });
    settings.getExperimental.mockResolvedValue({ enableManagedSandboxOnly: policy !== "kubernetes" });
    settings.getGeneral.mockResolvedValue({ executionMode: policy === "kubernetes" ? "kubernetes" : "any" });
    envApi.list.mockResolvedValue([{ id: "remote", name: "Remote", status: "active",
      driver: policy === "plugin" ? "plugin" : "sandbox", config: policy === "plugin" ? {} : { provider: policy === "sandbox" ? "daytona" : "kubernetes" } }]);
    managedApi.list.mockResolvedValue({ currentUserId: "user-1", connections: [{
      id: "00000000-0000-4000-8000-000000000021", grantId: "00000000-0000-4000-8000-000000000022",
      companyId: "company-1", provider: adapter === "claude_local" ? "anthropic" : "openai", method: "subscription",
      name: "Saved subscription", ownership: "shared", isDefault: false, status: "connected",
    }] } as any);
    await renderCurrentParams();
    await click("AdvancedCustom Gateway");
    expect(container.querySelector('[role="combobox"][aria-label="Connection"]')).toBeTruthy();
    await click(`${provider}API key`);
    expect(container.querySelector('[aria-label="API key"]')).toBeTruthy();
    await click(`${provider}Subscription`);
    await click("Use saved subscription");
    expect(container.textContent).toContain("Configure your agent");
    expect(api.testEnvironment).toHaveBeenCalledExactlyOnceWith("company-1", adapter, expect.objectContaining({
      agentId: id,
      environmentId: "remote",
      runnerChoice: "auto",
    }));
    expect(api.testEnvironment.mock.calls[0][2]).not.toHaveProperty("runner");
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledExactlyOnceWith("company-1", expect.objectContaining({
      setupAgentId: id, runnerChoice: "auto", defaultEnvironmentId: "remote",
    }));
    expect(api.hire.mock.calls[0][1]).not.toHaveProperty("runner");
    expect(api.create).not.toHaveBeenCalled();
  });

  it("tests and hires a saved setup against forced Kubernetes instead of its stale saved environment", async () => {
    const id = "00000000-0000-4000-8000-000000000098";
    const binding = { provider: "openai", method: "api_key", mode: "responsible_user" };
    const draft = {
      id, companyId: "company-1", name: "Atlas", role: "general", adapterType: "proprio_runner",
      adapterConfig: { provider: "codex", model: "gpt-5.6" },
      runtimeConfig: { aiConnection: binding }, lifecycleState: "paused", pauseReason: "setup",
      defaultEnvironmentId: "old-daytona", status: "paused",
    };
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "codex_local", runner: "proprio", setupAgentId: id });
    api.get.mockResolvedValue(draft);
    settings.get.mockResolvedValue({ defaultEnvironmentId: "old-daytona" });
    settings.getGeneral.mockResolvedValue({ executionMode: "kubernetes" });
    envApi.list.mockResolvedValue([
      { id: "old-daytona", name: "Old computer", driver: "sandbox", status: "active",
        config: { provider: "daytona", snapshot: "old-snapshot" } },
      { id: "forced-kubernetes", name: "Kubernetes computer", driver: "sandbox", status: "active",
        config: { provider: "kubernetes", image: `example.test/runner@sha256:${"a".repeat(64)}` } },
    ]);
    await renderCurrentParams();
    expect((container.querySelector('[aria-label="Environment"]') as HTMLSelectElement).value).toBe("forced-kubernetes");
    await click("Finish setup");
    expect(api.testEnvironment).toHaveBeenCalledWith("company-1", "proprio_runner",
      expect.objectContaining({ agentId: id, environmentId: "forced-kubernetes" }));
    expect(api.hire).toHaveBeenCalledWith("company-1",
      expect.objectContaining({ setupAgentId: id, defaultEnvironmentId: "forced-kubernetes" }));
  });

  it("retains the selected account while a company requires approval before preparing the computer", async () => {
    settings.get.mockResolvedValue({ defaultEnvironmentId: "computer" });
    envApi.list.mockResolvedValue([{ id: "computer", name: "Agent computer", status: "active", driver: "plugin", config: {} }]);
    api.testEnvironment.mockResolvedValue({ ...pass, adapterType: "proprio_runner", status: "warn",
      verification: { performed: "environment_readiness", backend: "proprio", outcome: "not_run" },
      checks: [{
      code: "environment_agent_approval_required", level: "warn", message: "Verification follows hire approval",
    }] });
    await render("codex_local");
    await click("OpenAIAPI key");
    await fill("API key", "setup-test-key");
    await click("Connect");
    expect(container.textContent).toContain("Configure your agent");
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({
      setupAgentId: api.create.mock.calls[0][1].setupId,
      runtimeConfig: expect.objectContaining({ aiConnection: expect.objectContaining({ provider: "openai" }) }),
    }));
    expect(api.hire.mock.calls[0][1]).not.toHaveProperty("setupVerificationProof");
    expect(api.testEnvironment).toHaveBeenCalledTimes(1);
    expect(envApi.probe).not.toHaveBeenCalled();
  });

  it("does not let an approval-deferred warning hide a second incomplete check", async () => {
    settings.get.mockResolvedValue({ defaultEnvironmentId: "computer" });
    envApi.list.mockResolvedValue([{ id: "computer", name: "Agent computer", status: "active", driver: "plugin", config: {} }]);
    api.testEnvironment.mockResolvedValue({ ...pass, adapterType: "proprio_runner", status: "warn",
      verification: { performed: "environment_readiness", backend: "proprio", outcome: "not_run" },
      checks: [
        { code: "environment_agent_approval_required", level: "warn", message: "Verification follows hire approval" },
        { code: "extra_warning", level: "warn", message: "Another check is incomplete" },
      ] });
    await render("codex_local");
    await click("OpenAIAPI key");
    await fill("API key", "setup-test-key");
    await click("Connect");
    expect(api.hire).not.toHaveBeenCalled();
  });

  it("offers explicit Legacy recovery for a saved native SSH setup draft", async () => {
    const id = "00000000-0000-4000-8000-000000000097";
    const draft = {
      id, companyId: "company-1", name: "Atlas", role: "general",
      adapterType: "proprio_runner", adapterConfig: { provider: "codex", model: "gpt-5.6-sol" },
      runtimeConfig: {}, lifecycleState: "paused", pauseReason: "setup",
      defaultEnvironmentId: "linux-ssh", status: "paused",
    };
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "codex_local", runner: "proprio", setupAgentId: id });
    api.get.mockResolvedValue(draft);
    settings.get.mockResolvedValue({ defaultEnvironmentId: "linux-ssh" });
    envApi.list.mockResolvedValue([
      { id: "local-1", name: "Local", driver: "local", status: "active", config: {} },
      { id: "linux-ssh", name: "Remote SSH", driver: "ssh", status: "active", config: {} },
    ]);
    await renderCurrentParams();
    expect(container.textContent).toContain("This saved setup uses Proprio Runner on SSH.");
    expect(api.testEnvironment).not.toHaveBeenCalled();
    await click("Use Legacy runner");
    expect(container.querySelector('button[aria-label="Use Legacy runner"]')).toBeNull();
    expect(container.textContent).not.toContain("This saved setup uses Proprio Runner on SSH.");
    await click("OpenAIAPI key");
    await fill("API key", "setup-test-key");
    await click("Connect");
    expect(api.testEnvironment).toHaveBeenCalledWith("company-1", "codex_local",
      expect.objectContaining({ agentId: id, environmentId: "linux-ssh", runner: "legacy" }));
  });

  it("keeps an explicitly restored Grok Legacy choice and its SSH target in Test and Hire", async () => {
    const id = "00000000-0000-4000-8000-000000000098";
    const draft = {
      id, companyId: "company-1", name: "Atlas", role: "general",
      adapterType: "proprio_runner",
      adapterConfig: { provider: "acpx", acpxAgent: "grok", model: "grok-4.7" },
      runtimeConfig: {}, lifecycleState: "paused", pauseReason: "setup",
      defaultEnvironmentId: "linux-ssh", status: "paused",
    };
    state.params = new URLSearchParams({
      name: "Atlas", adapterType: "proprio_runner", runnerProvider: "grok",
      runner: "legacy", setupAgentId: id,
    });
    api.get.mockResolvedValue(draft);
    api.testEnvironment.mockResolvedValue({
      ...pass, adapterType: "grok_local", setupVerificationProof: "grok-legacy-proof",
    });
    envApi.list.mockResolvedValue([
      { id: "linux-ssh", name: "Remote SSH", driver: "ssh", status: "active", config: { host: "ssh.example.test" } },
    ]);
    settings.get.mockResolvedValue({ defaultEnvironmentId: "linux-ssh" });
    secrets.listMyUserSecrets.mockResolvedValue([{
      definition: { id: "grok-key", companyId: "company-1", key: "XAI_API_KEY", name: "Grok key", status: "active" },
      secret: { companyId: "company-1", status: "active" },
    }]);
    await renderCurrentParams();

    expect(state.params.get("adapterType")).toBe("proprio_runner");
    expect(container.textContent).not.toContain("Use Legacy runner");
    await click("GrokAPI key");
    await click("Use saved API key");
    await click("Test again");

    expect(api.testEnvironment).toHaveBeenCalledWith("company-1", "proprio_runner", expect.objectContaining({
      runnerChoice: "legacy", runner: "legacy", environmentId: "linux-ssh",
    }));
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({
      adapterType: "proprio_runner", runnerChoice: "legacy", runner: "legacy",
      defaultEnvironmentId: "linux-ssh",
    }));
  });

  it("preserves Auto when restoring Claude setup so qualification measures and sends the runner for its target", async () => {
    const id = "00000000-0000-4000-8000-000000000099";
    const environment = {
      id: "qualified-sandbox", name: "Qualified sandbox", driver: "sandbox",
      status: "active", config: { provider: "daytona", snapshot: "managed-snapshot" },
    };
    const draft = {
      id, companyId: "company-1", name: "Atlas", role: "general",
      adapterType: "claude_local", adapterConfig: { model: "claude-sonnet-4-6" },
      runtimeConfig: {}, lifecycleState: "paused", pauseReason: "setup",
      defaultEnvironmentId: environment.id, status: "paused",
    };
    state.params = new URLSearchParams({
      name: "Atlas", adapterType: "proprio_runner", runnerProvider: "claude",
      runner: "auto", setupAgentId: id,
    });
    api.get.mockResolvedValue(draft);
    api.getClaudeOAuthTokenStatus.mockResolvedValue({ secretId: "stored-oauth", latestVersion: 1 });
    api.testEnvironment.mockResolvedValue({
      ...pass, adapterType: "proprio_runner", setupVerificationProof: "claude-auto-proof",
    });
    envApi.list.mockResolvedValue([environment]);
    settings.get.mockResolvedValue({ defaultEnvironmentId: environment.id });
    settings.getExperimental.mockResolvedValue({ enableNativeRunner: false, enableManagedSandboxOnly: true });
    state.adapters = state.adapters.map((adapter: any) => adapter.type === "claude_local"
      ? { ...adapter, defaultRunner: "legacy", supportedRunners: ["legacy"] } : adapter);
    let qualified = false;
    adapterApi.list.mockImplementation(async () => state.adapters);
    envApi.probe.mockImplementation(async () => {
      qualified = true;
      state.adapters = state.adapters.map((adapter: any) => adapter.type === "claude_local"
        ? { ...adapter, defaultRunner: "proprio", supportedRunners: ["proprio", "legacy"] } : adapter);
      return {
        ok: true, driver: "sandbox", summary: "Measured image",
        details: { platformQualificationRecorded: true, leaseId: "owned-platform-lease" },
      };
    });
    await renderCurrentParams();
    expect(qualified).toBe(false);
    await click("ClaudeSubscription");
    await click("Use saved subscription");
    await click("Finish setup");

    expect(qualified).toBe(true);
    expect(api.testEnvironment).toHaveBeenCalledWith("company-1", "claude_local", expect.objectContaining({
      runnerChoice: "auto", runner: "proprio", environmentId: environment.id,
    }));
    const testedConfig = api.testEnvironment.mock.calls[0][2].adapterConfig;
    expect(testedConfig).not.toHaveProperty("maxTurnsPerRun");
    expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({
      runnerChoice: "auto", defaultEnvironmentId: environment.id, adapterConfig: testedConfig,
    }));
  });

  it("keeps the account on an environment save failure and blocks probes until the selection is saved", async () => {
    envApi.list.mockResolvedValue([
      { id: "local-1", name: "Local", status: "active", driver: "local", config: {} },
      { id: "computer", name: "Agent computer", status: "active", driver: "plugin", config: {} },
    ]);
    await render("codex_local");
    await click("OpenAIAPI key");
    await fill("API key", "setup-test-key");
    await click("Connect");
    const originalBinding = api.testEnvironment.mock.calls[0][2].aiConnection;
    const probes = api.testEnvironment.mock.calls.length;
    let finishDiscovery!: (adapters: typeof state.adapters) => void;
    adapterApi.list.mockImplementationOnce(() => new Promise(resolve => { finishDiscovery = resolve; }));
    api.update.mockRejectedValueOnce(new Error("Environment save unavailable"));
    const select = container.querySelector<HTMLSelectElement>('[aria-label="Environment"]')!;
    await act(async () => { select.value = "computer"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    expect(container.textContent).toContain("Configure your agent");
    expect(container.textContent).toContain("Environment save unavailable");
    await act(async () => finishDiscovery(state.adapters.map((adapter: any) => adapter.type === "codex_local"
      ? { ...adapter, defaultRunner: "proprio", supportedRunners: ["proprio", "legacy"] } : adapter)));
    await settle();
    expect(container.textContent).toContain("Environment save unavailable");
    await click("Run test");
    expect(api.testEnvironment).toHaveBeenCalledTimes(probes);
    await click("Retry saving environment");
    await click("Run test");
    expect(api.testEnvironment).toHaveBeenLastCalledWith("company-1", expect.any(String), expect.objectContaining({
      environmentId: "computer", aiConnection: originalBinding,
    }));
  });

  it("ignores a detail read that completes after a newer environment save", async () => {
    envApi.list.mockResolvedValue([
      { id: "local-1", name: "Local", status: "active", driver: "local", config: {} },
      { id: "computer", name: "Agent computer", status: "active", driver: "plugin", config: {} },
    ]);
    await render("codex_local");
    await click("OpenAIAPI key");
    await fill("API key", "setup-test-key");
    await click("Connect");
    const id = api.create.mock.calls[0][1].setupId;
    state.params.set("setupAgentId", id);
    await renderCurrentParams();
    const key = queryKeys.agents.detail(id);
    const oldDraft = cache.getQueryData(key);
    let finishRead!: (agent: unknown) => void;
    api.get.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
    await act(async () => { void cache.refetchQueries({ queryKey: key }); });
    expect(finishRead).toBeTypeOf("function");
    const select = container.querySelector<HTMLSelectElement>('[aria-label="Environment"]')!;
    await act(async () => { select.value = "computer"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    await act(async () => finishRead(oldDraft));
    await settle();
    expect(cache.getQueryData(key)).toMatchObject({ defaultEnvironmentId: "computer" });
    await click("Run test");
    expect(api.testEnvironment).toHaveBeenLastCalledWith("company-1", expect.any(String), expect.objectContaining({ agentId: id, environmentId: "computer" }));
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({ setupAgentId: id, defaultEnvironmentId: "computer" }));
  });

  it.each([null, "computer"])("waits for background preparation and tests the same saved computer (environment=%s)", async (defaultEnvironmentId) => {
    const id = "00000000-0000-4000-8000-000000000092";
    const draft = { id, companyId: "company-1", name: "Atlas", adapterType: "proprio_runner", adapterConfig: { provider: "codex" },
      runtimeConfig: {}, lifecycleState: "preparing", pauseReason: "setup", defaultEnvironmentId, status: "paused" };
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "codex_local", setupAgentId: id });
    api.get.mockResolvedValue(draft);
    settings.get.mockResolvedValue({ defaultEnvironmentId: "computer" });
    settings.getExperimental.mockResolvedValue({ enableManagedSandboxOnly: true });
    envApi.list.mockResolvedValue([{ id: "computer", name: "Agent computer", status: "active", driver: "plugin", config: {} }]);
    await renderCurrentParams();
    expect(container.textContent).toContain("Preparing your agent computer");
    await click("OpenAIAPI key");
    expect(api.testEnvironment).not.toHaveBeenCalled();
    api.get.mockResolvedValue({ ...draft, lifecycleState: "verifying" });
    await act(async () => { await cache.invalidateQueries({ queryKey: queryKeys.agents.detail(id) }); });
    await settle();
    expect(container.textContent).not.toContain("Preparing your agent computer");
    await click("OpenAIAPI key");
    await fill("API key", "setup-test-key");
    await click("Connect");
    expect(api.testEnvironment).toHaveBeenCalledWith("company-1", expect.any(String), expect.objectContaining({ agentId: id, environmentId: "computer" }));
    expect(api.create).not.toHaveBeenCalled();
  });

  it("creates an inactive record before connecting and finishes that same agent", async () => {
    await render("codex_local");
    expect(api.create).toHaveBeenCalledTimes(1);
    const setupId = api.create.mock.calls[0][1].setupId;
    expect(api.create.mock.calls[0][1]).toMatchObject({ name: "Atlas", runtimeConfig: { heartbeat: { enabled: false } } });
    expect(state.navigate).toHaveBeenCalledWith(expect.stringContaining(`setupAgentId=${setupId}`), { replace: true });
    expect(api.hire).not.toHaveBeenCalled();
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-label="Runner"]')).toBeNull();
    expect([...container.querySelectorAll("summary")].some(summary => summary.textContent === "Advanced")).toBe(false);
    await click("OpenAIAPI key");
    await fill("API key", "setup-test-key");
    await click("Connect");
    expect(api.testEnvironment.mock.calls[0][2].agentId).toBe(setupId);
    expect(container.querySelector('[aria-label="Runner"]')).toBeNull();
    expect([...container.querySelectorAll("summary")].some(summary => summary.textContent === "Advanced")).toBe(false);
    expect(api.update).toHaveBeenCalledWith(setupId, expect.objectContaining({ runtimeConfig: expect.objectContaining({ aiConnection: expect.anything() }) }), "company-1");
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].setupAgentId).toBe(setupId);
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it("resumes a name-only draft at adapter selection without creating another record", async () => {
    const setupId = "00000000-0000-4000-8000-000000000091";
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "process", setupAgentId: setupId });
    api.get.mockResolvedValue({ id: setupId, companyId: "company-1", name: "Atlas", adapterType: "process", adapterConfig: {}, runtimeConfig: {}, metadata: { setupAdapterPending: true }, pauseReason: "setup", status: "paused" });
    await renderCurrentParams();
    await settle();
    expect(document.body.textContent).toContain("Choose an adapter");
    expect(api.create).not.toHaveBeenCalled();
    expect(api.testEnvironment).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLInputElement>('input[name="new-agent-adapter"][value="codex_local"]')!.click());
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "Configure agent")!.click());
    await settle();
    expect(api.update).toHaveBeenCalledWith(setupId, expect.objectContaining({ adapterType: "codex_local", metadata: { setupAdapterPending: false } }), "company-1");
    expect(state.navigate).toHaveBeenLastCalledWith(expect.stringContaining(`setupAgentId=${setupId}`), { replace: true });
    expect(api.create).not.toHaveBeenCalled();
  });

  it("retries early creation with the same identity before offering authentication", async () => {
    api.create.mockRejectedValueOnce(new Error("Creation unavailable"));
    await render("codex_local");
    expect(container.textContent).toContain("Creation unavailable");
    expect(container.textContent).not.toContain("Complete subscription login");
    await click("Retry");
    expect(api.create).toHaveBeenCalledTimes(2);
    expect(api.create.mock.calls[1][1].setupId).toBe(api.create.mock.calls[0][1].setupId);
    expect(container.textContent).toContain("Connect a model");
  });

  it("resumes a saved setup record and its configuration after navigation", async () => {
    await render("codex_local");
    await click("OpenAIAPI key");
    await fill("API key", "setup-test-key");
    await click("Connect");
    await fill("Model", "gpt-5.4");
    await click("Save & exit");
    const setupId = api.create.mock.calls[0][1].setupId;
    expect(state.navigate).toHaveBeenLastCalledWith("/agents/all");
    await act(async () => root.render(null));
    cache.clear();
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "codex_local", setupAgentId: setupId });
    await renderCurrentParams();
    await settle();
    expect(container.textContent).toContain("Configure your agent");
    expect(container.textContent).not.toContain("Your agent is ready");
    expect((container.querySelector('[aria-label="Model"]') as HTMLInputElement).value).toBe("gpt-5.4");
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1]).toMatchObject({ setupAgentId: setupId, adapterConfig: { model: "gpt-5.4" } });
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it("retains the first agent's role when finishing its setup", async () => {
    api.list.mockResolvedValue([]);
    await render("codex_local");
    await connect("OpenAI");
    api.list.mockResolvedValue([{ id: api.create.mock.calls[0][1].setupId, role: "ceo", status: "paused" }]);
    await act(async () => { await cache.invalidateQueries({ queryKey: queryKeys.agents.list("company-1") }); });
    await settle();
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].role).toBe("ceo");
  });

  it("keeps the setup identity when finalization fails and is retried", async () => {
    await render("codex_local");
    await connect("OpenAI");
    api.hire.mockRejectedValueOnce(new Error("Hire unavailable"));
    await click("Finish setup");
    expect(container.textContent).toContain("Hire unavailable");
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledTimes(2);
    expect(api.hire.mock.calls[1][1].setupAgentId).toBe(api.hire.mock.calls[0][1].setupAgentId);
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it("carries the existing Claude stored-login authorization into a saved setup", async () => {
    api.getClaudeOAuthTokenStatus.mockResolvedValue({ secretId: "stored-oauth", latestVersion: 1 });
    await render("claude_local");
    await click("ClaudeSubscription");
    await click("Use saved subscription");
    expect(api.update.mock.calls[0][1].applyStoredClaudeLogin).toBe(true);
  });

  it("saves a typed gateway key as a secret and restores it without re-entry", async () => {
    await render("hermes_gateway");
    await fill("Hermes API base URL", "https://hermes.example.test");
    await fill("API_SERVER_KEY", "saved-gateway-key");
    await click("Save & exit");
    const setupId = api.create.mock.calls[0][1].setupId;
    expect(api.update.mock.calls.at(-1)![1].adapterConfig.apiKey).toMatchObject({ type: "secret_ref", secretId: "org-secret-1" });
    expect(JSON.stringify(api.update.mock.calls)).not.toContain("saved-gateway-key");
    await act(async () => root.render(null));
    cache.clear();
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "hermes_gateway", setupAgentId: setupId });
    await renderCurrentParams();
    await settle();
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].adapterConfig.apiKey).toMatchObject({ type: "secret_ref", secretId: "org-secret-1" });
    expect(secrets.create).toHaveBeenCalledTimes(1);
  });

  it("retains an unfinished legacy harness when the current target defaults to Proprio Runner", async () => {
    await render("codex_local");
    const setupId = api.create.mock.calls[0][1].setupId;
    await act(async () => root.render(null));
    cache.clear();
    state.adapters = state.adapters.map((adapter: any) => adapter.type === "codex_local" ? { ...adapter, defaultRunner: "proprio", supportedRunners: ["proprio", "legacy"] } : adapter);
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "codex_local", setupAgentId: setupId });
    await renderCurrentParams();
    await settle();
    await connect("OpenAI");
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1]).toMatchObject({ adapterType: "codex_local", runner: "legacy" });
  });

  it.each([
    ["proprio", "Connect", "image"], ["legacy", "Connect", "image"],
    ["proprio", "Finish setup", "image"], ["legacy", "Finish setup", "image"],
    ["proprio", "Connect", "snapshot"], ["proprio", "Finish setup", "snapshot"],
  ] as const)("qualifies new managed Claude and saves measured %s defaults through %s from %s", async (measured, step, source) => {
    const image = `registry.example.test/runtime@sha256:${"a".repeat(64)}`;
    envApi.list.mockResolvedValue([{ id: "sandbox-1", driver: "sandbox", config: { provider: "daytona", ...(source === "snapshot" ? { snapshot: "managed-snapshot" } : { image }) } }]);
    settings.get.mockResolvedValue({ defaultEnvironmentId: "sandbox-1" });
    settings.getExperimental.mockResolvedValue({ enableManagedSandboxOnly: true, enableNativeRunner: false });
    api.getClaudeOAuthTokenStatus.mockResolvedValue({ secretId: "saved-oauth", latestVersion: 1 });
    state.adapters = state.adapters.map((adapter: any) => adapter.type === "claude_local"
      ? { ...adapter, defaultRunner: "legacy", supportedRunners: ["legacy"] } : adapter);
    let qualified = false;
    const calls: string[] = [];
    adapterApi.list.mockImplementation(async context => {
      if (context?.companyId) calls.push(qualified ? "discovery-after" : "discovery-before");
      return state.adapters;
    });
    envApi.probe.mockImplementation(async () => {
      calls.push("platform"); qualified = true;
      state.adapters = state.adapters.map((adapter: any) => adapter.type === "claude_local"
        ? { ...adapter, defaultRunner: measured, supportedRunners: [measured] } : adapter);
      return { ok: true, driver: "sandbox", summary: "Measured image", details: { platformQualificationRecorded: true, leaseId: "owned-platform-lease" } };
    });
    api.testEnvironment.mockImplementation(async () => {
      calls.push("adapter");
      return { ...pass, setupVerificationProof: "synthetic-setup-runner-proof" };
    });
    await render("claude_local");
    expect(envApi.probe).not.toHaveBeenCalled();
    if (step === "Connect") {
      await click("ClaudeSubscription");
      calls.length = 0;
      await click("Use saved subscription");
    } else {
      managedApi.list.mockResolvedValue({ currentUserId: "user-1", connections: [{
        id: "00000000-0000-4000-8000-000000000021", grantId: "00000000-0000-4000-8000-000000000022", companyId: "company-1",
        provider: "openrouter", method: "api_key", name: "Company OpenRouter", ownership: "shared", isDefault: false, status: "connected",
        routing: { kind: "openrouter", protocol: "messages", auth: "bearer", models: [] },
      }] } as any);
      await click("AdvancedCustom Gateway");
      const picker = container.querySelector('[role="combobox"][aria-label="Connection"]')!;
      await act(async () => picker.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
      await settle();
      const option = [...document.querySelectorAll('[role="option"]')].find(node => node.textContent?.includes("Company OpenRouter")) as HTMLElement;
      await act(async () => option.click());
      await settle();
      await click("Use connection");
      expect(api.testEnvironment).not.toHaveBeenCalled();
      calls.length = 0;
    }
    await click("Finish setup");
    expect(calls).toEqual(["discovery-before", "platform", "discovery-after", "adapter"]);
    expect(envApi.probe).toHaveBeenCalledExactlyOnceWith("sandbox-1", "company-1");
    expect(api.testEnvironment).toHaveBeenCalledTimes(1);
    expect(api.testEnvironment.mock.calls[0][2]).toMatchObject({
      agentId: api.create.mock.calls[0][1].setupId,
      runner: measured,
      runnerChoice: "auto",
    });
    expect(api.hire).toHaveBeenCalledTimes(1);
    const tested = api.testEnvironment.mock.calls[0][2].adapterConfig;
    const saved = api.hire.mock.calls[0][1];
    expect(saved).not.toHaveProperty("runner");
    expect(saved.runnerChoice).toBe("auto");
    expect(saved.adapterConfig).toEqual(tested);
    if (measured === "proprio") expect(tested).not.toHaveProperty("maxTurnsPerRun");
    else expect(tested.maxTurnsPerRun).toBe(1000);
  });

  it("drops a held managed Claude probe when the same environment changes configuration", async () => {
    const config = { provider: "daytona", image: `registry.example.test/runtime@sha256:${"a".repeat(64)}` };
    envApi.list.mockResolvedValue([{ id: "sandbox-1", driver: "sandbox", config }]);
    settings.get.mockResolvedValue({ defaultEnvironmentId: "sandbox-1" });
    state.adapters = state.adapters.map((adapter: any) => adapter.type === "claude_local"
      ? { ...adapter, defaultRunner: "legacy", supportedRunners: ["legacy"] } : adapter);
    api.getClaudeOAuthTokenStatus.mockResolvedValue({ secretId: "saved-oauth", latestVersion: 1 });
    let finish!: (value: object) => void;
    envApi.probe.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await render("claude_local");
    await click("ClaudeSubscription");
    await click("Use saved subscription");
    expect(envApi.probe).toHaveBeenCalledTimes(1);
    await act(async () => cache.setQueryData(queryKeys.environments.list("company-1"), [{ id: "sandbox-1", driver: "sandbox", config: {
      ...config, image: `registry.example.test/runtime@sha256:${"b".repeat(64)}`,
    } }]));
    await settle();
    await act(async () => finish({ ok: true, driver: "sandbox", summary: "Measured image", details: { platformQualificationRecorded: true, leaseId: "owned-lease" } }));
    await settle();
    expect(envApi.probe).toHaveBeenCalledTimes(1);
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
  });

  it("retains the existing managed Claude platform-probe permission gate", async () => {
    envApi.list.mockResolvedValue([{ id: "sandbox-1", driver: "sandbox", config: {
      provider: "daytona", image: `registry.example.test/runtime@sha256:${"a".repeat(64)}`,
    } }]);
    settings.get.mockResolvedValue({ defaultEnvironmentId: "sandbox-1" });
    state.adapters = state.adapters.map((adapter: any) => adapter.type === "claude_local"
      ? { ...adapter, defaultRunner: "legacy", supportedRunners: ["legacy"] } : adapter);
    api.getClaudeOAuthTokenStatus.mockResolvedValue({ secretId: "saved-oauth", latestVersion: 1 });
    envApi.probe.mockRejectedValue(new Error("Instance admin access required"));
    await render("claude_local");
    await click("ClaudeSubscription");
    await click("Use saved subscription");
    expect(container.textContent).toContain("Instance admin access required");
    expect(envApi.probe).toHaveBeenCalledTimes(1);
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
  });

  it("waits for the current instance default instead of testing cached SSH discovery", async () => {
    let finish!: (value: object) => void;
    settings.get.mockReturnValue(new Promise<object>(resolve => { finish = resolve; }));
    const environments = [
      { id: "local-1", name: "Local", driver: "local", config: {} },
      { id: "linux-ssh", name: "SSH", driver: "ssh", config: {} },
    ];
    envApi.list.mockResolvedValue(environments);
    cache.setQueryData(queryKeys.environments.list("company-1"), environments);
    cache.setQueryData(queryKeys.instance.settings, { defaultEnvironmentId: "linux-ssh" });
    adapterApi.list.mockImplementation(async (context?: { environmentId?: string | null }) => state.adapters.map((adapter: any) => adapter.type === "claude_local"
      ? { ...adapter, supportedRunners: ["proprio", "legacy"], defaultRunner: context?.environmentId === "local-1" ? "proprio" : "legacy" } : adapter));
    await render("claude_local");
    await connect("Claude");
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
    await act(async () => finish({ defaultEnvironmentId: "local-1" }));
    await settle();
    await connect("Claude");
    expect(api.getAdapterAuthSignal).toHaveBeenCalledWith("company-1", "claude_local", "local-1");
    expect(container.textContent).toContain("This environment does not support browser sign-in.");
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
  });

  it("keeps the API key draft while waiting for refreshed discovery", async () => {
    state.adapters = state.adapters.map((adapter: any) => adapter.type === "claude_local"
      ? { ...adapter, defaultRunner: "proprio", supportedRunners: ["proprio", "legacy"] } : adapter);
    await render("claude_local");
    await click("ClaudeAPI key");
    await fill("API key", "example-test-secret");
    const draft = container.querySelector('[aria-label="API key"]') as HTMLInputElement;
    let finish!: (value: object[]) => void;
    adapterApi.list.mockReturnValue(new Promise<object[]>(resolve => { finish = resolve; }));
    let refresh!: Promise<void>;
    await act(async () => {
      refresh = cache.invalidateQueries({ queryKey: queryKeys.adapters.availability("company-1", "local-1") });
    });
    await settle();
    expect(container.querySelector('[aria-label="API key"]')).toBe(draft);
    expect(draft.value).toBe("example-test-secret");
    await click("Connect");
    expect(managedApi.create).not.toHaveBeenCalled();
    expect(api.testEnvironment).not.toHaveBeenCalled();
    await act(async () => { finish(state.adapters); await refresh; });
    await settle();
    expect(container.querySelector('[aria-label="API key"]')).toBe(draft);
    expect(draft.value).toBe("example-test-secret");
    await click("Connect");
    await click("Finish setup");
    expect(api.testEnvironment).toHaveBeenCalledTimes(1);
    expect(api.hire).toHaveBeenCalledTimes(1);
    expect(api.hire.mock.calls[0][1].adapterConfig).not.toHaveProperty("maxTurnsPerRun");
  });

  it.each(["proprio", "legacy", undefined] as const)("uses Claude's discovered %s default for Auto setup and hire", async (defaultRunner) => {
    settings.getExperimental.mockResolvedValue({ enableNativeRunner: false });
    state.adapters = (state.adapters as any[]).map(adapter => adapter.type === "claude_local"
      ? { ...adapter, supportedRunners: ["proprio", "legacy"], defaultRunner } : adapter);
    await render("claude_local");
    await connect("Claude");
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledTimes(1);
    for (const config of [api.testEnvironment.mock.calls[0][2].adapterConfig, api.hire.mock.calls[0][1].adapterConfig]) {
      if (defaultRunner === "proprio") expect(config).not.toHaveProperty("maxTurnsPerRun");
      else expect(config.maxTurnsPerRun).toBe(1000);
      expect(config).not.toHaveProperty("resolvedRunner");
    }
    expect(api.hire.mock.calls[0][1]).not.toHaveProperty("runner");
  });

  it("finishes ordinary native Claude API setup when the key is verified without a CLI hello", async () => {
    settings.getExperimental.mockResolvedValue({ enableNativeRunner: false });
    state.adapters = (state.adapters as any[]).map(adapter => adapter.type === "claude_local"
      ? { ...adapter, supportedRunners: ["proprio", "legacy"], defaultRunner: "proprio" } : adapter);
    api.testEnvironment.mockResolvedValue({ ...pass, adapterType: "proprio_runner", setupVerificationProof: "synthetic-setup-runner-proof", checks: [
      { code: "acpx_runtime_ready", level: "info", message: "Runtime verified" },
      { code: "ai_connection_api_key_reverified", level: "info", message: "Key verified" },
    ] });
    await render("claude_local");
    await connect("Claude");
    await click("Finish setup");
    expect(api.testEnvironment).toHaveBeenCalledTimes(1);
    expect(api.hire).toHaveBeenCalledTimes(1);
    expect(api.hire.mock.calls[0][1]).not.toHaveProperty("runner");
  });

  it("restores a legacy setup link and preserves it when changing environments", async () => {
    settings.get.mockResolvedValue({ defaultEnvironmentId: "local-1" });
    envApi.list.mockResolvedValue([
      { id: "local-1", name: "Windows", driver: "local", status: "active", config: {} },
      { id: "linux-ssh", name: "Linux", driver: "ssh", status: "active", config: {} },
    ]);
    adapterApi.list.mockImplementation(async (context?: { environmentId?: string | null }) => state.adapters.map((adapter: any) =>
      adapter.type === "codex_local" ? { ...adapter, supportedRunners: context?.environmentId === "linux-ssh" ? ["proprio", "legacy"] : ["legacy"], defaultRunner: context?.environmentId === "linux-ssh" ? "proprio" : "legacy" } : adapter));
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "codex_local", runner: "legacy" });
    await renderCurrentParams();
    expect(container.querySelector('[aria-label="Runner"]')).toBeNull();
    await connect("OpenAI");
    expect(api.testEnvironment).toHaveBeenLastCalledWith("company-1", "codex_local", expect.objectContaining({ runner: "legacy" }));
    const environment = container.querySelector<HTMLSelectElement>('select[aria-label="Environment"]')!;
    await act(async () => { environment.value = "linux-ssh"; environment.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    expect(container.textContent).toContain("Configure your agent");
    await click("Finish setup");
    expect(api.testEnvironment).toHaveBeenLastCalledWith("company-1", "codex_local", expect.objectContaining({ environmentId: "linux-ssh", runner: "legacy" }));
    expect(api.hire.mock.calls[0][1]).toMatchObject({ adapterType: "codex_local", runner: "legacy" });
  });

  it("preserves an old native Codex setup link on an unqualified target with the experiment off", async () => {
    settings.getExperimental.mockResolvedValue({ enableNativeRunner: false });
    adapterApi.list.mockImplementation(async () => state.adapters.map((adapter: any) => adapter.type === "codex_local" ? { ...adapter, supportedRunners: ["legacy"], defaultRunner: "legacy" } : adapter));
    api.testEnvironment.mockImplementation(async (_company, adapterType, payload) => {
      if (adapterType === "codex_local" && payload.runner === "proprio") throw new Error("This target is not qualified for a new native default.");
      return { ...pass, adapterType, setupVerificationProof: "synthetic-setup-runner-proof",
        checks: [{ code: "proprio_runner_codex_hello_probe_passed", level: "info", message: "Native runtime replied" }] };
    });
    await render("proprio_runner", "codex");
    await connect("OpenAI");
    await click("Finish setup");
    expect(api.testEnvironment).toHaveBeenCalledWith("company-1", "proprio_runner", expect.objectContaining({ runner: "proprio", adapterConfig: expect.objectContaining({ provider: "codex" }) }));
    expect(api.hire.mock.calls[0][1]).toMatchObject({ adapterType: "proprio_runner", runner: "proprio", adapterConfig: { provider: "codex" } });
  });

  it("discovers the runner for the selected target and rechecks after changing environments", async () => {
    settings.get.mockResolvedValue({ defaultEnvironmentId: "linux-ssh" });
    envApi.list.mockResolvedValue([
      { id: "local-1", name: "Windows", driver: "local", status: "active", config: {} },
      { id: "linux-ssh", name: "Linux", driver: "ssh", status: "active", config: {} },
    ]);
    adapterApi.list.mockImplementation(async (context?: { companyId: string; environmentId?: string | null }) => state.adapters.map((adapter: any) =>
      adapter.type === "codex_local" ? { ...adapter, supportedRunners: ["proprio", "legacy"], defaultRunner: context?.environmentId === "linux-ssh" ? "proprio" : "legacy" } : adapter));
    await render("codex_local");
    expect(container.querySelector('[aria-label="Runner"]')).toBeNull();
    expect(container.querySelector("summary")).toBeNull();
    expect(adapterApi.list).toHaveBeenCalledWith({ companyId: "company-1", environmentId: "linux-ssh" });
    await connect("OpenAI");
    expect(api.testEnvironment.mock.calls[0][2].environmentId).toBe("linux-ssh");
    const environment = container.querySelector<HTMLSelectElement>('select[aria-label="Environment"]')!;
    await act(async () => {
      environment.value = "local-1";
      environment.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect(container.querySelector('[aria-label="Runner"]')).toBeNull();
    expect(container.querySelector("summary")).toBeNull();
    expect(adapterApi.list).toHaveBeenCalledWith({ companyId: "company-1", environmentId: "local-1" });
    await click("Finish setup");
    expect(api.testEnvironment).toHaveBeenCalledTimes(2);
    expect(api.testEnvironment).toHaveBeenLastCalledWith("company-1", "codex_local", expect.objectContaining({ environmentId: "local-1" }));
    expect(api.hire.mock.calls[0][1]).not.toHaveProperty("runner");
  });
  it("surfaces failed target discovery and retries automatic selection without a runner dropdown", async () => {
    adapterApi.list.mockImplementation(async (context?: object) => {
      if (context) throw new Error("SSH target is unavailable. Check its connection.");
      return state.adapters;
    });
    await render("codex_local");
    await settle();
    expect(container.querySelector('[aria-label="Runner"]')).toBeNull();
    expect(container.querySelector("summary")).toBeNull();
    expect(container.textContent).toContain("SSH target is unavailable. Check its connection.");
    expect(container.textContent).not.toContain("Legacy runner (default)");
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
    adapterApi.list.mockResolvedValue(state.adapters);
    await click("Retry");
    expect(container.textContent).not.toContain("SSH target is unavailable. Check its connection.");
    await connect("OpenAI");
    await click("Finish setup");
    expect(api.testEnvironment.mock.calls[0][2]).not.toHaveProperty("runner");
    expect(api.hire.mock.calls[0][1]).not.toHaveProperty("runner");
  });
  it.each(["Linux x64", "Mac arm64", "Mac x64"])("uses automatic Codex resolution through setup and hire without the experimental gate (%s)", async name => {
    settings.getExperimental.mockResolvedValue({ enableNativeRunner: false });
    envApi.list.mockResolvedValue([{ id: "local-1", name, driver: "local", status: "active", config: {} }]);
    state.adapters = (state.adapters as any[]).map(adapter => adapter.type === "codex_local" ? { ...adapter, supportedRunners: ["proprio", "legacy"], defaultRunner: "proprio" } : adapter);
    await render("codex_local");
    expect(container.querySelector('[aria-label="Runner"]')).toBeNull();
    expect(container.querySelector("summary")).toBeNull();
    await connect("OpenAI");
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].adapterType).toBe("codex_local");
    expect(api.hire.mock.calls[0][1]).not.toHaveProperty("runner");
    expect(api.testEnvironment.mock.calls[0][1]).toBe("codex_local");
    expect(api.testEnvironment.mock.calls[0][2]).not.toHaveProperty("runner");
    expect(api.hire.mock.calls[0][1].adapterConfig.dangerouslyBypassApprovalsAndSandbox).not.toBe(true);
  });

  it("opens pending Antigravity configuration without creating or admitting a native agent", async () => {
    await render("proprio_runner", "antigravity");
    expect(api.create).not.toHaveBeenCalled();
    expect(api.adapterModels).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Google Antigravity is not available yet");
    expect(container.textContent).toContain("Connect a model");
    expect(container.textContent).not.toContain("This adapter is unavailable");
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
  });
  it.each([false, true])("connects, saves and finishes the exact company-authorized Antigravity candidate with cached setup %s while release qualification stays pending", async cached => {
    const id = "00000000-0000-4000-8000-000000000091", model = "exact-antigravity-model";
    const draft = { id, companyId: "company-1", name: "Atlas", adapterType: "process", adapterConfig: {}, runtimeConfig: {},
      metadata: { setupAdapterPending: true, setupAdapterChoice: { adapterType: "proprio_runner", runnerProvider: "antigravity", runner: "auto" } }, pauseReason: "setup", status: "paused" };
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "proprio_runner", runnerProvider: "antigravity", setupAgentId: id });
    api.get.mockResolvedValue(draft);
    api.update.mockImplementation(async (_id, patch) => ({ ...draft, ...patch }));
    state.adapters = state.adapters.map((adapter: any) => adapter.type === "proprio_runner"
      ? { ...adapter, candidateHarnesses: [{ agent: "antigravity", model }] } : adapter);
    if (cached) {
      cache.setQueryData(queryKeys.instance.settings, { defaultEnvironmentId: "local-1" });
      cache.setQueryData(queryKeys.environments.list("company-1"), await envApi.list("company-1"));
      cache.setQueryData(queryKeys.adapters.availability("company-1", "local-1"), state.adapters);
      cache.setQueryData(queryKeys.agents.detail(id), draft);
    }
    managedApi.list.mockResolvedValue({ currentUserId: "user-1", connections: [{
      id: "11111111-1111-4111-8111-111111111111", grantId: "22222222-2222-4222-8222-222222222222", companyId: "company-1",
      provider: "google", method: "subscription", name: "Saved Google", ownership: "personal", ownerUserId: "user-1", isDefault: true, status: "connected",
    }] } as any);
    cache.setQueryDefaults(queryKeys.health, { staleTime: Infinity });
    cache.setQueryData(queryKeys.health, { status: "ok", deploymentMode: "local_trusted", localAiLoginSupported: true });
    api.testEnvironment.mockResolvedValue({ ...pass, checks: [{ code: "antigravity_metadata_verified", level: "info", message: "Exact model admitted without a prompt" }] });
    await renderCurrentParams();
    expect(container.textContent).toContain("Google Antigravity candidate is enabled");
    await click("Use saved subscription");
    expect(api.update).toHaveBeenCalledWith(id, expect.objectContaining({
      adapterType: "proprio_runner", adapterConfig: expect.objectContaining({ provider: "acpx", acpxAgent: "antigravity", model }),
      metadata: expect.objectContaining({ setupAdapterPending: false }),
    }), "company-1");
    await click("Finish setup");
    expect(api.testEnvironment).toHaveBeenCalledWith("company-1", "proprio_runner", expect.objectContaining({ adapterConfig: expect.objectContaining({ model, acpxAgent: "antigravity" }) }));
    expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({ setupAgentId: id, adapterConfig: expect.objectContaining({ provider: "acpx", acpxAgent: "antigravity", model }) }));
    expect(PROPRIO_RUNNER_ACPX_PROFILES.find(profile => profile.value === "antigravity")?.qualified).toBe(false);
  });
  it("restores the saved Antigravity choice from a reopened physical Process draft", async () => {
    const id = "00000000-0000-4000-8000-000000000091";
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "process", runnerProvider: "codex", setupAgentId: id });
    api.get.mockResolvedValue({ id, companyId: "company-1", name: "Atlas", adapterType: "process", adapterConfig: {}, runtimeConfig: {},
      metadata: { setupAdapterPending: true, setupAdapterChoice: { adapterType: "proprio_runner", runnerProvider: "antigravity", runner: "auto" } }, pauseReason: "setup", status: "paused" });
    await renderCurrentParams();
    const params = new URL(state.navigate.mock.calls.at(-1)![0], "http://local").searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ adapterType: "proprio_runner", runnerProvider: "antigravity", runner: "auto", setupAgentId: id });
    state.params = params;
    await renderCurrentParams();
    expect(container.textContent).toContain("Google Antigravity is not available yet");
    expect(container.textContent).toContain("Connect a model");
    expect(container.textContent).not.toContain("Choose an adapter");
    expect(api.create).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
    await click("Change adapter");
    expect(document.querySelector<HTMLInputElement>('input[value="antigravity_runtime"]')?.checked).toBe(true);
    await act(async () => document.querySelector<HTMLInputElement>('input[value="codex_local"]')!.click());
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "Configure agent")!.click());
    await settle();
    expect(api.update).toHaveBeenCalledWith(id, expect.objectContaining({ adapterType: "codex_local", metadata: { setupAdapterPending: false } }), "company-1");
  });

  it("restores persisted Claude Auto over a legacy Finish setup URL", async () => {
    const id = "00000000-0000-4000-8000-000000000099";
    state.params = new URLSearchParams({
      name: "Atlas",
      adapterType: "claude_local",
      runner: "legacy",
      setupAgentId: id,
    });
    api.get.mockResolvedValue({
      id,
      companyId: "company-1",
      name: "Atlas",
      adapterType: "claude_local",
      adapterConfig: { model: "claude-sonnet-4-6" },
      runtimeConfig: {},
      metadata: { setupRunnerChoice: "auto" },
      pauseReason: "setup",
      status: "paused",
    });

    await renderCurrentParams();

    const params = new URL(state.navigate.mock.calls.at(-1)![0], "http://local").searchParams;
    expect(Object.fromEntries(params)).toMatchObject({
      adapterType: "claude_local",
      runnerProvider: "claude",
      runner: "auto",
      setupAgentId: id,
    });
  });
  it.each(["api_key", "subscription"] as const)("reviews pending Antigravity %s settings from the held Add agent draft without execution", async method => {
    const id = "00000000-0000-4000-8000-000000000091";
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "proprio_runner", runnerProvider: "antigravity", setupAgentId: id });
    api.get.mockResolvedValue({ id, companyId: "company-1", name: "Atlas", adapterType: "process", adapterConfig: {},
      runtimeConfig: {}, metadata: { setupAdapterPending: true }, pauseReason: "setup", status: "paused" });
    managedApi.list.mockResolvedValue({ currentUserId: "user-1", connections: [{
      id: "11111111-1111-4111-8111-111111111111", grantId: "22222222-2222-4222-8222-222222222222", companyId: "company-1",
      provider: "google", method, name: "Saved Google", ownership: "personal", ownerUserId: "user-1", isDefault: true, status: "connected",
    }] } as any);
    api.adapterModels.mockResolvedValue([{ id: "google-exact-model", label: "My Google model" }]);
    cache.setQueryDefaults(queryKeys.health, { staleTime: Infinity });
    cache.setQueryData(queryKeys.health, { status: "ok", deploymentMode: "local_trusted", localAiLoginSupported: true });
    await renderCurrentParams();
    await click(method === "subscription" ? "Use saved subscription" : "Use saved API key");
    expect(container.textContent).toContain("Configure your agent");
    expect(container.textContent).toContain("Google Antigravity is not available yet");
    await fill("Model", "manual-exact-google-model");
    const test = container.querySelector<HTMLButtonElement>('[aria-label="Runtime test"] button');
    expect(test?.disabled).toBe(true);
    await act(async () => test!.click());
    const finish = [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === "Finish setup");
    expect(finish?.disabled).toBe(true);
    await act(async () => finish!.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(api.create).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
    expect(api.adapterModels.mock.calls.every(call => call[1] === "proprio_runner" && call[2]?.acpxAgent === "antigravity" && !call[2]?.agentId)).toBe(true);
    if (method === "api_key") expect(api.adapterModels).not.toHaveBeenCalled();
    else expect(api.adapterModels).toHaveBeenCalled();
    await click("Back to agents");
    expect(state.navigate).toHaveBeenLastCalledWith("/agents/all");
  });
  it.each(["api_key", "subscription"] as const)("wires a future qualified Antigravity %s account to metadata discovery and the exact model", async method => {
    // Simulate a future release declaration only inside this mocked UI fixture.
    // The production declaration remains pending and API execution stays gated.
    const profile = PROPRIO_RUNNER_ACPX_PROFILES.find(item => item.value === "antigravity")! as unknown as { qualified: boolean };
    const qualified = profile.qualified;
    profile.qualified = true;
    try {
      const binding = { provider: "google", method, mode: "delegated", connectionId: "11111111-1111-4111-8111-111111111111", grantId: "22222222-2222-4222-8222-222222222222" };
      managedApi.list.mockResolvedValue({ currentUserId: "user-1", connections: [{
        id: binding.connectionId, grantId: binding.grantId, companyId: "company-1", provider: "google", method,
        name: "Verified Google", ownership: "personal", ownerUserId: "user-1", isDefault: true, status: "connected",
      }] } as any);
      api.adapterModels.mockResolvedValue([{ id: "google-exact-model", label: "My Google model" }]);
      cache.setQueryDefaults(queryKeys.health, { staleTime: Infinity });
      cache.setQueryData(queryKeys.health, { status: "ok", deploymentMode: "local_trusted", localAiLoginSupported: true });
      await render("proprio_runner", "antigravity");
      await click(method === "subscription" ? "Use saved subscription" : "Use saved API key");
      expect(api.testEnvironment).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Configure your agent");
      if (method === "api_key") expect(api.adapterModels).not.toHaveBeenCalled();
      else await vi.waitFor(() => expect(api.adapterModels).toHaveBeenLastCalledWith("company-1", "proprio_runner", expect.objectContaining({
        provider: "acpx", acpxAgent: "antigravity", aiConnection: expect.objectContaining({ provider: "google", method }), environmentId: "local-1",
      })));
      await click("Finish setup");
      expect(api.hire).not.toHaveBeenCalled();
      expect(container.textContent).toContain("exact Google Antigravity model ID");
      await fill("Model", "manual-exact-google-model");
      await click("Finish setup");
      expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({ adapterType: "proprio_runner",
        adapterConfig: expect.objectContaining({ provider: "acpx", acpxAgent: "antigravity", model: "manual-exact-google-model" }),
        runtimeConfig: expect.objectContaining({ aiConnection: expect.objectContaining({ provider: "google", method }) }),
      }));
      expect(api.adapterModels.mock.calls.every(call => call[1] === "proprio_runner" && call[2]?.acpxAgent === "antigravity")).toBe(true);
    } finally { profile.qualified = qualified; }
  });

  it("keeps saved-token Copilot discovery passive while new-agent setup is idle", async () => {
    api.adapterModels.mockResolvedValue([{ id: "gpt-5.6-luna", label: "Copilot Luna" }]);
    await render("proprio_runner", "copilot");
    await vi.waitFor(() => expect(api.adapterModels).toHaveBeenLastCalledWith("company-1", "proprio_runner", expect.objectContaining({ environmentId: "local-1", acpxAgent: "copilot" })));
    await settle();
    const initialDiscoveries = api.adapterModels.mock.calls.length;
    await act(async () => { await cache.invalidateQueries({ type: "active" }, { cancelRefetch: false }); });
    await settle();
    expect(api.adapterModels).toHaveBeenCalledTimes(initialDiscoveries);
  });
  it("refuses an undiscovered Copilot model before hiring with a saved connection", async () => {
    api.adapterModels.mockResolvedValue([{ id: "gpt-5.6-luna", label: "GPT" }]);
    await render("proprio_runner", "copilot");
    await fill("Model", "unavailable-copilot-model");
    await click("Finish setup");
    expect(api.hire).not.toHaveBeenCalled();
    expect(container.textContent).toContain("select an available model");
  });
  it("preserves the authenticated Copilot model when hiring with a saved connection", async () => {
    api.adapterModels.mockResolvedValue([{ id: "gpt-5.6-luna", label: "GPT" }]);
    await render("proprio_runner", "copilot");
    await fill("Model", "gpt-5.6-luna");
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({
      adapterType: "proprio_runner", adapterConfig: expect.objectContaining({ provider: "acpx", acpxAgent: "copilot", model: "gpt-5.6-luna" }),
      runtimeConfig: expect.objectContaining({ aiConnection: { provider: "github", method: "api_key", mode: "responsible_user" } }),
    }));
  });
  it("discovers models after the first Copilot token becomes the responsible user's default", async () => {
    let defaultSaved = false;
    managedApi.setDefault.mockImplementation(async () => { defaultSaved = true; return {}; });
    api.adapterModels.mockImplementation(async () => {
      if (!defaultSaved) throw new ApiError("Connect Copilot first", 422, null);
      return [{ id: "gpt-5.6-luna", label: "GPT" }];
    });
    await render("proprio_runner", "copilot");
    const beforeConnection = api.adapterModels.mock.calls.length;
    expect(beforeConnection).toBeGreaterThan(0);
    const trigger = document.querySelector('[role="combobox"][aria-label="Connection"]')!;
    await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    await settle();
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent?.includes("Connect an account"));
    expect(option).toBeDefined();
    await act(async () => option!.click());
    await settle();
    const input = document.querySelector<HTMLInputElement>('[aria-label="API key"]')!;
    expect(input).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "github_pat_fixture_first");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent?.trim() === "Connect")!;
    expect(save).toBeTruthy();
    await act(async () => save.click());
    await settle();
    expect(managedApi.setDefault).toHaveBeenCalledWith("company-1", "managed-grant");
    expect(api.adapterModels).toHaveBeenCalledTimes(beforeConnection + 1);
    expect(api.adapterModels.mock.invocationCallOrder[beforeConnection]).toBeGreaterThan(managedApi.setDefault.mock.invocationCallOrder[0]);
    expect(api.adapterModels).toHaveBeenLastCalledWith("company-1", "proprio_runner", expect.objectContaining({
      provider: "acpx", acpxAgent: "copilot", aiConnection: { provider: "github", method: "api_key", mode: "responsible_user" },
    }));
  });

  it("creates Dot through its independent choice without CLI or model setup, then routes to pairing", async () => {
    settings.getExperimental.mockResolvedValue({ enableNativeRunner: false, enableOpenAiDot: true, enablePublicMcp: true });
    await render("proprio_runner", "openai_dot");
    expect(container.textContent).toContain("OpenAI Dot");
    expect(container.querySelector('[aria-label="Model"]')).toBeNull();
    expect(container.textContent).not.toContain("Connect a model");
    expect(container.textContent).toContain("Check prerequisites");
    expect(container.textContent).not.toContain("runtime and model can respond");
    await click("Finish setup");
    expect(api.hire).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Acknowledge external provider billing");
    await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({ adapterType: "proprio_runner", adapterConfig: {
      provider: "openai_dot", lifecycleMode: "per_turn", allowUnmeteredProvider: true, dotWorkspaceAccess: false, dotAttachmentAccess: false,
    } }));
    expect(container.textContent).toContain("Your Dot agent has been created");
    await click("Pair Dot");
    expect(state.navigate).toHaveBeenLastCalledWith("/agents/atlas/runtime");
    expect(state.openNewIssue).not.toHaveBeenCalled();
  });

  it.each(["claude_local", "codex_local"])("can choose a sign-in environment in Configure before connecting %s", async (adapterType) => {
    settings.get.mockResolvedValue({ defaultEnvironmentId: "no-login" });
    envApi.list.mockResolvedValue([
      { id: "no-login", name: "No browser sign-in", status: "active", driver: "sandbox", config: { provider: "other" } },
      { id: "login-env", name: "Browser sign-in", status: "active", driver: "sandbox", config: { provider: "daytona" } },
    ]);
    envApi.capabilities.mockResolvedValue({ sandboxProviders: { daytona: { supportsLoginPty: true } } });
    api.getAdapterAuthSignal.mockResolvedValue({ status: "missing" });
    await render(adapterType);
    expect(container.textContent).toContain("does not support browser sign-in");
    expect(container.querySelector('select[aria-label="Environment"]')).toBeNull();
    await click("2Configure");
    expect(container.querySelector('button[type="submit"]')).toBeNull();
    expect([...container.querySelectorAll("button")].find(button => button.textContent?.trim() === "Run test")?.disabled).toBe(true);
    await click("Connect model");
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
    await click("2Configure");
    const select = container.querySelector('select[aria-label="Environment"]') as HTMLSelectElement;
    await act(async () => {
      select.value = "login-env";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect(container.querySelector('select[aria-label="Environment"]')).not.toBeNull();
    await click("Connect model");
    await click("Complete subscription login");
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1]).toMatchObject({ defaultEnvironmentId: "login-env", runtimeConfig: { aiConnection: { method: "subscription" } } });
  });
  it("waits for the resolved environment before allowing a credential-mode selection", async () => {
    let resolveEnvironments!: (value: object[]) => void;
    envApi.list.mockImplementationOnce(() => new Promise<object[]>(resolve => { resolveEnvironments = resolve; }));
    await render("codex_local");
    expect(container.textContent).toContain("Loading connection settings");
    expect(container.querySelector('[role="radiogroup"][aria-label="Connection type"]')).toBeNull();
    await act(async () => resolveEnvironments([{ id: "local-1", name: "Local", driver: "local", config: {} }]));
    await settle();
    await click("OpenAIAPI key");
    expect(container.querySelector('[aria-label="API key"]')).not.toBeNull();
    await settle();
    expect(container.querySelector('[aria-label="API key"]')).not.toBeNull();
  });
  it.each([false, true])("selects the Grok environment in Configure (managed-only=%s)", async (managedOnly) => {
    settings.getExperimental.mockResolvedValue({ enableNativeRunner: true, enableManagedSandboxOnly: managedOnly });
    envApi.list.mockResolvedValue([
      { id: "local-1", name: "Local", status: "active", driver: "local", config: {} },
      { id: "grok-sandbox", name: "Grok sandbox", status: "active", driver: "sandbox", config: { provider: "daytona" } },
    ]);
    secrets.listMyUserSecrets.mockResolvedValue([{
      definition: { id: "grok-key", companyId: "company-1", key: "XAI_API_KEY", name: "Grok key", status: "active" },
      secret: { companyId: "company-1", status: "active" },
    }]);
    await render("proprio_runner", "grok");
    expect(container.querySelector('select[aria-label="Environment"]')).toBeNull();
    await click("GrokAPI key");
    await click("Use saved API key");
    const select = container.querySelector('select[aria-label="Environment"]') as HTMLSelectElement;
    expect(select.disabled).toBe(false);
    expect([...select.options].some((option) => option.value === "local-1")).toBe(!managedOnly);
    await act(async () => {
      select.value = "grok-sandbox";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect(container.textContent).toContain("Configure your agent");
    await click("Run test");
    expect(api.testEnvironment).toHaveBeenCalledWith("company-1", "proprio_runner", expect.objectContaining({ environmentId: "grok-sandbox" }));
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].defaultEnvironmentId).toBe("grok-sandbox");
  });
  it.each([false, true])("keeps other native setup links gated when the experiment is disabled (cloud=%s)", async (cloud) => {
    cache.setQueryData(queryKeys.health, { status: "ok", cloud: { managed: cloud, availableHarnesses: cloud ? sampleHarnesses : undefined } });
    settings.getExperimental.mockResolvedValue({ enableNativeRunner: false });
    await render("proprio_runner", "grok");
    expect(container.textContent).toContain("This adapter is unavailable");
    expect(api.hire).not.toHaveBeenCalled();
  });
  it.each([false, true])("restores native Claude setup intent and its connection flow with experiment=false (cloud=%s)", async cloud => {
    cache.setQueryData(queryKeys.health, { status: "ok", cloud: { managed: cloud, availableHarnesses: cloud ? sampleHarnesses : undefined } });
    settings.getExperimental.mockResolvedValue({ enableNativeRunner: false });
    await render("proprio_runner", "claude");
    expect(container.textContent).not.toContain("This adapter is unavailable");
    expect(container.textContent).toContain("Claude Code");
    expect(container.querySelector('[aria-label="Runner"]')).toBeNull();
    expect(container.querySelector("summary")).toBeNull();
    expect(container.textContent).toContain("Connect a model");
    expect(api.hire).not.toHaveBeenCalled();
  });
  it("blocks direct setup links for unsupported Cloud adapters", async () => {
    cache.setQueryData(queryKeys.health, {
      status: "ok",
      cloud: { managed: true, availableHarnesses: sampleHarnesses },
    });
    await render("pi_local");
    expect(container.textContent).toContain("This adapter is unavailable");
    expect(api.hire).not.toHaveBeenCalled();
  });
  it.each([
    ["grok_local", "subscription"], ["grok_local", "api_key"],
    ["proprio_runner", "subscription"], ["proprio_runner", "api_key"],
  ])("configures %s Grok on Cloud with an xAI %s connection", async (adapterType, method) => {
    cache.setQueryData(queryKeys.health, {
      status: "ok",
      cloud: { managed: true, availableHarnesses: sampleHarnesses },
    });
    envApi.list.mockResolvedValue([
      { id: "sandbox-1", name: "Proprio Cloud", driver: "sandbox", config: { provider: "daytona" } },
    ]);
    envApi.capabilities.mockResolvedValue({
      sandboxProviders: { daytona: { supportsLoginPty: true } },
    });
    settings.get.mockResolvedValue({ defaultEnvironmentId: "sandbox-1" });
    settings.getExperimental.mockResolvedValue({ enableManagedSandboxOnly: true, enableNativeRunner: true });
    api.getAdapterAuthSignal.mockResolvedValue({ status: "missing" });
    api.testEnvironment.mockResolvedValue({ ...pass, adapterType, setupVerificationProof: "synthetic-setup-runner-proof" });
    await render(adapterType, "grok");
    expect(container.textContent).toContain("Connect a model");
    expect(container.textContent).not.toContain("Connect Atlas to Grok");
    if (method === "subscription") {
      await click("GrokSubscription");
      await click("Complete subscription login");
    } else {
      await click("GrokAPI key");
      await fill("API key", "example-test-secret");
      await click("Connect");
      expect(managedApi.create).toHaveBeenCalledWith("company-1", expect.objectContaining({
        provider: "xai", method: "api_key", apiKey: "example-test-secret",
      }));
    }
    const model = adapterType === "proprio_runner" ? "grok-4.7" : "grok-code-fast-1";
    await fill("Model", model);
    await click("Run test");
    const binding = { provider: "xai", method, mode: "responsible_user" };
    expect(api.testEnvironment).toHaveBeenLastCalledWith("company-1", adapterType, expect.objectContaining({
      environmentId: "sandbox-1",
      adapterConfig: expect.objectContaining({ model, ...(adapterType === "proprio_runner" ? { provider: "acpx", acpxAgent: "grok", acpxPermissionMode: "approve-all" } : {}) }),
      aiConnection: binding,
      testCredentials: {},
    }));
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledTimes(1);
    expect(api.hire.mock.calls[0][1]).toMatchObject({
      adapterType,
      defaultEnvironmentId: "sandbox-1",
      adapterConfig: { model, ...(adapterType === "proprio_runner" ? { provider: "acpx", acpxAgent: "grok", acpxPermissionMode: "approve-all" } : {}) },
      runtimeConfig: { aiConnection: binding, heartbeat: { enabled: false } },
    });
    expect(JSON.stringify(api.testEnvironment.mock.calls)).not.toContain("example-test-secret");
    expect(JSON.stringify(api.hire.mock.calls)).not.toContain("example-test-secret");
    expect(container.textContent).toContain("Your agent is ready");
  });
  it("sends Cursor Cloud repo/ref and transient API key, then saves an organization secret", async () => {
    await render("cursor_cloud");
    expect(container.querySelector('[aria-label="Model"]')).toBeNull();
    expect(container.querySelector('[aria-label="Thinking effort"]')).toBeNull();
    await fill("GitHub repository", "https://github.com/groktopus/proprio");
    await fill("Branch", "master");
    await fill("CURSOR_API_KEY", "cursor-test-key");
    await click("Run test");
    expect(api.testEnvironment.mock.calls[0][2]).toMatchObject({
      adapterConfig: { repoUrl: "https://github.com/groktopus/proprio", repoStartingRef: "master" },
      testCredentials: { CURSOR_API_KEY: "cursor-test-key" },
    });
    expect(secrets.create).not.toHaveBeenCalled();
    await click("Finish setup");
    expect(api.hire).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Run Test again using the saved credentials");
    expect(api.testEnvironment).toHaveBeenCalledTimes(2);
    expect([...container.querySelectorAll("button")].find(button => button.textContent?.trim() === "Run test")?.disabled).toBe(false);
    await click("Run test");
    expect(api.testEnvironment).toHaveBeenCalledTimes(3);
    expect(api.testEnvironment.mock.calls[2][2].testCredentials).toEqual({});
    expect(container.textContent).not.toContain("Run Test again before hiring");
    await click("Finish setup");
    expect(container.textContent).toContain("Your agent is ready");
    const config = api.hire.mock.calls[0][1].adapterConfig;
    expect(config).toMatchObject({ repoUrl: "https://github.com/groktopus/proprio", repoStartingRef: "master", env: {
      CURSOR_API_KEY: { type: "secret_ref", secretId: "org-secret-1", version: "latest" },
    } });
    expect(config).not.toHaveProperty("repository");
    expect(config).not.toHaveProperty("branch");
    expect(JSON.stringify(config)).not.toContain("cursor-test-key");
    expect(secrets.create).toHaveBeenCalledWith("company-1", expect.objectContaining({ value: "cursor-test-key" }));
  });
  it("configures native Cursor Cloud with an exact model and a saved cloud key through ordinary setup", async () => {
    api.testEnvironment.mockResolvedValue({
      adapterType: "proprio_runner", status: "warn", testedAt: "2026-09-07T00:00:00Z",
      verification: { performed: "account_model", backend: "proprio", outcome: "warning" },
      checks: [
        { code: "cursor_cloud_account_ready", level: "info", message: "The account can read its model catalog." },
        { code: "cursor_cloud_model_identity_unverified", level: "warn", message: "The provider does not attest the effective model." },
      ],
    });
    await render("proprio_runner", "cursor_cloud");
    expect(container.querySelector('[aria-label="Model"]')).toBeTruthy();
    await fill("GitHub repository", "https://github.com/acme/repo");
    await fill("Branch", "feature");
    await fill("CURSOR_API_KEY", "native-cursor-test-key");
    await fill("Model", "caller-custom-model");
    await click("Run test");
    expect(api.testEnvironment).toHaveBeenLastCalledWith("company-1", "proprio_runner", expect.objectContaining({
      adapterConfig: expect.objectContaining({ provider: "cursor_cloud", model: "caller-custom-model", repoUrl: "https://github.com/acme/repo", repoStartingRef: "feature" }),
      testCredentials: { CURSOR_API_KEY: "native-cursor-test-key" },
    }));
    await click("Finish setup");
    expect(api.testEnvironment).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain("Run Test again before hiring");
    expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({ adapterType: "proprio_runner",
      adapterConfig: expect.objectContaining({ provider: "cursor_cloud", model: "caller-custom-model", env: { CURSOR_API_KEY: { type: "secret_ref", secretId: "org-secret-1", version: "latest" } } }),
    }));
    expect(JSON.stringify(api.hire.mock.calls)).not.toContain("native-cursor-test-key");
  });
  it("preserves a saved Cursor Cloud runner choice through test and finish", async () => {
    api.testEnvironment.mockResolvedValue({
      adapterType: "proprio_runner", status: "warn", testedAt: "2026-09-07T00:00:00Z",
      verification: { performed: "account_model", backend: "proprio", outcome: "warning" },
      checks: [{ code: "cursor_cloud_account_ready", level: "info", message: "The account can read its model catalog." }],
    });
    adapterApi.list.mockImplementation(async () => state.adapters.map((adapter: any) => adapter.type === "cursor_cloud"
      ? { ...adapter, supportedRunners: ["legacy", "proprio"], defaultRunner: "legacy" } : adapter));
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "cursor_cloud", runner: "proprio" });
    await renderCurrentParams();
    expect(container.querySelector('[aria-label="Runner"]')).toBeNull();
    await settle();
    await fill("GitHub repository", "https://github.com/acme/repo");
    await fill("Branch", "feature");
    await fill("CURSOR_API_KEY", "ordinary-cursor-test-key");
    await fill("Model", "caller-custom-model");
    await click("Run test");
    expect(api.testEnvironment).toHaveBeenLastCalledWith("company-1", "cursor_cloud", expect.objectContaining({
      runner: "proprio", adapterConfig: expect.objectContaining({ model: "caller-custom-model" }),
    }));
    await click("Finish setup");
    expect(api.testEnvironment).toHaveBeenCalledTimes(2);
    expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({ adapterType: "cursor_cloud", runner: "proprio" }));
    expect(JSON.stringify(api.hire.mock.calls)).not.toContain("ordinary-cursor-test-key");
  });
  it("does not treat an unrelated Cursor Cloud warning as lifecycle readiness", async () => {
    api.testEnvironment.mockResolvedValue({
      adapterType: "proprio_runner", status: "warn", testedAt: "2026-09-07T00:00:00Z",
      verification: { performed: "account_model", backend: "proprio", outcome: "warning" },
      checks: [
        { code: "cursor_cloud_account_ready", level: "warn", message: "Account readiness was not confirmed." },
        { code: "cursor_cloud_model_identity_unverified", level: "warn", message: "The provider does not attest the effective model." },
      ],
    });
    await render("proprio_runner", "cursor_cloud");
    await fill("GitHub repository", "https://github.com/acme/repo");
    await fill("CURSOR_API_KEY", "native-cursor-test-key");
    await fill("Model", "caller-custom-model");
    await click("Finish setup");
    expect(api.hire).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Credentials were saved. Run Test again using the saved credentials before hiring.");
  });
  it("lets a pool-backed native setup finish while retaining lifecycle verification", async () => {
    const id = "00000000-0000-4000-8000-000000000098";
    const pool = { mode: "router", connectionId: "00000000-0000-4000-8000-000000000099" };
    const draft = {
      id, companyId: "company-1", name: "Atlas", role: "general", adapterType: "proprio_runner",
      adapterConfig: { provider: "codex", model: "gpt-5.6" }, runtimeConfig: { aiConnection: pool },
      lifecycleState: "paused", pauseReason: "setup", defaultEnvironmentId: null, status: "paused",
    };
    state.params = new URLSearchParams({
      name: "Atlas", adapterType: "proprio_runner", runnerProvider: "codex", runner: "proprio", setupAgentId: id,
    });
    api.get.mockResolvedValue(draft);
    api.testEnvironment.mockResolvedValue({
      adapterType: "proprio_runner", status: "warn", testedAt: "2026-09-07T00:00:00Z",
      verification: { performed: "pool_readiness", backend: "proprio", outcome: "not_run" },
      checks: [{ code: "ai_connection_pool_task_test_required", level: "warn", message: "Lifecycle verifies a selected member." }],
    });
    await renderCurrentParams();
    await click("Run test");
    expect(api.testEnvironment).toHaveBeenCalledWith("company-1", "proprio_runner", expect.objectContaining({ aiConnection: pool }));
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({
      setupAgentId: id, runtimeConfig: expect.objectContaining({ aiConnection: pool }),
    }));
    expect(api.hire.mock.calls[0][1]).not.toHaveProperty("setupVerificationProof");
  });
  it("surfaces a stale backend verification response after pool setup", async () => {
    const id = "00000000-0000-4000-8000-000000000097";
    const pool = { mode: "router", connectionId: "00000000-0000-4000-8000-000000000099" };
    const draft = {
      id, companyId: "company-1", name: "Atlas", role: "general", adapterType: "proprio_runner",
      adapterConfig: { provider: "codex", model: "gpt-5.6" }, runtimeConfig: { aiConnection: pool },
      lifecycleState: "paused", pauseReason: "setup", defaultEnvironmentId: null, status: "paused",
    };
    state.params = new URLSearchParams({
      name: "Atlas", adapterType: "proprio_runner", runnerProvider: "codex", runner: "proprio", setupAgentId: id,
    });
    api.get.mockResolvedValue(draft);
    api.testEnvironment.mockResolvedValue({
      adapterType: "proprio_runner", status: "warn", testedAt: "2026-09-07T00:00:00Z",
      verification: { performed: "pool_readiness", backend: "proprio", outcome: "not_run" },
      checks: [{ code: "ai_connection_pool_task_test_required", level: "warn", message: "Lifecycle verifies a selected member." }],
    });
    api.hire.mockRejectedValueOnce(new ApiError("stale runner selection", 409, {
      error: "Conflict", details: { code: "agent_setup_runner_verification_stale" },
    }));
    await renderCurrentParams();
    await click("Run test");
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("The runner selection changed since the test.");
    expect(container.textContent).not.toContain("Your agent is ready");
  });
  it("requires a new Cursor Cloud key even when organization and personal keys exist", async () => {
    secrets.list.mockResolvedValue([{ id: "existing", key: "CURSOR_API_KEY", name: "Cursor", status: "active" }]);
    secrets.listMyUserSecrets.mockResolvedValue([{ definition: { key: "CURSOR_API_KEY" }, secret: { id: "personal-key" } }]);
    await render("cursor_cloud");
    expect(container.textContent).not.toContain("Or use an organization secret");
    await fill("GitHub repository", "https://github.com/example/repo");
    await click("Finish setup");
    expect(api.hire).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Enter a Cursor API key");
    await fill("CURSOR_API_KEY", "new-cursor-key");
    await click("Finish setup");
    expect(secrets.create).toHaveBeenCalledWith("company-1", expect.objectContaining({ value: "new-cursor-key" }));
    expect(api.hire).not.toHaveBeenCalled();
    await click("Run test");
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].adapterConfig.env.CURSOR_API_KEY).toMatchObject({ type: "secret_ref", secretId: "org-secret-1" });
  });
  it.each([
    ["cursor", "CURSOR_API_KEY"],
    ["gemini_local", "GEMINI_API_KEY"],
    ["hermes_local", "OPENROUTER_API_KEY"],
  ])("provides %s credentials to tests and stores only a secret reference", async (adapter, key) => {
    await render(adapter);
    await fill(key, "adapter-test-key");
    await click("Finish setup");
    expect(api.testEnvironment.mock.calls[0][2].testCredentials).toEqual({ [key]: "adapter-test-key" });
    expect(api.hire).toHaveBeenCalledTimes(1);
    expect(api.hire.mock.calls[0][1].adapterConfig.env[key]).toMatchObject({ type: "secret_ref", secretId: "org-secret-1" });
    expect(container.querySelector('[aria-label="Thinking effort"]')).toBeNull();
  });
  it("offers native Kimi separately from the existing legacy Kimi under a qualified release fixture", async () => {
    const profile = PROPRIO_RUNNER_ACPX_PROFILES.find(entry => entry.value === "kimi") as { qualified: boolean };
    const previousQualified = profile.qualified;
    profile.qualified = true;
    try {
      const setupId = "00000000-0000-4000-8000-000000000094";
      state.params = new URLSearchParams({ name: "Atlas", adapterType: "process", setupAgentId: setupId });
      api.get.mockResolvedValue({ id: setupId, companyId: "company-1", name: "Atlas", adapterType: "process", adapterConfig: {}, runtimeConfig: {}, metadata: { setupAdapterPending: true }, pauseReason: "setup", status: "paused" });
      await renderCurrentParams();
      await settle();
      expect(document.querySelector('input[name="new-agent-adapter"][value="kimi_local"]')).not.toBeNull();
      const native = document.querySelector<HTMLInputElement>('input[name="new-agent-adapter"][value="kimi_runtime"]');
      expect(native).not.toBeNull();
      await act(async () => native!.click());
      await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "Configure agent")!.click());
      await settle();
      expect(api.update).toHaveBeenCalledWith(setupId, expect.objectContaining({ adapterType: "proprio_runner", adapterConfig: { provider: "acpx", acpxAgent: "kimi" } }), "company-1");
      expect(state.navigate).toHaveBeenLastCalledWith(expect.stringContaining("runnerProvider=kimi"), { replace: true });
    } finally { profile.qualified = previousQualified; }
  });

  it("keeps an unqualified native Kimi declaration behind qualification", async () => {
    const profile = PROPRIO_RUNNER_ACPX_PROFILES.find(entry => entry.value === "kimi") as { qualified: boolean };
    const previousQualified = profile.qualified;
    try {
      profile.qualified = false;
      await render("proprio_runner", "kimi");
      await fill("KIMI_API_KEY", "kimi-test-key");
      await fill("Model", "explicit-kimi-model");
      await click("Finish setup");
      expect(api.testEnvironment).not.toHaveBeenCalled();
      expect(api.hire).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Kimi Code is not enabled for production");
    } finally { profile.qualified = previousQualified; }
  });

  it("saves and reopens native Kimi with its exact model and one organization secret under a qualified release fixture", async () => {
    const profile = PROPRIO_RUNNER_ACPX_PROFILES.find(entry => entry.value === "kimi") as { qualified: boolean };
    const previousQualified = profile.qualified;
    profile.qualified = true;
    try {
      await render("proprio_runner", "kimi");
      expect(container.querySelector('[aria-label="Kimi API model name"]')).toBeNull();
      await click("Run test");
      expect(api.testEnvironment).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Enter the exact Kimi model ID");
      await fill("Model", "explicit-unlisted-kimi-model");
      await fill("KIMI_API_KEY", "kimi-test-key");
      await click("Run test");
      expect(api.testEnvironment).toHaveBeenLastCalledWith("company-1", "proprio_runner", expect.objectContaining({
        adapterConfig: expect.objectContaining({ provider: "acpx", acpxAgent: "kimi", model: "explicit-unlisted-kimi-model" }),
        testCredentials: { KIMI_API_KEY: "kimi-test-key" },
      }));
      await click("Save & exit");
      const setupId = api.create.mock.calls[0][1].setupId;
      expect(api.update.mock.calls.at(-1)![1].adapterConfig).toMatchObject({
        provider: "acpx", acpxAgent: "kimi", model: "explicit-unlisted-kimi-model",
        env: { KIMI_API_KEY: { type: "secret_ref", secretId: "org-secret-1" } },
      });
      await act(async () => root.render(null));
      cache.clear();
      state.params = new URLSearchParams({ name: "Atlas", adapterType: "proprio_runner", runnerProvider: "kimi", setupAgentId: setupId });
      await renderCurrentParams();
      await settle();
      expect((container.querySelector('[aria-label="Model"]') as HTMLInputElement).value).toBe("explicit-unlisted-kimi-model");
      expect(container.querySelector('[aria-label="KIMI_API_KEY"]')?.getAttribute("placeholder")).toBe("Using saved key");
      await click("Finish setup");
      expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({
        adapterType: "proprio_runner", adapterConfig: expect.objectContaining({ provider: "acpx", acpxAgent: "kimi", model: "explicit-unlisted-kimi-model" }),
      }));
      expect(secrets.create).toHaveBeenCalledTimes(1);
    } finally { profile.qualified = previousQualified; }
  });

  it("defines a Kimi API model without overriding it with a CLI model alias", async () => {
    await render("kimi_local");
    await fill("KIMI_MODEL_API_KEY", "kimi-test-key");
    await click("Run test");
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Enter the Kimi API model name");
    await fill("Kimi API model name", "kimi-for-coding");
    await fill("Kimi API base URL", "https://api.kimi.com/coding/v1");
    const persist = api.update.getMockImplementation()!;
    api.update.mockImplementationOnce(async (...args) => {
      const saved = await persist(...args);
      return { ...saved, adapterConfig: { ...saved.adapterConfig, env: Object.fromEntries(
        Object.entries(saved.adapterConfig.env).map(([key, binding]) => [key,
          (binding as { type: string }).type === "plain" ? { type: "plain", value: "***REDACTED***" } : binding]),
      ) } };
    });
    await click("Finish setup");
    const config = api.hire.mock.calls[0][1].adapterConfig;
    expect(config).not.toHaveProperty("model");
    expect(config.env).toMatchObject({
      KIMI_MODEL_NAME: { type: "plain", value: "kimi-for-coding" },
      KIMI_MODEL_PROVIDER_TYPE: { type: "plain", value: "kimi" },
      KIMI_MODEL_BASE_URL: { type: "plain", value: "https://api.kimi.com/coding/v1" },
      KIMI_MODEL_API_KEY: { type: "secret_ref", secretId: "org-secret-1" },
    });
  });
  it("restores saved Kimi API settings even when the API redacts plain environment values", async () => {
    await render("kimi_local");
    await fill("KIMI_MODEL_API_KEY", "kimi-test-key");
    await fill("Kimi API model name", "kimi-for-coding");
    await act(async () => {
      const protocol = container.querySelector('[aria-label="Kimi API protocol"]') as HTMLSelectElement;
      protocol.value = "openai";
      protocol.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await fill("Kimi API base URL", "https://kimi.example.test/v1");
    await click("Save & exit");
    const setupId = api.create.mock.calls[0][1].setupId;
    const get = api.get.getMockImplementation()!;
    api.get.mockImplementation(async (...args) => {
      const saved = await get(...args);
      return { ...saved, adapterConfig: { ...saved.adapterConfig, env: Object.fromEntries(
        Object.entries(saved.adapterConfig.env).map(([key, binding]) => [key,
          (binding as { type: string }).type === "plain" ? { type: "plain", value: "***REDACTED***" } : binding]),
      ) } };
    });
    await act(async () => root.render(null));
    cache.clear();
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "kimi_local", setupAgentId: setupId });
    await renderCurrentParams();
    await settle();
    expect((container.querySelector('[aria-label="Kimi API model name"]') as HTMLInputElement).value).toBe("kimi-for-coding");
    expect((container.querySelector('[aria-label="Kimi API protocol"]') as HTMLSelectElement).value).toBe("openai");
    await click("Save & exit");
    expect(api.update.mock.calls.at(-1)![1].adapterConfig.env).toMatchObject({
      KIMI_MODEL_NAME: { type: "plain", value: "kimi-for-coding" },
      KIMI_MODEL_PROVIDER_TYPE: { type: "plain", value: "openai" },
      KIMI_MODEL_BASE_URL: { type: "plain", value: "https://kimi.example.test/v1" },
    });
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].adapterConfig.env).toMatchObject({ KIMI_MODEL_NAME: { type: "plain", value: "kimi-for-coding" } });
    expect(secrets.create).toHaveBeenCalledTimes(1);
  });

  it("configures Hermes Gateway URL and its top-level secret reference", async () => {
    await render("hermes_gateway");
    expect(container.querySelector('[aria-label="Model"]')).toBeNull();
    await fill("Hermes API base URL", "https://hermes.example.com");
    await fill("API_SERVER_KEY", "hermes-test-key");
    await click("Finish setup");
    expect(api.testEnvironment.mock.calls[0][2]).toMatchObject({
      adapterConfig: { apiBaseUrl: "https://hermes.example.com" },
      testCredentials: { API_SERVER_KEY: "hermes-test-key" },
    });
    expect(api.hire.mock.calls[0][1].adapterConfig.apiKey).toMatchObject({ type: "secret_ref", secretId: "org-secret-1" });
    expect(JSON.stringify(api.hire.mock.calls)).not.toContain("hermes-test-key");
  });
  it("uses the shared Grok connection flow and hides ignored Kimi and OpenCode effort controls", async () => {
    await render("grok_local");
    expect(container.textContent).toContain("Connect a model");
    expect(container.textContent).not.toContain("Connect Atlas to Grok");
    await render("opencode_local");
    expect(container.querySelector('[aria-label="Thinking effort"]')).toBeNull();
  });
  it("restores confirmation on refresh without hiring again", async () => {
    api.get.mockResolvedValue({
      id: "saved-agent",
      companyId: "company-1",
      name: "Atlas",
      adapterType: "pi_local",
      adapterConfig: { model: "openrouter/anthropic/claude-sonnet-4.6" },
      status: "idle",
    });
    state.params = new URLSearchParams({
      name: "Atlas",
      adapterType: "pi_local",
      createdAgentId: "saved-agent",
    });
    await renderCurrentParams();
    expect(container.textContent).toContain("Your agent is ready");
    expect(container.textContent).not.toContain("Finish setup");
    expect(api.hire).not.toHaveBeenCalled();
    await click("Assign Atlas a Task");
    expect(state.openNewIssue).toHaveBeenCalledWith({
      assigneeAgentId: "saved-agent",
      status: "todo",
    });
  });
  it.each(["preparing", "verifying"] as const)("waits for actual %s completion and hands the current agent to the task composer", async phase => {
    const id = "00000000-0000-4000-8000-000000000094";
    const draft = { id, companyId: "company-1", name: "Atlas", role: "general", adapterType: "pi_local",
      adapterConfig: { model: "openrouter/anthropic/claude-sonnet-4.6" }, runtimeConfig: {},
      lifecycleState: "paused", lifecycleVersion: 1, pauseReason: "setup" as string | null, status: "paused" };
    let serverAgent = draft;
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "pi_local", setupAgentId: id });
    api.get.mockImplementation(async () => serverAgent);
    // Keep the roster stale to reproduce the composer warning after activation.
    api.list.mockResolvedValue([draft]);
    api.hire.mockImplementation(async () => {
      serverAgent = { ...draft, lifecycleState: phase, lifecycleVersion: 2, pauseReason: null, status: "paused" };
      return { agent: serverAgent };
    });
    await renderCurrentParams();
    await click("Finish setup");
    expect(container.textContent).toContain("Finishing agent setup");
    expect(container.textContent).not.toContain("Your agent is ready");
    expect([...container.querySelectorAll("button")].find(button => button.textContent?.trim() === "Assign Atlas a Task")?.disabled).toBe(true);
    serverAgent = { ...draft, lifecycleState: "ready", lifecycleVersion: 3, pauseReason: null, status: "idle" };
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_100)); });
    await settle();
    expect(container.textContent).toContain("Your agent is ready");
    state.openNewIssue.mockImplementationOnce(() => {
      expect(cache.getQueryData(queryKeys.agents.list("company-1"))).toEqual([
        expect.objectContaining({ id, status: "idle", pauseReason: null, lifecycleState: "ready", lifecycleVersion: 3 }),
      ]);
    });
    await click("Assign Atlas a Task");
    expect(state.openNewIssue).toHaveBeenCalledWith({ assigneeAgentId: id, status: "todo" });
    expect(api.hire).toHaveBeenCalledOnce();
  });
  it.each(["manual", "import"])("keeps a genuinely %s-paused agent unavailable for first-task assignment", async pauseReason => {
    const id = "00000000-0000-4000-8000-000000000095";
    api.get.mockResolvedValue({ id, companyId: "company-1", name: "Atlas", adapterType: "pi_local", adapterConfig: {}, runtimeConfig: {},
      lifecycleState: "paused", lifecycleVersion: 3, pauseReason, status: "paused" });
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "pi_local", createdAgentId: id });
    await renderCurrentParams();
    expect(container.textContent).toContain("Your agent is paused");
    expect(container.textContent).not.toContain("Your agent is ready");
    await click("Assign Atlas a Task");
    expect(state.openNewIssue).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
  });
  it("does not advance connection after a timed-out provider probe", async () => {
    api.testEnvironment.mockResolvedValue({
      ...pass,
      status: "warn",
      checks: [
        {
          code: "claude_hello_probe_timed_out",
          level: "warn",
          message: "Claude hello probe timed out.",
        },
      ],
    });
    await render("claude_local");
    await connect("Claude");
    expect(container.textContent).toContain("Claude hello probe timed out.");
    expect(container.textContent).not.toContain("Finish setup");
    expect(api.hire).not.toHaveBeenCalled();
  });

  it.each(["claude_local", "codex_local"])(
    "connects %s, creates once, and assigns a task",
    async (adapter) => {
      await render(adapter);
      await connect(adapter === "claude_local" ? "Claude" : "OpenAI");
      expect(api.testEnvironment).toHaveBeenCalledWith(
        "company-1",
        adapter,
        expect.objectContaining({ environmentId: "local-1" }),
      );
      await click("Finish setup");
      expect(api.hire).toHaveBeenCalledTimes(1);
      expect(api.hire.mock.calls[0][1]).toMatchObject({
        name: "Atlas",
        adapterType: adapter,
        reportsTo: "ceo",
        runtimeConfig: { heartbeat: { enabled: false } },
      });
      expect(container.textContent).toContain("Your agent is ready");
      await click("Assign Atlas a Task");
      expect(state.openNewIssue).toHaveBeenCalledWith({
        assigneeAgentId: api.create.mock.calls[0][1].setupId,
        status: "todo",
      });
    },
  );
  it.each([
    ["claude_local", "claude", "Claude", "ANTHROPIC_API_KEY"],
    ["codex_local", "codex", "OpenAI", "OPENAI_API_KEY"],
    ["proprio_runner", "claude", "Claude", "ANTHROPIC_API_KEY"],
    ["proprio_runner", "codex", "OpenAI", "OPENAI_API_KEY"],
  ])("stores %s %s as a reusable connection before hiring", async (adapter, runner, provider, key) => {
    await render(adapter, runner);
    await click(provider + "API key");
    await fill("API key", "connection-key");
    await click("Connect");
    const binding = { provider: key === "ANTHROPIC_API_KEY" ? "anthropic" : "openai", method: "api_key", mode: "responsible_user" };
    expect(managedApi.create).toHaveBeenCalledWith("company-1", expect.objectContaining({ apiKey: "connection-key", provider: binding.provider }));
    expect(api.testEnvironment.mock.calls[0][2].testCredentials).toEqual({});
    expect(api.testEnvironment.mock.calls[0][2].aiConnection).toEqual(binding);
    expect(container.textContent).toContain("Configure your agent");
    expect(container.querySelector('[role="combobox"][aria-label="Connection"]')).toBeNull();
    expect(secrets.createUserSecretDefinition).not.toHaveBeenCalled();
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].runtimeConfig.aiConnection).toEqual(binding);
    expect(managedApi.create).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(api.hire.mock.calls)).not.toContain("connection-key");
  });
  it.each([
    ["claude_local", "claude", "Claude", "ANTHROPIC_API_KEY"],
    ["codex_local", "codex", "OpenAI", "OPENAI_API_KEY"],
    ["proprio_runner", "claude", "Claude", "ANTHROPIC_API_KEY"],
    ["proprio_runner", "codex", "OpenAI", "OPENAI_API_KEY"],
  ])("defaults %s %s to a saved key and preserves its reference through hire", async (adapter, runner, provider, key) => {
    secrets.listMyUserSecrets.mockResolvedValue([{
      definition: { id: "existing-key", companyId: "company-1", key, name: "Existing key", status: "active" },
      secret: { companyId: "company-1", status: "active" },
    }]);
    await render(adapter, runner);
    await click(provider + "API key");
    expect((container.querySelector("select[aria-label='Saved API key']") as HTMLSelectElement).value).toBe("user:existing-key");
    await click("Use saved API key");
    const binding = { type: "user_secret_ref", key, version: "latest" };
    expect(api.testEnvironment.mock.calls[0][2].adapterConfig.env[key]).toEqual(binding);
    expect(api.testEnvironment.mock.calls[0][2].testCredentials).toEqual({});
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].adapterConfig.env[key]).toEqual(binding);
    expect(secrets.createUserSecretDefinition).not.toHaveBeenCalled();
    expect(secrets.createMyUserSecret).not.toHaveBeenCalled();
    expect(secrets.rotateMyUserSecret).not.toHaveBeenCalled();
  });
  it.each(["codex_local", "proprio_runner"])("keeps a saved connection chosen in Connect when hiring %s", async (adapter) => {
    await render(adapter, "codex");
    managedApi.list.mockResolvedValue({
      currentUserId: "user-1",
      connections: [{
        id: "00000000-0000-4000-8000-000000000021", grantId: "00000000-0000-4000-8000-000000000022", companyId: "company-1",
        provider: "openrouter", method: "api_key", name: "Company OpenRouter",
        ownership: "shared", isDefault: false, status: "connected",
        routing: { kind: "openrouter", protocol: "responses", auth: "bearer", models: [] },
      }],
    } as any);
    await click("AdvancedCustom Gateway");
    const picker = container.querySelector('[role="combobox"][aria-label="Connection"]')!;
    await act(async () => picker.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    await settle();
    const option = [...document.querySelectorAll('[role="option"]')].find(node => node.textContent?.includes("Company OpenRouter")) as HTMLElement;
    expect(option).toBeTruthy();
    await act(async () => option.click());
    await settle();
    await click("Use connection");
    expect(container.textContent).toContain("Configure your agent");
    expect(container.querySelector('[role="combobox"][aria-label="Connection"]')).toBeNull();
    await click("Run test");
    const binding = { provider: "openrouter", method: "api_key", mode: "shared", connectionId: "00000000-0000-4000-8000-000000000021", grantId: "00000000-0000-4000-8000-000000000022" };
    expect(api.testEnvironment.mock.calls[0][2].aiConnection).toEqual(binding);
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].runtimeConfig.aiConnection).toEqual(binding);
  });
  it("requires the current connection choice to connect before Configure can save it", async () => {
    await render("codex_local");
    managedApi.list.mockResolvedValue({ currentUserId: "user-1", connections: [{
      id: "00000000-0000-4000-8000-000000000021", grantId: "00000000-0000-4000-8000-000000000022", companyId: "company-1",
      provider: "openrouter", method: "api_key", name: "Company OpenRouter", ownership: "shared", isDefault: false, status: "connected",
      routing: { kind: "openrouter", protocol: "responses", auth: "bearer", models: [] },
    }] } as any);
    await click("AdvancedCustom Gateway");
    const picker = container.querySelector('[role="combobox"][aria-label="Connection"]')!;
    await act(async () => picker.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    await settle();
    const option = [...document.querySelectorAll('[role="option"]')].find(node => node.textContent?.includes("Company OpenRouter")) as HTMLElement;
    await act(async () => option.click());
    await settle();
    await click("2Configure");
    expect(container.textContent).not.toContain("Finish setup");
    expect(api.hire).not.toHaveBeenCalled();
    await click("Connect model");
    await click("OpenAIAPI key");
    await fill("API key", "new-api-credential");
    await click("2Configure");
    expect(container.textContent).not.toContain("Finish setup");
    expect(api.testEnvironment).not.toHaveBeenCalled();
    await click("Connect model");
    await click("OpenAIAPI key");
    await fill("API key", "new-api-credential");
    await click("Connect");
    await click("Connection");
    await click("2Configure");
    expect(container.textContent).not.toContain("Finish setup");
    await click("Connect model");
    await click("OpenAIAPI key");
    await fill("API key", "new-api-credential");
    await click("Connect");
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].runtimeConfig.aiConnection).toEqual({ provider: "openai", method: "api_key", mode: "responsible_user" });
  });
  it.each(["pi_local"])(
    "persists %s OpenRouter credentials only as a secret reference",
    async (adapter) => {
      await render(adapter);
      await fill("Model", "openrouter/anthropic/claude-sonnet-4.6");
      await fill("OPENROUTER_API_KEY", "example-test-secret");
      await click("Run test");
      expect(secrets.rotateMyUserSecret).not.toHaveBeenCalled();
      expect(secrets.createMyUserSecret).not.toHaveBeenCalled();
      expect(api.testEnvironment.mock.calls[0][2].testCredentials).toEqual({ OPENROUTER_API_KEY: "example-test-secret" });
      await click("Finish setup");
      expect(api.hire).not.toHaveBeenCalled();
      await click("Run test");
      await click("Finish setup");
      expect(api.hire.mock.calls[0][1].adapterConfig.env.OPENROUTER_API_KEY).toEqual({
        type: "secret_ref",
        secretId: "org-secret-1",
        version: "latest",
      });
      expect(secrets.create).toHaveBeenCalledWith(
        "company-1", expect.objectContaining({ value: "example-test-secret" }),
      );
      expect(JSON.stringify(api.hire.mock.calls)).not.toContain(
        "example-test-secret",
      );
      expect(secrets.create).toHaveBeenCalledTimes(1);
    },
  );
  it("resumes an empty native Pi draft with account selection and exact thinking controls", async () => {
    const id = "00000000-0000-4000-8000-000000000093";
    settings.getExperimental.mockResolvedValue({ enableNativeRunner: false });
    state.params = new URLSearchParams({ name: "Pi", adapterType: "pi_local", setupAgentId: id });
    state.adapters = state.adapters.map((adapter: any) => adapter.type === "pi_local"
      ? { ...adapter, supportedRunners: ["proprio", "legacy"], defaultRunner: "proprio" } : adapter);
    api.get.mockResolvedValue({ id, companyId: "company-1", name: "Pi", adapterType: "proprio_runner", adapterConfig: { provider: "acpx", acpxAgent: "pi", model: "", piThinkingLevel: "max" }, runtimeConfig: {}, pauseReason: "setup", status: "paused" });
    await renderCurrentParams();
    await settle();
    expect(container.querySelector('[role="combobox"][aria-label="Connection"]')).not.toBeNull();
    expect((container.querySelector('[aria-label="Model"]') as HTMLInputElement).value).toBe("");
    const thinking = container.querySelector('[aria-label="Thinking effort"]') as HTMLSelectElement;
    expect(thinking.value).toBe("max");
    expect([...thinking.options].map(option => option.value)).toEqual(["", "off", "low", "high", "max"]);
    expect(container.querySelector('[aria-label="OPENROUTER_API_KEY"]')).toBeNull();
  });

  it.each(["auto", "legacy"] as const)("keeps OpenCode %s selection consistent between testing and hiring", async runner => {
    settings.getExperimental.mockResolvedValue({ enableNativeRunner: false });
    state.adapters = state.adapters.map((adapter: any) => adapter.type === "opencode_local"
      ? { ...adapter, supportedRunners: ["proprio", "legacy"], defaultRunner: "proprio" } : adapter);
    state.params = new URLSearchParams({ name: "Atlas", adapterType: "opencode_local", ...(runner === "legacy" ? { runner } : {}) });
    await renderCurrentParams();
    const model = "openrouter/anthropic/claude-sonnet-4.6";
    await fill("Model", model);
    expect(container.querySelector('[aria-label="Runner"]')).toBeNull();
    await click("Run test");
    await click("Finish setup");
    expect(api.testEnvironment).toHaveBeenCalledWith("company-1", "opencode_local", expect.objectContaining({ adapterConfig: expect.objectContaining({ model }), ...(runner === "legacy" ? { runner } : {}) }));
    expect(api.hire).toHaveBeenCalledWith("company-1", expect.objectContaining({ adapterType: "opencode_local", adapterConfig: expect.objectContaining({ model }), ...(runner === "legacy" ? { runner } : {}) }));
    if (runner === "auto") expect(api.hire.mock.calls[0][1]).not.toHaveProperty("runner");
  });

  it("retains automatic OpenCode selection while the first draft request is in flight", async () => {
    let release!: () => void;
    const originalCreate = api.create.getMockImplementation()!;
    api.create.mockImplementation(async (...args) => {
      await new Promise<void>(resolve => { release = resolve; });
      return originalCreate(...args);
    });
    await render("opencode_local");
    const url = state.navigate.mock.calls[0][0] as string;
    state.params = new URLSearchParams(url.split("?")[1]);
    expect(state.params.get("runner")).toBe("auto");
    await renderCurrentParams();
    expect(api.create).toHaveBeenCalledOnce();
    await act(async () => release());
    await settle();
    expect(api.create.mock.calls[0][1].runner).toBe("auto");
    expect(api.create).toHaveBeenCalledOnce();
  });

  it.each(["opencode_local", "proprio_runner"])("resumes OpenCode's saved %s setup after a default change", async adapterType => {
    const id = "00000000-0000-4000-8000-000000000092";
    state.params = new URLSearchParams({ name: "OpenCode", adapterType: "opencode_local", setupAgentId: id });
    state.adapters = state.adapters.map((adapter: any) => adapter.type === "opencode_local"
      ? { ...adapter, supportedRunners: ["proprio", "legacy"], defaultRunner: "proprio" } : adapter);
    const savedPolicy = adapterType === "proprio_runner"
      ? { provider: "opencode", opencodePermissionMode: "ask", lifecycleMode: "persistent", idleTimeoutMs: 30000 }
      : { command: "custom-opencode", dangerouslySkipPermissions: false };
    api.get.mockResolvedValue({ id, companyId: "company-1", name: "OpenCode", adapterType, adapterConfig: { ...savedPolicy, model: "openrouter/anthropic/claude-sonnet-4.6" }, runtimeConfig: {}, pauseReason: "setup", status: "paused" });
    await renderCurrentParams();
    await settle();
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].runner).toBe(adapterType === "proprio_runner" ? "proprio" : "legacy");
    expect(api.hire.mock.calls[0][1]).toMatchObject({ adapterType, adapterConfig: savedPolicy });
  });

  it("connects OpenRouter before testing and hiring OpenCode without copying credentials into the agent", async () => {
    await render("opencode_local");
    const model = "openrouter/anthropic/claude-sonnet-4.6";
    await fill("Model", model);
    const connectionSelect = container.querySelector('[role="combobox"][aria-label="Connection"]')!;
    await act(async () => connectionSelect.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    await settle();
    const connectOption = [...document.querySelectorAll('[role="option"]')].find(option => option.textContent?.includes("Connect an account"))!;
    expect(connectOption).toBeTruthy();
    await act(async () => (connectOption as HTMLElement).click());
    await settle();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog).toBeTruthy();
    expect(api.hire).not.toHaveBeenCalled();
    expect(api.testEnvironment).not.toHaveBeenCalled();
    const advanced = [...dialog.querySelectorAll("summary")].find(node => node.textContent?.includes("Advanced providers"))!;
    await act(async () => advanced.click());
    const openrouter = [...dialog.querySelectorAll("button")].find(node => node.textContent?.includes("OpenRouter"))!;
    await act(async () => openrouter.click());
    await settle();
    const input = dialog.querySelector('[aria-label="API key"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "example-test-secret");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const connectButton = [...dialog.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Connect")!;
    expect(connectButton.disabled).toBe(false);
    await act(async () => connectButton.click());
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(managedApi.setDefault).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(managedApi.create).toHaveBeenCalledWith("company-1", expect.objectContaining({
      provider: "openrouter", method: "api_key", apiKey: "example-test-secret",
    }));
    const binding = { provider: "openrouter", method: "api_key", mode: "shared", connectionId: "managed-connection", grantId: "managed-grant" };

    await click("Run test");
    expect(api.testEnvironment.mock.calls[0][2]).toEqual(expect.objectContaining({
      aiConnection: binding, testCredentials: {},
      adapterConfig: expect.objectContaining({ model }),
    }));
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1]).toEqual(expect.objectContaining({
      adapterType: "opencode_local",
      runtimeConfig: expect.objectContaining({ aiConnection: binding }),
      adapterConfig: expect.objectContaining({ model }),
    }));
    expect(managedApi.create).toHaveBeenCalledTimes(1);
    expect(secrets.create).not.toHaveBeenCalled();
    expect(JSON.stringify(api.testEnvironment.mock.calls)).not.toContain("example-test-secret");
    expect(JSON.stringify(api.hire.mock.calls)).not.toContain("example-test-secret");
  });
  it.each(["codex", "claude", "opencode"])(
    "uses the correct native %s runner",
    async (runner) => {
      await render("proprio_runner", runner);
      if (runner !== "opencode")
        await connect(runner === "claude" ? "Claude" : "OpenAI");
      else await fill("Model", "openrouter/anthropic/claude-sonnet-4.6");
      await click("Finish setup");
      const config = api.hire.mock.calls[0][1].adapterConfig;
      if (runner === "codex") {
        expect(api.hire.mock.calls[0][1]).toMatchObject({ adapterType: "proprio_runner", runner: "proprio" });
        expect(api.testEnvironment).toHaveBeenCalledWith("company-1", "proprio_runner", expect.objectContaining({ runner: "proprio" }));
      } else expect(config.provider).toBe(runner === "claude" ? "acpx" : runner);
      if (runner === "claude") {
        expect(config.acpxAgent).toBe("claude");
        expect(config.model).toMatch(/^claude-/);
      }
      if (runner === "codex") expect(config.acpxAgent).toBeUndefined();
    },
  );
  it("does not create when the test fails and permits retry", async () => {
    await render();
    await fill("Model", "openrouter/unknown/model");
    api.testEnvironment.mockResolvedValueOnce({ ...pass, status: "fail" });
    await click("Run test");
    await click("Finish setup");
    expect(api.hire).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Couldn't connect");
    await click("Retry test");
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledTimes(1);
  });
  it("does not rotate a working provider credential when a new key fails its test", async () => {
    secrets.listMyUserSecrets.mockResolvedValue([{ definition: { id: "existing-definition", key: "OPENROUTER_API_KEY" }, secret: { id: "working-secret" } }]);
    await render();
    await fill("Model", "openrouter/anthropic/claude-sonnet-4.6");
    await fill("OPENROUTER_API_KEY", "invalid-replacement");
    api.testEnvironment.mockResolvedValueOnce({ ...pass, status: "fail" });
    await click("Run test");
    expect(secrets.rotateMyUserSecret).not.toHaveBeenCalled();
    expect(secrets.createUserSecretDefinition).not.toHaveBeenCalled();
    expect(api.testEnvironment.mock.calls[0][2].testCredentials.OPENROUTER_API_KEY).toBe("invalid-replacement");
    await click("Finish setup");
    expect(api.hire).not.toHaveBeenCalled();
  });
  it("does not store a key when leaving after a successful test", async () => {
    await render();
    await fill("Model", "openrouter/anthropic/claude-sonnet-4.6");
    await fill("OPENROUTER_API_KEY", "abandoned-key");
    await click("Run test");
    await act(async () => root.render(null));
    expect(secrets.createUserSecretDefinition).not.toHaveBeenCalled();
  });
  it("removes the staged credential when saving setup fails", async () => {
    await render();
    await fill("Model", "openrouter/anthropic/claude-sonnet-4.6");
    await fill("OPENROUTER_API_KEY", "new-key");
    api.update.mockRejectedValueOnce(new ApiError("Creation rejected", 422, null));
    await click("Finish setup");
    expect(secrets.remove).toHaveBeenCalledWith("org-secret-1");
    expect(container.textContent).toContain("Creation rejected");
  });
  it("preserves the creation error when credential cleanup also fails", async () => {
    await render();
    await fill("Model", "openrouter/anthropic/claude-sonnet-4.6");
    await fill("OPENROUTER_API_KEY", "new-key");
    api.update.mockRejectedValueOnce(new ApiError("Agent quota exceeded", 422, null));
    secrets.remove.mockRejectedValueOnce(new Error("Cleanup unavailable"));
    await click("Finish setup");
    expect(container.textContent).toContain("Agent quota exceeded");
    expect(container.textContent).toContain("Could not remove an unused setup credential");
  });
  it("retains the credential on the setup record when the hire response is lost", async () => {
    await render();
    await fill("Model", "openrouter/anthropic/claude-sonnet-4.6");
    await fill("OPENROUTER_API_KEY", "new-key");
    api.hire.mockRejectedValueOnce(new Error("Response lost"));
    await click("Finish setup");
    expect(api.hire).not.toHaveBeenCalled();
    expect(secrets.remove).not.toHaveBeenCalled();
    expect(api.update.mock.calls.at(-1)![1].adapterConfig.env.OPENROUTER_API_KEY).toMatchObject({ type: "secret_ref" });
    await click("Run test");
    await click("Finish setup");
    expect(api.hire).toHaveBeenCalledTimes(1);
    await click("Finish setup");
    expect(secrets.create).toHaveBeenCalledTimes(1);
    expect(api.hire).toHaveBeenCalledTimes(2);
  });
  it.each(["Save & exit", "Finish setup"])("retains a saved key when the %s PATCH response is lost", async action => {
    await render("hermes_gateway");
    await fill("Hermes API base URL", "https://hermes.example.test");
    await fill("API_SERVER_KEY", "uncertain-save-key");
    const persist = api.update.getMockImplementation()!;
    api.update.mockImplementationOnce(async (...args) => {
      await persist(...args);
      throw new Error("Save response lost");
    });
    await click(action);
    expect(container.textContent).toContain("Save response lost");
    expect(secrets.remove).not.toHaveBeenCalled();
    const setupId = api.create.mock.calls[0][1].setupId;
    expect((await api.get(setupId)).adapterConfig.apiKey).toMatchObject({ type: "secret_ref", secretId: "org-secret-1" });
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1].adapterConfig.apiKey).toMatchObject({ type: "secret_ref", secretId: "org-secret-1" });
    expect(secrets.create).toHaveBeenCalledTimes(1);
  });
  it("requires an explicit provider/model for Pi", async () => {
    await render();
    await click("Run test");
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(container.textContent).toContain("provider/model format");
  });
  it("blocks a disabled runner even when opened through a URL", async () => {
    state.adapters = [
      { type: "codex_local", loaded: true, disabled: false },
      { type: "proprio_runner", loaded: true, disabled: true },
    ];
    await render("proprio_runner");
    expect(container.textContent).toContain("This adapter is unavailable");
    expect(api.testEnvironment).not.toHaveBeenCalled();
    expect(api.hire).not.toHaveBeenCalled();
  });
  it("keeps pending agents behind approval and disables task assignment", async () => {
    api.hire.mockResolvedValue({
      agent: { id: "new-agent", name: "Atlas", status: "pending_approval" },
    });
    await render();
    await fill("Model", "openrouter/anthropic/claude-sonnet-4.6");
    await click("Finish setup");
    expect(container.textContent).toContain("Agent submitted for approval");
    await click("Assign Atlas a Task");
    expect(state.openNewIssue).not.toHaveBeenCalled();
  });
  it("uses the same managed environment for connection testing and creation", async () => {
    envApi.list.mockResolvedValue([
      { id: "sandbox-1", driver: "sandbox", config: { provider: "daytona" } },
    ]);
    envApi.capabilities.mockResolvedValue({
      sandboxProviders: { daytona: { supportsLoginPty: true } },
    });
    settings.get.mockResolvedValue({ defaultEnvironmentId: "sandbox-1" });
    settings.getExperimental.mockResolvedValue({
      enableManagedSandboxOnly: true,
    });
    api.getClaudeOAuthTokenStatus.mockResolvedValue({ secretId: "saved-oauth", latestVersion: 1 });
    await render("claude_local");
    await click("ClaudeSubscription");
    await click("Use saved subscription");
    await click("Finish setup");
    expect(api.testEnvironment.mock.calls[0][2].environmentId).toBe(
      "sandbox-1",
    );
    expect(api.hire.mock.calls[0][1]).toMatchObject({
      defaultEnvironmentId: "sandbox-1",
      applyStoredClaudeLogin: true,
    });
  });
});
