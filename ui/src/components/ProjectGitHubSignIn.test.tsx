// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { toolsApi } from "@/api/tools";
import { ProjectGitHubSignIn } from "./ProjectGitHubSignIn";

vi.mock("@/api/github-device", () => ({ githubDeviceApi: { availability: async () => ({ available: false }) } }));
vi.mock("@/api/tools", () => ({ toolsApi: { listGallery: vi.fn() } }));
vi.mock("@/features/connections/ConnectionSetupFlow", () => ({
  ConnectionSetupFlow: ({ requiredMethodKey, onComplete }: { requiredMethodKey: string; onComplete: () => void }) =>
    <button data-method={requiredMethodKey} onClick={onComplete}>Authorize</button>,
}));

it.each([true, false])("selects only the advertised browser authorization method (available=%s)", async available => {
  vi.mocked(toolsApi.listGallery).mockResolvedValue({
    apps: [{ slug: "github", methods: [
      { key: "key", auth: "api_key" },
      ...(available ? [{ key: "browser", auth: "oauth", connectorProfile: "github.code" }] : []),
    ] }],
  } as Awaited<ReturnType<typeof toolsApi.listGallery>>);
  const client = new QueryClient();
  const host = document.createElement("div");
  const root = createRoot(host);
  const onComplete = vi.fn();
  const onCancel = vi.fn();
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <ProjectGitHubSignIn companyId="company" onCancel={onCancel} onComplete={onComplete} />
    </QueryClientProvider>));
    if (available) {
      await vi.waitFor(() => expect(host.querySelector('[data-method="browser"]')).toBeTruthy());
      await act(async () => host.querySelector("button")!.click());
      expect(onComplete).toHaveBeenCalledOnce();
    } else {
      await vi.waitFor(() => expect(host.textContent).toContain("GitHub sign-in is unavailable"));
      expect(host.querySelector("[data-method]")).toBeNull();
      await act(async () => host.querySelector("button")!.click());
      expect(onCancel).toHaveBeenCalledOnce();
    }
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
