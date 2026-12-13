// @vitest-environment jsdom

import type { Agent } from "@groktopus/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { githubNativeGitApi } from "@/api/github-native-git";
import type { GitHubDeviceRepository } from "@/api/github-device";
import { GitHubInstallationAgentAccess } from "./GitHubInstallationAgentAccess";

vi.mock("@/api/github-native-git", () => ({ githubNativeGitApi: {
  configureManaged: vi.fn().mockResolvedValue({}), revokeManaged: vi.fn().mockResolvedValue({}),
} }));

const agentList = [
  { id: "agent-one", name: "One" },
  { id: "agent-two", name: "Two" },
] as unknown as Agent[];
const repo = (installationId: string, contents: GitHubDeviceRepository["capabilities"] extends infer C ? C extends { contents: infer T } ? T : never : never,
  pullRequests: GitHubDeviceRepository["capabilities"] extends infer C ? C extends { pullRequests: infer T } ? T : never : never) => ({
  appId: "app", installationId, repository: "owner/repo", repositoryId: installationId, fullName: "owner/repo", private: true,
  url: "https://github.com/owner/repo", capabilities: { contents, pullRequests },
});

function setup() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  return { host, root, client, cleanup: async () => {
    await act(async () => root.unmount()); client.clear(); host.remove();
  } };
}

function account(installationId: string, ownerLogin: string) {
  return { appId: "app", installationId, ownerLogin };
}

it("keeps agent and permission choices separate for each connected account", async () => {
  const view = setup();
  vi.mocked(githubNativeGitApi.configureManaged).mockClear();
  const grants = [];
  const common = { companyId: "company", agents: agentList, eligibleAgentIds: ["agent-one", "agent-two"], grants };
  try {
    await act(async () => view.root.render(<QueryClientProvider client={view.client}>
      <GitHubInstallationAgentAccess {...common} account={account("one", "first-org")} repositories={[repo("one", "write", "write")] as GitHubDeviceRepository[]} />
      <GitHubInstallationAgentAccess {...common} account={account("two", "second-org")} repositories={[repo("two", "read", "read")] as GitHubDeviceRepository[]} />
    </QueryClientProvider>));
    const forms = [...view.host.querySelectorAll("form")];
    expect(forms).toHaveLength(2);
    const select = forms[0]!.querySelector("select")!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "agent-one");
    await act(async () => select.dispatchEvent(new Event("change", { bubbles: true })));
    const push = forms[0]!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]!;
    await act(async () => push.click());
    expect(forms[0]!.querySelector("select")?.value).toBe("agent-one");
    expect(forms[1]!.querySelector("select")?.value).toBe("");
    expect(forms[0]!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]!.checked).toBe(true);
    expect(forms[1]!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]!.checked).toBe(false);
    await act(async () => forms[0]!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(githubNativeGitApi.configureManaged).toHaveBeenCalledWith("company", {
      agentId: "agent-one", appId: "app", installationId: "one", push: true, pullRequests: false,
    });
  } finally { await view.cleanup(); }
});

it("clears and refuses stale write capabilities after repository access changes", async () => {
  const view = setup();
  vi.mocked(githubNativeGitApi.configureManaged).mockClear();
  const base = { companyId: "company", account: account("one", "first-org"), agents: agentList,
    eligibleAgentIds: ["agent-one"], grants: [] };
  try {
    await act(async () => view.root.render(<QueryClientProvider client={view.client}>
      <GitHubInstallationAgentAccess {...base} repositories={[repo("one", "write", "write")] as GitHubDeviceRepository[]} />
    </QueryClientProvider>));
    const select = view.host.querySelector("select")!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "agent-one");
    await act(async () => select.dispatchEvent(new Event("change", { bubbles: true })));
    for (const checkbox of view.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      await act(async () => checkbox.click());
    }
    await act(async () => view.root.render(<QueryClientProvider client={view.client}>
      <GitHubInstallationAgentAccess {...base} repositories={[repo("one", "read", "none")] as GitHubDeviceRepository[]} />
    </QueryClientProvider>));
    const checkboxes = [...view.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(checkboxes.every(input => input.disabled && !input.checked)).toBe(true);
    await act(async () => view.host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(githubNativeGitApi.configureManaged).toHaveBeenCalledWith("company", {
      agentId: "agent-one", appId: "app", installationId: "one", push: false, pullRequests: false,
    });
  } finally { await view.cleanup(); }
});

it("fails closed when no current repository read access is known", async () => {
  const view = setup();
  try {
    await act(async () => view.root.render(<QueryClientProvider client={view.client}>
      <GitHubInstallationAgentAccess companyId="company" account={account("one", "first-org")} repositories={[]}
        agents={agentList} eligibleAgentIds={["agent-one"]} grants={[]} />
    </QueryClientProvider>));
    expect(view.host.querySelector("form")).toBeNull();
    expect(view.host.textContent).toContain("No repository with read access is available");
    expect(githubNativeGitApi.configureManaged).not.toHaveBeenCalled();
  } finally { await view.cleanup(); }
});
