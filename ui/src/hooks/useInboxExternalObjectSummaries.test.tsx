// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ExternalObjectSummary, Issue } from "@groktopus/shared";
import { applyIssueFilters, defaultIssueFilterState } from "../lib/issue-filters";
import { useInboxExternalObjectSummaries } from "./useIssueExternalObjects";

const { summaries } = vi.hoisted(() => ({ summaries: vi.fn() }));
vi.mock("../api/externalObjects", () => ({ externalObjectsApi: { getIssueSummaries: summaries } }));
vi.mock("../api/instanceSettings", () => ({ instanceSettingsApi: { getExperimental: async () => ({ enableExternalObjects: true }) } }));

it("retains filtered rows while newly appended linked statuses load or fail", async () => {
  let failNew = true;
  const failed: ExternalObjectSummary = {
    total: 1,
    byStatusCategory: { failed: 1 },
    byLiveness: { fresh: 1 },
    highestSeverity: "danger",
    staleCount: 0,
    authRequiredCount: 0,
    unreachableCount: 0,
    objects: [],
  };
  summaries.mockImplementation(async (company: string, ids: string[]) => {
    if (company === "other") return { summaries: {} };
    if (ids.includes("new-page") && failNew) throw new Error("Status read failed");
    return { summaries: Object.fromEntries(ids.map(id => [id, failed])) };
  });
  const client = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  let result: ReturnType<typeof useInboxExternalObjectSummaries> | undefined;
  function Harness({ ids, company }: { ids: string[]; company: string }) {
    const metadata = useInboxExternalObjectSummaries(company, "viewer", "recent", ids, true);
    result = metadata;
    const filtered = applyIssueFilters(ids.map(id => ({ id }) as Issue),
      { ...defaultIssueFilterState, externalObjectStatuses: ["failed"] }, "viewer", false, undefined, {
        externalObjectSummariesReady: metadata.isReady,
        externalObjectSummaryCoveredIds: metadata.coveredIds,
        externalObjectSummaryByIssueId: metadata.summaries,
      });
    return <output>{filtered.map(issue => issue.id).join(",")}</output>;
  }
  const render = (ids: string[], company = "company") => act(() => root.render(
    <QueryClientProvider client={client}><Harness ids={ids} company={company} /></QueryClientProvider>,
  ));
  try {
    await render(["first-page"]);
    await vi.waitFor(() => expect(container.textContent).toBe("first-page"));
    await render(["first-page", "new-page"]);
    await vi.waitFor(() => expect(result?.error?.message).toBe("Status read failed"));
    expect(container.textContent).toBe("first-page");
    failNew = false;
    await act(() => result?.refetch());
    await vi.waitFor(() => expect(container.textContent).toBe("first-page,new-page"));
    expect(summaries.mock.calls.map(([, ids]) => ids)).toEqual([["first-page"], ["new-page"], ["new-page"]]);
    await render(["first-page", "new-page"], "other");
    expect(container.textContent).toBe("");
  } finally {
    await act(() => root.unmount());
    client.clear();
  }
});
