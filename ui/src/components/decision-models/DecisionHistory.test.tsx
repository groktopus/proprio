// @vitest-environment jsdom

import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { DecisionHistoryTable } from "./DecisionHistory";
import { entry } from "../../../storybook/support/decision-models/fixtures";

vi.mock("@/context/CompanyContext", () => ({
  useCompany: () => ({ selectedCompany: { issuePrefix: "ACM" } }),
}));

describe("model history setup links", () => {
  it.each([
    [false, true, "/ACM/company/settings/connections", "Configure a decision model"],
    [false, false, "/ACM/company/settings/connections", "Configure a decision model"],
    [true, true, "/ACM/company/settings/connections", "Configure fast response"],
    [true, false, "/ACM/company/settings/instance/experimental", "Enable experimental fast responses"],
  ] as const)("routes setup with fast response %s and experiment %s", (fastResponse, fastResponsesEnabled, href, label) => {
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      flushSync(() => root.render(
        <MemoryRouter>
          <DecisionHistoryTable entries={[]} fastResponse={fastResponse} fastResponsesEnabled={fastResponsesEnabled} />
        </MemoryRouter>,
      ));
      expect(container.querySelector("a")?.getAttribute("href")).toBe(href);
      expect(container.querySelector("a")?.textContent).toBe(label);
    } finally {
      flushSync(() => root.unmount());
    }
  });
});

it("shows both model identities on a mismatch row", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    flushSync(() => root.render(<DecisionHistoryTable entries={[{
      ...entry, model: "typesafe/jev-1.13", reportedModel: "typesafe/jev-1.13-20260918",
      status: "failed", errorCode: "provider_model_mismatch",
    }]} />));
    const model = container.querySelector("tbody tr td:nth-child(4)");
    expect(model?.children[0]?.textContent).toBe("typesafe/jev-1.13");
    expect(model?.children[1]?.textContent).toBe("Reported typesafe/jev-1.13-20260918");
    expect(container.textContent).toContain("provider model mismatch");
  } finally {
    flushSync(() => root.unmount());
  }
});
