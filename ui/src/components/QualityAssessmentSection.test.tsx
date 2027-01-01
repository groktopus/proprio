// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type { Issue, QualityAssessment } from "@groktopus/shared";
import { ApiError } from "../api/client";
import { issuesApi } from "../api/issues";
import { QualityAssessmentSection } from "./QualityAssessmentSection";

vi.mock("../api/issues", () => ({
  issuesApi: { listQualityAssessments: vi.fn(), listDocuments: vi.fn(), recordQualityAssessment: vi.fn() },
}));
vi.mock("./MarkdownBody", () => ({ MarkdownBody: ({ children }: { children: ReactNode }) => <div>{children}</div> }));

it("focuses the correction form and preserves the draft and retry key after a recoverable error", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const revisionId = "b28a0ef0-a533-42f2-a94f-d0a5012498fb";
  const original: QualityAssessment = {
    id: "0877493a-f4b9-4ccb-abf9-d2404126ee9f", companyId: "company", issueId: "task", runId: null,
    reviewerId: "reviewer", reviewerType: "user", rubricKey: "delivery", rubricVersion: "1",
    evidence: { kind: "document", revisionId }, evidenceKey: `document:${revisionId}`,
    criteria: [{ key: "coverage", basis: "requirement", requirement: "Cover the brief", verdict: "met", reason: "All cases are present" }],
    disposition: "accepted", supersedesId: null, createdAt: "2026-12-31T10:00:00Z",
  };
  vi.mocked(issuesApi.listQualityAssessments).mockResolvedValue([original]);
  vi.mocked(issuesApi.listDocuments).mockResolvedValue([{
    id: "document", latestRevisionId: revisionId, latestRevisionNumber: 1, key: "output", title: "Output", body: "Exact evidence",
  } as Awaited<ReturnType<typeof issuesApi.listDocuments>>[number]]);
  const save = vi.mocked(issuesApi.recordQualityAssessment);
  save.mockRejectedValueOnce(new ApiError("Temporary failure", 503, null)).mockResolvedValueOnce(original);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const node = document.createElement("div");
  node.style.width = "320px";
  document.body.append(node);
  const root = createRoot(node);
  onTestFinished(() => { act(() => root.unmount()); client.clear(); node.remove(); });
  await act(async () => root.render(<QueryClientProvider client={client}>
    <QualityAssessmentSection issue={{ id: "task", companyId: "company", description: "Brief" } as Issue} reviewerId="reviewer" />
  </QueryClientProvider>));
  await act(async () => { node.querySelector("summary")!.click(); });
  const button = (label: string) => [...node.querySelectorAll("button")].find(item => item.textContent === label);
  await vi.waitFor(() => expect(button("Correct assessment")).toBeDefined());
  await act(async () => { button("Correct assessment")!.click(); });
  expect(document.activeElement?.textContent).toBe("Correct assessment");
  expect(node.textContent).toContain("Exact evidence");
  await act(async () => { button("Save correction")!.click(); });
  await vi.waitFor(() => expect(node.querySelector("[role=alert]")?.textContent).toBe("Temporary failure"));
  expect(node.querySelector("textarea")?.value).toBe("All cases are present");
  await act(async () => { button("Save correction")!.click(); });
  await vi.waitFor(() => expect(node.textContent).toContain("Assessment recorded."));
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
});
