import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { agents, agentWakeupRequests, aiConnectionPools, aiProviderDefaults, authUsers, companies, companyMemberships, companySecrets, connectionGrants, createDb, environmentCustomImageTemplates, environments, heartbeatRuns, issues, plugins, toolConnections } from "@groktopus/db";
import type { AiConnectionPoolMember } from "@groktopus/shared";
import type { AdapterEnvironmentTestResult } from "@groktopus/adapter-utils";
import { agentHarnessVerificationService, harnessRunnerRevisionHash, harnessVerificationDependencyRevision,
  readHarnessVerificationDependencies } from "../services/agent-harness-verification.js";
import { assertOnboardingAgentReady, startOnboardingGreeting } from "../services/onboarding-chat.js";
import * as serverAdapters from "../adapters/index.js";
import * as environmentTests from "../services/agent-environment-test.js";
import { aiConnectionService } from "../services/ai-connections.js";
import { aiConnectionRouterService } from "../services/ai-connection-router.js";
import * as aiRouterModule from "../services/ai-connection-router.js";
import { ONBOARDING_CHAT_GREETING_REASON } from "../services/onboarding-chat-prompt.js";
import { instanceSettingsService } from "../services/instance-settings.js";
import { environmentService } from "../services/environments.js";
import { secretService } from "../services/secrets.js";
import * as secretModule from "../services/secrets.js";
import { readAiConnectionConfigurationFailure } from "../services/ai-connection-configuration-failure.js";
import type { PluginWorkerManager } from "../services/plugin-worker-manager.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { agentConfigurationRevision } from "../lib/agent-configuration-revision.js";
import { createAgentSetupRunnerProofContext } from "../services/agent-setup-runner-verification.js";
import { sameAgentSetupRunnerProofContext } from "../services/agent-setup-runner-verification.js";
import { heartbeatService } from "../services/heartbeat.js";
import { configureAgentLifecycle, createAgentLifecycle } from "../services/agent-lifecycle.js";
import { registerServerAdapter, unregisterServerAdapter, type AdapterExecutionContext } from "../adapters/index.js";

const support = await getEmbeddedPostgresTestSupport();
const describePostgres = support.supported ? describe : describe.skip;
const realEnvironmentTests = environmentTests.agentEnvironmentTestService;
const realSecretService = secretService;

function waitForConsumptionReady(readiness: Promise<void>, consumption: Promise<unknown>): Promise<void> {
  let readinessSignaled = false;
  const ready = readiness.then(() => { readinessSignaled = true; });
  const completed = consumption.then(() => {
    if (!readinessSignaled) {
      throw new Error("Proof-consumption transaction finished before readiness was signaled.");
    }
  });
  return Promise.race([ready, completed]);
}

describe("waitForConsumptionReady", () => {
  it("propagates a proof-consumption failure before the readiness signal", async () => {
    const failure = new Error("locked proof context failed");
    const readiness = new Promise<void>(() => {});

    await expect(waitForConsumptionReady(readiness, Promise.reject(failure))).rejects.toBe(failure);
  });
});

describePostgres("saved harness account preflight", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let home: string;
  let agent: typeof agents.$inferSelect;
  let userId: string;
  let account: { connectionId: string; grantId: string };
  let customEnvironmentUnderTestId: string | null = null;
  let localEnvironmentBeforeTest: typeof environments.$inferSelect | null = null;
  let localEnvironmentUnderTestId: string | null = null;
  let fixtureNumber = 0;
  const binding = { provider: "openrouter", method: "api_key", mode: "responsible_user" } as const;
  const passed: AdapterEnvironmentTestResult = {
    adapterType: "opencode_local", status: "pass", testedAt: new Date().toISOString(),
    checks: [{ code: "opencode_hello_probe_passed", level: "info", message: "Fixture probe passed" }],
  };
  const release = vi.fn<(status?: "released" | "failed") => Promise<void>>();
  const allocate = vi.fn<ReturnType<typeof realEnvironmentTests>["resolveAdapterTestExecutionContext"]>();
  const probe = vi.fn<ReturnType<typeof realEnvironmentTests>["testManagedEnvironment"]>();
  const verify = () => agentHarnessVerificationService(db, {} as PluginWorkerManager).verify(agent);

  beforeAll(async () => {
    home = await realpath(await mkdtemp(path.join(os.tmpdir(), "proprio-harness-preflight-")));
    vi.stubEnv("PROPRIO_HOME", home);
    vi.stubEnv("PROPRIO_INSTANCE_ID", "harness-preflight-fixture");
    vi.stubEnv("PROPRIO_CLOUD_TENANT_SERVER_TOKEN", undefined);
    vi.stubEnv("PROPRIO_MANAGED_CONFIG", undefined);
    database = await startEmbeddedPostgresTestDatabase("proprio-harness-preflight-db-");
    db = createDb(database.connectionString);
  }, 90_000);

  beforeEach(async () => {
    release.mockReset().mockResolvedValue(undefined);
    allocate.mockReset().mockResolvedValue({
      executionTarget: null, environmentName: "Fixture execution target", fallbackChecks: [], release,
    });
    probe.mockReset().mockResolvedValue(passed);
    await instanceSettingsService(db).updateExperimental({ enableManagedSandboxOnly: false });
    vi.spyOn(environmentTests, "agentEnvironmentTestService").mockImplementation((database, manager) => ({
      ...realEnvironmentTests(database, manager),
      resolveAdapterTestEnvironmentId: vi.fn().mockResolvedValue(null),
      resolveAdapterTestExecutionContext: allocate,
      testManagedEnvironment: probe,
    }));
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected provider request"));
    const companyId = randomUUID();
    userId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Harness preflight", issuePrefix: `HP${++fixtureNumber}`, defaultResponsibleUserId: userId });
    await db.insert(authUsers).values({ id: userId, name: "Harness user", email: `${userId}@example.test`, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(companyMemberships).values({ companyId, principalId: userId, principalType: "user", status: "active", membershipRole: "member" });
    [agent] = await db.insert(agents).values({
      companyId, name: "Fixture agent", adapterType: "opencode_local", lifecycleState: "verifying",
      adapterConfig: { model: "openrouter/anthropic/claude-sonnet-4.5" }, runtimeConfig: { aiConnection: binding },
    }).returning();
    account = await aiConnectionService(db).save(companyId, userId, {
      provider: "openrouter", method: "api_key", ownership: "personal", name: "Fixture account",
      apiKey: "fixture-preflight-key", allAgents: true, agentIds: [],
    }, "fixture-preflight-key");
    await aiConnectionService(db).setDefault(companyId, userId, account.grantId);
  });

  async function localHarnessEnvironment() {
    const [existing] = await db.select().from(environments).where(eq(environments.driver, "local")).limit(1);
    localEnvironmentBeforeTest = existing ?? null;
    const environment = await environmentService(db).ensureLocalEnvironment(agent.companyId);
    localEnvironmentUnderTestId = environment.id;
    return environment;
  }

  async function customImageHarnessEnvironment(options: {
    managedByProprio?: boolean;
    selectedEnvironmentId?: string;
    resolveEffectiveSelection?: boolean;
  } = {}) {
    const environmentId = randomUUID();
    customEnvironmentUnderTestId = environmentId;
    const imageRef = (character: string) => `registry.example.test/proprio/custom@sha256:${character.repeat(64)}`;
    const capturedAt = new Date("2020-01-01T00:00:00.000Z");
    const [environment] = await db.insert(environments).values({
      id: environmentId,
      name: `Custom image harness ${environmentId.slice(0, 8)}`,
      driver: "sandbox",
      status: "active",
      config: { provider: "kubernetes", backend: "job", inCluster: true, image: imageRef("a") },
      envVars: {},
      metadata: options.managedByProprio ? { managedByProprio: true } : { managedKubernetesSandbox: true },
    }).returning();
    const [template] = await db.insert(environmentCustomImageTemplates).values({
      environmentId,
      provider: "kubernetes",
      templateKind: "image",
      templateRef: imageRef("b"),
      sourceEnvironmentConfigFingerprint: null,
      status: "active",
      capturedAt,
      createdAt: capturedAt,
      updatedAt: capturedAt,
    }).returning();
    [agent] = await db.update(agents).set({ defaultEnvironmentId: options.selectedEnvironmentId ?? environmentId })
      .where(eq(agents.id, agent.id)).returning();
    vi.mocked(environmentTests.agentEnvironmentTestService).mockImplementation((database, manager) => ({
      ...realEnvironmentTests(database, manager),
      ...(!options.resolveEffectiveSelection ? { resolveAdapterTestEnvironmentId: vi.fn().mockResolvedValue(environmentId) } : {}),
      assertAdapterTestEnvironmentForCompany: vi.fn().mockResolvedValue(undefined),
      resolveAdapterTestExecutionContext: allocate,
      testManagedEnvironment: probe,
    }));
    return { environment: environment!, template: template! };
  }

  async function managedSandboxOnlyLocalOverrideHarnessEnvironment() {
    const localEnvironment = await localHarnessEnvironment();
    const fixture = await customImageHarnessEnvironment({
      managedByProprio: true,
      selectedEnvironmentId: localEnvironment.id,
      resolveEffectiveSelection: true,
    });
    await instanceSettingsService(db).updateExperimental({ enableManagedSandboxOnly: true });
    return { ...fixture, localEnvironment };
  }

  async function promoteCustomImageTemplate(environmentId: string, oldTemplateId: string, imageCharacter: string) {
    const newTemplateId = randomUUID();
    const now = new Date();
    await db.transaction(async tx => {
      await tx.select({ id: environments.id }).from(environments).where(eq(environments.id, environmentId)).for("update");
      await tx.insert(environmentCustomImageTemplates).values({
        id: newTemplateId,
        environmentId,
        provider: "kubernetes",
        templateKind: "image",
        templateRef: `registry.example.test/proprio/custom@sha256:${imageCharacter.repeat(64)}`,
        sourceEnvironmentConfigFingerprint: null,
        status: "superseded",
        capturedAt: now,
        createdAt: now,
        updatedAt: now,
      });
      await tx.update(environmentCustomImageTemplates).set({
        status: "superseded",
        supersededByTemplateId: newTemplateId,
        updatedAt: now,
      }).where(eq(environmentCustomImageTemplates.id, oldTemplateId));
      await tx.update(environmentCustomImageTemplates).set({
        status: "active",
        supersededByTemplateId: null,
        updatedAt: now,
      }).where(eq(environmentCustomImageTemplates.id, newTemplateId));
    });
  }

  async function waitForBlockedSecretStatements(minimum: number, statement: "insert" | "update") {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const [waiting] = await db.execute<{ waiting: boolean }>(sql`
        SELECT count(*) >= ${minimum} AS waiting
          FROM pg_stat_activity
          WHERE state = 'active'
            AND wait_event_type = 'Lock'
            AND query ILIKE '%company_secrets%'
            AND query ILIKE ${`%${statement}%`}
      `);
      if (waiting?.waiting) return true;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return false;
  }

  async function useRouterPool(multiMember = false) {
    const pluginId = randomUUID(), pluginKey = `test.router.${pluginId}`;
    await db.insert(plugins).values({ id: pluginId, pluginKey, packageName: "@test/router", version: "1.0.0", apiVersion: 1,
      categories: ["connector"], status: "ready", manifestJson: { id: pluginKey, apiVersion: 1, version: "1.0.0",
        displayName: "Fixture router", description: "Router fixture", author: "Tests", categories: ["connector"],
        capabilities: ["ai.connections.route"], aiConnectionRouter: { name: "Fixture router", description: "Fixture" },
        entrypoints: { worker: "worker.js" } } } as any);
    await instanceSettingsService(db).updateExperimental({ enableAiConnectionRouters: true });
    const member: AiConnectionPoolMember = { id: randomUUID(), binding: { mode: "delegated", provider: "openrouter", method: "api_key",
      connectionId: account.connectionId, grantId: account.grantId },
      profile: { provider: "opencode", model: "openrouter/anthropic/claude-sonnet-4.5" } };
    const members: AiConnectionPoolMember[] = [member];
    if (multiMember) {
      const alternateAccount = await aiConnectionService(db).save(agent.companyId, userId, {
        provider: "openrouter", method: "api_key", ownership: "personal", name: "Alternate fixture account",
        apiKey: "fixture-alternate-key", allAgents: true, agentIds: [],
      }, "fixture-alternate-key");
      members.push({ id: randomUUID(), binding: { mode: "delegated", provider: "openrouter", method: "api_key",
        connectionId: alternateAccount.connectionId, grantId: alternateAccount.grantId },
        profile: { provider: "opencode", model: "openrouter/anthropic/claude-sonnet-4.5" } });
    }
    const manager = { isRunning: () => true, call: async (_pluginId: string, _method: string,
      request: { taskKey: string; candidates: Array<{ member: { id: string } }> }) => ({ kind: "selected",
      memberId: request.taskKey.startsWith("lifecycle:") ? request.candidates[0]!.member.id : request.candidates.at(-1)!.member.id }) } as unknown as PluginWorkerManager;
    const router = aiConnectionRouterService(db, manager);
    vi.spyOn(aiRouterModule, "aiConnectionRouterService").mockReturnValue(router);
    const pool = await router.save(pluginKey, { companyId: agent.companyId, config: { name: "Fixture pool", enabled: true,
      mode: "round_robin", thresholdPercent: 90, members } }, userId);
    const operationId = randomUUID();
    [agent] = await db.update(agents).set({ adapterType: "opencode_local", runtimeConfig: { aiConnection: { mode: "router", connectionId: pool.id } },
      lifecycleOperation: { id: operationId, responsibleUserId: userId, hostComplete: false, completedPluginIds: [], attempts: 0 },
      adapterConfig: { model: "openrouter/anthropic/claude-sonnet-4.5" } }).where(eq(agents.id, agent.id)).returning();
    return { pool, member, members, operationId, router };
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    if (customEnvironmentUnderTestId) {
      await db.delete(environments).where(eq(environments.id, customEnvironmentUnderTestId));
    }
    customEnvironmentUnderTestId = null;
    if (localEnvironmentUnderTestId) {
      if (localEnvironmentBeforeTest) {
        await db.update(environments).set({ envVars: localEnvironmentBeforeTest.envVars, metadata: localEnvironmentBeforeTest.metadata,
          updatedAt: localEnvironmentBeforeTest.updatedAt })
          .where(eq(environments.id, localEnvironmentUnderTestId));
      } else {
        await db.delete(environments).where(eq(environments.id, localEnvironmentUnderTestId));
      }
    }
    localEnvironmentBeforeTest = null;
    localEnvironmentUnderTestId = null;
  });
  afterAll(async () => {
    await database?.cleanup();
    vi.unstubAllEnvs();
    if (home) await rm(home, { recursive: true, force: true });
  });

  it("rejects a missing default before allocating a target", async () => {
    await db.delete(aiProviderDefaults).where(eq(aiProviderDefaults.companyId, agent.companyId));
    const failure = await verify().catch(error => error);
    expect(readAiConnectionConfigurationFailure(failure)).toBe("ai_connection_default_missing");
    expect(allocate).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it("rejects a revoked account before allocating a target", async () => {
    await db.update(connectionGrants).set({ status: "revoked" }).where(eq(connectionGrants.id, account.grantId));
    await expect(verify()).rejects.toThrow("Reconnect or validate the selected AI account");
    expect(allocate).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
  });

  it("rejects incompatible model routing before allocating a target", async () => {
    await db.update(agents).set({ adapterConfig: { model: "openai/gpt-5" } }).where(eq(agents.id, agent.id));
    await expect(verify()).rejects.toThrow("Select an AI connection compatible with this harness and model");
    expect(allocate).not.toHaveBeenCalled();
  });

  it("runs a valid managed probe and releases its target", async () => {
    await expect(verify()).resolves.toBe("complete");
    expect(allocate).toHaveBeenCalledOnce();
    expect(probe).toHaveBeenCalledOnce();
    expect(probe.mock.calls[0][1].config.env).toMatchObject({ OPENROUTER_API_KEY: "fixture-preflight-key" });
    expect(release).toHaveBeenCalledExactlyOnceWith("released");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("records reusable proof when a local environment row has no runner revision", async () => {
    const environment = await localHarnessEnvironment();
    vi.mocked(environmentTests.agentEnvironmentTestService).mockImplementation((database, manager) => ({
      ...realEnvironmentTests(database, manager),
      resolveAdapterTestEnvironmentId: vi.fn().mockResolvedValue(environment.id),
      assertAdapterTestEnvironmentForCompany: vi.fn().mockResolvedValue(undefined),
      resolveAdapterTestExecutionContext: allocate,
      testManagedEnvironment: probe,
    }));
    [agent] = await db.update(agents).set({ defaultEnvironmentId: environment.id }).where(eq(agents.id, agent.id)).returning();

    await expect(verify()).resolves.toBe("complete");

    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedDigest).toMatch(
      new RegExp(`^v4:hmac-sha256:${agentConfigurationRevision(verified!)}:${harnessRunnerRevisionHash(null)}:[a-f0-9]{64}:[a-f0-9]{64}$`),
    );
  });

  it("binds a stable custom-image identity through the lease", async () => {
    const { template } = await customImageHarnessEnvironment();
    const expectedIdentity = {
      id: template.id,
      capturedAt: template.capturedAt!.toISOString(),
      templateKind: "image",
      bindingField: "image",
    };

    await expect(verify()).resolves.toBe("complete");
    expect(allocate).toHaveBeenCalledWith(expect.objectContaining({
      expectedCustomImageTemplateIdentity: expectedIdentity,
    }));
  });

  it("rejects onboarding admission after a successful custom-image proof is promoted", async () => {
    const { environment, template } = await customImageHarnessEnvironment();
    await expect(verify()).resolves.toBe("complete");
    [agent] = await db.update(agents).set({ lifecycleState: "ready", status: "idle" }).where(eq(agents.id, agent.id)).returning();
    await expect(assertOnboardingAgentReady(db, { companyId: agent.companyId, agentId: agent.id })).resolves.toBeDefined();

    await promoteCustomImageTemplate(environment.id, template.id, "c");
    await expect(assertOnboardingAgentReady(db, { companyId: agent.companyId, agentId: agent.id }))
      .rejects.toMatchObject({ details: { reason: "harness_unverified" } });
  });

  it("does not record lifecycle proof when the custom image is promoted during the probe", async () => {
    const { environment, template } = await customImageHarnessEnvironment();
    let enterProbe!: () => void;
    let releaseProbe!: () => void;
    const probeEntered = new Promise<void>(resolve => { enterProbe = resolve; });
    const probeBarrier = new Promise<void>(resolve => { releaseProbe = resolve; });
    probe.mockImplementationOnce(async () => {
      enterProbe();
      await probeBarrier;
      return passed;
    });

    const verifying = verify();
    await probeEntered;
    await promoteCustomImageTemplate(environment.id, template.id, "c");
    releaseProbe();

    await expect(verifying).resolves.toBe("pending");
    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedDigest).toBeNull();
  });

  it("binds a managed-only Local override to the stable managed sandbox image", async () => {
    const { environment, template, localEnvironment } = await managedSandboxOnlyLocalOverrideHarnessEnvironment();
    const expectedIdentity = {
      id: template.id,
      capturedAt: template.capturedAt!.toISOString(),
      templateKind: "image",
      bindingField: "image",
    };

    await expect(verify()).resolves.toBe("complete");

    expect(agent.defaultEnvironmentId).toBe(localEnvironment.id);
    expect(allocate).toHaveBeenCalledWith(expect.objectContaining({
      environmentId: environment.id,
      expectedCustomImageTemplateIdentity: expectedIdentity,
    }));
    [agent] = await db.update(agents).set({ lifecycleState: "ready", status: "idle" }).where(eq(agents.id, agent.id)).returning();
    await expect(assertOnboardingAgentReady(db, { companyId: agent.companyId, agentId: agent.id })).resolves.toBeDefined();
  });

  it("does not credit a managed-only Local override when the effective image is promoted during the probe", async () => {
    const { environment, template } = await managedSandboxOnlyLocalOverrideHarnessEnvironment();
    let enterProbe!: () => void;
    let releaseProbe!: () => void;
    const probeEntered = new Promise<void>(resolve => { enterProbe = resolve; });
    const probeBarrier = new Promise<void>(resolve => { releaseProbe = resolve; });
    probe.mockImplementationOnce(async () => {
      enterProbe();
      await probeBarrier;
      return passed;
    });

    const verifying = verify();
    await probeEntered;
    await promoteCustomImageTemplate(environment.id, template.id, "c");
    releaseProbe();

    await expect(verifying).resolves.toBe("pending");
    expect(allocate).toHaveBeenCalledWith(expect.objectContaining({
      environmentId: environment.id,
      expectedCustomImageTemplateIdentity: expect.objectContaining({ id: template.id }),
    }));
    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedDigest).toBeNull();
  });

  it("does not record proof when managed-only policy changes the effective Local override during the probe", async () => {
    const { environment } = await managedSandboxOnlyLocalOverrideHarnessEnvironment();
    probe.mockImplementationOnce(async () => {
      await instanceSettingsService(db).updateExperimental({ enableManagedSandboxOnly: false });
      return passed;
    });

    await expect(verify()).resolves.toBe("pending");

    expect(allocate).toHaveBeenCalledWith(expect.objectContaining({ environmentId: environment.id }));
    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedDigest).toBeNull();
  });

  it("rejects onboarding admission after a managed-only Local override's image proof is promoted", async () => {
    const { environment, template } = await managedSandboxOnlyLocalOverrideHarnessEnvironment();
    await expect(verify()).resolves.toBe("complete");
    [agent] = await db.update(agents).set({ lifecycleState: "ready", status: "idle" }).where(eq(agents.id, agent.id)).returning();
    await expect(assertOnboardingAgentReady(db, { companyId: agent.companyId, agentId: agent.id })).resolves.toBeDefined();

    await promoteCustomImageTemplate(environment.id, template.id, "c");
    await expect(assertOnboardingAgentReady(db, { companyId: agent.companyId, agentId: agent.id }))
      .rejects.toMatchObject({ details: { reason: "harness_unverified" } });
  });

  it("does not treat an SSH private-key rotation as an allowed managed account refresh", async () => {
    const secret = await secretService(db).create(agent.companyId, {
      name: "SSH private key for proof fixture",
      key: "SSH_PRIVATE_KEY_FOR_PROOF_FIXTURE",
      provider: "local_encrypted",
      value: "fixture-ssh-private-key-v1",
    }, { userId });
    const [environment] = await db.insert(environments).values({
      name: "SSH proof fixture",
      driver: "ssh",
      status: "active",
      config: {
        host: "fixture.example.test",
        username: "fixture",
        privateKeySecretRef: { type: "secret_ref", secretId: secret.id, version: "latest" },
      },
    }).returning();
    const proofInput = {
      companyId: agent.companyId,
      setupAgentId: agent.id,
      actorUserId: userId,
      runnerChoice: "proprio" as const,
      adapterType: "proprio_runner",
      adapterConfig: { provider: "codex", model: "gpt-5.6", homeMode: "isolated" },
      accountBinding: null,
      defaultEnvironmentId: environment!.id,
      target: { driver: "ssh" },
    };
    const before = await createAgentSetupRunnerProofContext(db, proofInput);
    expect(before).not.toBeNull();
    await secretService(db).rotate(secret.id, {
      expectedLatestVersion: secret.latestVersion,
      value: "fixture-ssh-private-key-v2",
    }, { userId });
    const after = await createAgentSetupRunnerProofContext(db, proofInput);
    expect(after).not.toBeNull();
    expect(after!.dependencyFingerprint).not.toEqual(before!.dependencyFingerprint);
  });

  it("fingerprints router pool config changes independently of revision and updatedAt", async () => {
    const { pool } = await useRouterPool();
    await expect(verify()).resolves.toBe("complete");
    expect(allocate).toHaveBeenCalledOnce();
    [agent] = await db.update(agents).set({ lifecycleState: "ready", status: "idle" }).where(eq(agents.id, agent.id)).returning();
    await expect(assertOnboardingAgentReady(db, { companyId: agent.companyId, agentId: agent.id })).resolves.toBeDefined();

    const [currentPool] = await db.select().from(aiConnectionPools).where(eq(aiConnectionPools.id, pool.id));
    await db.update(aiConnectionPools).set({ config: { ...currentPool!.config, name: "Renamed fixture pool" } })
      .where(eq(aiConnectionPools.id, pool.id));
    await expect(assertOnboardingAgentReady(db, { companyId: agent.companyId, agentId: agent.id }))
      .rejects.toMatchObject({ details: { reason: "harness_unverified" } });

    await expect(verify()).resolves.toBe("complete");
    expect(allocate).toHaveBeenCalledTimes(2);
  });

  it("fingerprints router pool revision changes independently of config and updatedAt", async () => {
    const { pool } = await useRouterPool();
    await expect(verify()).resolves.toBe("complete");
    [agent] = await db.update(agents).set({ lifecycleState: "ready", status: "idle" }).where(eq(agents.id, agent.id)).returning();
    await expect(assertOnboardingAgentReady(db, { companyId: agent.companyId, agentId: agent.id })).resolves.toBeDefined();

    await db.update(aiConnectionPools).set({ revision: pool.revision + 1 }).where(eq(aiConnectionPools.id, pool.id));
    await expect(assertOnboardingAgentReady(db, { companyId: agent.companyId, agentId: agent.id }))
      .rejects.toMatchObject({ details: { reason: "harness_unverified" } });
  });

  it("fails closed when a pinned router member is removed from pool membership", async () => {
    const { pool } = await useRouterPool();
    await expect(verify()).resolves.toBe("complete");
    const [poolRow] = await db.select().from(aiConnectionPools).where(eq(aiConnectionPools.id, pool.id));
    await db.update(aiConnectionPools).set({ config: { ...poolRow!.config, members: [] }, revision: pool.revision + 1,
      updatedAt: new Date(Date.now() - 60_000) }).where(eq(aiConnectionPools.id, pool.id));

    await expect(verify()).rejects.toMatchObject({ code: "ai_connection_router_selection_changed" });
    expect(allocate).toHaveBeenCalledOnce();
    [agent] = await db.update(agents).set({ lifecycleState: "ready", status: "idle" }).where(eq(agents.id, agent.id)).returning();
    await expect(assertOnboardingAgentReady(db, { companyId: agent.companyId, agentId: agent.id }))
      .rejects.toMatchObject({ details: { reason: "harness_unverified" } });
  });

  it("retests when selected member account config changes without changing its timestamp", async () => {
    const { member } = await useRouterPool();
    await expect(verify()).resolves.toBe("complete");
    const [connection] = await db.select().from(toolConnections).where(eq(toolConnections.id, member.binding.connectionId));
    await db.update(toolConnections).set({ config: { ...connection!.config, fixtureAccountRevision: 1 } })
      .where(eq(toolConnections.id, member.binding.connectionId));
    await expect(verify()).resolves.toBe("complete");
    expect(allocate).toHaveBeenCalledTimes(2);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("dispatches a legacy queued onboarding greeting through its lifecycle-pinned member", async () => {
    const { pool, members, operationId } = await useRouterPool(true);
    [agent] = await db.update(agents).set({ adapterConfig: { ...agent.adapterConfig, cwd: process.cwd() } })
      .where(eq(agents.id, agent.id)).returning();
    await expect(verify()).resolves.toBe("complete");
    [agent] = await db.update(agents).set({ lifecycleState: "ready", status: "idle" }).where(eq(agents.id, agent.id)).returning();

    const [conversation] = await db.insert(issues).values({ companyId: agent.companyId, title: "Welcome conversation", status: "todo",
      assigneeAgentId: agent.id, responsibleUserId: userId, conversationAgentId: agent.id, conversationUserId: userId,
      conversationState: "active", originKind: "onboarding_chat" }).returning();
    let runId = "";
    const enqueueLegacyGreeting = vi.fn(async (_agentId: string, input: { source: string; reason: string;
      requestedByActorId?: string; contextSnapshot?: Record<string, unknown> }) => {
      const wakeupRequestId = randomUUID();
      runId = randomUUID();
      const contextSnapshot: Record<string, unknown> = { ...input.contextSnapshot };
      delete contextSnapshot.aiRouterTaskKey;
      await db.insert(agentWakeupRequests).values({ id: wakeupRequestId, companyId: agent.companyId, agentId: agent.id,
        source: input.source, reason: input.reason, status: "queued", requestedByActorType: "user", requestedByActorId: input.requestedByActorId });
      await db.insert(heartbeatRuns).values({ id: runId, companyId: agent.companyId, agentId: agent.id, issueId: conversation!.id,
        scopeKind: "issue", invocationSource: input.source, triggerDetail: "system", status: "queued", responsibleUserId: userId,
        wakeupRequestId, contextSnapshot });
      return { id: runId } as never;
    });
    await expect(startOnboardingGreeting(db, conversation!, userId, enqueueLegacyGreeting as never)).resolves.toBe(true);
    expect(enqueueLegacyGreeting.mock.calls[0]![1].reason).toBe(ONBOARDING_CHAT_GREETING_REASON);
    expect(enqueueLegacyGreeting.mock.calls[0]![1].contextSnapshot).toHaveProperty("aiRouterTaskKey");
    expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, runId)))[0]!.contextSnapshot)
      .not.toHaveProperty("aiRouterTaskKey");

    const execute = vi.fn(async (_input: AdapterExecutionContext) => ({
      exitCode: 0, signal: null, timedOut: false, resultJson: {},
    }));
    registerServerAdapter({ type: "opencode_local", supportsLocalAgentJwt: false, execute,
      testEnvironment: async () => ({ adapterType: "opencode_local", status: "pass", checks: [], testedAt: new Date().toISOString() }) });
    try {
      const heartbeat = heartbeatService(db);
      await heartbeat.resumeQueuedRunsForAgent(agent.companyId, agent.id);
      await heartbeat.drainActiveRunExecutions();

      const [dispatched] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, runId));
      expect(dispatched!.status, dispatched!.error ?? JSON.stringify(dispatched!.contextSnapshot)).toBe("succeeded");
      expect(dispatched!.contextSnapshot?.aiRouterTaskKey).toBe(`lifecycle:${operationId}`);
      expect(dispatched!.contextSnapshot?.aiRouterSelection).toMatchObject({ memberId: members[0]!.id, poolId: pool.id });
      expect(dispatched!.contextSnapshot?.aiRouterSelection).not.toMatchObject({ memberId: members[1]!.id });
      expect(execute).toHaveBeenCalledOnce();
    } finally {
      unregisterServerAdapter("opencode_local");
    }
  });

  it("does not record local-environment proof when its row changes during the probe", async () => {
    const environment = await localHarnessEnvironment();
    await db.update(environments).set({ envVars: { FIXTURE_VALUE: "before" } }).where(eq(environments.id, environment.id));
    vi.mocked(environmentTests.agentEnvironmentTestService).mockImplementation((database, manager) => ({
      ...realEnvironmentTests(database, manager),
      resolveAdapterTestEnvironmentId: vi.fn().mockResolvedValue(environment.id),
      assertAdapterTestEnvironmentForCompany: vi.fn().mockResolvedValue(undefined),
      resolveAdapterTestExecutionContext: allocate,
      testManagedEnvironment: probe,
    }));
    [agent] = await db.update(agents).set({ defaultEnvironmentId: environment.id }).where(eq(agents.id, agent.id)).returning();

    let releaseProbe!: () => void;
    let signalProbeStarted!: () => void;
    const probeStarted = new Promise<void>(resolve => { signalProbeStarted = resolve; });
    const probeGate = new Promise<void>(resolve => { releaseProbe = resolve; });
    probe.mockImplementationOnce(async () => { signalProbeStarted(); await probeGate; return passed; });
    const verifying = verify();
    await probeStarted;
    await db.update(environments).set({ envVars: { FIXTURE_VALUE: "after" }, updatedAt: new Date(Date.now() + 60_000) })
      .where(eq(environments.id, environment.id));
    releaseProbe();
    await expect(verifying).resolves.toBe("pending");
    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedDigest).toBeNull();
  });

  it("holds environment dependency rows through the lifecycle proof write", async () => {
    const environment = await localHarnessEnvironment();
    await db.update(environments).set({ envVars: { FIXTURE_VALUE: "before" } }).where(eq(environments.id, environment.id));
    vi.mocked(environmentTests.agentEnvironmentTestService).mockImplementation((database, manager) => ({
      ...realEnvironmentTests(database, manager),
      resolveAdapterTestEnvironmentId: vi.fn().mockResolvedValue(environment.id),
      assertAdapterTestEnvironmentForCompany: vi.fn().mockResolvedValue(undefined),
      resolveAdapterTestExecutionContext: allocate,
      testManagedEnvironment: probe,
    }));
    [agent] = await db.update(agents).set({ defaultEnvironmentId: environment.id }).where(eq(agents.id, agent.id)).returning();

    let releaseProofWrite!: () => void;
    let signalProofReady!: () => void;
    const proofReady = new Promise<void>(resolve => { signalProofReady = resolve; });
    const proofGate = new Promise<void>(resolve => { releaseProofWrite = resolve; });
    const verifying = agentHarnessVerificationService(db, {} as PluginWorkerManager, {
      afterProofDependenciesValidated: async () => { signalProofReady(); await proofGate; },
    }).verify(agent);
    await proofReady;

    const environmentWrite = db.update(environments).set({
      envVars: { FIXTURE_VALUE: "after" }, updatedAt: new Date(Date.now() - 10_000),
    }).where(eq(environments.id, environment.id));
    const environmentWriteBeforeProof = await Promise.race([
      environmentWrite.then(() => true),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), 500)),
    ]);
    releaseProofWrite();
    await expect(verifying).resolves.toBe("complete");
    await environmentWrite;
    expect(environmentWriteBeforeProof).toBe(false);

    [agent] = await db.update(agents).set({ lifecycleState: "ready", status: "idle" }).where(eq(agents.id, agent.id)).returning();
    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedAt!.getTime()).toBeGreaterThan((await db.select().from(environments)
      .where(eq(environments.id, environment.id)))[0]!.updatedAt.getTime());
    await expect(assertOnboardingAgentReady(db, { companyId: agent.companyId, agentId: agent.id }))
      .rejects.toMatchObject({ details: { reason: "harness_unverified" } });
  });

  it("checks account access again after allocation and releases on revocation", async () => {
    allocate.mockImplementationOnce(async () => {
      await db.update(connectionGrants).set({ status: "revoked" }).where(eq(connectionGrants.id, account.grantId));
      return { executionTarget: null, environmentName: "Fixture execution target", fallbackChecks: [], release };
    });
    await expect(verify()).rejects.toThrow("Reconnect or validate the selected AI account");
    expect(allocate).toHaveBeenCalledOnce();
    expect(probe).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledExactlyOnceWith("failed");
  });

  it("releases the target when the managed probe fails", async () => {
    probe.mockRejectedValueOnce(new Error("Fixture probe failure"));
    await expect(verify()).rejects.toThrow("Fixture probe failure");
    expect(release).toHaveBeenCalledExactlyOnceWith("failed");
  });

  async function useRunnerTaskEnvironment(runtimeConfig: Record<string, unknown>, homeMode?: string) {
    const pluginId = randomUUID(), pluginKey = `test.runner-tasks.${pluginId}`;
    await db.insert(plugins).values({ id: pluginId, pluginKey, packageName: "@test/runner-tasks", version: "1.0.0", apiVersion: 1,
      categories: ["automation"], status: "ready", manifestJson: { id: pluginKey, apiVersion: 1, version: "1.0.0",
        displayName: "Runner tasks", description: "Runner task fixture", author: "Proprio", categories: ["automation"],
        capabilities: ["environment.drivers.register"], entrypoints: { worker: "worker.js" },
        environmentDrivers: [{ driverKey: "tasks", displayName: "Tasks", supportsTasks: true, configSchema: { type: "object" } }] } } as any);
    const [environment] = await db.insert(environments).values({ name: `Runner tasks ${pluginId}`, driver: "plugin", status: "active",
      config: { pluginKey, driverKey: "tasks", driverConfig: {} } }).returning();
    vi.mocked(environmentTests.agentEnvironmentTestService).mockImplementation((database, manager) => ({
      ...realEnvironmentTests(database, manager),
      resolveAdapterTestEnvironmentId: vi.fn().mockResolvedValue(environment.id),
      assertAdapterTestEnvironmentForCompany: vi.fn().mockResolvedValue(undefined),
      resolveAdapterTestExecutionContext: allocate,
      testManagedEnvironment: probe,
    }));
    [agent] = await db.update(agents).set({ adapterType: "proprio_runner", runtimeConfig, defaultEnvironmentId: environment.id,
      adapterConfig: { provider: "opencode", model: "openrouter/anthropic/claude-sonnet-4.5", ...(homeMode ? { homeMode } : {}) } })
      .where(eq(agents.id, agent.id)).returning();
    return environment;
  }

  it("refuses a plugin Runner-task agent without a managed AI connection before allocating a target", async () => {
    await useRunnerTaskEnvironment({});
    await expect(verify()).rejects.toMatchObject({ code: "ai_connection_required", message: expect.stringContaining("Choose an AI connection") });
    expect(allocate).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
  });

  it("refuses a preconfigured Runner home with a saved connection before allocating a target", async () => {
    await useRunnerTaskEnvironment({ aiConnection: binding }, "preconfigured");
    await expect(verify()).rejects.toMatchObject({ code: "ai_connection_required", message: expect.stringContaining("isolated Runner home") });
    expect(allocate).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
  });

  it("verifies a plugin Runner-task agent with a managed AI connection", async () => {
    await useRunnerTaskEnvironment({ aiConnection: binding });
    await expect(verify()).resolves.toBe("complete");
    expect(allocate).toHaveBeenCalledOnce();
    expect(probe).toHaveBeenCalledOnce();
  });

  it("does not save a proof when the runner revision changes during the probe", async () => {
    const environment = await useRunnerTaskEnvironment({ aiConnection: binding });
    probe.mockImplementationOnce(async () => {
      await db.update(environments).set({ updatedAt: new Date(Date.now() + 60_000) }).where(eq(environments.id, environment.id));
      return passed;
    });
    await expect(verify()).resolves.toBe("pending");
    expect((await db.select().from(agents).where(eq(agents.id, agent.id)))[0]!.harnessVerifiedDigest).toBeNull();
  });

  it("does not record proof when the selected grant refs change during the probe", async () => {
    const [grant] = await db.select({ refs: connectionGrants.credentialSecretRefs }).from(connectionGrants)
      .where(eq(connectionGrants.id, account.grantId));
    const refs = grant!.refs;
    expect(refs.length).toBeGreaterThan(0);
    let releaseProbe!: () => void;
    let signalProbeStarted!: () => void;
    const probeStarted = new Promise<void>(resolve => { signalProbeStarted = resolve; });
    const probeGate = new Promise<void>(resolve => { releaseProbe = resolve; });
    probe.mockImplementationOnce(async () => { signalProbeStarted(); await probeGate; return passed; });
    const verifying = verify();
    await probeStarted;
    await db.update(connectionGrants).set({
      credentialSecretRefs: refs.map((ref, index) => index === 0 ? { ...ref, configPath: `${ref.configPath}.changed` } : ref),
      updatedAt: new Date(Date.now() + 60_000),
    }).where(eq(connectionGrants.id, account.grantId));
    releaseProbe();
    await expect(verifying).resolves.toBe("pending");
    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedDigest).toBeNull();
  });

  it("reuses a passed verification of the same configuration and tests again after a change", async () => {
    await expect(verify()).resolves.toBe("complete");
    expect(allocate).toHaveBeenCalledOnce();
    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedDigest).toMatch(new RegExp(`^v4:hmac-sha256:${agentConfigurationRevision(verified!)}:${harnessRunnerRevisionHash(null)}:[a-f0-9]{64}:[a-f0-9]{64}$`));
    const dependencies = await readHarnessVerificationDependencies(db, {
      companyId: verified!.companyId, binding: binding as unknown as Record<string, unknown>, environmentId: verified!.defaultEnvironmentId,
    });
    expect(verified!.harnessVerifiedDigest).toContain(`:${harnessVerificationDependencyRevision(dependencies)}:`);
    // A restart, or a return to verifying, never boots another test target.
    await expect(verify()).resolves.toBe("complete");
    expect(allocate).toHaveBeenCalledOnce();
    expect(probe).toHaveBeenCalledOnce();
    // Account checks still run: a revoked account fails before any reuse.
    const [grant] = await db.select({ status: connectionGrants.status }).from(connectionGrants).where(eq(connectionGrants.id, account.grantId));
    await db.update(connectionGrants).set({ status: "revoked" }).where(eq(connectionGrants.id, account.grantId));
    await expect(verify()).rejects.toThrow("Reconnect or validate the selected AI account");
    await db.update(connectionGrants).set({ status: grant!.status }).where(eq(connectionGrants.id, account.grantId));
    // A changed configuration is a new configuration, including values a
    // session fingerprint ignores (cwd) and literal credentials.
    const model = "openrouter/anthropic/claude-sonnet-4.5";
    let calls = 1;
    for (const adapterConfig of [{ model: "openrouter/openai/gpt-5.1" }, { model, cwd: "/tmp/proprio-missing-directory" },
      { model, env: { FIXTURE_TOKEN: "first-literal" } }, { model, env: { FIXTURE_TOKEN: "second-literal" } }]) {
      await db.update(agents).set({ adapterConfig }).where(eq(agents.id, agent.id));
      await expect(verify()).resolves.toBe("complete");
      expect(allocate).toHaveBeenCalledTimes(++calls);
    }
    // The digest is keyed: it is not a plain hash a reader could recompute.
    const [stored] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(stored!.harnessVerifiedDigest).not.toContain("second-literal");
  });

  it("tests again after the selected AI account's credential rotates", async () => {
    await expect(verify()).resolves.toBe("complete");
    const [grant] = await db.select({ refs: connectionGrants.credentialSecretRefs }).from(connectionGrants)
      .where(eq(connectionGrants.id, account.grantId));
    const secretIds = (grant?.refs ?? []).map(ref => ref.secretId);
    expect(secretIds.length).toBeGreaterThan(0);
    await secretService(db).rotate(secretIds[0]!, { value: "fixture-rotated-key" }, { userId });
    await expect(verify()).resolves.toBe("complete");
    expect(allocate).toHaveBeenCalledTimes(2);
  });

  it("retries when a credential version changes during the probe without a refresh receipt", async () => {
    const [grant] = await db.select({ refs: connectionGrants.credentialSecretRefs }).from(connectionGrants)
      .where(eq(connectionGrants.id, account.grantId));
    const secretId = grant!.refs[0]!.secretId;
    probe.mockImplementationOnce(async () => {
      await secretService(db).rotate(secretId, { value: "fixture-refreshed-key", preserveAiSessionEpoch: true }, { userId });
      return passed;
    });
    await expect(verify()).resolves.toBe("pending");
    expect((await db.select().from(agents).where(eq(agents.id, agent.id)))[0]!.harnessVerifiedDigest).toBeNull();
    await expect(verify()).resolves.toBe("complete");
    expect(allocate).toHaveBeenCalledTimes(2);
    // A person's rotation during the probe also remains uncredited.
    await db.update(agents).set({ harnessVerifiedDigest: null }).where(eq(agents.id, agent.id));
    probe.mockImplementationOnce(async () => {
      await secretService(db).rotate(secretId, { value: "fixture-person-rotated-key" }, { userId });
      return passed;
    });
    await expect(verify()).resolves.toBe("pending");
    expect((await db.select().from(agents).where(eq(agents.id, agent.id)))[0]!.harnessVerifiedDigest).toBeNull();
  });

  it("keeps lifecycle verification held and does not dispatch after an in-flight credential rotation", async () => {
    const [grant] = await db.select({ refs: connectionGrants.credentialSecretRefs }).from(connectionGrants)
      .where(eq(connectionGrants.id, account.grantId));
    const secretId = grant!.refs[0]!.secretId;
    const candidate = await createAgentLifecycle(db).requestHire(agent.companyId, {
      name: "Lifecycle rotation race",
      adapterType: "opencode_local",
      adapterConfig: { model: "openrouter/anthropic/claude-sonnet-4.5" },
      runtimeConfig: { aiConnection: binding, heartbeat: { enabled: false } },
    }, { responsibleUserId: userId });
    probe.mockImplementationOnce(async () => {
      await secretService(db).rotate(secretId, { value: "fixture-lifecycle-rotated-key" }, { userId });
      return passed;
    });
    const verification = agentHarnessVerificationService(db, {} as PluginWorkerManager);
    const onReady = vi.fn();
    let verificationFailure: unknown;
    const worker = configureAgentLifecycle(db, {
      requiredPluginIds: async () => [],
      runPlugin: async () => "complete" as const,
      runHost: async lifecycleAgent => {
        if (lifecycleAgent.lifecycleState !== "verifying") return "complete" as const;
        try {
          return await verification.verify(lifecycleAgent);
        } catch (error) {
          verificationFailure = error;
          throw error;
        }
      },
      onReady,
    });
    try {
      await worker.process(candidate.id);
      expect(verificationFailure, String(verificationFailure)).toBeUndefined();
      const [held] = await db.select().from(agents).where(eq(agents.id, candidate.id));
      expect(held).toMatchObject({
        lifecycleState: "verifying",
        lifecycleOperation: { pendingReason: "host_step_pending", pendingPasses: 1 },
        harnessVerifiedDigest: null,
      });
      expect(onReady).not.toHaveBeenCalled();
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, candidate.id))).toHaveLength(0);
    } finally {
      await worker.stop();
    }
  });

  it("keeps lifecycle held when an environment credential rotates after the probe before proof persistence", async () => {
    const environment = await localHarnessEnvironment();
    const secret = await secretService(db).create(agent.companyId, {
      name: "Lifecycle environment credential",
      key: "LIFECYCLE_ENVIRONMENT_CREDENTIAL",
      provider: "local_encrypted",
      value: "fixture-environment-secret-v1",
    }, { userId });
    await db.update(environments).set({
      envVars: {
        LIFECYCLE_ENVIRONMENT_TOKEN: { type: "secret_ref", secretId: secret.id, version: "latest" },
      },
    }).where(eq(environments.id, environment.id));
    await secretService(db).createBinding({
      companyId: agent.companyId,
      secretId: secret.id,
      targetType: "environment",
      targetId: environment.id,
      configPath: "env.LIFECYCLE_ENVIRONMENT_TOKEN",
    });
    vi.spyOn(environmentTests, "agentEnvironmentTestService").mockImplementation((database, manager) => ({
      ...realEnvironmentTests(database, manager),
      resolveAdapterTestEnvironmentId: vi.fn().mockResolvedValue(environment.id),
      assertAdapterTestEnvironmentForCompany: vi.fn().mockResolvedValue(undefined),
      resolveAdapterTestExecutionContext: allocate,
      testManagedEnvironment: probe,
    }));
    const candidate = await createAgentLifecycle(db).requestHire(agent.companyId, {
      name: "Environment credential rotation race",
      adapterType: "opencode_local",
      adapterConfig: { model: "openrouter/anthropic/claude-sonnet-4.5" },
      runtimeConfig: { aiConnection: binding, heartbeat: { enabled: false } },
      defaultEnvironmentId: environment.id,
    }, { responsibleUserId: userId });
    probe.mockImplementationOnce(async (_adapterType, context) => {
      expect(context.config.env).toMatchObject({ LIFECYCLE_ENVIRONMENT_TOKEN: "fixture-environment-secret-v1" });
      await secretService(db).rotate(secret.id, {
        expectedLatestVersion: secret.latestVersion,
        value: "fixture-environment-secret-v2",
      }, { userId });
      return passed;
    });

    const verification = agentHarnessVerificationService(db, {} as PluginWorkerManager);
    const onReady = vi.fn();
    let verificationFailure: unknown;
    const worker = configureAgentLifecycle(db, {
      requiredPluginIds: async () => [],
      runPlugin: async () => "complete" as const,
      runHost: async lifecycleAgent => {
        if (lifecycleAgent.lifecycleState !== "verifying") return "complete" as const;
        try {
          return await verification.verify(lifecycleAgent);
        } catch (error) {
          verificationFailure = error;
          throw error;
        }
      },
      onReady,
    });
    try {
      await worker.process(candidate.id);
      expect(verificationFailure, String(verificationFailure)).toBeUndefined();
      expect(probe).toHaveBeenCalledOnce();
      const [held] = await db.select().from(agents).where(eq(agents.id, candidate.id));
      expect(held).toMatchObject({
        lifecycleState: "verifying",
        lifecycleOperation: { pendingReason: "host_step_pending", pendingPasses: 1 },
        harnessVerifiedDigest: null,
      });
      expect(onReady).not.toHaveBeenCalled();
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, candidate.id))).toHaveLength(0);
    } finally {
      await worker.stop();
    }
  });

  it("does not credit a pass when an adapter secret rotates after input resolution", async () => {
    const secret = await secretService(db).create(agent.companyId, {
      name: "Lifecycle adapter credential",
      key: "LIFECYCLE_ADAPTER_CREDENTIAL",
      provider: "local_encrypted",
      value: "fixture-adapter-secret-v1",
    }, { userId });
    await secretService(db).createBinding({
      companyId: agent.companyId,
      secretId: secret.id,
      targetType: "agent",
      targetId: agent.id,
      configPath: "env.LIFECYCLE_ADAPTER_TOKEN",
    });
    [agent] = await db.update(agents).set({
      adapterConfig: {
        ...agent.adapterConfig,
        env: { LIFECYCLE_ADAPTER_TOKEN: { type: "secret_ref", secretId: secret.id, version: "latest" } },
      },
    }).where(eq(agents.id, agent.id)).returning();

    let rotatedAfterResolution = false;
    vi.spyOn(secretModule, "secretService").mockImplementation(database => {
      const service = realSecretService(database);
      const resolve = service.resolveAdapterConfigForRuntime;
      return {
        ...service,
        resolveAdapterConfigForRuntime: async (...args) => {
          const resolved = await resolve(...args);
          if (!rotatedAfterResolution) {
            rotatedAfterResolution = true;
            await realSecretService(db).rotate(secret.id, {
              expectedLatestVersion: secret.latestVersion,
              value: "fixture-adapter-secret-v2",
            }, { userId });
          }
          return resolved;
        },
      };
    });
    probe.mockImplementationOnce(async (_adapterType, context) => {
      expect(context.config.env).toMatchObject({ LIFECYCLE_ADAPTER_TOKEN: "fixture-adapter-secret-v1" });
      return passed;
    });

    await expect(verify()).resolves.toBe("pending");
    expect(rotatedAfterResolution).toBe(true);
    expect(probe).toHaveBeenCalledOnce();
    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedDigest).toBeNull();
    expect(verified!.harnessVerifiedAt).toBeNull();
  });

  it("keeps lifecycle held when an owner-scoped adapter secret rotates after the probe", async () => {
    const definition = await secretService(db).createUserSecretDefinition(agent.companyId, {
      key: `lifecycle_owner_secret_${randomUUID()}`,
      name: "Lifecycle owner-scoped credential",
      provider: "local_encrypted",
    }, { userId });
    const secret = await secretService(db).createCurrentUserSecretValue(agent.companyId, userId, {
      definitionId: definition.id,
      value: "fixture-owner-secret-v1",
    }, { userId });
    const candidate = await createAgentLifecycle(db).requestHire(agent.companyId, {
      name: "Owner-scoped credential rotation race",
      adapterType: "opencode_local",
      adapterConfig: {
        model: "openrouter/anthropic/claude-sonnet-4.5",
        env: {
          LIFECYCLE_OWNER_TOKEN: { type: "user_secret_ref", key: definition.key, version: "latest", required: true },
        },
      },
      runtimeConfig: { aiConnection: binding, heartbeat: { enabled: false } },
    }, { responsibleUserId: userId });
    await secretService(db).syncUserSecretDeclarationsForTarget(agent.companyId,
      { targetType: "agent", targetId: candidate.id }, [{
        definitionKey: definition.key,
        configPath: "env.LIFECYCLE_OWNER_TOKEN",
        envKey: "LIFECYCLE_OWNER_TOKEN",
        required: true,
      }], { replaceAll: true });
    probe.mockImplementationOnce(async (_adapterType, context) => {
      expect(context.config.env).toMatchObject({ LIFECYCLE_OWNER_TOKEN: "fixture-owner-secret-v1" });
      await secretService(db).rotateCurrentUserSecretValue(agent.companyId, userId, secret.id, {
        value: "fixture-owner-secret-v2",
      }, { userId });
      return passed;
    });

    const verification = agentHarnessVerificationService(db, {} as PluginWorkerManager);
    const onReady = vi.fn();
    let verificationFailure: unknown;
    const worker = configureAgentLifecycle(db, {
      requiredPluginIds: async () => [],
      runPlugin: async () => "complete" as const,
      runHost: async lifecycleAgent => {
        if (lifecycleAgent.lifecycleState !== "verifying") return "complete" as const;
        try {
          return await verification.verify(lifecycleAgent);
        } catch (error) {
          verificationFailure = error;
          throw error;
        }
      },
      onReady,
    });
    try {
      await worker.process(candidate.id);
      expect(verificationFailure, String(verificationFailure)).toBeUndefined();
      expect(probe).toHaveBeenCalledOnce();
      const [held] = await db.select().from(agents).where(eq(agents.id, candidate.id));
      expect(held).toMatchObject({
        lifecycleState: "verifying",
        lifecycleOperation: { pendingReason: "host_step_pending", pendingPasses: 1 },
        harnessVerifiedDigest: null,
      });
      expect(onReady).not.toHaveBeenCalled();
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, candidate.id))).toHaveLength(0);
    } finally {
      await worker.stop();
    }
  });

  it("holds adapter and owner-scoped secret rows through setup-proof consumption", async () => {
    const adapterSecret = await secretService(db).create(agent.companyId, {
      name: "Setup adapter-config credential",
      key: `setup_adapter_secret_${randomUUID()}`,
      provider: "local_encrypted",
      value: "fixture-setup-adapter-secret-v1",
    }, { userId });
    const definition = await secretService(db).createUserSecretDefinition(agent.companyId, {
      key: `setup_owner_secret_${randomUUID()}`,
      name: "Setup owner-scoped credential",
      provider: "local_encrypted",
    }, { userId });
    const secret = await secretService(db).createCurrentUserSecretValue(agent.companyId, userId, {
      definitionId: definition.id,
      value: "fixture-setup-owner-secret-v1",
    }, { userId });
    const proofInput = {
      companyId: agent.companyId,
      setupAgentId: agent.id,
      actorUserId: userId,
      secretOwnerUserId: userId,
      runnerChoice: "auto" as const,
      adapterType: "proprio_runner",
      adapterConfig: {
        provider: "codex",
        model: "gpt-5.6",
        env: {
          SETUP_ADAPTER_TOKEN: { type: "secret_ref", secretId: adapterSecret.id, version: "latest" },
          SETUP_OWNER_TOKEN: { type: "user_secret_ref", key: definition.key, version: "latest", required: true },
        },
      },
      accountBinding: null,
      defaultEnvironmentId: null,
      target: null,
    };
    const before = await createAgentSetupRunnerProofContext(db, proofInput);
    expect(before).not.toBeNull();

    let releaseConsumption!: () => void;
    let signalConsumptionReady!: () => void;
    const consumptionGate = new Promise<void>(resolve => { releaseConsumption = resolve; });
    const consumptionReady = new Promise<void>(resolve => { signalConsumptionReady = resolve; });
    const consumption = db.transaction(async tx => {
      const locked = await createAgentSetupRunnerProofContext(
        tx as unknown as Parameters<typeof createAgentSetupRunnerProofContext>[0],
        { ...proofInput, lockDependencies: true },
      );
      expect(locked).not.toBeNull();
      expect(sameAgentSetupRunnerProofContext(before!, locked!)).toBe(true);
      signalConsumptionReady();
      await consumptionGate;
    });
    const concurrentMutations: Promise<unknown>[] = [];
    let adapterRotationFinished = false;
    let ownerRotationFinished = false;
    try {
      await waitForConsumptionReady(consumptionReady, consumption);
      const adapterRotation = db.update(companySecrets).set({ updatedAt: new Date(Date.now() + 1_000) })
        .where(eq(companySecrets.id, adapterSecret.id)).then(() => { adapterRotationFinished = true; });
      const ownerRotation = db.update(companySecrets).set({ updatedAt: new Date(Date.now() + 2_000) })
        .where(eq(companySecrets.id, secret.id)).then(() => { ownerRotationFinished = true; });
      concurrentMutations.push(adapterRotation, ownerRotation);
      expect(await waitForBlockedSecretStatements(2, "update")).toBe(true);
      expect(adapterRotationFinished).toBe(false);
      expect(ownerRotationFinished).toBe(false);
    } finally {
      releaseConsumption();
      await Promise.allSettled([consumption, ...concurrentMutations]);
    }
    await consumption;
    await Promise.all(concurrentMutations);
    expect(adapterRotationFinished).toBe(true);
    expect(ownerRotationFinished).toBe(true);
  });

  it("fences a missing optional owner secret while consuming a setup proof", async () => {
    const definition = await secretService(db).createUserSecretDefinition(agent.companyId, {
      key: `setup_optional_owner_secret_${randomUUID()}`,
      name: "Optional setup owner-scoped credential",
      provider: "local_encrypted",
    }, { userId });
    const proofInput = {
      companyId: agent.companyId,
      setupAgentId: agent.id,
      actorUserId: userId,
      secretOwnerUserId: userId,
      runnerChoice: "auto" as const,
      adapterType: "proprio_runner",
      adapterConfig: {
        provider: "codex",
        model: "gpt-5.6",
        env: {
          OPTIONAL_SETUP_TOKEN: { type: "user_secret_ref", key: definition.key, version: "latest", required: false },
        },
      },
      accountBinding: null,
      defaultEnvironmentId: null,
      target: null,
    };
    const before = await createAgentSetupRunnerProofContext(db, proofInput);
    expect(before).not.toBeNull();

    let releaseConsumption!: () => void;
    let signalConsumptionReady!: () => void;
    const consumptionGate = new Promise<void>(resolve => { releaseConsumption = resolve; });
    const consumptionReady = new Promise<void>(resolve => { signalConsumptionReady = resolve; });
    const consumption = db.transaction(async tx => {
      const locked = await createAgentSetupRunnerProofContext(
        tx as unknown as Parameters<typeof createAgentSetupRunnerProofContext>[0],
        { ...proofInput, lockDependencies: true },
      );
      expect(locked).not.toBeNull();
      expect(sameAgentSetupRunnerProofContext(before!, locked!)).toBe(true);
      signalConsumptionReady();
      await consumptionGate;
    });
    const concurrentMutations: Promise<unknown>[] = [];
    let valueCreated = false;
    try {
      await waitForConsumptionReady(consumptionReady, consumption);
      const valueCreation = secretService(db).createCurrentUserSecretValue(agent.companyId, userId, {
        definitionId: definition.id,
        value: "fixture-optional-owner-secret",
      }, { userId }).then(() => { valueCreated = true; });
      concurrentMutations.push(valueCreation);
      expect(await waitForBlockedSecretStatements(1, "insert")).toBe(true);
      expect(valueCreated).toBe(false);
    } finally {
      releaseConsumption();
      await Promise.allSettled([consumption, ...concurrentMutations]);
    }
    await consumption;
    await Promise.all(concurrentMutations);
    expect(valueCreated).toBe(true);
  });

  it("records nothing when the probe tested a different account than the digest describes (A, then B, then A)", async () => {
    const other = await aiConnectionService(db).save(agent.companyId, userId, {
      provider: "openrouter", method: "api_key", ownership: "personal", name: "Second account",
      apiKey: "fixture-second-key", allAgents: true, agentIds: [],
    }, "fixture-second-key");
    // Switch to B after verify() selected A, before the probe selects its account.
    allocate.mockImplementationOnce(async () => {
      await aiConnectionService(db).setDefault(agent.companyId, userId, other.grantId);
      return { executionTarget: null, environmentName: "Fixture execution target", fallbackChecks: [], release };
    });
    // The probe tests B; switch back to A before verify() could look again.
    probe.mockImplementationOnce(async () => {
      await aiConnectionService(db).setDefault(agent.companyId, userId, account.grantId);
      return passed;
    });
    await expect(verify()).resolves.toBe("pending");
    expect((await db.select().from(agents).where(eq(agents.id, agent.id)))[0]!.harnessVerifiedDigest).toBeNull();
  });

  it("never reuses a local probe that may use the host's own credentials", async () => {
    const localProbe = vi.fn().mockResolvedValue(passed);
    vi.spyOn(serverAdapters, "requireServerAdapter").mockReturnValue({ testEnvironment: localProbe } as never);
    await db.update(agents).set({ runtimeConfig: {} }).where(eq(agents.id, agent.id));
    await expect(verify()).resolves.toBe("waiting");
    await expect(verify()).resolves.toBe("waiting");
    expect(localProbe).toHaveBeenCalledTimes(2);
    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedDigest).toBeNull();
    expect(verified!.harnessVerifiedAt).toBeNull();
  });

  it.each([
    ["codex_local", {}], ["proprio_runner", { provider: "codex" }],
  ] as const)("reports a missing saved connection for %s without probing the host login", async (adapterType, adapterConfig) => {
    const localProbe = vi.fn().mockResolvedValue(passed);
    vi.spyOn(serverAdapters, "requireServerAdapter").mockReturnValue({ testEnvironment: localProbe } as never);
    [agent] = await db.update(agents).set({ adapterType, adapterConfig, runtimeConfig: {} })
      .where(eq(agents.id, agent.id)).returning();
    await expect(verify()).rejects.toMatchObject({ code: "harness_saved_ai_connection_required" });
    expect(localProbe).not.toHaveBeenCalled();
    expect(allocate).not.toHaveBeenCalled();
    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedDigest).toBeNull();
    expect(verified!.harnessVerifiedAt).toBeNull();
  });

  it("admits an unbound process command without waiting for an AI account", async () => {
    [agent] = await db.update(agents).set({
      adapterType: "process",
      adapterConfig: { command: process.execPath, cwd: process.cwd() },
      runtimeConfig: {},
    }).where(eq(agents.id, agent.id)).returning();

    await expect(verify()).resolves.toBe("complete");

    const [verified] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(verified!.harnessVerifiedDigest).toMatch(/^v4-admission-only:/);
    expect(verified!.harnessVerifiedAt).toBeInstanceOf(Date);
  });

  it("does not record a failed verification", async () => {
    probe.mockResolvedValueOnce({ ...passed, status: "fail", checks: [{ code: "opencode_hello_probe_timed_out", level: "error", message: "timed out" }] });
    await expect(verify()).rejects.toMatchObject({ code: "harness_probe_timed_out" });
    const [failed] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(failed!.harnessVerifiedDigest).toBeNull();
    await expect(verify()).resolves.toBe("complete");
    expect(allocate).toHaveBeenCalledTimes(2);
  });
});
