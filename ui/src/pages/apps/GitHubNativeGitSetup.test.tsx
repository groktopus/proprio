// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { GitHubNativeGitSetup } from "./GitHubNativeGitSetup";

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), list: vi.fn() }));
vi.mock("@/api/client", () => ({ api: mocks }));
vi.mock("@/api/agents", () => ({ agentsApi: { list: mocks.list } }));
vi.mock("@/lib/router", () => ({ Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a> }));

it("creates a managed installation grant for a supported shell agent without asking for an App key", async () => {
  const agentId = "9fa7c563-b595-4286-8954-37fcd61cf302";
  mocks.get.mockImplementation(async (path: string) => path.endsWith("/eligible-agents") ? [agentId]
    : path.endsWith("/github-device/repositories") ? [{ appId: "123", installationId: "456", repository: "acme/repo",
      repositoryId: "789", fullName: "Acme/Repo", private: true, url: "https://github.com/Acme/Repo" }] : []);
  mocks.list.mockResolvedValue([
    { id: agentId, name: "Engineer", adapterType: "codex_local", status: "active" },
    { id: "unsupported", name: "Unsupported Runner", adapterType: "proprio_runner", status: "active" },
  ]);
  mocks.post.mockResolvedValue({});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(<QueryClientProvider client={queryClient}><GitHubNativeGitSetup companyId="company" /></QueryClientProvider>));
    await act(async () => { await vi.waitFor(() => expect(container.querySelectorAll("form").length).toBe(2)); });
    const form = container.querySelectorAll("form")[0]!;
    expect(form.textContent).not.toContain("Unsupported Runner");
    expect(form.querySelector("#github-native-key")).toBeNull();
    (form.elements.namedItem("managedAgent") as HTMLSelectElement).value = agentId;
    (form.elements.namedItem("managedInstallation") as HTMLSelectElement).value = "123:456";
    (form.elements.namedItem("managedPush") as HTMLInputElement).checked = true;
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(mocks.post).toHaveBeenCalledWith("/companies/company/github-native-git/managed", {
      agentId, appId: "123", installationId: "456", push: true, pullRequests: false,
    });
    expect(container.textContent).toContain("The reusable company installation grant is saved.");
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps the separate private-key grant option available", async () => {
  mocks.get.mockImplementation(async (path: string) => path.endsWith("/eligible-agents") ? ["codex"] : []);
  mocks.list.mockResolvedValue([{ id: "codex", name: "Codex", adapterType: "codex_local", status: "active" }]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(
      <QueryClientProvider client={queryClient}><GitHubNativeGitSetup companyId="company" /></QueryClientProvider>,
    ));
    await act(async () => {
      await vi.waitFor(() => expect(container.querySelectorAll("form").length).toBe(2));
    });
    expect(container.querySelector("#github-native-key")).toBeTruthy();
    expect(container.querySelector('a[href="/apps/connect?source=github"]')?.textContent).toBe("Back to GitHub setup");
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    container.remove();
    vi.unstubAllGlobals();
  }
});
