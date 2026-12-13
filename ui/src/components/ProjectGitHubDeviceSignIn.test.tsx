// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { githubDeviceApi, type GitHubDeviceAttempt } from "@/api/github-device";
import { ProjectGitHubDeviceSignIn } from "./ProjectGitHubDeviceSignIn";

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
  vi.mocked(githubDeviceApi.installations).mockResolvedValue([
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
    await vi.waitFor(() => expect(host.textContent).toContain("octo-org"));
    expect(githubDeviceApi.selectInstallation).not.toHaveBeenCalled();
    const org = [...host.querySelectorAll("button")].find(button => button.textContent === "octo-org")!;
    await act(async () => org.click());
    await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce());
    expect(githubDeviceApi.selectInstallation).toHaveBeenCalledWith("company", "multi", "2");
  } finally {
    await act(async () => root.unmount());
  }
});
