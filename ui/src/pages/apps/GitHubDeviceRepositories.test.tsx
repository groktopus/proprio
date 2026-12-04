// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { githubDeviceApi } from "@/api/github-device";
import { GitHubDeviceRepositories } from "./GitHubDeviceRepositories";

vi.mock("@/api/github-device", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/api/github-device")>(),
  githubDeviceApi: { availability: vi.fn(), repositories: vi.fn(), disconnect: vi.fn() },
}));

it("disconnects a repository even when new authorizations are disabled", async () => {
  const binding = { repository: "acme/project", appId: "24", ready: false, authorizedAt: new Date().toISOString() };
  vi.mocked(githubDeviceApi.availability).mockResolvedValue({ available: false });
  vi.mocked(githubDeviceApi.repositories).mockResolvedValueOnce([binding]).mockResolvedValue([]);
  vi.mocked(githubDeviceApi.disconnect).mockResolvedValue({ disconnected: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const button = (text: string) => [...document.querySelectorAll("button")].find(el => el.textContent === text)!;
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <GitHubDeviceRepositories companyId="company" />
    </QueryClientProvider>));
    await vi.waitFor(() => expect(button("Disconnect")).toBeDefined());
    await act(async () => button("Disconnect").click());
    expect(githubDeviceApi.disconnect).not.toHaveBeenCalled();
    await act(async () => button("Disconnect repository").click());
    await vi.waitFor(() => expect(githubDeviceApi.disconnect).toHaveBeenCalledWith("company", binding));
    await vi.waitFor(() => expect(document.body.textContent).not.toContain("acme/project"));
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
});
