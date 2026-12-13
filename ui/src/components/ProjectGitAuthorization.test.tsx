// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Project } from "@groktopus/shared";
import { describe, expect, it, vi } from "vitest";
import { projectsApi } from "@/api/projects";
import { toolsApi } from "@/api/tools";
import { ProjectGitAuthorization } from "./ProjectGitAuthorization";
import { replayLeaks } from "@/lib/analytics/replay-recording.test-utils";

vi.mock("@/api/projects", () => ({
  projectsApi: {
    gitAuthorization: vi.fn(),
    setGitAuthorization: vi.fn(),
  },
}));
vi.mock("@/api/tools", () => ({ toolsApi: { listGallery: vi.fn() } }));
vi.mock("@/features/connections/ConnectionSetupFlow", () => ({
  ConnectionSetupFlow: ({ onComplete }: { onComplete: () => void }) =>
    <button type="button" onClick={onComplete}>Finish GitHub setup</button>,
}));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ProjectGitAuthorization", () => {
  it.each([true, false])("only starts account setup when GitHub App sign-in is advertised (%s)", async signInAvailable => {
    const empty = { grantId: null, authorizedByUserId: null, options: [] };
    const connected = { ...empty, options: [{ grantId: "grant-a", connectionName: "Work GitHub", login: "octo" }] };
    vi.mocked(projectsApi.gitAuthorization).mockReset().mockResolvedValueOnce(empty).mockResolvedValue(connected);
    vi.mocked(toolsApi.listGallery).mockResolvedValue({
      apps: [{ slug: "github", methods: [
        { key: "mcp-key", auth: "api_key" },
        ...(signInAvailable ? [{ key: "managed", auth: "oauth", connectorProfile: "github.code" }] : []),
      ] }],
    } as Awaited<ReturnType<typeof toolsApi.listGallery>>);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const button = (label: string) => [...document.querySelectorAll("button")].find(item => item.textContent === label);
    try {
      await act(async () => root.render(<QueryClientProvider client={client}>
        <ProjectGitAuthorization project={{ id: "project-empty", companyId: "company-a" } as Project} />
      </QueryClientProvider>));
      if (!signInAvailable) {
        await vi.waitFor(() => expect(container.textContent).toContain("GitHub account sign-in is unavailable"));
        expect(button("Connect GitHub account")).toBeUndefined();
        expect(container.querySelector('[role="combobox"]')).toBeNull();
        return;
      }
      await vi.waitFor(() => expect(button("Connect GitHub account")).toBeDefined());
      expect(container.querySelector('[role="combobox"]')).toBeNull();
      await act(async () => button("Connect GitHub account")!.click());
      await act(async () => button("Finish GitHub setup")!.click());
      await vi.waitFor(() => expect(button("Authorize project")?.disabled).toBe(false));
      expect(projectsApi.gitAuthorization).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      client.clear();
    }
  });

  it("explains standing credential consent and revokes without retaining task context", async () => {
    const saved = {
      grantId: "grant-a",
      authorizedByUserId: "user-a",
      options: [
        {
          grantId: "grant-a",
          connectionName: "Work GitHub",
          login: "fixture-login",
        },
      ],
    };
    vi.mocked(projectsApi.gitAuthorization).mockResolvedValue(saved);
    vi.mocked(projectsApi.setGitAuthorization).mockResolvedValue({
      ...saved,
      grantId: null,
      authorizedByUserId: null,
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    client.setQueryData(["project-git-authorization", "company-a", "project-a"], saved);
    const container = document.createElement("div"),
      root = createRoot(container);
    document.body.appendChild(container);
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <ProjectGitAuthorization project={{ id: "project-a", companyId: "company-a" } as Project} />
          </QueryClientProvider>,
        ),
      );
      expect(container.textContent).toContain("existing GitHub permissions");
      expect(container.textContent).toContain("Project repository editors can add repositories covered by this connection");
      expect(container.textContent).toContain("Manage repository access in the GitHub connection");
      expect(container.textContent).toContain("Task runs continue to use their own identity");
      expect(container.textContent).toContain("fixture-login");
      const authorize = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Authorize project",
      )!;
      expect(authorize.disabled).toBe(true);
      const revoke = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Revoke authorization",
      )!;
      await act(async () => {
        revoke.click();
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(projectsApi.setGitAuthorization).toHaveBeenCalledWith("project-a", null);
      expect(client.getQueryData(["project-git-authorization", "company-a", "project-a"])).toMatchObject({
        grantId: null,
      });
      expect(container.textContent).not.toContain("Revoke authorization");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      client.clear();
    }
  });

  it("masks GitHub logins in session replay", async () => {
    const saved = {
      grantId: "grant-a",
      authorizedByUserId: "user-a",
      options: [
        { grantId: "grant-a", connectionName: "Work GitHub", login: "saved-octo-quillon" },
        { grantId: "grant-b", connectionName: "Side GitHub", login: "picked-octo-varnell" },
      ],
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(["project-git-authorization", "company-a", "project-b"], saved);
    const container = document.createElement("div"),
      root = createRoot(container);
    document.body.appendChild(container);
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <ProjectGitAuthorization project={{ id: "project-b", companyId: "company-a" } as Project} />
          </QueryClientProvider>,
        ),
      );
      expect(replayLeaks("saved-octo-quillon", container)).toEqual({ rendered: true, recorded: false });
      const trigger = container.querySelector<HTMLElement>('[role="combobox"]')!;
      await act(async () => {
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      expect(replayLeaks("picked-octo-varnell", document.body)).toEqual({ rendered: true, recorded: false });
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.includes("picked-octo-varnell"))!;
      await act(async () => option.click());
      expect(replayLeaks("picked-octo-varnell", trigger)).toEqual({ rendered: true, recorded: false });
    } finally {
      await act(async () => root.unmount());
      container.remove();
      client.clear();
    }
  });
});
