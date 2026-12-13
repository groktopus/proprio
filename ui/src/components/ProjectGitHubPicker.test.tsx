// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Project } from "@groktopus/shared";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { githubDeviceApi } from "@/api/github-device";
import { projectsApi } from "@/api/projects";
import { NewProjectForm } from "./NewProjectDialog";
import { ProjectRepositories } from "./ProjectRepositories";

vi.mock("@/api/projects", () => ({
  projectsApi: { repositoryOptions: vi.fn(), environmentOptions: vi.fn(), create: vi.fn(), setRepositories: vi.fn() },
}));
vi.mock("@/api/github-device", () => ({
  githubDeviceApi: { availability: vi.fn().mockResolvedValue({ available: true }), start: vi.fn(), poll: vi.fn(), cancel: vi.fn() },
}));

it.each(["create", "edit"])("resumes the real picker and persists the selection in %s", async mode => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const attempt = { id: "attempt", status: "pending" as const, expiresAt: new Date(Date.now() + 60000).toISOString(),
    nextPollAt: new Date().toISOString(), userCode: "TEST-CODE" };
  vi.mocked(githubDeviceApi.start).mockReset().mockResolvedValue(attempt);
  vi.mocked(githubDeviceApi.cancel).mockReset().mockResolvedValue({ ...attempt, status: "cancelled" });
  vi.mocked(githubDeviceApi.poll).mockReset().mockResolvedValue({ ...attempt, status: "completed" });
  const project = { id: "project", name: "Project", urlKey: "project", companyId: "company", workspaces: [] } as unknown as Project;
  const repositories = ["one", "two"].map((name, index) => ({ id: String(201 + index), fullName: `octo/${name}`, url: `https://github.com/octo/${name}`, connections: [] }));
  vi.mocked(projectsApi.repositoryOptions)
    .mockReset()
    .mockResolvedValue({ repositories: [], connectionCount: 0, failedConnectionCount: 0 });
  vi.mocked(projectsApi.environmentOptions).mockResolvedValue({ groups: [], defaultEnvironmentId: null, error: null });
  vi.mocked(projectsApi.create).mockResolvedValue(project);
  vi.mocked(projectsApi.setRepositories).mockResolvedValue(project);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find(element => element.textContent?.trim() === label);
  async function click(label: string) {
    await vi.waitFor(() => expect(button(label)).toBeDefined());
    await act(async () => button(label)!.click());
  }

  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      {mode === "create" ? <NewProjectForm companyId="company" onClose={() => {}} /> : <ProjectRepositories project={project} />}
    </QueryClientProvider>));
    if (mode === "create") {
      const input = document.querySelector<HTMLInputElement>('[aria-label="Project name"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Kept draft");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await vi.waitFor(() => expect(button("Add GitHub repo")?.getAttribute("role")).toBeNull());
    await click("Add GitHub repo");
    await vi.waitFor(() => expect(githubDeviceApi.start).toHaveBeenCalledWith("company"));
    await click("Back to project");
    await vi.waitFor(() => expect(githubDeviceApi.cancel).toHaveBeenCalledWith("company", "attempt"));
    await click("Add GitHub repo");
    vi.mocked(projectsApi.repositoryOptions).mockResolvedValue({ repositories: repositories.slice(0, 1), connectionCount: 1, failedConnectionCount: 0 });
    await vi.waitFor(() => expect(document.querySelector('a[href="https://github.com/login/device"]')?.textContent).toBe("Open GitHub"));

    await vi.waitFor(() => expect(document.activeElement?.getAttribute("placeholder")).toBe("Search GitHub repos…"), { timeout: 4000 });
    for (const repo of repositories) {
      const option = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find(element => element.textContent?.includes(repo.fullName));
      if (repo.id === "202") {
        expect(option()).toBeUndefined();
        const manage = document.querySelector<HTMLAnchorElement>('a[href="https://github.com/settings/installations"]');
        expect(manage?.target).toBe("_blank");
        vi.mocked(projectsApi.repositoryOptions).mockResolvedValue({ repositories, connectionCount: 1, failedConnectionCount: 0 });
        await click("Refresh repos");
      }
      await vi.waitFor(() => expect(option()).toBeDefined());
      await act(async () => option()!.click());
    }
    const search = document.querySelector<HTMLElement>('[placeholder="Search GitHub repos…"]')!;
    await act(async () => search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await click(mode === "create" ? "Create project" : "Save changes");
    if (mode === "create") {
      await vi.waitFor(() => expect(projectsApi.create).toHaveBeenCalledWith("company",
        expect.objectContaining({ name: "Kept draft", repositoryIds: ["201", "202"] })));
    } else {
      await vi.waitFor(() => expect(projectsApi.setRepositories).toHaveBeenCalledWith("project", ["201", "202"]));
    }
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    vi.unstubAllGlobals();
  }
});
