// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@/api/client";
import { decisionModelsApi } from "@/api/decision-models";
import { DecisionModelSettingsSection, DecisionModelSettingsView } from "./DecisionModelSettings";
import { choices, configured, result } from "../../../storybook/support/decision-models/fixtures";

vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: "company-storybook" }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([
  ["provider_insufficient_credits", "Add credits or raise the key’s spending limit", false, undefined],
  ["provider_payload_too_large", "Choose another supported decision connection", false, undefined],
  ["provider_billing_unresolved", "Billing is unresolved. Review Costs", true, undefined],
  ["provider_failed", "The provider reported a charge. Review Costs", true, "0.0005166"],
  ["provider_failed", "The provider reported no charge. Review Costs", true, "0.0000000"],
  ["timeout", "Review Costs for this test", true, undefined],
  ["timeout", "The provider reported a charge. Review Costs", true, "0.0005166"],
  ["timeout", "The provider reported no charge. Review Costs", true, "0.0000000"],
] as const)("explains %s: %s in the setup test feedback", async (errorCode, nextStep, noRetry, reportedCents) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const settings = { ...configured, provider: "openrouter" as const, connectionId: choices[1]!.id,
    grantId: choices[1]!.grantId, model: choices[1]!.decisionModel };
  try {
    await act(async () => root.render(<MemoryRouter><DecisionModelSettingsView settings={settings} choices={choices}
      result={{ status: "failed", invocationId: "decision-fixture", errorCode,
        usage: reportedCents !== undefined ? { inputTokens: 123, outputTokens: 4, costCents: reportedCents, costStatus: "reported" }
          : noRetry ? { inputTokens: null, outputTokens: null, costCents: null, costStatus: "unpriced" }
          : { inputTokens: 0, outputTokens: 0, costCents: "0.0000000", costStatus: "estimated" } }}
      onSave={vi.fn()} onTest={vi.fn()} onAdd={vi.fn()} /></MemoryRouter>));
    const alert = container.querySelector('[role="alert"]')?.textContent;
    expect(alert).toContain(nextStep);
    if (errorCode === "timeout") expect(alert).toContain("The provider did not respond in time.");
    if (noRetry) expect(alert).not.toMatch(/insufficient credits|too large|try again|run the test again/i);
    if (reportedCents !== undefined) expect(alert).not.toContain("unresolved");
  } finally { act(() => root.unmount()); }
});

it("directs a usage-bearing rate-limited test with unresolved billing to Costs", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const settings = { ...configured, provider: "openrouter" as const, connectionId: choices[1]!.id,
    grantId: choices[1]!.grantId, model: choices[1]!.decisionModel };
  try {
    await act(async () => root.render(<MemoryRouter><DecisionModelSettingsView settings={settings} choices={choices}
      result={{ status: "failed", invocationId: "decision-fixture", errorCode: "provider_rate_limited",
        usage: { inputTokens: 123, outputTokens: 4, costCents: null, costStatus: "unpriced" } }}
      onSave={vi.fn()} onTest={vi.fn()} onAdd={vi.fn()} /></MemoryRouter>));
    const alert = container.querySelector('[role="alert"]')?.textContent ?? "";
    expect(alert).toContain("Billing is unresolved");
    expect(alert).toContain("Review Costs");
    expect(alert).not.toMatch(/try again|wait|later|retry/i);
    expect(container.querySelector('a[href="/activity/costs?tab=decisions"]')?.textContent).toBe("View usage");
  } finally { act(() => root.unmount()); }
});

it("keeps timeout copy neutral when billing is only estimated", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const settings = { ...configured, provider: "openrouter" as const, connectionId: choices[1]!.id,
    grantId: choices[1]!.grantId, model: choices[1]!.decisionModel };
  try {
    await act(async () => root.render(<MemoryRouter><DecisionModelSettingsView settings={settings} choices={choices}
      result={{ status: "failed", invocationId: "decision-fixture", errorCode: "timeout",
        usage: { inputTokens: 0, outputTokens: 0, costCents: "0.0000000", costStatus: "estimated" } }}
      onSave={vi.fn()} onTest={vi.fn()} onAdd={vi.fn()} /></MemoryRouter>));
    const alert = container.querySelector('[role="alert"]')?.textContent ?? "";
    expect(alert).toContain("The provider did not respond in time.");
    expect(alert).toContain("Review Costs for this test.");
    expect(alert).not.toMatch(/unresolved|no charge|reported|try again|run the test again/i);
  } finally { act(() => root.unmount()); }
});

it.each([
  [undefined, "Wait for outstanding OpenRouter requests to settle"],
  [60, "OpenRouter’s Retry-After is 60 seconds"],
] as const)("gives in-flight budget guidance with retry-after %s", async (retryAfterSeconds, expected) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const settings = { ...configured, provider: "openrouter" as const, connectionId: choices[1]!.id,
    grantId: choices[1]!.grantId, model: choices[1]!.decisionModel };
  try {
    await act(async () => root.render(<MemoryRouter><DecisionModelSettingsView settings={settings} choices={choices}
      result={{ status: "failed", invocationId: "decision-fixture", errorCode: "provider_in_flight_budget",
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        usage: { inputTokens: 0, outputTokens: 0, costCents: "0.0000000", costStatus: "estimated" } }}
      onSave={vi.fn()} onTest={vi.fn()} onAdd={vi.fn()} /></MemoryRouter>));
    const alert = container.querySelector('[role="alert"]')?.textContent ?? "";
    expect(alert).toContain(expected);
    expect(alert).toContain("settle");
    expect(alert).not.toMatch(/credits|spending limit|key limit|automatically retry/i);
  } finally { act(() => root.unmount()); }
});

it("consumes an added connection once and preserves a later choice across refetches", async () => {
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container), onSave = vi.fn();
  const settings = { ...configured, allowBackground: false };
  const render = (refreshed = false) => <MemoryRouter><DecisionModelSettingsView settings={{ ...settings }}
    choices={choices.map(row => ({ ...row, name: refreshed ? `${row.name} refreshed` : row.name }))}
    newlyConnectedId={choices[0]!.id} onSave={onSave} onTest={vi.fn()} onAdd={vi.fn()} /></MemoryRouter>;
  try {
    await act(async () => root.render(render()));
    await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Company OpenRouter"))!.click());
    await act(async () => root.render(render(true)));
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toContain("Company OpenRouter refreshed");
    await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === "Save decision model")!.click());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ connectionId: choices[1]!.id, grantId: choices[1]!.grantId, allowBackground: false }));
  } finally { act(() => root.unmount()); container.remove(); }
});

it("clears test feedback when another manager changes the saved configuration", async () => {
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const key = ["decision-model", configured.companyId];
  client.setQueryData(key, { canManage: true, settings: configured, choices });
  const test = vi.spyOn(decisionModelsApi, "test").mockResolvedValue(result);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
      <DecisionModelSettingsSection companyId={configured.companyId} />
    </MemoryRouter></QueryClientProvider>));
    await act(async () => {
      [...container.querySelectorAll("button")].find(button => button.textContent === "Run test")!.click();
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(container.textContent).toContain("Decision model is working");
    await act(async () => {
      client.setQueryData(key, { canManage: true, settings: { ...configured, enabled: false }, choices });
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(container.textContent).not.toContain("Decision model is working");
    await act(async () => {
      client.setQueryData(key, { canManage: true, settings: configured, choices });
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(container.textContent).not.toContain("Decision model is working");
  } finally { act(() => root.unmount()); client.clear(); test.mockRestore(); container.remove(); }
});

it("keeps loaded decision settings on screen when a refetch fails transiently", async () => {
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ["decision-model", configured.companyId];
  client.setQueryData(key, { canManage: true, settings: configured, choices });
  const settings = vi.spyOn(decisionModelsApi, "settings").mockRejectedValue(
    new ApiError("Proprio is restarting.", 503, { error: "tenant_app_unavailable" }),
  );
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
      <DecisionModelSettingsSection companyId={configured.companyId} />
    </MemoryRouter></QueryClientProvider>));
    expect(container.textContent).toContain("Enable decisions");
    await act(async () => {
      await client.invalidateQueries({ queryKey: key });
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(settings).toHaveBeenCalled();
    expect(container.textContent).toContain("Enable decisions");
    expect(container.querySelector('[data-query-view="error"]')).toBeNull();
    expect(container.textContent).not.toContain("Proprio is restarting.");
    expect(container.textContent).not.toContain("tenant_app_unavailable");
  } finally { act(() => root.unmount()); client.clear(); settings.mockRestore(); container.remove(); }
});

it("shows readable copy and Retry when decision settings fail to load", async () => {
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const settings = vi.spyOn(decisionModelsApi, "settings")
    .mockRejectedValueOnce(new ApiError("Boom", 500, { error: "Boom" }))
    .mockResolvedValue({ canManage: true, settings: configured, choices });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
      <DecisionModelSettingsSection companyId={configured.companyId} />
    </MemoryRouter></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(container.querySelector('[data-query-view="error"]')).not.toBeNull();
    expect(container.textContent).toContain("Couldn't load decision settings");
    expect(container.textContent).not.toContain("Enable decisions");
    const retry = [...container.querySelectorAll("button")].find(button => button.textContent === "Retry");
    expect(retry, "Retry button").toBeTruthy();
    await act(async () => {
      retry!.click();
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(container.textContent).toContain("Enable decisions");
    expect(container.querySelector('[data-query-view="error"]')).toBeNull();
  } finally { act(() => root.unmount()); client.clear(); settings.mockRestore(); container.remove(); }
});
