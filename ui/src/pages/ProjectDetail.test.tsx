// @vitest-environment jsdom

import { ApiError } from "../api/client";
import { queryKeys } from "../lib/queryKeys";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Project } from "@groktopus/shared";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectDetail } from "./ProjectDetail";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockProjectsApi = vi.hoisted(() => ({
  get: vi.fn(),
  list: vi.fn(),
  update: vi.fn(),
}));
const mockIssuesApi = vi.hoisted(() => ({
  list: vi.fn(),
  listAll: vi.fn(),
  update: vi.fn(),
}));
const mockAgentsApi = vi.hoisted(() => ({ list: vi.fn() }));
const mockHeartbeatsApi = vi.hoisted(() => ({ liveRunsForCompany: vi.fn() }));
const mockBudgetsApi = vi.hoisted(() => ({ overview: vi.fn(), upsertPolicy: vi.fn() }));
const mockExecutionWorkspacesApi = vi.hoisted(() => ({ list: vi.fn() }));
const mockInstanceSettingsApi = vi.hoisted(() => ({ getExperimental: vi.fn() }));
const mockAssetsApi = vi.hoisted(() => ({ uploadImage: vi.fn() }));
const mockResourceMembershipsApi = vi.hoisted(() => ({
  listMine: vi.fn(),
  updateProject: vi.fn(),
}));
const mockNavigate = vi.hoisted(() => vi.fn());
const mockPushToast = vi.hoisted(() => vi.fn());
const mockParams = vi.hoisted((): { projectId: string; companyPrefix?: string } => ({ projectId: "project-1" }));
const mockSetBreadcrumbs = vi.hoisted(() => vi.fn());
const mockIssuesList = vi.hoisted(() => vi.fn());
const mockSummarySlotCard = vi.hoisted(() => vi.fn());
const mockLocation = vi.hoisted(() => ({
  pathname: "/projects/project-1/plugin-operations",
  search: "",
}));
const mockCompanyContext = vi.hoisted(() => ({
  companies: [{ id: "company-1", issuePrefix: "PAP" }] as Array<{ id: string; issuePrefix: string }>,
  selectedCompanyId: "company-1" as string | null,
}));
const mockUsePluginSlots = vi.hoisted(() => vi.fn(() => ({ slots: [] as unknown[], isLoading: false })));
const mockPluginSlotMount = vi.hoisted(() => vi.fn());

vi.mock("../api/projects", () => ({ projectsApi: mockProjectsApi }));
vi.mock("../api/issues", () => ({ issuesApi: mockIssuesApi }));
vi.mock("../api/agents", () => ({ agentsApi: mockAgentsApi }));
vi.mock("../api/heartbeats", () => ({ heartbeatsApi: mockHeartbeatsApi }));
vi.mock("../api/budgets", () => ({ budgetsApi: mockBudgetsApi }));
vi.mock("../api/execution-workspaces", () => ({ executionWorkspacesApi: mockExecutionWorkspacesApi }));
vi.mock("../api/instanceSettings", () => ({ instanceSettingsApi: mockInstanceSettingsApi }));
vi.mock("../api/assets", () => ({ assetsApi: mockAssetsApi }));
vi.mock("../api/resourceMemberships", () => ({ resourceMembershipsApi: mockResourceMembershipsApi }));

vi.mock("@/lib/router", () => ({
  Link: ({ children, to }: { children?: ReactNode; to: string }) => <a href={to}>{children}</a>,
  Navigate: ({ to }: { to: string }) => <div data-testid="navigate">{to}</div>,
  useLocation: () => ({ pathname: mockLocation.pathname, search: mockLocation.search, hash: "", state: null }),
  useNavigate: () => mockNavigate,
  useParams: () => mockParams,
}));

vi.mock("../context/CompanyContext", () => ({
  useCompany: () => ({
    companies: mockCompanyContext.companies,
    selectedCompanyId: mockCompanyContext.selectedCompanyId,
    setSelectedCompanyId: vi.fn(),
  }),
}));
vi.mock("../context/PanelContext", () => ({ usePanel: () => ({ closePanel: vi.fn() }) }));
vi.mock("../context/ToastContext", () => ({ useToastActions: () => ({ pushToast: mockPushToast }) }));
vi.mock("../context/BreadcrumbContext", () => ({ useBreadcrumbs: () => ({ setBreadcrumbs: mockSetBreadcrumbs }) }));
vi.mock("@/plugins/slots", () => ({
  PluginSlotMount: (props: unknown) => {
    mockPluginSlotMount(props);
    return <div data-testid="plugin-slot-mount" />;
  },
  PluginSlotOutlet: () => null,
  usePluginSlots: mockUsePluginSlots,
}));
vi.mock("@/plugins/launchers", () => ({ PluginLauncherOutlet: () => null }));
vi.mock("../components/ProjectProperties", () => ({
  ProjectProperties: ({ onFieldUpdate, onArchive, archivePending, archiveError }: {
    onFieldUpdate: (field: string, data: Record<string, unknown>) => void;
    onArchive: (archived: boolean) => void;
    archivePending: boolean;
    archiveError?: string;
  }) => <div data-testid="project-properties">
    <input aria-label="Unsaved project field" />
    <button onClick={() => onFieldUpdate("visibility", { visibility: "open" })}>Open project through autosave</button>
    <button disabled={archivePending} onClick={() => onArchive(true)}>Archive fixture</button>
    {archiveError && <p role="alert">{archiveError}</p>}
  </div>,
}));
vi.mock("../components/BudgetPolicyCard", () => ({
  BudgetPolicyCard: () => <div data-testid="budget-policy-card" />,
}));
vi.mock("../components/InlineEditor", () => ({
  InlineEditor: ({ value, placeholder }: { value?: string; placeholder?: string }) => (
    <span>{value || placeholder || null}</span>
  ),
}));
vi.mock("../components/ProjectWorkspacesContent", () => ({
  ProjectWorkspacesContent: () => <div data-testid="project-workspaces" />,
}));
vi.mock("../components/SummarySlotCard", () => ({
  SummarySlotCard: (props: unknown) => {
    mockSummarySlotCard(props);
    return <div data-testid="summary-slot-card">Project summary card</div>;
  },
}));
vi.mock("../components/PageTabBar", () => ({
  PageTabBar: ({ items }: { items: Array<{ value: string; label: string }> }) => (
    <div>{items.map((item) => <button key={item.value}>{item.label}</button>)}</div>
  ),
}));
vi.mock("../components/IssuesList", () => ({
  IssuesList: (props: unknown) => {
    mockIssuesList(props);
    return <div data-testid="issues-list" />;
  },
}));

async function settle() {
  for (let i = 0; i < 8; i++) { await new Promise(resolve => setTimeout(resolve, 0)); flushSync(() => {}); }
}

async function act(callback: () => void | Promise<void>) {
  let result: void | Promise<void> = undefined;
  flushSync(() => {
    result = callback();
  });
  await result;
}

function project(overrides: Partial<Project> = {}): Project {
  const now = new Date("2026-05-01T00:00:00Z");
  return {
    id: "project-1",
    companyId: "company-1",
    urlKey: "project-1",
    goalId: null,
    goalIds: [],
    goals: [],
    name: "Managed Project",
    description: null,
    status: "in_progress",
    leadAgentId: null,
    targetDate: null,
    color: "#14b8a6",
    icon: null,
    env: null,
    pauseReason: null,
    pausedAt: null,
    executionWorkspacePolicy: null,
    codebase: {
      workspaceId: null,
      repoUrl: null,
      repoRef: null,
      defaultRef: null,
      repoName: null,
      localFolder: null,
      managedFolder: "/tmp/project-1",
      effectiveLocalFolder: "/tmp/project-1",
      origin: "managed_checkout",
    },
    workspaces: [],
    primaryWorkspace: null,
    managedByPlugin: {
      id: "managed-1",
      pluginId: "plugin-1",
      pluginKey: "proprio.missions",
      pluginDisplayName: "Missions",
      resourceKind: "project",
      resourceKey: "operations",
      defaultsJson: {},
      createdAt: now,
      updatedAt: now,
    },
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function deferredProjectUpdate() {
  let resolve!: (result: Project) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Project>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("ProjectDetail", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    mockLocation.pathname = "/projects/project-1/plugin-operations";
    mockLocation.search = "";
    mockParams.projectId = "project-1";
    mockParams.companyPrefix = undefined;
    mockCompanyContext.companies = [{ id: "company-1", issuePrefix: "PAP" }];
    mockCompanyContext.selectedCompanyId = "company-1";
    mockUsePluginSlots.mockReturnValue({ slots: [], isLoading: false });
    mockProjectsApi.get.mockResolvedValue(project());
    mockProjectsApi.list.mockResolvedValue([project()]);
    mockIssuesApi.list.mockResolvedValue([]);
    mockIssuesApi.listAll.mockResolvedValue([]);
    mockAgentsApi.list.mockResolvedValue([]);
    mockHeartbeatsApi.liveRunsForCompany.mockResolvedValue([]);
    mockBudgetsApi.overview.mockResolvedValue({ policies: [] });
    mockInstanceSettingsApi.getExperimental.mockResolvedValue({ enableIsolatedWorkspaces: false });
    mockExecutionWorkspacesApi.list.mockResolvedValue([]);
    mockResourceMembershipsApi.listMine.mockResolvedValue({
      projectMemberships: {},
      agentMemberships: {},
      updatedAt: null,
    });
    mockResourceMembershipsApi.updateProject.mockResolvedValue({
      resourceType: "project",
      resourceId: "project-1",
      state: "left",
      updatedAt: new Date("2026-05-01T00:00:00Z"),
    });
  });

  afterEach(async () => {
    await act(() => root?.unmount());
    root = null;
    container.remove();
    vi.clearAllMocks();
  });

  it.each(["alias", "other project", "other company"])("preserves a draft only for a same-project route alias (%s)", async target => {
    const loaded = project({ urlKey: "managed-project" });
    mockLocation.pathname = "/projects/project-1/configuration";
    mockProjectsApi.get.mockResolvedValueOnce(loaded);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const render = () => root!.render(<QueryClientProvider client={queryClient}><ProjectDetail /></QueryClientProvider>);
    root = createRoot(container);
    await act(render);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0)); });
    const draft = container.querySelector<HTMLInputElement>('input[aria-label="Unsaved project field"]');
    expect(draft).not.toBeNull();
    draft!.value = "Unsaved repository removal";
    mockProjectsApi.get.mockImplementation(() => new Promise(() => {}));
    mockParams.projectId = target === "other project" ? "different-project" : "managed-project";
    if (target === "other company") mockCompanyContext.selectedCompanyId = "company-2";
    mockLocation.pathname = `/projects/${mockParams.projectId}/configuration`;
    await act(render);
    const after = container.querySelector<HTMLInputElement>('input[aria-label="Unsaved project field"]');
    if (target === "alias") {
      expect(after).toBe(draft);
      expect(after!.value).toBe("Unsaved repository removal");
    } else {
      expect(after).toBeNull();
    }
    await act(() => queryClient.clear());
  });

  it("refreshes cached task audiences when visibility is saved through the field autosave path", async () => {
    mockLocation.pathname = "/projects/project-1/configuration";
    mockProjectsApi.update.mockResolvedValue(project({ visibility: "open" }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = queryKeys.issues.accessGrants("cached-task");
    queryClient.setQueryData(key, [{ source: "project" }]);
    root = createRoot(container);
    await act(() => root!.render(<QueryClientProvider client={queryClient}><ProjectDetail /></QueryClientProvider>));
    await settle();
    await act(() => [...container.querySelectorAll("button")].find(button => button.textContent === "Open project through autosave")!.click());
    await settle();
    expect(mockProjectsApi.update).toHaveBeenCalledWith("project-1", { visibility: "open" }, "company-1");
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    queryClient.clear();
  });

  function openArchiveFixture() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const render = () => act(() => root!.render(<QueryClientProvider client={client}><ProjectDetail /></QueryClientProvider>));
    const go = async (ref: string, prefix = "PAP") => {
      mockLocation.pathname = `/${prefix}/projects/${ref}/configuration`;
      mockParams.projectId = ref;
      mockParams.companyPrefix = prefix;
      await render();
      await vi.waitFor(() => expect(container.querySelector('[data-testid="project-properties"]')).not.toBeNull());
    };
    const archive = async () => {
      const button = [...container.querySelectorAll("button")].find(node => node.textContent === "Archive fixture");
      expect(button?.disabled).toBe(false);
      await act(() => button!.click());
    };
    root = createRoot(container);
    mockCompanyContext.companies.push({ id: "company-2", issuePrefix: "TWO" });
    const first = project({ urlKey: "first-project", name: "First" });
    const second = project({ id: "project-2", companyId: "company-2", urlKey: "second-project", name: "Second" });
    const third = project({ id: "project-3", urlKey: "third-project", name: "Third" });
    mockProjectsApi.get.mockImplementation(async (ref) => ref === "second-project" ? second : ref === "third-project" ? third : first);
    return { client, invalidate, go, archive, render, first };
  }

  it("blocks a second archive after remount only for the submitting project", async () => {
    const { client, go, archive, first } = openArchiveFixture();
    const update = deferredProjectUpdate();
    mockProjectsApi.update.mockReturnValueOnce(update.promise);
    await go("first-project");
    await archive();
    await vi.waitFor(() => expect(mockProjectsApi.update).toHaveBeenCalledTimes(1));
    await act(() => root!.unmount());
    root = createRoot(container);
    const archiveButton = () => [...container.querySelectorAll("button")].find(node => node.textContent === "Archive fixture")!;
    await go("first-project");
    expect(archiveButton().disabled).toBe(true);
    await act(() => archiveButton().click());
    expect(mockProjectsApi.update).toHaveBeenCalledTimes(1);

    await go("third-project");
    expect(archiveButton().disabled).toBe(false);
    await go("second-project", "TWO");
    expect(archiveButton().disabled).toBe(false);
    await go("first-project");
    expect(archiveButton().disabled).toBe(true);
    mockNavigate.mockClear();
    await act(() => update.resolve({ ...first, archivedAt: new Date() }));
    await vi.waitFor(() => expect(client.isMutating()).toBe(0));
    expect(mockProjectsApi.update).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalledWith("/dashboard");
    expect(mockPushToast).not.toHaveBeenCalled();
    client.clear();
  });

  it("refreshes the archived project without navigating after the configuration unmounts", async () => {
    const { client, invalidate, go, archive, first } = openArchiveFixture();
    const update = deferredProjectUpdate();
    mockProjectsApi.update.mockReturnValueOnce(update.promise);
    await go("first-project");
    await archive();
    await vi.waitFor(() => expect(mockProjectsApi.update).toHaveBeenCalledTimes(1));
    await act(() => root!.unmount());
    root = null;
    mockNavigate.mockClear();

    await act(() => update.resolve({ ...first, archivedAt: new Date() }));
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.projects.all("company-1") }));
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockPushToast).not.toHaveBeenCalled();
    client.clear();
  });

  it("invalidates only the originating project and company when a different project is open on archive completion", async () => {
    const { client, invalidate, go, archive, first } = openArchiveFixture();
    const firstRouteKey = [...queryKeys.projects.detail("first-project"), "company-1"];
    const secondRouteKey = [...queryKeys.projects.detail("second-project"), "company-2"];
    const update = deferredProjectUpdate();
    mockProjectsApi.update.mockReturnValueOnce(update.promise);
    await go("first-project");
    await archive();
    await vi.waitFor(() => expect(mockProjectsApi.update).toHaveBeenCalledTimes(1));
    await go("second-project", "TWO");
    mockNavigate.mockClear();
    invalidate.mockClear();

    await act(() => update.resolve({ ...first, archivedAt: new Date() }));
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalled());
    expect(invalidate.mock.calls.map(([filter]) => filter?.queryKey)).toEqual(expect.arrayContaining([
      firstRouteKey, queryKeys.projects.detail(first.id), queryKeys.projects.all("company-1"),
    ]));
    expect(invalidate.mock.calls.map(([filter]) => filter?.queryKey)).not.toContainEqual(secondRouteKey);
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.projects.detail("second-project") });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.projects.all("company-2") });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockPushToast).not.toHaveBeenCalled();
    client.clear();
  });

  it("does not leak an older archive error after leaving and returning; a new failure can be retried", async () => {
    const { client, go, archive, first } = openArchiveFixture();
    const firstUpdate = deferredProjectUpdate();
    mockProjectsApi.update.mockReturnValueOnce(firstUpdate.promise)
      .mockRejectedValueOnce(new Error("Current request failed"))
      .mockResolvedValueOnce({ ...first, archivedAt: new Date() });
    await go("first-project");
    await archive();
    await vi.waitFor(() => expect(mockProjectsApi.update).toHaveBeenCalledTimes(1));
    await go("second-project", "TWO");
    await go("first-project");
    await act(() => firstUpdate.reject(new Error("Old request failed")));
    await vi.waitFor(() => expect(mockPushToast).toHaveBeenCalledTimes(1));
    expect(mockPushToast).toHaveBeenCalledWith({
      title: "Couldn’t archive project",
      body: "Return to the project’s Configuration page to try again.",
      tone: "error",
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await go("first-project");
    expect(container.querySelector('[role="alert"]')).toBeNull();

    await archive();
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toBe("Couldn’t archive the project. Try again."));
    expect(mockPushToast).toHaveBeenCalledTimes(1);
    await archive();
    await vi.waitFor(() => expect(mockNavigate).toHaveBeenCalledWith("/dashboard"));
    expect(mockProjectsApi.update.mock.calls.map(([id, , companyId]) => [id, companyId])).toEqual([
      [first.id, first.companyId], [first.id, first.companyId], [first.id, first.companyId],
    ]);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    client.clear();
  });

  it.each([
    [403, "You don’t have permission to change the project’s archive status."],
    [404, "The project is no longer available."],
  ])("shows a non-retryable %s archive failure when Configuration is closed", async (status, body) => {
    const { client, go, archive, render } = openArchiveFixture();
    const update = deferredProjectUpdate();
    mockProjectsApi.update.mockReturnValueOnce(update.promise);
    await go("first-project");
    await archive();
    await vi.waitFor(() => expect(mockProjectsApi.update).toHaveBeenCalledTimes(1));
    mockLocation.pathname = "/PAP/projects/first-project/issues";
    await render();
    expect(container.querySelector('[data-testid="project-properties"]')).toBeNull();
    await act(() => update.reject(new ApiError("Denied", status, null)));
    await vi.waitFor(() => expect(mockPushToast).toHaveBeenCalledExactlyOnceWith({
      title: "Couldn’t archive project", body, tone: "error",
    }));
    expect(mockNavigate).not.toHaveBeenCalledWith("/dashboard");
    client.clear();
  });

  it.each(["issues", "plugin-operations"])("removes cached %s after a real task-list denial", async tab => {
    mockLocation.pathname = `/projects/project-1/${tab}`;
    const read = tab === "issues" ? mockIssuesApi.listAll : mockIssuesApi.list;
    read.mockResolvedValue([{ id: "private-task", companyId: "company-1" }]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    root = createRoot(container);
    try {
      await act(() => root!.render(<QueryClientProvider client={client}><ProjectDetail /></QueryClientProvider>));
      await vi.waitFor(() => expect(mockIssuesList.mock.calls.at(-1)?.[0]).toMatchObject({ issues: [{ id: "private-task" }] }));
      read.mockRejectedValue(new ApiError("forbidden", 403, null));
      await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.issues.list("company-1") }); });
      await vi.waitFor(() => expect(container.textContent).toContain("You don’t have permission to do that."));
      expect(container.querySelector('[data-testid="issues-list"]')).toBeNull();
    } finally { client.clear(); }
  });

  it("shows managed plugin affordances and filters the operations tab by plugin origin", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root = createRoot(container);
      root.render(
        <QueryClientProvider client={queryClient}>
          <ProjectDetail />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(container.textContent).toContain("Managed by Missions");
    expect(container.textContent).toContain("Project summary card");
    expect(mockSummarySlotCard).toHaveBeenCalledWith(expect.objectContaining({
      companyId: "company-1",
      scopeKind: "project",
      scopeId: "project-1",
      title: "Project summary",
    }));
    const titleEditor = Array.from(container.querySelectorAll("span")).find((node) => node.textContent === "Managed Project");
    const summaryCard = container.querySelector('[data-testid="summary-slot-card"]');
    expect(titleEditor && summaryCard ? Boolean(titleEditor.compareDocumentPosition(summaryCard) & Node.DOCUMENT_POSITION_FOLLOWING) : false).toBe(true);
    expect(container.textContent).toContain("Plugin operations");
    expect(mockIssuesApi.list).toHaveBeenCalledWith("company-1", {
      projectId: "project-1",
      originKindPrefix: "plugin:proprio.missions",
    });
  });

  it("keeps Timeline out of the project task-list controls", async () => {
    mockLocation.pathname = "/projects/project-1/issues";
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root = createRoot(container);
      root.render(
        <QueryClientProvider client={queryClient}>
          <ProjectDetail />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const props = mockIssuesList.mock.calls.at(-1)?.[0];
    expect(props).toEqual(expect.objectContaining({ projectId: "project-1" }));
    expect(props).not.toHaveProperty("projectTimelineHref");
  });

  describe("plugin detail-tab deep links", () => {
    const PLUGIN_TAB = "plugin:proprio.plugin-llm-wiki:project-knowledge";
    const knowledgeSlot = {
      id: "project-knowledge",
      type: "detailTab",
      displayName: "Knowledge",
      entityTypes: ["project"],
      pluginId: "plugin-llm-wiki",
      pluginKey: "proprio.plugin-llm-wiki",
      pluginDisplayName: "LLM Wiki",
      pluginVersion: "0.2.0",
    };

    async function renderDetail() {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      await act(async () => {
        root = createRoot(container);
        root.render(
          <QueryClientProvider client={queryClient}>
            <ProjectDetail />
          </QueryClientProvider>,
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }

    it("keeps a cold deep link on the plugin tab while contributions are still loading", async () => {
      mockLocation.pathname = "/projects/project-1";
      mockLocation.search = `?tab=${encodeURIComponent(PLUGIN_TAB)}`;
      mockUsePluginSlots.mockReturnValue({ slots: [], isLoading: true });

      await renderDetail();

      expect(container.querySelector('[data-testid="navigate"]')).toBeNull();
      expect(container.querySelector('[data-testid="plugin-slot-mount"]')).toBeNull();
    });

    it("does not bounce to the issues tab before the company for the slots query resolves", async () => {
      // Cold reload race: the slots query is disabled until a company is
      // known, and a disabled query reports isLoading=false.
      mockLocation.pathname = "/projects/project-1";
      mockLocation.search = `?tab=${encodeURIComponent(PLUGIN_TAB)}`;
      mockCompanyContext.companies = [];
      mockCompanyContext.selectedCompanyId = null;
      mockUsePluginSlots.mockReturnValue({ slots: [], isLoading: false });

      await renderDetail();

      expect(container.querySelector('[data-testid="navigate"]')).toBeNull();
    });

    it("renders the registered plugin tab for a direct deep link", async () => {
      mockLocation.pathname = "/projects/project-1";
      mockLocation.search = `?tab=${encodeURIComponent(PLUGIN_TAB)}`;
      mockUsePluginSlots.mockReturnValue({ slots: [knowledgeSlot], isLoading: false });

      await renderDetail();

      expect(container.querySelector('[data-testid="navigate"]')).toBeNull();
      expect(container.querySelector('[data-testid="plugin-slot-mount"]')).not.toBeNull();
      expect(mockPluginSlotMount).toHaveBeenCalledWith(expect.objectContaining({
        slot: expect.objectContaining({ id: "project-knowledge", pluginKey: "proprio.plugin-llm-wiki" }),
      }));
      expect(container.textContent).toContain("Knowledge");
    });

    it("falls back to the issues tab once contributions load without the requested tab", async () => {
      mockLocation.pathname = "/projects/project-1";
      mockLocation.search = `?tab=${encodeURIComponent(PLUGIN_TAB)}`;
      mockUsePluginSlots.mockReturnValue({ slots: [], isLoading: false });

      await renderDetail();

      expect(container.querySelector('[data-testid="navigate"]')?.textContent)
        .toBe("/projects/project-1/issues");
    });
  });
});
