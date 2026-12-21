// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { githubDeviceApi, type GitHubDeviceAttempt } from "@/api/github-device";
import { isBlockedFromReplay, replayLeaks } from "@/lib/analytics/replay-recording.test-utils";
import { ProjectGitHubDeviceSignIn } from "./ProjectGitHubDeviceSignInForm";

vi.mock("@/api/github-device", () => ({ githubDeviceApi: { installations: vi.fn(), selectInstallation: vi.fn(), start: vi.fn(), cancel: vi.fn(), poll: vi.fn() } }));

it("cancels a late device code when the sign-in screen is dismissed", async () => {
  let resolve!: (result: GitHubDeviceAttempt) => void;
  vi.mocked(githubDeviceApi.start).mockReturnValue(new Promise(done => { resolve = done; }));
  const root = createRoot(document.createElement("div"));
  const complete = vi.fn();
  await act(async () => root.render(<StrictMode><QueryClientProvider client={new QueryClient()}>
    <ProjectGitHubDeviceSignIn companyId="company" onComplete={complete} onCancel={() => {}} />
  </QueryClientProvider></StrictMode>));
  expect(githubDeviceApi.start).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  await act(async () => resolve({ id: "late-code", status: "pending", nextPollAt: "", expiresAt: "" }));
  expect(githubDeviceApi.cancel).toHaveBeenCalledExactlyOnceWith("company", "late-code");
  expect(complete).not.toHaveBeenCalled();
});

it("asks which account to connect when both personal and organization installations are available", async () => {
  const attempt = { id: "multi", status: "awaiting_installation_selection" as const, nextPollAt: "", expiresAt: "" };
  vi.mocked(githubDeviceApi.start).mockResolvedValue(attempt);
  vi.mocked(githubDeviceApi.installations).mockResolvedValueOnce([]).mockResolvedValue([
    { installationId: "1", accountLogin: "octocat" },
    { installationId: "2", accountLogin: "octo-org" },
  ]);
  vi.mocked(githubDeviceApi.selectInstallation).mockResolvedValue({ ...attempt, status: "completed" });
  const host = document.createElement("div");
  const root = createRoot(host);
  const complete = vi.fn();
  try {
    await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>
      <ProjectGitHubDeviceSignIn companyId="company" onComplete={complete} onCancel={() => {}} />
    </QueryClientProvider>));
    await vi.waitFor(() => expect(host.textContent).toContain("No GitHub accounts are available"));
    const refresh = [...host.querySelectorAll("button")].find(button => button.textContent === "Refresh accounts")!;
    await act(async () => refresh.click());
    await vi.waitFor(() => expect(host.textContent).toContain("octo-org"));
    expect(replayLeaks("octo-org", host)).toEqual({ rendered: true, recorded: false });
    expect(githubDeviceApi.selectInstallation).not.toHaveBeenCalled();
    const org = [...host.querySelectorAll("button")].find(button => button.textContent === "octo-org")!;
    await act(async () => org.click());
    await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce());
    expect(githubDeviceApi.selectInstallation).toHaveBeenCalledWith("company", "multi", "2");
  } finally {
    await act(async () => root.unmount());
  }
});

it.each(["denied", "expired"] as const)("starts a new attempt after GitHub reports %s", async status => {
  const previous = { id: "old", status, nextPollAt: "", expiresAt: "" };
  vi.mocked(githubDeviceApi.start).mockReset().mockResolvedValueOnce(previous).mockResolvedValueOnce({
    ...previous, id: "new", status: "pending", userCode: "NEW-CODE", nextPollAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const complete = vi.fn();
  try {
    await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>
      <ProjectGitHubDeviceSignIn companyId="company" onComplete={complete} onCancel={() => {}} />
    </QueryClientProvider>));
    expect(host.textContent).toContain(status);
    const retry = [...host.querySelectorAll("button")].find(button => button.textContent === "Try again")!;
    expect(document.activeElement).toBe(retry);
    await act(async () => retry.click());
    expect(host.textContent).toContain("NEW-CODE");
    expect(isBlockedFromReplay("NEW-CODE", host)).toBe(true);
    expect(githubDeviceApi.start).toHaveBeenCalledTimes(2);
    expect(complete).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("shows the named organization and approval owner while waiting for approval", async () => {
  vi.mocked(githubDeviceApi.start).mockReset().mockResolvedValue({ id: "approval", status: "awaiting_org_approval",
    nextPollAt: new Date(Date.now() + 60_000).toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
    pendingOrganizations: [{ accountLogin: "octo-org", ownerType: "Organization" }] });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>
      <ProjectGitHubDeviceSignIn companyId="company" onComplete={() => {}} onCancel={() => {}} />
    </QueryClientProvider>));
    expect(host.textContent).toContain("Organization approval is pending for octo-org");
    expect(host.textContent).toContain("owner or admin must approve");
    expect(host.querySelector('a[href="https://github.com/organizations/octo-org/settings/installations"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("does not idle-poll installation approval and rechecks on return to the tab", async () => {
  vi.useFakeTimers();
  const waiting = { id: "approval", status: "awaiting_org_approval" as const,
    nextPollAt: new Date(Date.now() - 5000).toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
    pendingOrganizations: [{ accountLogin: "octo-org", ownerType: "Organization" as const }] };
  vi.mocked(githubDeviceApi.start).mockReset().mockResolvedValue(waiting);
  vi.mocked(githubDeviceApi.poll).mockReset().mockResolvedValue({ ...waiting, status: "completed" });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  const host = document.createElement("div");
  const root = createRoot(host);
  const complete = vi.fn();
  try {
    await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>
      <ProjectGitHubDeviceSignIn companyId="company" onComplete={complete} onCancel={() => {}} />
    </QueryClientProvider>));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(githubDeviceApi.poll).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(githubDeviceApi.poll).toHaveBeenCalledExactlyOnceWith("company", "approval");
    expect(complete).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it("lets a person manually recheck an installation approval", async () => {
  const waiting = { id: "install", status: "awaiting_installation" as const,
    nextPollAt: new Date(Date.now() - 5000).toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString() };
  vi.mocked(githubDeviceApi.start).mockReset().mockResolvedValue(waiting);
  vi.mocked(githubDeviceApi.poll).mockReset().mockResolvedValue({ ...waiting, status: "completed" });
  const host = document.createElement("div");
  const root = createRoot(host);
  const complete = vi.fn();
  try {
    await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>
      <ProjectGitHubDeviceSignIn companyId="company" onComplete={complete} onCancel={() => {}} />
    </QueryClientProvider>));
    const check = [...host.querySelectorAll("button")].find(button => button.textContent === "Check again")!;
    await act(async () => check.click());
    expect(githubDeviceApi.poll).toHaveBeenCalledExactlyOnceWith("company", "install");
    expect(complete).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); }
});
