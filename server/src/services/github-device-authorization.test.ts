import { describe, expect, it, vi } from "vitest";
import {
  findGitHubDeviceInstallation,
  pollGitHubDeviceAuthorization,
  startGitHubDeviceAuthorization,
  verifyGitHubDeviceRepository,
} from "./github-device-authorization.js";

const pollInput = { clientId: "test-client", deviceCode: "private-device-code", intervalSeconds: 5 };

describe("GitHub App device authorization", () => {
  it("starts at the fixed GitHub endpoint and keeps the two codes distinct", async () => {
    const provider = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      device_code: "private-device-code", user_code: "ABCD-1234",
      verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5,
    }));
    await expect(startGitHubDeviceAuthorization(provider, "test-client")).resolves.toEqual({
      deviceCode: "private-device-code", userCode: "ABCD-1234",
      verificationUrl: "https://github.com/login/device", expiresInSeconds: 900, intervalSeconds: 5,
    });
    const [url, init] = provider.mock.calls[0]!;
    expect(String(url)).toBe("https://github.com/login/device/code");
    expect(init).toMatchObject({ method: "POST", redirect: "error", body: new URLSearchParams({ client_id: "test-client" }) });
  });

  it.each([
    [{ error: "authorization_pending" }, { status: "pending", intervalSeconds: 5 }],
    [{ error: "slow_down", interval: 12 }, { status: "pending", intervalSeconds: 12 }],
    [{ error: "slow_down", interval: 2 }, { status: "pending", intervalSeconds: 10 }],
    [{ error: "access_denied" }, { status: "denied" }],
    [{ error: "expired_token" }, { status: "expired" }],
    [{ access_token: "ghu_test", token_type: "bearer", scope: "" }, { status: "authorized", userAccessToken: "ghu_test" }],
  ])("handles the provider response %#", async (payload, expected) => {
    const provider = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload));
    await expect(pollGitHubDeviceAuthorization(provider, pollInput)).resolves.toEqual(expected);
    const [url, init] = provider.mock.calls[0]!;
    expect(String(url)).toBe("https://github.com/login/oauth/access_token");
    expect((init?.body as URLSearchParams).get("device_code")).toBe(pollInput.deviceCode);
  });

  it("rejects OAuth tokens with broad scope", async () => {
    const provider = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      access_token: "gho_test", token_type: "bearer", scope: "repo",
    }));
    await expect(pollGitHubDeviceAuthorization(provider, pollInput)).rejects.toThrow("GitHub did not return a GitHub App user credential.");
  });

  it("selects only a visible, active installation of the configured App for the exact owner", async () => {
    const installation = {
      id: 321, app_id: 42, repository_selection: "selected", suspended_at: null,
      account: { id: 5, login: "example-org", type: "Organization" },
    };
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ installations: [
        { ...installation, app_id: 99 },
        { ...installation, suspended_at: "2026-12-01T00:00:00Z" },
        { ...installation, account: { ...installation.account, id: 9, login: "another-org" } },
        installation,
      ] }))
      .mockResolvedValueOnce(Response.json({ installations: [
        { ...installation, suspended_at: "2026-12-01T00:00:00Z" },
      ] }));
    const input = { userAccessToken: "ghu_test", appId: 42, ownerLogin: "example-org" };
    await expect(findGitHubDeviceInstallation(provider, input)).resolves.toEqual({
      installationId: 321, ownerId: 5, ownerLogin: "example-org",
      ownerType: "Organization", repositorySelection: "selected",
    });
    await expect(findGitHubDeviceInstallation(provider, input)).resolves.toBeNull();
  });

  it("checks the exact repository through the authorizing user's installation", async () => {
    const input = { userAccessToken: "ghu_test", installationId: 123, ownerId: 5, repository: "example-org/project" };
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ repositories: Array.from({ length: 100 }, (_, i) => ({ id: i + 1, full_name: `example-org/repo-${i}` })) }))
      .mockResolvedValueOnce(Response.json({ repositories: [{ id: 102, full_name: "Example-Org/Project", owner: { id: 5 }, permissions: { admin: true } }] }))
      .mockResolvedValueOnce(Response.json({ repositories: [{ id: 103, full_name: "example-org/other" }] }));
    await expect(verifyGitHubDeviceRepository(provider, input)).resolves.toEqual({ status: "authorized", repositoryId: 102 });
    expect(provider.mock.calls[1]).toEqual([
      "https://api.github.com/user/installations/123/repositories?per_page=100&page=2",
      expect.objectContaining({ headers: expect.objectContaining({ authorization: "Bearer ghu_test" }) }),
    ]);
    await expect(verifyGitHubDeviceRepository(provider, input)).resolves.toEqual({ status: "unavailable" });
  });

  it.each([
    { owner: { id: 5 }, permissions: { admin: false, push: true } },
    { owner: { id: 5 } },
    { owner: { id: 6 }, permissions: { admin: true } },
  ])("denies a visible repository without exact ownership and explicit admin authority %#", async (repository) => {
    const provider = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      repositories: [{ id: 102, full_name: "example-org/project", ...repository }],
    }));
    await expect(verifyGitHubDeviceRepository(provider, {
      userAccessToken: "ghu_test", installationId: 123, ownerId: 5, repository: "example-org/project",
    })).resolves.toEqual({ status: "denied" });
  });
});
