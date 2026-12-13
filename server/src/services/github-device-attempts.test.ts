import { activityLog, companies, createDb, githubDeviceAuthorizations, githubDeviceInstallations, githubDeviceRepositoryBindings } from "@groktopus/db";
import { and, eq } from "drizzle-orm";
import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "../__tests__/helpers/embedded-postgres.js";
import { githubDeviceAttempts } from "./github-device-attempts.js";

const support = await getEmbeddedPostgresTestSupport();
const testPrivateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
describe.skipIf(!support.supported)("GitHub device attempt persistence", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;

  beforeAll(async () => {
    vi.stubEnv("PROPRIO_SECRETS_MASTER_KEY", "a".repeat(32));
    database = await startEmbeddedPostgresTestDatabase("proprio-github-device-");
    db = createDb(database.connectionString);
  });

  afterAll(async () => {
    await db?.$client.end({ timeout: 1 });
    await database?.cleanup();
    vi.unstubAllEnvs();
  });

  it("scopes the attempt, throttles polling and clears credentials when cancelled during an exchange", async () => {
    const [company] = await db.insert(companies).values({ name: "GitHub device test" }).returning();
    const owner = { companyId: company!.id, userId: "board-admin" };
    const app = { clientId: "configured-app", appId: 75, appSlug: "proprio-test", privateKey: testPrivateKey };
    let time = Date.now();
    let respond!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { respond = resolve; });
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 75, slug: "proprio-test", client_id: "configured-app" }))
      .mockResolvedValueOnce(Response.json({
        device_code: "private-device-code", user_code: "ABCD-1234",
        verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5,
      }))
      .mockResolvedValueOnce(Response.json({ error: "slow_down" }))
      .mockReturnValueOnce(response);
    const service = githubDeviceAttempts(db, provider, () => new Date(time));
    const attempt = await service.start(owner, app);
    expect(attempt).toMatchObject({ status: "pending", userCode: "ABCD-1234" });
    expect(JSON.stringify(attempt)).not.toContain("private-device-code");
    const [stored] = await db.select().from(githubDeviceAuthorizations).where(eq(githubDeviceAuthorizations.id, attempt.id));
    expect(stored?.credentialMaterial).toMatchObject({ scheme: "local_encrypted_v1" });
    expect(JSON.stringify(stored)).not.toContain("private-device-code");

    await expect(service.get({ ...owner, userId: "other-admin" }, attempt.id)).rejects.toMatchObject({ status: 404 });
    await service.pollDevice(owner, app, attempt.id);
    expect(provider).toHaveBeenCalledTimes(2);
    time += 5_000;
    await expect(service.pollDevice(owner, app, attempt.id)).resolves.toMatchObject({ nextPollAt: new Date(time + 10_000) });
    time += 10_000;

    const firstPoll = service.pollDevice(owner, app, attempt.id);
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(4));
    await expect(service.pollDevice(owner, app, attempt.id)).resolves.toMatchObject({ status: "pending" });
    expect(provider).toHaveBeenCalledTimes(4);
    await expect(service.cancel(owner, attempt.id)).resolves.toMatchObject({ status: "cancelled" });
    respond(Response.json({ access_token: "ghu_test", token_type: "bearer", scope: "" }));
    await expect(firstPoll).resolves.toMatchObject({ status: "cancelled" });
    const [cancelled] = await db.select().from(githubDeviceAuthorizations).where(eq(githubDeviceAuthorizations.id, attempt.id));
    expect(cancelled).toMatchObject({ credentialMaterial: null, pollLeaseId: null, userCode: null });
  });

  it("requires selection when several App installations are available, audits and persists company authorization", async () => {
    const [company] = await db.insert(companies).values({ name: "GitHub installation test", issuePrefix: "GHI" }).returning();
    const owner = { companyId: company!.id, userId: "board-admin" };
    const app = { clientId: "configured-app", appId: 75, appSlug: "proprio-test", privateKey: testPrivateKey };
    let time = Date.now();
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 75, slug: "proprio-test", client_id: "configured-app" }))
      .mockResolvedValueOnce(Response.json({
        device_code: "private-device-code", user_code: "ABCD-1234",
        verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5,
      }))
      .mockResolvedValueOnce(Response.json({ access_token: "ghu_test", token_type: "bearer", scope: "" }))
      .mockResolvedValueOnce(Response.json({ installations: [{
        id: 42, app_id: 75, repository_selection: "selected", suspended_at: null,
        account: { id: 25, login: "example-org", type: "Organization" },
      }, {
        id: 43, app_id: 75, repository_selection: "all", suspended_at: null,
        account: { id: 25, login: "example-org", type: "Organization" },
      }] }))
      .mockResolvedValueOnce(Response.json({ state: "active", role: "admin" }))
      .mockResolvedValueOnce(Response.json({ installations: [{
        id: 42, app_id: 75, repository_selection: "selected", suspended_at: null,
        account: { id: 25, login: "example-org", type: "Organization" },
      }, {
        id: 43, app_id: 75, repository_selection: "all", suspended_at: null,
        account: { id: 25, login: "example-org", type: "Organization" },
      }] }))
      .mockResolvedValueOnce(Response.json({ state: "active", role: "admin" }));
    const service = githubDeviceAttempts(db, provider, () => new Date(time));
    const { id } = await service.start(owner, app);
    time += 5_000;
    await expect(service.pollDevice(owner, app, id)).resolves.toMatchObject({ status: "awaiting_installation" });
    await expect(service.listAttemptInstallations(owner, app, id)).resolves.toMatchObject([
      { installationId: 42, ownerLogin: "example-org" }, { installationId: 43, ownerLogin: "example-org" },
    ]);
    await expect(service.requireInstallationSelection(owner, id)).resolves.toMatchObject({ status: "awaiting_installation_selection" });
    const reauthorize = vi.fn(async () => {});
    await expect(service.authorizeInstallation(owner, app, id, "42", reauthorize)).resolves.toMatchObject({ status: "completed" });
    await expect(service.authorizeInstallation(owner, app, id, "42", reauthorize)).resolves.toMatchObject({ status: "completed" });
    expect(reauthorize).toHaveBeenCalledTimes(1);
    expect(provider).toHaveBeenCalledTimes(7);

    const authorized = await db.select().from(githubDeviceInstallations)
      .where(eq(githubDeviceInstallations.companyId, owner.companyId));
    expect(authorized).toMatchObject([{ appId: "75", ownerId: "25", ownerLogin: "example-org", installationId: "42", revokedAt: null }]);
    const audit = await db.select().from(activityLog).where(and(
      eq(activityLog.entityId, id), eq(activityLog.action, "github_device.installation_authorized"),
    ));
    expect(audit).toMatchObject([{ action: "github_device.installation_authorized", actorId: owner.userId }]);
    const [row] = await db.select().from(githubDeviceAuthorizations).where(eq(githubDeviceAuthorizations.id, id));
    expect(row).toMatchObject({ credentialMaterial: null, pollLeaseId: null });

    const secondOwner = { companyId: owner.companyId, userId: "another-workspace-admin" };
    provider.mockResolvedValueOnce(Response.json({ id: 75, slug: "proprio-test", client_id: "configured-app" }))
      .mockResolvedValueOnce(Response.json({
        device_code: "member-device-code", user_code: "MNOP-1234",
        verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5,
      }))
      .mockResolvedValueOnce(Response.json({ access_token: "ghu_member", token_type: "bearer", scope: "" }))
      .mockResolvedValueOnce(Response.json({ installations: [{
        id: 42, app_id: 75, repository_selection: "selected", suspended_at: null,
        account: { id: 25, login: "example-org", type: "Organization" },
      }] }))
      .mockResolvedValueOnce(Response.json({ state: "active", role: "member" }))
      .mockResolvedValueOnce(Response.json({ installations: [{
        id: 42, app_id: 75, repository_selection: "selected", suspended_at: null,
        account: { id: 25, login: "example-org", type: "Organization" },
      }] }))
      .mockResolvedValueOnce(Response.json({ state: "active", role: "member" }))
      .mockResolvedValueOnce(Response.json({
        token: "ghs_recheck", expires_at: new Date(Date.now() + 60_000).toISOString(),
        permissions: { contents: "write", pull_requests: "write", metadata: "read" },
      }))
      .mockResolvedValueOnce(Response.json({ repositories: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const memberAttempt = await service.start(secondOwner, app);
    time += 5_000;
    await expect(service.pollDevice(secondOwner, app, memberAttempt.id)).resolves.toMatchObject({ status: "awaiting_installation" });
    await expect(service.inspectAttemptInstallations(secondOwner, app, memberAttempt.id)).resolves.toMatchObject({
      eligible: [], awaitingOrgApproval: [{ installationId: 42, accountLogin: "example-org" }],
    });
    const reused = await service.completeUsingExistingApproval(secondOwner, app, memberAttempt.id, "42", async () => {});
    expect(reused).toMatchObject({ reused: true, attempt: { status: "completed" } });
    const [retainedApproval] = await db.select().from(githubDeviceInstallations)
      .where(eq(githubDeviceInstallations.companyId, owner.companyId));
    expect(retainedApproval).toMatchObject({ authorizedByUserId: owner.userId, installationId: "42" });
    const reuseAudit = await db.select().from(activityLog).where(and(
      eq(activityLog.companyId, owner.companyId), eq(activityLog.action, "github_device.authorization_reused_approved_installation"),
    ));
    expect(reuseAudit).toMatchObject([{ actorId: secondOwner.userId, details: { installationId: "42" } }]);

    provider.mockResolvedValueOnce(Response.json({ id: 75, slug: "proprio-test", client_id: "configured-app" }))
      .mockResolvedValueOnce(Response.json({
      device_code: "reconnect-code", user_code: "EFGH-5678",
      verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5,
      }));
    const next = await service.start(owner, app);
    expect(await service.listInstallations(owner.companyId, "75")).toMatchObject([{ installationId: "42" }]);
    time += 901_000;
    await expect(service.get(owner, next.id)).resolves.toMatchObject({ status: "expired" });
    provider.mockResolvedValueOnce(Response.json({
      token: "ghs_catalog", expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      permissions: { contents: "write", pull_requests: "write", metadata: "read" },
    }))
      .mockResolvedValueOnce(Response.json({ repositories: [{
        id: 30, full_name: "Example-Org/Project", private: true, owner: { type: "Organization" },
      }] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(service.listRepositories(owner.companyId, app)).resolves.toMatchObject([{
      appId: "75", installationId: "42", repository: "example-org/project", repositoryId: "30",
      fullName: "Example-Org/Project", private: true, ownerType: "organization",
      capabilities: { contents: "write", pullRequests: "write" },
    }]);
    provider.mockResolvedValueOnce(Response.json({ id: 75, slug: "proprio-test", client_id: "configured-app" }))
      .mockResolvedValueOnce(Response.json({
        device_code: "second-reconnect-code", user_code: "JKLM-1234",
        verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5,
      }));
    const pending = await service.start(owner, app);
    await service.disconnect({ ...owner, userId: "other-admin" }, "75", "42");
    expect(await service.listInstallations(owner.companyId, "75")).toEqual([]);
    await expect(service.pollDevice(owner, app, pending.id)).resolves.toMatchObject({ status: "cancelled" });
    await service.disconnect(owner, "75", "42");
    const disconnects = await db.select().from(activityLog).where(and(
      eq(activityLog.companyId, owner.companyId), eq(activityLog.action, "github_device.installation_disconnected"),
    ));
    expect(disconnects).toMatchObject([{
      actorId: "other-admin", details: { revokedInstallations: 1, cancelledAttempts: 1 },
    }]);
  });

  it("expires legacy repo-consent attempts and does not promote old repository bindings", async () => {
    const [company] = await db.insert(companies).values({ name: "Legacy GitHub consent test", issuePrefix: "LGC" }).returning();
    const owner = { companyId: company!.id, userId: "legacy-admin" };
    const app = { clientId: "configured-app", appId: 75, appSlug: "proprio-test", privateKey: testPrivateKey };
    const [legacy] = await db.insert(githubDeviceAuthorizations).values({
      companyId: owner.companyId, initiatedByUserId: owner.userId,
      appClientId: app.clientId, appId: String(app.appId), repository: "example-org/one-repo",
      userCode: null, credentialMaterial: { scheme: "legacy-encrypted" }, status: "awaiting_installation",
      pollIntervalSeconds: 5, nextPollAt: new Date(), expiresAt: new Date(Date.now() + 60_000),
    }).returning();
    await db.insert(githubDeviceRepositoryBindings).values({
      companyId: owner.companyId, appId: String(app.appId), repository: "example-org/one-repo",
      repositoryId: "400", installationId: "101", ownerId: "25", authorizedByUserId: owner.userId,
      authorizedAt: new Date(), revokedAt: null,
    });
    const provider = vi.fn<typeof fetch>();
    const service = githubDeviceAttempts(db, provider);

    await expect(service.pollDevice(owner, app, legacy!.id)).resolves.toMatchObject({ status: "expired" });
    expect(provider).not.toHaveBeenCalled();
    const [expired] = await db.select().from(githubDeviceAuthorizations).where(eq(githubDeviceAuthorizations.id, legacy!.id));
    expect(expired).toMatchObject({ credentialMaterial: null, userCode: null, status: "expired" });
    expect(await service.listInstallations(owner.companyId, String(app.appId))).toEqual([]);
    await expect(service.listRepositories(owner.companyId, app)).resolves.toEqual([]);
    const oldBindings = await db.select().from(githubDeviceRepositoryBindings).where(eq(githubDeviceRepositoryBindings.companyId, owner.companyId));
    expect(oldBindings).toHaveLength(1);
  });
});
