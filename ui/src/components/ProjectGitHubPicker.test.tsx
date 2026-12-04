// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Project } from "@groktopus/shared";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { projectsApi } from "@/api/projects";
import { NewProjectForm } from "./NewProjectDialog";
import { ProjectRepositories } from "./ProjectRepositories";

vi.mock("@/api/projects", () => ({
  projectsApi: { repositoryOptions: vi.fn(), environmentOptions: vi.fn(), create: vi.fn(), setRepositories: vi.fn() },
}));
vi.mock("@/features/connections/ConnectionSetupFlow", () => ({
  ConnectionSetupFlow: ({ onCancel, onComplete }: { onCancel: () => void; onComplete: () => void }) => <>
    <button type="button" onClick={onCancel}>Back to draft</button>
    <button type="button" onClick={onComplete}>Finish authorization</button>
  </>,
}));

it.each(["create", "edit"])("resumes the real picker and persists the selection in %s", async mode => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const project = { id: "project", name: "Project", urlKey: "project", companyId: "company", workspaces: [] } as unknown as Project;
  const repositories = ["one", "two"].map(id => ({ id, fullName: `octo/${id}`, url: `https://github.com/octo/${id}`, connections: [] }));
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
    await click("Back to draft");
    await click("Add GitHub repo");
    vi.mocked(projectsApi.repositoryOptions).mockResolvedValue({ repositories, connectionCount: 1, failedConnectionCount: 0 });
    await click("Finish authorization");

    await vi.waitFor(() => expect(document.activeElement?.getAttribute("placeholder")).toBe("Search GitHub repos…"));
    for (const repo of repositories) {
      const option = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find(element => element.textContent?.includes(repo.fullName));
      await vi.waitFor(() => expect(option()).toBeDefined());
      await act(async () => option()!.click());
    }
    const search = document.querySelector<HTMLElement>('[placeholder="Search GitHub repos…"]')!;
    await act(async () => search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await click(mode === "create" ? "Create project" : "Save changes");
    if (mode === "create") {
      await vi.waitFor(() => expect(projectsApi.create).toHaveBeenCalledWith("company",
        expect.objectContaining({ name: "Kept draft", repositoryIds: ["one", "two"] })));
    } else {
      await vi.waitFor(() => expect(projectsApi.setRepositories).toHaveBeenCalledWith("project", ["one", "two"]));
    }
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    vi.unstubAllGlobals();
  }
});
