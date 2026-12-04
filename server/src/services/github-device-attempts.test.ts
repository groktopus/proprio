import { generateKeyPairSync } from "node:crypto";
import { activityLog, companies, createDb, githubDeviceAuthorizations, githubDeviceRepositoryBindings } from "@groktopus/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "../__tests__/helpers/embedded-postgres.js";
import { githubDeviceAttempts } from "./github-device-attempts.js";
import { githubDeviceRuntimeCredentials } from "./github-device-runtime-credentials.js";

const support = await getEmbeddedPostgresTestSupport();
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
    const app = { clientId: "configured-app", appId: 75 };
    let time = Date.now();
    let respond!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { respond = resolve; });
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        device_code: "private-device-code", user_code: "ABCD-1234",
        verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5,
      }))
      .mockResolvedValueOnce(Response.json({ error: "slow_down" }))
      .mockReturnValueOnce(response);
    const service = githubDeviceAttempts(db, provider, () => new Date(time));
    const attempt = await service.start(owner, app, { repository: "example-org/project" });
    expect(attempt).toMatchObject({ status: "pending", userCode: "ABCD-1234" });
    expect(JSON.stringify(attempt)).not.toContain("private-device-code");
    const [stored] = await db.select().from(githubDeviceAuthorizations).where(eq(githubDeviceAuthorizations.id, attempt.id));
    expect(stored?.credentialMaterial).toMatchObject({ scheme: "local_encrypted_v1" });
    expect(JSON.stringify(stored)).not.toContain("private-device-code");

    await expect(service.get({ ...owner, userId: "other-admin" }, attempt.id)).rejects.toMatchObject({ status: 404 });
    await service.pollDevice(owner, app, attempt.id);
    expect(provider).toHaveBeenCalledTimes(1);
    time += 5_000;
    await expect(service.pollDevice(owner, app, attempt.id)).resolves.toMatchObject({ nextPollAt: new Date(time + 10_000) });
    time += 10_000;

    const firstPoll = service.pollDevice(owner, app, attempt.id);
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(3));
    await expect(service.pollDevice(owner, app, attempt.id)).resolves.toMatchObject({ status: "pending" });
    expect(provider).toHaveBeenCalledTimes(3);
    await expect(service.cancel(owner, attempt.id)).resolves.toMatchObject({ status: "cancelled" });
    respond(Response.json({ access_token: "ghu_test", token_type: "bearer", scope: "" }));
    await expect(firstPoll).resolves.toMatchObject({ status: "cancelled" });
    const [cancelled] = await db.select().from(githubDeviceAuthorizations).where(eq(githubDeviceAuthorizations.id, attempt.id));
    expect(cancelled).toMatchObject({ credentialMaterial: null, pollLeaseId: null, userCode: null });

    provider.mockResolvedValueOnce(Response.json({
      device_code: "abandoned-device-code", user_code: "ZXCV-1234",
      verification_uri: "https://github.com/login/device", expires_in: 10, interval: 5,
    }));
    const abandoned = await service.start(owner, app, { repository: "example-org/project" });
    time += 10_000;
    provider.mockResolvedValueOnce(Response.json({
      device_code: "next-device-code", user_code: "ASDF-1234",
      verification_uri: "https://github.com/login/device", expires_in: 90, interval: 5,
    }));
    await service.start(owner, app, { repository: "example-org/another-project" });
    const [expired] = await db.select().from(githubDeviceAuthorizations).where(eq(githubDeviceAuthorizations.id, abandoned.id));
    expect(expired).toMatchObject({ status: "expired", credentialMaterial: null, userCode: null });
  });

  it("binds a verified installation once, audits completion and drops the user credential", async () => {
    const [company] = await db.insert(companies).values({ name: "GitHub installation test", issuePrefix: "GHI" }).returning();
    const owner = { companyId: company!.id, userId: "board-admin" };
    const app = { clientId: "configured-app", appId: 75 };
    let time = Date.now();
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        device_code: "private-device-code", user_code: "ABCD-1234",
        verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5,
      }))
      .mockResolvedValueOnce(Response.json({ access_token: "ghu_test", token_type: "bearer", scope: "" }))
      .mockResolvedValueOnce(Response.json({ installations: [{
        id: 42, app_id: 75, repository_selection: "selected", suspended_at: null,
        account: { id: 25, login: "example-org", type: "Organization" },
      }] }))
      .mockResolvedValueOnce(Response.json({ repositories: [{ id: 30, full_name: "Example-Org/Project", owner: { id: 25 }, permissions: { admin: true } }] }));
    const service = githubDeviceAttempts(db, provider, () => new Date(time));
    const { id } = await service.start(owner, app, { repository: "example-org/project" });
    time += 5_000;
    await expect(service.pollDevice(owner, app, id)).resolves.toMatchObject({ status: "awaiting_installation" });
    const reauthorize = vi.fn(async () => {});
    await expect(service.verifyInstallation(owner, app, id, reauthorize)).resolves.toMatchObject({ status: "completed" });
    await expect(service.verifyInstallation(owner, app, id, reauthorize)).resolves.toMatchObject({ status: "completed" });
    expect(reauthorize).toHaveBeenCalledTimes(1);
    expect(provider).toHaveBeenCalledTimes(4);

    const bindings = await db.select().from(githubDeviceRepositoryBindings)
      .where(eq(githubDeviceRepositoryBindings.companyId, owner.companyId));
    expect(bindings).toMatchObject([{ appId: "75", ownerId: "25", repositoryId: "30", installationId: "42", revokedAt: null }]);
    const audit = await db.select().from(activityLog).where(and(
      eq(activityLog.entityId, id), eq(activityLog.action, "github_device.repository_authorized"),
    ));
    expect(audit).toMatchObject([{ action: "github_device.repository_authorized", actorId: owner.userId }]);
    const [row] = await db.select().from(githubDeviceAuthorizations).where(eq(githubDeviceAuthorizations.id, id));
    expect(row).toMatchObject({ credentialMaterial: null, pollLeaseId: null });

    provider.mockResolvedValueOnce(Response.json({
      device_code: "reconnect-code", user_code: "EFGH-5678",
      verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5,
    }));
    const next = await service.start(owner, app, { repository: "example-org/project" });
    expect(await service.listRepositories(owner.companyId)).toMatchObject([{
      appId: "75", repository: "example-org/project",
    }]);
    await service.disconnect({ ...owner, userId: "other-admin" }, "75", "example-org/project");
    expect(await service.listRepositories(owner.companyId)).toEqual([]);
    await expect(service.pollDevice(owner, app, next.id)).resolves.toMatchObject({ status: "cancelled" });
    await service.disconnect(owner, "75", "example-org/project");
    const disconnects = await db.select().from(activityLog).where(and(
      eq(activityLog.companyId, owner.companyId), eq(activityLog.action, "github_device.repository_disconnected"),
    ));
    expect(disconnects).toMatchObject([{
      actorId: "other-admin", details: { revokedBindings: 1, cancelledAttempts: 1 },
    }]);
  });

  it("limits minted tokens to the verified repository and retires a token if access changes", async () => {
    const [company] = await db.insert(companies).values({ name: "GitHub token test", issuePrefix: "GHT" }).returning();
    const companyId = company!.id;
    const repository = "example-org/project";
    const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
      .export({ format: "pem", type: "pkcs8" }).toString();
    await db.insert(githubDeviceRepositoryBindings).values({
      companyId, appId: "75", repository, repositoryId: "30", installationId: "42",
      ownerId: "25", authorizedByUserId: "board-admin", authorizedAt: new Date(),
    });
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        token: "ghs_test", expires_at: new Date(Date.now() + 60_000).toISOString(),
        repositories: [{ id: 30, full_name: repository }], permissions: { contents: "read", metadata: "read" },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const issuer = githubDeviceRuntimeCredentials(db, { appId: 75, clientId: "configured-app", privateKey }, provider);
    const reauthorize = async () => {
      await githubDeviceAttempts(db).disconnect({ companyId, userId: "board-admin" }, "75", repository);
    };
    await expect(issuer.issue({ companyId, repository, mode: "checkout", reauthorize })).rejects.toMatchObject({ status: 409 });
    expect(provider.mock.calls[0]).toEqual([
      "https://api.github.com/app/installations/42/access_tokens",
      expect.objectContaining({ body: JSON.stringify({ repository_ids: [30], permissions: { contents: "read" } }) }),
    ]);
    expect(provider.mock.calls[1]).toEqual([
      "https://api.github.com/installation/token",
      expect.objectContaining({ method: "DELETE", headers: expect.objectContaining({ authorization: "Bearer ghs_test" }) }),
    ]);
    await expect(issuer.issue({ companyId, repository, mode: "terminal", reauthorize })).rejects.toMatchObject({ status: 403 });
    expect(provider).toHaveBeenCalledTimes(2);
  });
});
