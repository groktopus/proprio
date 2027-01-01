// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DecisionResult } from "@groktopus/shared";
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
  ["provider_failed", "The provider-reported cost rounds to zero at ledger precision. Review Costs for this test.", true, "0.0000000"],
  ["timeout", "Review Costs for this test", true, undefined],
  ["timeout", "The provider reported a charge. Review Costs", true, "0.0005166"],
  ["timeout", "The provider-reported cost rounds to zero at ledger precision. Review Costs for this test.", true, "0.0000000"],
] as const)("explains %s: %s in the setup test feedback", async (errorCode, nextStep, noRetry, reportedCents) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const settings = { ...configured, provider: "openrouter" as const, connectionId: choices[1]!.id,
    grantId: choices[1]!.grantId, model: choices[1]!.decisionModel };
  try {
    await act(async () => root.render(<MemoryRouter><DecisionModelSettingsView settings={settings} choices={choices}
      result={{ status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode,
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

it.each([
  { scenario: "positive subprecision provider cost" },
  { scenario: "explicit provider-reported zero" },
])("describes a $scenario using its recorded ledger amount", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const settings = { ...configured, provider: "openrouter" as const, connectionId: choices[1]!.id,
    grantId: choices[1]!.grantId, model: choices[1]!.decisionModel };
  try {
    await act(async () => root.render(<MemoryRouter><DecisionModelSettingsView settings={settings} choices={choices}
      result={{ status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "provider_failed",
        usage: { inputTokens: 123, outputTokens: 4, costCents: "0.0000000", costStatus: "reported" } }}
      onSave={vi.fn()} onTest={vi.fn()} onAdd={vi.fn()} /></MemoryRouter>));
    const alert = container.querySelector('[role="alert"]')?.textContent ?? "";
    expect(alert).toContain("The provider-reported cost rounds to zero at ledger precision.");
    expect(alert).toContain("Review Costs for this test.");
    expect(alert).not.toMatch(/no charge|did not charge/i);
  } finally { act(() => root.unmount()); }
});

const billingStateCases: { name: string; result: DecisionResult; expected: string[]; forbidden?: RegExp }[] = [
  {
    name: "directs a held unpriced 403 to Costs",
    result: { status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "provider_auth_failed",
      usage: { inputTokens: 123, outputTokens: 4, costCents: null, costStatus: "unpriced" } },
    expected: ["The provider rejected the connection, but its usage has no usable price.", "Billing is unresolved.", "Review Costs for this test."],
    forbidden: /reconnect|try again|retry/i,
  },
  {
    name: "directs a held unpriced 429 to Costs",
    result: { status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "provider_rate_limited",
      usage: { inputTokens: 123, outputTokens: 4, costCents: null, costStatus: "unpriced" } },
    expected: ["The provider rate-limited this test, but its usage has no usable price.", "Billing is unresolved.", "Review Costs for this test."],
    forbidden: /try again|wait|later|retry/i,
  },
  {
    name: "preserves no-work authentication guidance",
    result: { status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "provider_auth_failed",
      usage: { inputTokens: 0, outputTokens: 0, costCents: "0.0000000", costStatus: "estimated" } },
    expected: ["Reconnect it and try again."],
    forbidden: /Billing is unresolved|Review Costs for this test/i,
  },
  {
    name: "preserves no-work rate-limit guidance",
    result: { status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "provider_rate_limited",
      usage: { inputTokens: 0, outputTokens: 0, costCents: "0.0000000", costStatus: "estimated" } },
    expected: ["Try again later."],
    forbidden: /Billing is unresolved|Review Costs for this test/i,
  },
  {
    name: "retains timeout wording when billing is unresolved",
    result: { status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "timeout",
      usage: { inputTokens: null, outputTokens: null, costCents: null, costStatus: "unpriced" } },
    expected: ["The provider did not respond in time.", "Billing is unresolved.", "Review Costs for this test."],
    forbidden: /try again|retry/i,
  },
  {
    name: "directs an ambiguous usage-bearing provider rejection to Costs without asserting its cause",
    result: { status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "provider_billing_unresolved",
      usage: { inputTokens: 123, outputTokens: 4, costCents: null, costStatus: "unpriced" } },
    expected: ["OpenRouter did not provide enough information to confirm the test cost.", "Billing is unresolved.", "Review Costs for this test."],
    forbidden: /insufficient credits|too large|add credits|spending limit|choose another supported|run the test again/i,
  },
  {
    name: "directs another unpriced provider failure to Costs",
    result: { status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "provider_failed",
      usage: { inputTokens: 123, outputTokens: 4, costCents: null, costStatus: "unpriced" } },
    expected: ["The decision could not be completed.", "Billing is unresolved.", "Review Costs for this test."],
    forbidden: /try again|retry/i,
  },
  {
    name: "directs an unpriced refusal to Costs instead of connection retry advice",
    result: { status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "refused",
      usage: { inputTokens: 123, outputTokens: 4, costCents: null, costStatus: "unpriced" } },
    expected: ["The model declined the test.", "Billing is unresolved.", "Review Costs for this test."],
    forbidden: /review the connection|try again/i,
  },
  {
    name: "reports a confirmed 403 charge instead of suggesting reconnect",
    result: { status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "provider_auth_failed",
      usage: { inputTokens: 123, outputTokens: 4, costCents: "0.0005166", costStatus: "reported" } },
    expected: ["The provider rejected the connection.", "The provider reported a charge.", "Review Costs for this test."],
    forbidden: /reconnect|try again|unresolved/i,
  },
  {
    name: "reports a confirmed 429 zero instead of suggesting retry",
    result: { status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "provider_rate_limited",
      usage: { inputTokens: 123, outputTokens: 4, costCents: "0.0000000", costStatus: "reported" } },
    expected: ["The provider rate-limited this test.", "The provider-reported cost rounds to zero at ledger precision.", "Review Costs for this test."],
    forbidden: /try again|later|unresolved/i,
  },
  {
    name: "does not imply a held budget for preflight failures",
    result: { status: "unavailable", reason: "connection_unavailable" },
    expected: ["The connection is unavailable. Reconnect it and try again."],
    forbidden: /Billing is unresolved|Review Costs for this test/i,
  },
];

it.each(billingStateCases)("$name", async ({ result, expected, forbidden }) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const settings = { ...configured, provider: "openrouter" as const, connectionId: choices[1]!.id,
    grantId: choices[1]!.grantId, model: choices[1]!.decisionModel };
  try {
    await act(async () => root.render(<MemoryRouter><DecisionModelSettingsView settings={settings} choices={choices}
      result={result}
      onSave={vi.fn()} onTest={vi.fn()} onAdd={vi.fn()} /></MemoryRouter>));
    const alert = container.querySelector('[role="alert"]')?.textContent ?? "";
    for (const text of expected) expect(alert).toContain(text);
    if (forbidden) expect(alert).not.toMatch(forbidden);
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
      result={{ status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "timeout",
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
      result={{ status: "failed", invocationId: "decision-fixture", reportedModel: null, errorCode: "provider_in_flight_budget",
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
