import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import {
  findGitHubDeviceInstallation,
  inspectGitHubDeviceInstallations,
  listGitHubDeviceInstallations,
  listGitHubAppInstallationRepositories,
  pollGitHubDeviceAuthorization,
  startGitHubDeviceAuthorization,
  verifyGitHubDeviceRepository,
  verifyGitHubDeviceAppConfiguration,
} from "./github-device-authorization.js";

const testPrivateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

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

  it("checks App ID, slug, and client ID against the server signing key before setup", async () => {
    const provider = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 42, slug: "proprio-test", client_id: "client-test" }));
    await expect(verifyGitHubDeviceAppConfiguration(provider, {
      appId: 42, appSlug: "proprio-test", clientId: "client-test", privateKey: testPrivateKey,
    })).resolves.toBeUndefined();
    expect(String(provider.mock.calls[0]?.[0])).toBe("https://api.github.com/app");
    expect(provider.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: expect.stringMatching(/^Bearer .*\./) });

    const mismatch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 43, slug: "other-app", client_id: "other-client" }));
    await expect(verifyGitHubDeviceAppConfiguration(mismatch, {
      appId: 42, appSlug: "proprio-test", clientId: "client-test", privateKey: testPrivateKey,
    })).rejects.toThrow("GitHub App configuration does not match");
  });

  it("requires installation administration authority, not repository visibility", async () => {
    const installation = {
      id: 321, app_id: 42, repository_selection: "selected", suspended_at: null,
      account: { id: 5, login: "example-org", type: "Organization" },
    };
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ installations: [
        { ...installation, app_id: 99 },
        { ...installation, id: 323, account: { ...installation.account, id: 10, login: "pending-permission" } },
        { ...installation, suspended_at: "2026-12-01T00:00:00Z" },
        { ...installation, id: 322, account: { ...installation.account, id: 9, login: "another-org" } },
        installation,
      ] }))
      .mockResolvedValueOnce(new Response(null, { status: 403, headers: { "x-accepted-github-permissions": "members=read" } }))
      .mockResolvedValueOnce(Response.json({ state: "active", role: "member" }))
      .mockResolvedValueOnce(Response.json({ state: "active", role: "admin" }))
      .mockResolvedValueOnce(Response.json({ installations: [
        { ...installation, suspended_at: "2026-12-01T00:00:00Z" },
      ] }));
    const input = { userAccessToken: "ghu_test", appId: 42, installationId: 321 };
    await expect(findGitHubDeviceInstallation(provider, input)).resolves.toEqual({
      installationId: 321, ownerId: 5, ownerLogin: "example-org",
      ownerType: "Organization", repositorySelection: "selected",
    });
    await expect(findGitHubDeviceInstallation(provider, input)).resolves.toBeNull();
  });

  it("does not expose a multi-repository organization installation to a read-only member", async () => {
    const installation = {
      id: 321, app_id: 42, repository_selection: "selected", suspended_at: null,
      account: { id: 5, login: "example-org", type: "Organization" },
    };
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ installations: [installation] }))
      .mockResolvedValueOnce(Response.json({ state: "active", role: "member" }));
    await expect(listGitHubDeviceInstallations(provider, { userAccessToken: "ghu_test", appId: 42 })).resolves.toEqual([]);
    expect(provider.mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.github.com/user/installations?per_page=100&page=1",
      "https://api.github.com/user/memberships/orgs/example-org",
    ]);
  });

  it.each([
    [403, "members=read, issues=write", "operator-actionable"],
    [403, "issues=read", "unavailable"],
    [403, null, "unavailable"],
    [404, "members=read", "unavailable"],
  ] as const)("explains only a verified Members read denial (%s, %s)", async (status, acceptedPermissions, outcome) => {
    const installation = {
      id: 321, app_id: 42, repository_selection: "selected", suspended_at: null,
      account: { id: 5, login: "example-org", type: "Organization" },
    };
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ installations: [installation] }))
      .mockResolvedValueOnce(new Response(null, {
        status,
        ...(acceptedPermissions ? { headers: { "x-accepted-github-permissions": acceptedPermissions } } : {}),
      }));
    const result = listGitHubDeviceInstallations(provider, { userAccessToken: "ghu_test", appId: 42 });
    if (outcome === "operator-actionable") {
      await expect(result).rejects.toThrow("Check the GitHub App's Members read permission, approve the installation update in GitHub, then retry.");
    } else {
      await expect(result).resolves.toEqual([]);
    }
    expect(provider.mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.github.com/user/installations?per_page=100&page=1",
      "https://api.github.com/user/memberships/orgs/example-org",
    ]);
  });

  it("reports a visible organization installation requiring an org admin without treating it as approved", async () => {
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ installations: [{
        id: 321, app_id: 42, repository_selection: "selected", suspended_at: null,
        account: { id: 5, login: "example-org", type: "Organization" },
      }] }))
      .mockResolvedValueOnce(Response.json({ state: "active", role: "member" }));
    await expect(inspectGitHubDeviceInstallations(provider, {
      userAccessToken: "ghu_test", appId: 42,
    })).resolves.toEqual({
      eligible: [], awaitingOrgApproval: [{
        installationId: 321, ownerId: 5, accountLogin: "example-org", ownerType: "Organization",
      }],
    });
  });

  it("returns no eligible installations while the user is waiting for the App to be installed", async () => {
    const provider = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ installations: [] }));
    await expect(listGitHubDeviceInstallations(provider, { userAccessToken: "ghu_test", appId: 42 })).resolves.toEqual([]);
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
    [404, "github_installation_unavailable", false],
    [403, "github_installation_denied", false],
    [429, "github_bot_temporarily_unavailable", true],
    [503, "github_bot_temporarily_unavailable", true],
  ] as const)("distinguishes GitHub catalog failure %s without exposing provider output", async (status, code, retryable) => {
    const provider = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("private provider output", { status }));
    await expect(listGitHubAppInstallationRepositories(provider, {
      appId: "42", privateKey: testPrivateKey, installationId: "123",
    })).rejects.toMatchObject({ message: expect.not.stringContaining("private provider output"), details: { code, retryable } });
  });

  it("retires a catalog credential even if GitHub returns malformed permission metadata", async () => {
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: "ghs_malformed", expires_at: "invalid", permissions: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(listGitHubAppInstallationRepositories(provider, {
      appId: "42", privateKey: testPrivateKey, installationId: "123",
    })).rejects.toThrow("could not refresh");
    expect(provider).toHaveBeenLastCalledWith("https://api.github.com/installation/token", expect.objectContaining({
      method: "DELETE", headers: expect.objectContaining({ authorization: "Bearer ghs_malformed" }),
    }));
  });

  it("returns only GitHub-confirmed installation permission levels and keeps unknown permissions unknown", async () => {
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        token: "ghs_catalog", expires_at: new Date(Date.now() + 60_000).toISOString(),
        permissions: { contents: "write", pull_requests: "read", metadata: "read" },
      }))
      .mockResolvedValueOnce(Response.json({ repositories: [{
        id: 102, full_name: "example-org/project", private: true,
      }] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(listGitHubAppInstallationRepositories(provider, {
      appId: "42", privateKey: testPrivateKey, installationId: "123",
    })).resolves.toEqual({
      repositories: [{ repositoryId: "102", fullName: "example-org/project", private: true }],
      capabilities: { contents: "write", pullRequests: "read" },
    });

    const noGrantedPermissions = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        token: "ghs_catalog", expires_at: new Date(Date.now() + 60_000).toISOString(), permissions: {},
      }))
      .mockResolvedValueOnce(Response.json({ repositories: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(listGitHubAppInstallationRepositories(noGrantedPermissions, {
      appId: "42", privateKey: testPrivateKey, installationId: "123",
    })).resolves.toEqual({ repositories: [], capabilities: { contents: "none", pullRequests: "none" } });
    expect(noGrantedPermissions.mock.calls[2]?.[1]).toMatchObject({
      method: "DELETE",
      headers: expect.objectContaining({ authorization: "Bearer ghs_catalog" }),
    });

    const unknown = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: "ghs_catalog", expires_at: new Date(Date.now() + 60_000).toISOString() }))
      .mockResolvedValueOnce(Response.json({ repositories: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(listGitHubAppInstallationRepositories(unknown, {
      appId: "42", privateKey: testPrivateKey, installationId: "123",
    })).resolves.toEqual({ repositories: [], capabilities: null });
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
