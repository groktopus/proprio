// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { githubDeviceApi } from "@/api/github-device";
import { ProjectGitHubRepositoryDialog } from "./ProjectGitHubRepositoryDialog";

vi.mock("@/api/github-device", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/api/github-device")>(),
  githubDeviceApi: { repositories: vi.fn(), start: vi.fn(), poll: vi.fn(), cancel: vi.fn() },
}));

it("keeps the repository draft through device authorization and adds that repository", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const save = vi.fn(async () => {});
  vi.mocked(githubDeviceApi.repositories).mockResolvedValue([{
    repository: "octo/private", appId: "24", authorizedAt: new Date().toISOString(), ready: false,
  }]);
  const timing = { id: "attempt", nextPollAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() };
  vi.mocked(githubDeviceApi.start).mockResolvedValue({ ...timing, status: "pending", userCode: "ABCD-1234" });
  vi.mocked(githubDeviceApi.poll)
    .mockResolvedValueOnce({ ...timing, status: "awaiting_installation", installationUrl: "https://github.com/apps/proprio-test/installations/new" })
    .mockResolvedValue({ ...timing, status: "completed" });
  const button = (label: string) => [...document.querySelectorAll("button")].find(el => el.textContent === label)!;

  try {
    await act(async () => {
      root.render(<QueryClientProvider client={client}>
        <ProjectGitHubRepositoryDialog companyId="company" onClose={() => {}} onSave={save} />
      </QueryClientProvider>);
    });
    const input = document.querySelector<HTMLInputElement>("#project-github-repo")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "https://github.com/Octo/Private.git");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await vi.waitFor(() => expect(button("Connect GitHub").disabled).toBe(false));
    await act(async () => button("Connect GitHub").click());
    await vi.waitFor(() => expect(document.body.textContent).toContain("ABCD-1234"));
    expect(githubDeviceApi.start).toHaveBeenCalledWith("company", "octo/private");
    expect(document.querySelector("a")?.href).toBe("https://github.com/login/device");
    await vi.waitFor(() => expect(document.querySelector<HTMLAnchorElement>("a")?.href)
      .toBe("https://github.com/apps/proprio-test/installations/new"), { timeout: 3000 });
    await vi.waitFor(() => expect(button("Add repository")).toBeDefined(), { timeout: 3000 });
    expect(input.value).toBe("https://github.com/Octo/Private.git");
    await act(async () => button("Add repository").click());
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith("octo/private"));
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
});
