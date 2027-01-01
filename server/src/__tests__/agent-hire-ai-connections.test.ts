import { enableRunFailureReporting } from "./helpers/run-failure-reporting.js";
import * as codexAdapter from "@groktopus/adapter-codex-local/server";
import { WORKSPACE_RESTORE_LOCK_TIMEOUT_CODE } from "@groktopus/adapter-utils/workspace-restore-merge";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, agents, authUsers, companies, companyMemberships, companySecrets, connectionGrants, createDb, closeRegisteredClients, environmentCustomImageTemplates, environmentLeases, environments, heartbeatRuns, issues, plugins, principalPermissionGrants, toolConnections, toolConnectionInstalls } from "@groktopus/db";
import { type AiConnectionBinding, type AiConnectionPoolMember, type ProprioPluginManifestV1, type SandboxEnvironmentConfig } from "@groktopus/shared";
import { startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { agentRoutes } from "../routes/agents.js";
import { errorHandler } from "../middleware/index.js";
import { aiConnectionService } from "../services/ai-connections.js";
import { heartbeatService } from "../services/heartbeat.js";
import { getServerAdapter, registerServerAdapter, unregisterServerAdapter } from "../adapters/index.js";
import { prepareManagedAiRuntime } from "../services/ai-connection-runtime.js";
import { secretService } from "../services/secrets.js";
import { aiConnectionRouterService } from "../services/ai-connection-router.js";
import { instanceSettingsService } from "../services/instance-settings.js";
import { toolAccessService } from "../services/tool-access.js";
import { waitForPendingRunFailureReports } from "../services/run-failure-report.js";
import { accessService } from "../services/access.js";
import { configureAgentLifecycle, createAgentLifecycle } from "../services/agent-lifecycle.js";
import { approvalService } from "../services/approvals.js";
import * as environmentTests from "../services/agent-environment-test.js";
import * as environmentRuntime from "../services/environment-runtime.js";
import { environmentService } from "../services/environments.js";
import { agentRunnerTargetFingerprint, resolveAgentRunnerEnvironmentForCompany, resolveAgentRunnerTargetForCompany } from "../services/agent-runner-selection.js";
import { sandboxBinding } from "../services/environment-probe.js";
import { resolveActiveEnvironmentCustomImageTemplateForRuntime, SANDBOX_PLATFORM_PROBE_METADATA_KEY } from "../services/environment-custom-image-runtime.js";
import { createLifecycleDriver } from "../services/agent-lifecycle-driver.js";

const captureRunFailure = vi.hoisted(() => vi.fn());
const realAgentEnvironmentTestService = environmentTests.agentEnvironmentTestService;
const realEnvironmentRuntimeService = environmentRuntime.environmentRuntimeService;
vi.mock("../sentry.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../sentry.js")>(),
  captureRunFailure,
}));

let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
const externalTestDatabaseUrl = process.env.PROPRIO_TEST_DATABASE_URL?.trim();
let db: ReturnType<typeof createDb>;
let home: string;

beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "proprio-hire-ai-"));
  vi.stubEnv("PROPRIO_HOME", home);
  vi.stubEnv("PROPRIO_INSTANCE_ID", "hire-ai");
  vi.stubEnv("PROPRIO_IN_WORKTREE", "false");
  if (externalTestDatabaseUrl) db = createDb(externalTestDatabaseUrl);
  else {
    database = await startEmbeddedPostgresTestDatabase("proprio-hire-ai-db-");
    db = createDb(database.connectionString);
  }
}, 90_000);

afterAll(async () => {
  await waitForPendingRunFailureReports();
  if (externalTestDatabaseUrl) await closeRegisteredClients(externalTestDatabaseUrl);
  await db?.$client.end();
  await database?.cleanup();
  vi.unstubAllEnvs();
  if (home) await rm(home, { recursive: true, force: true });
});

async function fixture(provider: "anthropic" | "openai", method: "api_key" | "subscription" = "api_key") {
  const companyId = randomUUID();
  const agentId = randomUUID();
  const userId = `owner-${companyId}`;
  const binding = { provider, method, mode: "responsible_user" } as const;
  const adapterType = provider === "anthropic" ? "claude_local" : "codex_local";
  await db.insert(authUsers).values({ id: userId, name: "Connection owner", email: `${userId}@example.test`,
    createdAt: new Date(), updatedAt: new Date() });
  await db.insert(companies).values({ id: companyId, name: "Hiring connection test", issuePrefix: `H${companyId.slice(0, 7)}`, defaultResponsibleUserId: userId });
  await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: userId, membershipRole: "owner", status: "active" });
  await db.insert(principalPermissionGrants).values({ companyId, principalType: "user", principalId: userId, permissionKey: "agents:create" });
  await db.insert(agents).values({ id: agentId, companyId, name: "Manager", role: "ceo", adapterType, runtimeConfig: { aiConnection: binding } });
  await accessService(db).ensureMembership(companyId, "agent", agentId, "member", "active");
  await db.insert(principalPermissionGrants).values(["tools:manage_profiles", "agents:configure"].map(permissionKey => ({ companyId, principalType: "agent" as const, principalId: agentId, permissionKey })));
  const [run] = await db.insert(heartbeatRuns).values({ companyId, agentId, status: "running", responsibleUserId: userId }).returning();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.actor = { type: "agent", agentId, companyId, runId: run!.id, source: "agent_jwt", onBehalfOfUserId: userId, onBehalfOfMemberships: [{ companyId, membershipRole: "owner", status: "active" }] };
    next();
  });
  app.use("/api", agentRoutes(db));
  app.use(errorHandler);
  const credential = method === "api_key" ? "fixture-api-key" : provider === "anthropic" ? "fixture-subscription-token" : JSON.stringify({ tokens: { access_token: "fixture-access", refresh_token: "fixture-refresh", id_token: "fixture-id", account_id: "fixture-account" } });
  const account = await aiConnectionService(db).save(companyId, userId, {
    provider, method, name: "Manager's connection", ownership: "personal", agentIds: [agentId], allAgents: false,
    ...(method === "api_key" ? { apiKey: credential } : { loginSessionId: "fixture" }),
  }, credential);
  return { app, companyId, agentId, userId, binding, adapterType, account, runId: run!.id };
}

function hired(response: request.Response) {
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.agent ?? response.body;
}

async function markLegacyAdoption(connectionId: string) {
  const [connection] = await db.select().from(toolConnections).where(eq(toolConnections.id, connectionId));
  await db.update(toolConnections).set({ config: { ...connection.config, aiLegacyAdoption: true } }).where(eq(toolConnections.id, connectionId));
}

function boardApp(f: Awaited<ReturnType<typeof fixture>>) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.actor = {
      type: "board",
      source: "session",
      userId: f.userId,
      companyIds: [f.companyId],
      isInstanceAdmin: true,
      memberships: [{ companyId: f.companyId, membershipRole: "owner", status: "active" }],
    };
    next();
  });
  app.use("/api", agentRoutes(db));
  app.use(errorHandler);
  return app;
}

async function allowSetupApproval(f: Awaited<ReturnType<typeof fixture>>) {
  await db.update(companies).set({ requireBoardApprovalForNewAgents: true }).where(eq(companies.id, f.companyId));
  await db.insert(principalPermissionGrants).values({
    companyId: f.companyId,
    principalType: "user",
    principalId: f.userId,
    permissionKey: "agents:configure",
  }).onConflictDoNothing();
}

async function qualifySyntheticSandbox(
  environmentId: string,
  companyId: string,
  image = "registry.example.test/proprio/runner@sha256:" + "a".repeat(64),
) {
  const service = environmentService(db);
  const environment = await service.getById(environmentId);
  if (!environment) throw new Error(`Synthetic sandbox ${environmentId} was not found`);
  const config = { ...environment.config, image };
  await db.update(environments).set({ config }).where(eq(environments.id, environmentId));
  const updated = await service.getById(environmentId);
  if (!updated) throw new Error(`Synthetic sandbox ${environmentId} disappeared`);
  const binding = await sandboxBinding(db, updated, companyId);
  if (!binding || !("image" in binding)) throw new Error(`Synthetic sandbox ${environmentId} did not resolve an immutable image`);
  const recorded = await service.recordSandboxPlatformProbe({
    environmentId,
    companyId,
    config,
    proof: {
      v: 1,
      companyId,
      ...binding,
      facts: { platform: "linux", architecture: "x64", libc: "glibc", glibcVersion: "2.39" },
      probedAt: new Date().toISOString(),
    },
  });
  if (!recorded) throw new Error(`Synthetic sandbox ${environmentId} changed while qualifying`);
}

async function createCustomImageSandbox(f: Awaited<ReturnType<typeof fixture>>) {
  const environmentId = randomUUID();
  const oldTimestamp = new Date("2020-01-01T00:00:00.000Z");
  const imageRef = (character: string) => `registry.example.test/proprio/custom@sha256:${character.repeat(64)}`;
  const [environment] = await db.insert(environments).values({
    id: environmentId,
    name: `Custom image sandbox ${environmentId.slice(0, 8)}`,
    driver: "sandbox",
    status: "active",
    config: { provider: "kubernetes", backend: "job", inCluster: true, image: imageRef("a") },
    envVars: {},
    metadata: { managedKubernetesSandbox: true },
  }).returning();
  const [template] = await db.insert(environmentCustomImageTemplates).values({
    environmentId,
    provider: "kubernetes",
    templateKind: "image",
    templateRef: imageRef("b"),
    sourceEnvironmentConfigFingerprint: null,
    status: "active",
    capturedAt: oldTimestamp,
    createdAt: oldTimestamp,
    updatedAt: oldTimestamp,
  }).returning();
  await qualifySyntheticSandbox(environment!.id, f.companyId);
  return { environment: environment!, template: template! };
}

async function replaceActiveCustomImageTemplate(environmentId: string, oldTemplateId: string) {
  const newTemplateId = randomUUID();
  const now = new Date();
  const [replacement] = await db.transaction(async (tx) => {
    await tx.select({ id: environments.id }).from(environments)
      .where(eq(environments.id, environmentId)).for("update");
    await tx.insert(environmentCustomImageTemplates).values({
      id: newTemplateId,
      environmentId,
      provider: "kubernetes",
      templateKind: "image",
      templateRef: `registry.example.test/proprio/custom@sha256:${"c".repeat(64)}`,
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
    return tx.update(environmentCustomImageTemplates).set({
      status: "active",
      supersededByTemplateId: null,
      updatedAt: now,
    }).where(eq(environmentCustomImageTemplates.id, newTemplateId)).returning();
  });
  return replacement!;
}

async function refreshSyntheticSandboxQualification(environmentId: string, companyId: string) {
  const service = environmentService(db);
  const environment = await service.getById(environmentId);
  if (!environment) throw new Error(`Synthetic sandbox ${environmentId} was not found`);
  const binding = await sandboxBinding(db, environment, companyId);
  if (!binding || !("image" in binding)) throw new Error(`Synthetic sandbox ${environmentId} did not resolve an immutable image`);
  const existingProofs = environment.metadata?.[SANDBOX_PLATFORM_PROBE_METADATA_KEY];
  const proofs = existingProofs && typeof existingProofs === "object" && !Array.isArray(existingProofs)
    ? existingProofs as Record<string, unknown> : {};
  // Keep the environment revision unchanged so this fixture isolates template identity drift.
  await db.update(environments).set({
    metadata: {
      ...(environment.metadata ?? {}),
      [SANDBOX_PLATFORM_PROBE_METADATA_KEY]: {
        ...proofs,
        [companyId]: {
          v: 1,
          companyId,
          ...binding,
          facts: { platform: "linux", architecture: "x64", libc: "glibc", glibcVersion: "2.39" },
          probedAt: new Date().toISOString(),
        },
      },
    },
  }).where(eq(environments.id, environmentId));
}

function installSyntheticSandboxRuntime() {
  return vi.spyOn(environmentRuntime, "environmentRuntimeService").mockImplementation((database, options = {}) =>
    realEnvironmentRuntimeService(database, {
      ...options,
      // Keep lease bookkeeping real while replacing only the external provider boundary.
      drivers: [{
        driver: "sandbox",
        async acquireRunLease(input: {
          companyId: string;
          environment: { id: string };
          executionWorkspaceId?: string | null;
          issueId: string | null;
          heartbeatRunId: string | null;
          agentId?: string | null;
          assertCompanyBinding?: boolean;
        }) {
          return environmentService(database).acquireLease({
            companyId: input.companyId,
            environmentId: input.environment.id,
            executionWorkspaceId: input.executionWorkspaceId,
            issueId: input.issueId,
            heartbeatRunId: input.heartbeatRunId,
            provider: "synthetic-local-fixture",
            assertCompanyBinding: input.assertCompanyBinding,
            metadata: { remoteCwd: "/fixture", ...(input.agentId ? { agentId: input.agentId } : {}) },
          });
        },
        async releaseRunLease(input: { lease: { id: string }; status: "released" | "failed" }) {
          return environmentService(database).releaseLease(input.lease.id, input.status);
        },
        async realizeWorkspace() {
          return { cwd: "/fixture" };
        },
      } as never],
    }),
  );
}

type ManagedProbe = ReturnType<typeof realAgentEnvironmentTestService>["testManagedEnvironment"];
type ManagedProbeContext = Parameters<ManagedProbe>[1];

function stubManagedProbe(afterProbe?: (context: ManagedProbeContext) => Promise<void>) {
  type Probe = ManagedProbe;
  const contexts: Parameters<Probe>[1][] = [];
  const result = {
    adapterType: "proprio_runner",
    status: "pass" as const,
    testedAt: new Date().toISOString(),
    checks: [{ code: "proprio_runner_codex_hello_probe_passed", level: "info" as const, message: "Runner probe passed." }],
  };
  const probe = vi.fn<Probe>().mockImplementation(async (_adapterType, context) => {
    contexts.push(context);
    await afterProbe?.(context);
    return { ...result, adapterType: _adapterType };
  });
  const serviceSpy = vi.spyOn(environmentTests, "agentEnvironmentTestService").mockImplementation((database, manager) => ({
    ...realAgentEnvironmentTestService(database, manager),
    testManagedEnvironment: probe,
  }));
  return { contexts, probe, serviceSpy };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function waitForBlockedForUpdate(tableName: string) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const [waiting] = await db.execute<{ waiting: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM pg_stat_activity
        WHERE state = 'active'
          AND wait_event_type = 'Lock'
          AND query ILIKE ${`%${tableName}%`}
          AND query ILIKE '%for update%'
      ) AS waiting
    `);
    if (waiting?.waiting) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

async function poolFixture(f: Awaited<ReturnType<typeof fixture>>, extraMembers: AiConnectionPoolMember[] = []) {
  await instanceSettingsService(db).updateExperimental({ enableAiConnectionRouters: true });
  const pluginKey = `fixture.pool-${f.companyId}`;
  const manifest: ProprioPluginManifestV1 = { id: pluginKey, apiVersion: 1, version: "0.1.0", displayName: "Pool fixture", description: "Fixture", author: "Tests", categories: ["connector"], capabilities: ["ai.connections.route"], aiConnectionRouter: { name: "AI connection pool", description: "Fixture" }, entrypoints: { worker: "worker.js" } };
  await db.insert(plugins).values({ pluginKey, packageName: pluginKey, version: "0.1.0", manifestJson: manifest, status: "ready" });
  const member: AiConnectionPoolMember = { id: randomUUID(), binding: { ...f.account, provider: "openai", method: "api_key", mode: "delegated" }, profile: { provider: "codex", model: "gpt-5.6-sol" } };
  const pool = await aiConnectionRouterService(db).save(pluginKey, { companyId: f.companyId, config: { name: "Fixture pool", enabled: true, mode: "round_robin", thresholdPercent: 90, members: [member, ...extraMembers] } }, f.userId);
  return { pool, binding: { mode: "router", connectionId: pool.id } as const, member };
}

describe("agent-created hires use managed AI connections", () => {
  it.each(["auto", "legacy"] as const)("persists Claude's %s runner intent on a setup-only draft", async runner => {
    const f = await fixture("openai");
    const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
      name: "Claude setup choice",
      adapterType: "claude_local",
      adapterConfig: { model: "claude-sonnet-4-6" },
      runtimeConfig: { heartbeat: { enabled: false } },
    }, {
      setupOnly: true,
      setupRunnerChoice: runner,
      runnerResolved: true,
      createdByUserId: f.userId,
      responsibleUserId: f.userId,
    });
    expect(draft).toMatchObject({
      adapterType: "claude_local",
      pauseReason: "setup",
      metadata: { setupRunnerChoice: runner },
    });
  });

  it.each(["agent-hires", "agents"])("%s inherits a manager's pool without copying legacy credentials", async (endpoint) => {
    const f = await fixture("openai");
    const p = await poolFixture(f);
    const secret = await secretService(db).create(f.companyId, {
      name: "Stale manager credential", provider: "local_encrypted", value: "fixture-legacy-key",
    });
    await db.update(agents).set({
      runtimeConfig: { aiConnection: p.binding },
      adapterConfig: { env: { OPENAI_API_KEY: { type: "secret_ref", secretId: secret.id } } },
    }).where(eq(agents.id, f.agentId));
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/${endpoint}`).send({
      name: "Inherited pool teammate", role: "engineer", adapterType: f.adapterType,
    }));
    expect(agent.runtimeConfig.aiConnection).toEqual(p.binding);
    expect(agent.adapterConfig.env?.OPENAI_API_KEY).toBeUndefined();
    const installs = await db.select().from(toolConnectionInstalls).where(and(eq(toolConnectionInstalls.companyId, f.companyId), eq(toolConnectionInstalls.targetType, "agent"), eq(toolConnectionInstalls.targetId, agent.id)));
    expect(installs.map(i => i.connectionId).sort()).toEqual([p.pool.id, f.account.connectionId].sort());
  });

  it("keeps an inherited pool when copying the caller's native runtime settings", async () => {
    const f = await fixture("openai");
    const p = await poolFixture(f);
    await db.update(agents).set({ adapterType: "proprio_runner", adapterConfig: { provider: "codex", model: "gpt-5.6-sol", lifecycleMode: "per_turn" }, runtimeConfig: { aiConnection: p.binding } }).where(eq(agents.id, f.agentId));
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({
      name: "Native pool teammate", role: "engineer", adapterType: "proprio_runner", inheritRuntimeFrom: "caller",
    }));
    expect(agent.runtimeConfig.aiConnection).toEqual(p.binding);
    expect(agent.adapterConfig).toMatchObject({ provider: "codex", model: "gpt-5.6-sol", lifecycleMode: "per_turn" });
  });

  it("tests and hires Legacy Codex with the persisted default config", async () => {
    const f = await fixture("openai");
    const probe = stubManagedProbe();
    const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const config = { model: "gpt-5.6-sol" };
    try {
      Object.defineProperty(process, "platform", { ...originalPlatform, value: "linux" });
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Legacy Codex setup",
        adapterType: "codex_local",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const app = boardApp(f);
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/codex_local/test-environment`).send({
        agentId: draft.id,
        runner: "legacy",
        adapterConfig: config,
        aiConnection: f.binding,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.setupVerificationProof).toEqual(expect.any(String));
      expect(probe.contexts[0]?.config).toMatchObject({
        dangerouslyBypassApprovalsAndSandbox: true,
      });
      Object.defineProperty(process, "platform", originalPlatform);

      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: draft.id,
        name: "Legacy Codex setup",
        adapterType: "codex_local",
        runner: "legacy",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        setupVerificationProof: tested.body.setupVerificationProof,
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(201);
      expect(hired.body.agent.adapterConfig).toMatchObject({
        dangerouslyBypassApprovalsAndSandbox: true,
      });
    } finally {
      Object.defineProperty(process, "platform", originalPlatform);
      probe.serviceSpy.mockRestore();
    }
  });

  it("rejects an inherited pool with no compatible harness instead of dropping its binding", async () => {
    const f = await fixture("openai");
    const p = await poolFixture(f);
    await db.update(agents).set({ runtimeConfig: { aiConnection: p.binding } }).where(eq(agents.id, f.agentId));
    const response = await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({ name: "Incompatible teammate", role: "engineer", adapterType: "claude_local", runner: "legacy" });
    expect(response.status, JSON.stringify(response.body)).toBe(422);
    // Fixed bindings contain identity only; compatibility is decided from
    // authoritative connection metadata when selecting each pool member.
    expect(response.body.details?.code).toBe("ai_connection_pool_no_eligible_member");
    expect(await db.select().from(agents).where(eq(agents.companyId, f.companyId))).toHaveLength(1);
  });

  it("keeps forced Kubernetes as the actual setup Test and Hire target", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    const sandboxRuntimeSpy = installSyntheticSandboxRuntime();
    const probe = stubManagedProbe();
    try {
      await allowSetupApproval(f);
      const [ssh] = await db.insert(environments).values({
        name: "Forced Kubernetes SSH override",
        driver: "ssh",
        status: "active",
        config: {
          host: "fixture.invalid",
          port: 22,
          username: "fixture",
          useHostAuth: false,
          privateKey: null,
          privateKeySecretRef: null,
          knownHosts: null,
          strictHostKeyChecking: false,
          remoteWorkspacePath: "/fixture",
        },
      }).returning();
      await settings.update({ defaultEnvironmentId: ssh!.id });
      await settings.updateGeneral({ executionMode: "kubernetes" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableManagedSandboxOnly: false,
      });
      const kubernetes = await environmentService(db).ensureKubernetesEnvironment(f.companyId, {
        backend: "job",
        inCluster: true,
      });
      const config = {
        model: "gpt-5.6-sol",
        dangerouslyBypassApprovalsAndSandbox: true,
      };
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Forced Kubernetes setup",
        adapterType: f.adapterType,
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: ssh!.id,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const app = boardApp(f);
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/${f.adapterType}/test-environment`).send({
        agentId: draft.id,
        runner: "legacy",
        adapterConfig: config,
        aiConnection: f.binding,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.setupVerificationProof, JSON.stringify(tested.body)).toEqual(expect.any(String));
      expect(probe.probe.mock.calls.length, JSON.stringify(tested.body)).toBe(1);

      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: draft.id,
        name: "Forced Kubernetes setup",
        adapterType: f.adapterType,
        runner: "legacy",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: ssh!.id,
        setupVerificationProof: tested.body.setupVerificationProof,
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(201);
      expect(hired.body.agent.status).toBe("pending_approval");
      expect(hired.body.approval.status).toBe("pending");
      const effectiveAfterHire = await resolveAgentRunnerEnvironmentForCompany(
        db,
        f.companyId,
        hired.body.agent.defaultEnvironmentId,
      );

      expect({
        probeEnvironmentId: probe.contexts[0]?.executionTarget?.environmentId ?? null,
        hiredEnvironmentId: effectiveAfterHire.environment?.id ?? null,
      }).toEqual({
        probeEnvironmentId: kubernetes.id,
        hiredEnvironmentId: kubernetes.id,
      });
    } finally {
      probe.serviceSpy.mockRestore();
      sandboxRuntimeSpy.mockRestore();
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("persists a PATCH runner selection when its effective target stays stable", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    try {
      await allowSetupApproval(f);
      await settings.update({ defaultEnvironmentId: null });
      await settings.updateGeneral({ executionMode: "any" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableNativeRunner: true,
        enableManagedSandboxOnly: false,
      });
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Stable PATCH target",
        adapterType: f.adapterType,
        adapterConfig: { model: "gpt-5.6-sol" },
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: null,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const response = await request(boardApp(f)).patch(`/api/agents/${draft.id}`).send({
        adapterType: "proprio_runner",
        adapterConfig: { provider: "codex", model: "gpt-5.6-sol" },
        runner: "proprio",
      });

      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.agent ?? response.body).toMatchObject({
        adapterType: "proprio_runner",
        defaultEnvironmentId: null,
        lifecycleHolds: ["setup"],
      });
      const [saved] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(saved).toMatchObject({ adapterType: "proprio_runner", defaultEnvironmentId: null });
    } finally {
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("rejects a PATCH runner selection when instance policy drifts before persistence", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    const sandboxRuntimeSpy = installSyntheticSandboxRuntime();
    const preflightReached = deferred();
    const releasePreflight = deferred();
    let selectionSpy: ReturnType<typeof vi.spyOn> | undefined;
    try {
      await allowSetupApproval(f);
      await settings.update({ defaultEnvironmentId: null });
      await settings.updateGeneral({ executionMode: "any" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableNativeRunner: true,
        enableManagedSandboxOnly: false,
      });
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Drifting PATCH target",
        adapterType: f.adapterType,
        adapterConfig: { model: "gpt-5.6-sol" },
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: null,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const alternate = await environmentService(db).ensureKubernetesEnvironment(f.companyId, {
        backend: "job",
        inCluster: true,
      });
      await qualifySyntheticSandbox(alternate.id, f.companyId);
      const selection = await import("../services/agent-runner-selection.js");
      const resolveOriginal = selection.resolveNewAgentRunnerForCompany;
      selectionSpy = vi.spyOn(selection, "resolveNewAgentRunnerForCompany").mockImplementation(async (database, companyId, input) => {
        const resolved = await resolveOriginal(database, companyId, input);
        if (input.adapterType === "proprio_runner" && input.runner === "proprio" && input.requireTargetResolution) {
          preflightReached.resolve();
          await releasePreflight.promise;
        }
        return resolved;
      });
      const patchPromise = request(boardApp(f)).patch(`/api/agents/${draft.id}`).send({
        adapterType: "proprio_runner",
        adapterConfig: { provider: "codex", model: "gpt-5.6-sol" },
        runner: "proprio",
      }).then(response => response);

      await preflightReached.promise;
      await settings.update({ defaultEnvironmentId: alternate.id });
      releasePreflight.resolve();
      const response = await patchPromise;

      expect(response.status, JSON.stringify(response.body)).toBe(409);
      expect(response.body.details?.code).toBe("agent_runner_target_changed");
      const [saved] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(saved).toMatchObject({
        adapterType: f.adapterType,
        defaultEnvironmentId: null,
        lifecycleHolds: ["setup"],
      });
    } finally {
      releasePreflight.resolve();
      selectionSpy?.mockRestore();
      sandboxRuntimeSpy.mockRestore();
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("keeps a stable persisted native SSH target when PATCH repeats its selection", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    try {
      await allowSetupApproval(f);
      const [ssh] = await db.insert(environments).values({
        name: "Stable persisted native SSH target",
        driver: "ssh",
        status: "active",
        config: {
          host: "fixture.invalid",
          port: 22,
          username: "fixture",
          useHostAuth: false,
          privateKey: null,
          privateKeySecretRef: null,
          knownHosts: null,
          strictHostKeyChecking: false,
          remoteWorkspacePath: "/fixture",
        },
      }).returning();
      await settings.update({ defaultEnvironmentId: null });
      await settings.updateGeneral({ executionMode: "any" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableNativeRunner: true,
        enableManagedSandboxOnly: false,
      });
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Stable persisted native SSH",
        adapterType: "proprio_runner",
        adapterConfig: { provider: "codex", model: "gpt-5.6-sol" },
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: ssh!.id,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const response = await request(boardApp(f)).patch(`/api/agents/${draft.id}`).send({
        adapterType: "proprio_runner",
        adapterConfig: { provider: "codex", model: "gpt-5.6-sol" },
        runner: "proprio",
      });

      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.agent ?? response.body).toMatchObject({
        adapterType: "proprio_runner",
        defaultEnvironmentId: ssh!.id,
        lifecycleHolds: ["setup"],
      });
    } finally {
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("fences an explicit native PATCH selection when instance policy drifts before persistence", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    const sandboxRuntimeSpy = installSyntheticSandboxRuntime();
    const preflightReached = deferred();
    const releasePreflight = deferred();
    let selectionSpy: ReturnType<typeof vi.spyOn> | undefined;
    try {
      await allowSetupApproval(f);
      await settings.update({ defaultEnvironmentId: null });
      await settings.updateGeneral({ executionMode: "any" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableNativeRunner: true,
        enableManagedSandboxOnly: false,
      });
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Drifting existing native target",
        adapterType: "proprio_runner",
        adapterConfig: { provider: "codex", model: "gpt-5.6-sol" },
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: null,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const alternate = await environmentService(db).ensureKubernetesEnvironment(f.companyId, {
        backend: "job",
        inCluster: true,
      });
      await qualifySyntheticSandbox(alternate.id, f.companyId);
      const selection = await import("../services/agent-runner-selection.js");
      const resolveOriginal = selection.resolveNewAgentRunnerForCompany;
      selectionSpy = vi.spyOn(selection, "resolveNewAgentRunnerForCompany").mockImplementation(async (database, companyId, input) => {
        const resolved = await resolveOriginal(database, companyId, input);
        if (input.adapterType === "proprio_runner" && input.runner === "proprio" && input.requireTargetResolution) {
          preflightReached.resolve();
          await releasePreflight.promise;
        }
        return resolved;
      });
      const patchPromise = request(boardApp(f)).patch(`/api/agents/${draft.id}`).send({
        adapterType: "proprio_runner",
        adapterConfig: { provider: "codex", model: "gpt-5.6-sol" },
        runner: "proprio",
      }).then(response => response);

      await preflightReached.promise;
      await settings.update({ defaultEnvironmentId: alternate.id });
      releasePreflight.resolve();
      const response = await patchPromise;

      expect(response.status, JSON.stringify(response.body)).toBe(409);
      expect(response.body.details?.code).toBe("agent_runner_target_changed");
      const [saved] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(saved).toMatchObject({
        adapterType: "proprio_runner",
        defaultEnvironmentId: null,
        lifecycleHolds: ["setup"],
      });
    } finally {
      releasePreflight.resolve();
      selectionSpy?.mockRestore();
      sandboxRuntimeSpy.mockRestore();
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("uses the managed sandbox for a saved Local override under managed-only policy", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    const sandboxRuntimeSpy = installSyntheticSandboxRuntime();
    const probe = stubManagedProbe();
    try {
      await allowSetupApproval(f);
      await settings.update({ defaultEnvironmentId: null });
      await settings.updateGeneral({ executionMode: "any" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableNativeRunner: true,
        enableManagedSandboxOnly: true,
      });
      const service = environmentService(db);
      const local = await service.ensureLocalEnvironment(f.companyId);
      const managed = await service.ensureKubernetesEnvironment(f.companyId, {
        backend: "job",
        inCluster: true,
      });
      await qualifySyntheticSandbox(managed.id, f.companyId);
      const config = {
        provider: "codex",
        model: "gpt-5.6-sol",
        lifecycleMode: "per_turn",
        dangerouslyBypassApprovalsAndSandbox: true,
      };
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Managed-only setup",
        adapterType: "proprio_runner",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: local.id,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const app = boardApp(f);
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: draft.id,
        runner: "proprio",
        adapterConfig: config,
        aiConnection: f.binding,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.setupVerificationProof).toEqual(expect.any(String));
      expect(probe.probe).toHaveBeenCalledOnce();
      expect(probe.contexts[0]?.executionTarget).toMatchObject({
        kind: "remote",
        transport: "sandbox",
        environmentId: managed.id,
      });

      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: draft.id,
        name: "Managed-only setup",
        adapterType: "proprio_runner",
        runner: "proprio",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: local.id,
        setupVerificationProof: tested.body.setupVerificationProof,
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(201);
      expect(hired.body.agent.status).toBe("pending_approval");
      const effectiveAfterHire = await resolveAgentRunnerEnvironmentForCompany(
        db,
        f.companyId,
        hired.body.agent.defaultEnvironmentId,
      );
      expect(effectiveAfterHire.environment?.id).toBe(managed.id);
      expect(hired.body.agent.defaultEnvironmentId).toBe(local.id);
      const [pendingAgent] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(pendingAgent?.lifecycleOperation?.setupRunnerTargetFingerprint).toEqual(expect.any(String));
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, draft.id))).toHaveLength(0);

      await approvalService(db).approve(hired.body.approval.id, f.userId, "Approved without target drift.");
      expect(await approvalService(db).getById(hired.body.approval.id)).toMatchObject({ status: "approved" });
      const [approvedAgent] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(approvedAgent).toMatchObject({ status: "paused", lifecycleState: "preparing" });
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, draft.id))).toHaveLength(0);
    } finally {
      probe.serviceSpy.mockRestore();
      sandboxRuntimeSpy.mockRestore();
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("does not credit readiness when approval re-resolves a changed default target", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    const sandboxRuntimeSpy = installSyntheticSandboxRuntime();
    const probe = stubManagedProbe();
    try {
      await allowSetupApproval(f);
      await settings.update({ defaultEnvironmentId: null });
      await settings.updateGeneral({ executionMode: "any" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableNativeRunner: true,
        enableManagedSandboxOnly: false,
      });
      const testedEnvironment = await environmentService(db).ensureKubernetesEnvironment(f.companyId, {
        backend: "job",
        inCluster: true,
      });
      await qualifySyntheticSandbox(testedEnvironment.id, f.companyId);
      await settings.update({ defaultEnvironmentId: testedEnvironment.id });
      const config = {
        provider: "codex",
        model: "gpt-5.6-sol",
        lifecycleMode: "per_turn",
        dangerouslyBypassApprovalsAndSandbox: true,
      };
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Approval drift setup",
        adapterType: "proprio_runner",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: testedEnvironment.id,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const app = boardApp(f);
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: draft.id,
        runner: "proprio",
        adapterConfig: config,
        aiConnection: f.binding,
        environmentId: testedEnvironment.id,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.setupVerificationProof).toEqual(expect.any(String));
      expect(probe.contexts[0]?.executionTarget).toMatchObject({
        kind: "remote",
        transport: "sandbox",
        environmentId: testedEnvironment.id,
      });
      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: draft.id,
        name: "Approval drift setup",
        adapterType: "proprio_runner",
        runner: "proprio",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: testedEnvironment.id,
        setupVerificationProof: tested.body.setupVerificationProof,
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(201);
      expect(hired.body.agent.status).toBe("pending_approval");
      const [pendingAgent] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(pendingAgent?.lifecycleOperation?.setupRunnerTargetFingerprint).toEqual(expect.any(String));

      const alternateImage = "registry.example.test/proprio/runner@sha256:" + "b".repeat(64);
      const [alternate] = await db.insert(environments).values({
        name: "Alternate Kubernetes target",
        driver: "sandbox",
        status: "active",
        config: { provider: "kubernetes", backend: "job", inCluster: true, image: alternateImage },
        metadata: { managedKubernetesSandbox: true },
        updatedAt: new Date(Date.now() + 1000),
      }).returning();
      await qualifySyntheticSandbox(alternate!.id, f.companyId);
      await settings.updateGeneral({ executionMode: "kubernetes" });
      const resolvedAfterDrift = await resolveAgentRunnerEnvironmentForCompany(
        db,
        f.companyId,
        hired.body.agent.defaultEnvironmentId,
      );
      expect(resolvedAfterDrift.environment?.id).toBe(alternate!.id);

      await expect(approvalService(db).approve(hired.body.approval.id, f.userId, "Approved after target drift."))
        .rejects.toMatchObject({
          status: 409,
          details: expect.objectContaining({ code: "agent_setup_runner_target_stale" }),
        });
      expect(await approvalService(db).getById(hired.body.approval.id)).toMatchObject({ status: "pending" });
      const [afterApproval] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(afterApproval).toMatchObject({
        status: "pending_approval",
        lifecycleState: "pending_approval",
        defaultEnvironmentId: testedEnvironment.id,
      });
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, draft.id))).toHaveLength(0);
    } finally {
      probe.serviceSpy.mockRestore();
      sandboxRuntimeSpy.mockRestore();
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("rejects approval when the same environment's configuration changes after setup", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    const sandboxRuntimeSpy = installSyntheticSandboxRuntime();
    const probe = stubManagedProbe();
    try {
      await allowSetupApproval(f);
      await settings.update({ defaultEnvironmentId: null });
      await settings.updateGeneral({ executionMode: "any" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableNativeRunner: true,
        enableManagedSandboxOnly: false,
      });
      const environment = await environmentService(db).ensureKubernetesEnvironment(f.companyId, {
        backend: "job",
        inCluster: true,
      });
      await qualifySyntheticSandbox(environment.id, f.companyId);
      await settings.update({ defaultEnvironmentId: environment.id });
      const config = {
        provider: "codex",
        model: "gpt-5.6-sol",
        lifecycleMode: "per_turn",
        dangerouslyBypassApprovalsAndSandbox: true,
      };
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Approval environment revision",
        adapterType: "proprio_runner",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment.id,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const app = boardApp(f);
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: draft.id,
        runner: "proprio",
        adapterConfig: config,
        aiConnection: f.binding,
        environmentId: environment.id,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.setupVerificationProof).toEqual(expect.any(String));
      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: draft.id,
        name: "Approval environment revision",
        adapterType: "proprio_runner",
        runner: "proprio",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment.id,
        setupVerificationProof: tested.body.setupVerificationProof,
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(201);
      expect(hired.body.agent.status).toBe("pending_approval");

      const testedTarget = await resolveAgentRunnerTargetForCompany(db, f.companyId, environment.id);
      const expectedFingerprint = agentRunnerTargetFingerprint({
        effectiveEnvironmentId: environment.id,
        target: testedTarget,
      });
      const [pendingAgent] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(pendingAgent?.lifecycleOperation?.setupRunnerTargetFingerprint).toBe(expectedFingerprint);

      const changedImage = "registry.example.test/proprio/runner@sha256:" + "d".repeat(64);
      await environmentService(db).update(environment.id, {
        config: { ...environment.config, image: changedImage },
      });
      await qualifySyntheticSandbox(environment.id, f.companyId, changedImage);
      const currentEnvironment = await environmentService(db).getById(environment.id);
      const approvalTarget = await resolveAgentRunnerTargetForCompany(db, f.companyId, environment.id);
      expect(currentEnvironment?.id).toBe(environment.id);
      expect(approvalTarget).toMatchObject({
        driver: testedTarget.driver,
        platform: testedTarget.platform,
        architecture: testedTarget.architecture,
      });
      expect(agentRunnerTargetFingerprint({
        effectiveEnvironmentId: environment.id,
        target: approvalTarget,
      })).not.toBe(expectedFingerprint);

      await expect(approvalService(db).approve(
        hired.body.approval.id,
        f.userId,
        "Approved after environment config drift.",
      )).rejects.toMatchObject({
        status: 409,
        details: expect.objectContaining({ code: "agent_setup_runner_target_stale" }),
      });
      expect(await approvalService(db).getById(hired.body.approval.id)).toMatchObject({ status: "pending" });
      const [afterApproval] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(afterApproval).toMatchObject({
        status: "pending_approval",
        lifecycleState: "pending_approval",
        defaultEnvironmentId: environment.id,
      });
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, draft.id))).toHaveLength(0);
    } finally {
      probe.serviceSpy.mockRestore();
      sandboxRuntimeSpy.mockRestore();
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("refuses a setup probe when the custom image changes before test lease acquisition", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    const sandboxRuntimeSpy = installSyntheticSandboxRuntime();
    const probe = stubManagedProbe();
    try {
      await settings.update({ defaultEnvironmentId: null });
      await settings.updateGeneral({ executionMode: "any" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableNativeRunner: true,
        enableManagedSandboxOnly: false,
      });
      const { environment, template } = await createCustomImageSandbox(f);
      await settings.update({ defaultEnvironmentId: environment.id });
      const config = {
        provider: "codex",
        model: "gpt-5.6-sol",
        lifecycleMode: "per_turn",
        dangerouslyBypassApprovalsAndSandbox: true,
      };
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Custom image lease race",
        adapterType: "proprio_runner",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment.id,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      probe.serviceSpy.mockImplementation((database, manager) => {
        const service = realAgentEnvironmentTestService(database, manager);
        return {
          ...service,
          resolveAdapterTestExecutionContext: async (input) => {
            await replaceActiveCustomImageTemplate(environment.id, template.id);
            await refreshSyntheticSandboxQualification(environment.id, f.companyId);
            return service.resolveAdapterTestExecutionContext(input);
          },
          testManagedEnvironment: probe.probe,
        };
      });
      const app = boardApp(f);
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: draft.id,
        runner: "proprio",
        adapterConfig: config,
        aiConnection: f.binding,
        environmentId: environment.id,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.setupVerificationProof).toBeUndefined();
      expect(tested.body.verification).toMatchObject({ outcome: "not_run" });
      expect(tested.body.checks).toContainEqual(expect.objectContaining({
        code: "environment_lease_acquire_failed",
        detail: expect.stringContaining("custom image template changed"),
      }));
      expect(probe.probe).not.toHaveBeenCalled();
      expect(await db.select().from(environmentLeases).where(eq(environmentLeases.environmentId, environment.id))).toHaveLength(0);
    } finally {
      probe.serviceSpy.mockRestore();
      sandboxRuntimeSpy.mockRestore();
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("keeps setup held when the custom image changes after its successful test", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    const sandboxRuntimeSpy = installSyntheticSandboxRuntime();
    const probe = stubManagedProbe();
    try {
      await settings.update({ defaultEnvironmentId: null });
      await settings.updateGeneral({ executionMode: "any" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableNativeRunner: true,
        enableManagedSandboxOnly: false,
      });
      const { environment, template } = await createCustomImageSandbox(f);
      await settings.update({ defaultEnvironmentId: environment.id });
      const config = {
        provider: "codex",
        model: "gpt-5.6-sol",
        lifecycleMode: "per_turn",
        dangerouslyBypassApprovalsAndSandbox: true,
      };
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Custom image hire race",
        adapterType: "proprio_runner",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment.id,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const app = boardApp(f);
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: draft.id,
        runner: "proprio",
        adapterConfig: config,
        aiConnection: f.binding,
        environmentId: environment.id,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.setupVerificationProof).toEqual(expect.any(String));
      expect(probe.probe).toHaveBeenCalledOnce();

      await replaceActiveCustomImageTemplate(environment.id, template.id);
      await refreshSyntheticSandboxQualification(environment.id, f.companyId);
      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: draft.id,
        name: "Custom image hire race",
        adapterType: "proprio_runner",
        runner: "proprio",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment.id,
        setupVerificationProof: tested.body.setupVerificationProof,
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(409);
      expect(hired.body.details?.code ?? hired.body.code).toBe("agent_setup_runner_verification_stale");
      const [afterChange] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(afterChange).toMatchObject({
        status: "paused",
        lifecycleState: "paused",
        harnessVerifiedDigest: null,
      });
      expect(afterChange?.lifecycleHolds).toContain("setup");
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, draft.id))).toHaveLength(0);
    } finally {
      probe.serviceSpy.mockRestore();
      sandboxRuntimeSpy.mockRestore();
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("accepts stable custom image setup proof despite lease usage timestamp updates", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    const sandboxRuntimeSpy = installSyntheticSandboxRuntime();
    const probe = stubManagedProbe();
    try {
      await settings.update({ defaultEnvironmentId: null });
      await settings.updateGeneral({ executionMode: "any" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableNativeRunner: true,
        enableManagedSandboxOnly: false,
      });
      const { environment, template } = await createCustomImageSandbox(f);
      await settings.update({ defaultEnvironmentId: environment.id });
      const targetBeforeTest = await resolveAgentRunnerTargetForCompany(db, f.companyId, environment.id);
      const fingerprintBeforeTest = agentRunnerTargetFingerprint({
        effectiveEnvironmentId: environment.id,
        target: targetBeforeTest,
      });
      expect(targetBeforeTest, JSON.stringify(targetBeforeTest)).toMatchObject({ driver: "sandbox", platform: "linux" });
      expect(targetBeforeTest.customImageTemplateIdentity).toMatchObject({ id: template.id });
      const config = {
        provider: "codex",
        model: "gpt-5.6-sol",
        lifecycleMode: "per_turn",
        dangerouslyBypassApprovalsAndSandbox: true,
      };
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Stable custom image setup",
        adapterType: "proprio_runner",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment.id,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      probe.serviceSpy.mockImplementation((database, manager) => {
        const service = realAgentEnvironmentTestService(database, manager);
        return {
          ...service,
          resolveAdapterTestExecutionContext: async (input) => {
            await resolveActiveEnvironmentCustomImageTemplateForRuntime(database, {
              environmentId: environment.id,
              baseConfig: environment.config as SandboxEnvironmentConfig,
              runtimeConfig: environment.config as SandboxEnvironmentConfig,
            });
            return service.resolveAdapterTestExecutionContext(input);
          },
          testManagedEnvironment: probe.probe,
        };
      });
      const app = boardApp(f);
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: draft.id,
        runner: "proprio",
        adapterConfig: config,
        aiConnection: f.binding,
        environmentId: environment.id,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.setupVerificationProof).toEqual(expect.any(String));
      expect(probe.probe).toHaveBeenCalledOnce();
      const [usedTemplate] = await db.select().from(environmentCustomImageTemplates)
        .where(eq(environmentCustomImageTemplates.id, template.id));
      expect(usedTemplate?.lastUsedAt).toBeInstanceOf(Date);
      expect(usedTemplate?.updatedAt.getTime()).toBeGreaterThan(template.updatedAt.getTime());
      const targetAfterTest = await resolveAgentRunnerTargetForCompany(db, f.companyId, environment.id);
      expect(agentRunnerTargetFingerprint({
        effectiveEnvironmentId: environment.id,
        target: targetAfterTest,
      })).toBe(fingerprintBeforeTest);

      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: draft.id,
        name: "Stable custom image setup",
        adapterType: "proprio_runner",
        runner: "proprio",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment.id,
        setupVerificationProof: tested.body.setupVerificationProof,
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(201);
      expect(hired.body.agent.lifecycleHolds).not.toContain("setup");
    } finally {
      probe.serviceSpy.mockRestore();
      sandboxRuntimeSpy.mockRestore();
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("keeps the setup draft held when a credential rotates before transactional consumption", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previous = await settings.get();
    const previousGeneral = await settings.getGeneral();
    const previousExperimental = await settings.getExperimental();
    const sandboxRuntimeSpy = installSyntheticSandboxRuntime();
    const probe = stubManagedProbe();
    const lockReached = deferred();
    const releaseSetupLock = deferred();
    let holder: Promise<void> | undefined;
    let hirePromise: Promise<request.Response> | undefined;
    try {
      await allowSetupApproval(f);
      await settings.update({ defaultEnvironmentId: null });
      await settings.updateGeneral({ executionMode: "any" });
      await settings.updateExperimental({
        ...previousExperimental,
        enableNativeRunner: true,
        enableManagedSandboxOnly: false,
      });
      const environment = await environmentService(db).ensureKubernetesEnvironment(f.companyId, {
        backend: "job",
        inCluster: true,
      });
      await qualifySyntheticSandbox(environment.id, f.companyId);
      await settings.update({ defaultEnvironmentId: environment.id });
      const secret = await secretService(db).create(f.companyId, {
        name: "Setup consumption credential",
        key: "SETUP_CONSUMPTION_CREDENTIAL",
        provider: "local_encrypted",
        value: "fixture-setup-secret-v1",
      }, { userId: f.userId });
      const config = {
        provider: "codex",
        model: "gpt-5.6-sol",
        lifecycleMode: "per_turn",
        dangerouslyBypassApprovalsAndSandbox: true,
        env: { TOOL_API_KEY: { type: "secret_ref", secretId: secret.id } },
      };
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Credential rotation setup",
        adapterType: "proprio_runner",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment.id,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const savedConfig = draft.adapterConfig as Record<string, unknown>;
      const app = boardApp(f);
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: draft.id,
        runner: "proprio",
        adapterConfig: savedConfig,
        aiConnection: f.binding,
        environmentId: environment.id,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.setupVerificationProof).toEqual(expect.any(String));
      expect(probe.probe).toHaveBeenCalledOnce();
      expect((probe.contexts[0]?.config as { env?: Record<string, unknown> }).env?.TOOL_API_KEY)
        .toBe("fixture-setup-secret-v1");

      holder = db.transaction(async (tx) => {
        await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, draft.id)).for("update");
        lockReached.resolve();
        await releaseSetupLock.promise;
      });
      await lockReached.promise;
      hirePromise = Promise.resolve(request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: draft.id,
        name: "Credential rotation setup",
        adapterType: "proprio_runner",
        runner: "proprio",
        adapterConfig: savedConfig,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment.id,
        setupVerificationProof: tested.body.setupVerificationProof,
      }));
      try {
        const blocked = await waitForBlockedForUpdate("agents");
        if (!blocked) {
          releaseSetupLock.resolve();
          const earlyResponse = await hirePromise;
          throw new Error(`Hire did not wait for the setup-row lock: ${earlyResponse.status} ${JSON.stringify(earlyResponse.body)}`);
        }
        await secretService(db).rotate(secret.id, {
          expectedLatestVersion: secret.latestVersion,
          value: "fixture-setup-secret-v2",
        }, { userId: f.userId });
      } finally {
        releaseSetupLock.resolve();
      }
      await holder;
      const hired = await hirePromise;
      expect(hired.status, JSON.stringify(hired.body)).toBe(409);
      expect(hired.body.details?.code ?? hired.body.code).toBe("agent_setup_runner_verification_stale");

      const [afterRotation] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(afterRotation).toMatchObject({
        status: "paused",
        lifecycleState: "paused",
        harnessVerifiedDigest: null,
      });
      expect(afterRotation?.lifecycleHolds).toContain("setup");
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, draft.id))).toHaveLength(0);
    } finally {
      releaseSetupLock.resolve();
      await holder;
      if (hirePromise) await hirePromise.catch(() => undefined);
      probe.serviceSpy.mockRestore();
      sandboxRuntimeSpy.mockRestore();
      await settings.update({ defaultEnvironmentId: previous.defaultEnvironmentId });
      await settings.updateGeneral({ executionMode: previousGeneral.executionMode });
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("does not issue setup proof after an external same-epoch credential rotation during the probe", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previousExperimental = await settings.getExperimental();
    await settings.updateExperimental({
      ...previousExperimental,
      enableNativeRunner: true,
      enableManagedSandboxOnly: false,
    });
    const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const [grant] = await db.select({ credentialSecretRefs: connectionGrants.credentialSecretRefs })
      .from(connectionGrants).where(eq(connectionGrants.id, f.account.grantId));
    const credentialRef = grant?.credentialSecretRefs.find(ref => ref.configPath === "ai.credential");
    if (!credentialRef?.secretId) throw new Error("Fixture AI connection has no credential secret");
    const [credential] = await db.select({ latestVersion: companySecrets.latestVersion })
      .from(companySecrets).where(eq(companySecrets.id, credentialRef.secretId));
    if (!credential) throw new Error("Fixture AI credential secret was not found");
    const probe = stubManagedProbe(async context => {
      expect((context.config as { env?: Record<string, unknown> }).env?.OPENAI_API_KEY).toBe("fixture-api-key");
      await secretService(db).rotate(credentialRef.secretId!, {
        expectedLatestVersion: credential.latestVersion,
        value: "fixture-external-managed-key-v2",
        preserveAiSessionEpoch: true,
      }, { userId: f.userId });
    });
    try {
      Object.defineProperty(process, "platform", { ...originalPlatform, value: "linux" });
      const config = { provider: "codex", model: "gpt-5.6-sol", lifecycleMode: "per_turn" };
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Same-epoch rotation setup",
        adapterType: "proprio_runner",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const app = boardApp(f);
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: draft.id,
        runner: "proprio",
        adapterConfig: config,
        aiConnection: f.binding,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(probe.probe).toHaveBeenCalledOnce();
      expect(tested.body.verification).toMatchObject({ outcome: "passed" });
      expect(tested.body.setupVerificationProof).toBeUndefined();

      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: draft.id,
        name: "Same-epoch rotation setup",
        adapterType: "proprio_runner",
        runner: "proprio",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(409);
      expect(hired.body.details?.code ?? hired.body.code).toBe("agent_setup_runner_verification_stale");
      const [after] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(after?.lifecycleHolds).toContain("setup");
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, draft.id))).toHaveLength(0);
    } finally {
      Object.defineProperty(process, "platform", originalPlatform);
      probe.serviceSpy.mockRestore();
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("lets a pool-backed setup enter lifecycle verification without dispatching early", async () => {
    const f = await fixture("openai");
    const p = await poolFixture(f);
    await db.update(companies).set({ requireBoardApprovalForNewAgents: false }).where(eq(companies.id, f.companyId));
    const settings = instanceSettingsService(db);
    const previousExperimental = await settings.getExperimental();
    await settings.updateExperimental({ enableNativeRunner: true });
    try {
      await db.insert(principalPermissionGrants).values({
        companyId: f.companyId, principalType: "user", principalId: f.userId, permissionKey: "agents:configure",
      });
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Pool setup", adapterType: "proprio_runner",
        adapterConfig: { provider: "codex", model: "gpt-5.6-sol" },
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      await createAgentLifecycle(db).updateConfiguration(draft.id, {
        runtimeConfig: { aiConnection: p.binding, heartbeat: { enabled: false } },
      });
      const app = express(); app.use(express.json());
      app.use((req, _res, next) => {
        req.actor = {
          type: "board", source: "local_implicit", userId: f.userId, companyIds: [f.companyId],
          memberships: [{ companyId: f.companyId, membershipRole: "owner", status: "active" }],
        };
        next();
      });
      app.use("/api", agentRoutes(db)); app.use(errorHandler);

      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: draft.id, runner: "proprio", adapterConfig: draft.adapterConfig,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body).toMatchObject({
        verification: { performed: "pool_readiness", backend: "proprio", outcome: "not_run" },
      });
      expect(tested.body.setupVerificationProof).toBeUndefined();

      const hireBody = {
        setupAgentId: draft.id, name: "Pool setup", adapterType: "proprio_runner", runner: "proprio",
        adapterConfig: draft.adapterConfig, runtimeConfig: { aiConnection: p.binding, heartbeat: { enabled: false } },
      };
      const invalidProof = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        ...hireBody, setupVerificationProof: "not-a-signed-proof",
      });
      expect(invalidProof.status, JSON.stringify(invalidProof.body)).toBe(409);
      expect(invalidProof.body.details?.code ?? invalidProof.body.code).toBe("agent_setup_runner_verification_stale");
      expect((await db.select().from(agents).where(eq(agents.id, draft.id)))[0]!.lifecycleHolds).toContain("setup");

      const emptyProof = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        ...hireBody, setupVerificationProof: "",
      });
      expect(emptyProof.status, JSON.stringify(emptyProof.body)).toBe(409);
      expect(emptyProof.body.details?.code ?? emptyProof.body.code).toBe("agent_setup_runner_verification_stale");
      expect((await db.select().from(agents).where(eq(agents.id, draft.id)))[0]!.lifecycleHolds).toContain("setup");

      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send(hireBody);
      expect(hired.status, JSON.stringify(hired.body)).toBe(201);
      const [saved] = await db.select().from(agents).where(eq(agents.id, draft.id));
      expect(saved!.runtimeConfig.aiConnection).toEqual(p.binding);
      expect(saved!.lifecycleHolds).not.toContain("setup");
      expect(saved!.lifecycleState).not.toBe("ready");
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, draft.id))).toHaveLength(0);
    } finally {
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("defers an agent-owned Computer test until hire approval, then verifies before readiness", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previousExperimental = await settings.getExperimental();
    await settings.updateExperimental({ enableNativeRunner: true });
    const pluginKey = `fixture.approval-computer-${f.companyId}`;
    const pluginId = randomUUID();
    await db.insert(plugins).values({
      id: pluginId,
      pluginKey,
      packageName: pluginKey,
      version: "1.0.0",
      status: "ready",
      manifestJson: {
        capabilities: ["environment.drivers.register"],
        environmentDrivers: [{ driverKey: "tasks", requiresAgent: true, supportsTasks: true }],
      } as never,
    });
    const [environment] = await db.insert(environments).values({
      name: "Approval Computer",
      driver: "plugin",
      status: "active",
      config: { pluginKey, driverKey: "tasks", driverConfig: {} },
    }).returning();
    await db.update(companies).set({ requireBoardApprovalForNewAgents: true }).where(eq(companies.id, f.companyId));
    await db.insert(principalPermissionGrants).values({
      companyId: f.companyId,
      principalType: "user",
      principalId: f.userId,
      permissionKey: "agents:configure",
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.actor = {
        type: "board",
        source: "session",
        userId: f.userId,
        companyIds: [f.companyId],
        isInstanceAdmin: true,
        memberships: [{ companyId: f.companyId, membershipRole: "owner", status: "active" }],
      };
      next();
    });
    app.use("/api", agentRoutes(db));
    app.use(errorHandler);

    const config = { provider: "codex", model: "gpt-5.6-sol", lifecycleMode: "per_turn" };
    const setup = await createAgentLifecycle(db).requestHire(f.companyId, {
      name: "Approval Computer setup",
      adapterType: "proprio_runner",
      adapterConfig: config,
      runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
      defaultEnvironmentId: environment!.id,
    }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });

    try {
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: setup.id,
        runner: "proprio",
        adapterConfig: config,
        aiConnection: f.binding,
        environmentId: environment!.id,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body).toMatchObject({
        verification: { performed: "environment_readiness", outcome: "not_run" },
      });
      expect(tested.body.checks).toContainEqual(expect.objectContaining({ code: "environment_agent_approval_required" }));
      expect(tested.body.setupVerificationProof).toBeUndefined();

      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: setup.id,
        name: "Approval Computer setup",
        adapterType: "proprio_runner",
        runner: "proprio",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment!.id,
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(201);
      expect(hired.body.agent.status).toBe("pending_approval");
      expect(hired.body.approval.status).toBe("pending");
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, setup.id))).toHaveLength(0);

      await approvalService(db).approve(hired.body.approval.id, f.userId, "Approved after setup test.");
      expect((await db.select().from(agents).where(eq(agents.id, setup.id)))[0]).toMatchObject({
        status: "paused",
        lifecycleState: "preparing",
      });
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, setup.id))).toHaveLength(0);

      const passed = {
        adapterType: "proprio_runner",
        status: "pass" as const,
        testedAt: new Date().toISOString(),
        checks: [{ code: "proprio_runner_codex_hello_probe_passed", level: "info" as const, message: "Runner probe passed." }],
      };
      const environmentTestSpy = vi.spyOn(environmentTests, "agentEnvironmentTestService").mockImplementation((database, manager) => ({
        ...realAgentEnvironmentTestService(database, manager),
        resolveAdapterTestEnvironmentId: vi.fn().mockResolvedValue(environment!.id),
        assertAdapterTestEnvironmentForCompany: vi.fn().mockResolvedValue(undefined),
        resolveAdapterTestExecutionContext: vi.fn().mockResolvedValue({
          executionTarget: null,
          environmentName: environment!.name,
          fallbackChecks: [],
          release: vi.fn().mockResolvedValue(undefined),
        }),
        testManagedEnvironment: vi.fn().mockResolvedValue(passed),
      }));
      const worker = configureAgentLifecycle(db, createLifecycleDriver(db, {} as never));
      try {
        await worker.process(setup.id);
        expect((await db.select().from(agents).where(eq(agents.id, setup.id)))[0]).toMatchObject({
          status: "idle",
          lifecycleState: "ready",
          lifecycleHolds: [],
        });
        expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, setup.id))).toHaveLength(0);
      } finally {
        await worker.stop();
        environmentTestSpy.mockRestore();
      }
    } finally {
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("does not treat a preparing Computer warning as proof or an approval deferral", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previousExperimental = await settings.getExperimental();
    await settings.updateExperimental({ enableNativeRunner: true });
    const pluginKey = `fixture.preparing-computer-${f.companyId}`;
    const pluginId = randomUUID();
    await db.insert(plugins).values({
      id: pluginId,
      pluginKey,
      packageName: pluginKey,
      version: "1.0.0",
      status: "ready",
      manifestJson: {
        capabilities: ["environment.drivers.register"],
        environmentDrivers: [{ driverKey: "tasks", requiresAgent: true, supportsTasks: true }],
      } as never,
    });
    const [environment] = await db.insert(environments).values({
      name: "Preparing Computer",
      driver: "plugin",
      status: "active",
      config: { pluginKey, driverKey: "tasks", driverConfig: {} },
    }).returning();
    const config = { provider: "codex", model: "gpt-5.6-sol", lifecycleMode: "per_turn" };
    const setup = await createAgentLifecycle(db).requestHire(f.companyId, {
      name: "Preparing Computer setup",
      adapterType: "proprio_runner",
      adapterConfig: config,
      runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
      defaultEnvironmentId: environment!.id,
    }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.actor = {
        type: "board",
        source: "session",
        userId: f.userId,
        companyIds: [f.companyId],
        isInstanceAdmin: true,
        memberships: [{ companyId: f.companyId, membershipRole: "owner", status: "active" }],
      };
      next();
    });
    app.use("/api", agentRoutes(db));
    app.use(errorHandler);

    try {
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: setup.id,
        runner: "proprio",
        adapterConfig: config,
        aiConnection: f.binding,
        environmentId: environment!.id,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.verification).toMatchObject({ performed: "environment_readiness", outcome: "not_run" });
      expect(tested.body.checks).toContainEqual(expect.objectContaining({ code: "environment_agent_preparing" }));
      expect(tested.body.setupVerificationProof).toBeUndefined();

      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: setup.id,
        name: "Preparing Computer setup",
        adapterType: "proprio_runner",
        runner: "proprio",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment!.id,
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(409);
      expect(hired.body.code ?? hired.body.details?.code).toBe("agent_setup_runner_verification_stale");
      expect((await db.select().from(agents).where(eq(agents.id, setup.id)))[0]!.lifecycleHolds).toContain("setup");
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, setup.id))).toHaveLength(0);
    } finally {
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("accepts a managed Pi setup proof when its persisted auth env is excluded from the effective test config", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previousExperimental = await settings.getExperimental();
    await settings.updateExperimental({ enableNativeRunner: true });
    const pluginKey = `fixture.managed-pi-${f.companyId}`;
    const pluginId = randomUUID();
    await db.insert(plugins).values({
      id: pluginId,
      pluginKey,
      packageName: pluginKey,
      version: "1.0.0",
      status: "ready",
      manifestJson: {
        capabilities: ["environment.drivers.register"],
        environmentDrivers: [{ driverKey: "tasks", requiresAgent: true, supportsTasks: true }],
      } as never,
    });
    const [environment] = await db.insert(environments).values({
      name: "Managed Pi Computer",
      driver: "plugin",
      status: "active",
      config: { pluginKey, driverKey: "tasks", driverConfig: {} },
    }).returning();
    const obsoleteSecret = await secretService(db).create(f.companyId, {
      name: "Legacy Pi override",
      provider: "local_encrypted",
      value: "fixture-obsolete-openrouter-key",
    });
    const account = await aiConnectionService(db).save(f.companyId, f.userId, {
      provider: "openrouter",
      method: "api_key",
      name: "Managed Pi connection",
      ownership: "personal",
      apiKey: "fixture-managed-openrouter-key",
      allAgents: true,
      agentIds: [],
    }, "fixture-managed-openrouter-key");
    await aiConnectionService(db).setDefault(f.companyId, f.userId, account.grantId);
    const binding = { provider: "openrouter", method: "api_key", mode: "responsible_user" } as const;
    const config = {
      provider: "acpx",
      acpxAgent: "pi",
      model: "openrouter/anthropic/claude-sonnet-4.5",
      env: { OPENROUTER_API_KEY: { type: "secret_ref", secretId: obsoleteSecret.id } },
    };
    const passed = {
      adapterType: "proprio_runner",
      status: "warn" as const,
      testedAt: new Date().toISOString(),
      checks: [
        { code: "pi_model_configured", level: "info" as const, message: `Configured model: ${config.model}` },
        { code: "pi_hello_probe_passed", level: "info" as const, message: "Pi hello probe succeeded." },
        { code: "pi_models_empty", level: "warn" as const, message: "Pi returned no models." },
        { code: "pi_model_not_found", level: "warn" as const, message: `Configured model "${config.model}" not found in available models.` },
      ],
    };
    const target = {
      kind: "remote",
      transport: "sandbox",
      environmentId: environment!.id,
      remoteCwd: "/fixture",
    };
    const managedProbe = vi.fn<ReturnType<typeof realAgentEnvironmentTestService>["testManagedEnvironment"]>()
      .mockResolvedValue(passed);
    const environmentTestSpy = vi.spyOn(environmentTests, "agentEnvironmentTestService").mockImplementation((database, manager) => ({
      ...realAgentEnvironmentTestService(database, manager),
      resolveAdapterTestExecutionContext: vi.fn().mockResolvedValue({
        executionTarget: target as never,
        environmentName: environment!.name,
        fallbackChecks: [],
        release: vi.fn().mockResolvedValue(undefined),
      }),
      testManagedEnvironment: managedProbe,
    }));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.actor = {
        type: "board",
        source: "session",
        userId: f.userId,
        companyIds: [f.companyId],
        isInstanceAdmin: true,
        memberships: [{ companyId: f.companyId, membershipRole: "owner", status: "active" }],
      };
      next();
    });
    app.use("/api", agentRoutes(db));
    app.use(errorHandler);

    try {
      const setup = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Managed Pi setup",
        adapterType: "proprio_runner",
        adapterConfig: config,
        runtimeConfig: { aiConnection: binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment!.id,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const tested = await request(app).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: setup.id,
        runner: "proprio",
        adapterConfig: config,
        aiConnection: binding,
        environmentId: environment!.id,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.verification).toMatchObject({ performed: "account_model", outcome: "passed" });
      expect(tested.body.setupVerificationProof).toEqual(expect.any(String));
      expect(managedProbe).toHaveBeenCalledOnce();
      const managedProbeConfig = managedProbe.mock.calls[0]![1].config as { env: Record<string, unknown> };
      expect(managedProbeConfig.env.OPENROUTER_API_KEY).toBe("fixture-managed-openrouter-key");
      expect(managedProbeConfig.env.OPENROUTER_API_KEY).not.toBe("fixture-obsolete-openrouter-key");

      const hired = await request(app).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: setup.id,
        name: "Managed Pi setup",
        adapterType: "proprio_runner",
        runner: "proprio",
        adapterConfig: config,
        runtimeConfig: { aiConnection: binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment!.id,
        setupVerificationProof: tested.body.setupVerificationProof,
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(201);
      expect(hired.body.agent.adapterConfig).toMatchObject({
        provider: "acpx",
        acpxAgent: "pi",
        model: config.model,
      });
    } finally {
      environmentTestSpy.mockRestore();
      await settings.updateExperimental(previousExperimental);
    }
  });

  it("applies the plugin warm lifecycle default before setup Test and Hire", async () => {
    const f = await fixture("openai");
    const settings = instanceSettingsService(db);
    const previousExperimental = await settings.getExperimental();
    await settings.updateExperimental({ ...previousExperimental, enableNativeRunner: true });
    const pluginKey = `fixture.warm-lifecycle-${f.companyId}`;
    const pluginId = randomUUID();
    await db.insert(plugins).values({
      id: pluginId,
      pluginKey,
      packageName: pluginKey,
      version: "1.0.0",
      status: "ready",
      manifestJson: {
        capabilities: ["environment.drivers.register"],
        environmentDrivers: [{ driverKey: "tasks", requiresAgent: true, supportsTasks: true, warmTaskVersion: 1 }],
      } as never,
    });
    const [environment] = await db.insert(environments).values({
      name: "Warm lifecycle Computer",
      driver: "plugin",
      status: "active",
      config: { pluginKey, driverKey: "tasks", driverConfig: {} },
    }).returning();
    const config = { provider: "codex", model: "gpt-5.6-sol" };
    const target = {
      kind: "remote",
      transport: "plugin",
      environmentId: environment!.id,
      remoteCwd: "/fixture",
    };
    const managedProbe = vi.fn<ReturnType<typeof realAgentEnvironmentTestService>["testManagedEnvironment"]>()
      .mockResolvedValue({
        adapterType: "proprio_runner",
        status: "pass",
        testedAt: new Date().toISOString(),
        checks: [{ code: "proprio_runner_codex_hello_probe_passed", level: "info", message: "Runner probe passed." }],
      });
    const environmentTestSpy = vi.spyOn(environmentTests, "agentEnvironmentTestService").mockImplementation((database, manager) => ({
      ...realAgentEnvironmentTestService(database, manager),
      resolveAdapterTestExecutionContext: vi.fn().mockResolvedValue({
        executionTarget: target as never,
        environmentName: environment!.name,
        fallbackChecks: [],
        release: vi.fn().mockResolvedValue(undefined),
      }),
      testManagedEnvironment: managedProbe,
    }));
    try {
      const draft = await createAgentLifecycle(db).requestHire(f.companyId, {
        name: "Warm lifecycle setup",
        adapterType: "proprio_runner",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment!.id,
      }, { setupOnly: true, runnerResolved: true, createdByUserId: f.userId, responsibleUserId: f.userId });
      const tested = await request(boardApp(f)).post(`/api/companies/${f.companyId}/adapters/proprio_runner/test-environment`).send({
        agentId: draft.id,
        runner: "proprio",
        adapterConfig: config,
        aiConnection: f.binding,
        environmentId: environment!.id,
      });
      expect(tested.status, JSON.stringify(tested.body)).toBe(200);
      expect(tested.body.setupVerificationProof).toEqual(expect.any(String));
      expect(managedProbe.mock.calls[0]?.[1].config).toMatchObject({ lifecycleMode: "warm" });

      const hired = await request(boardApp(f)).post(`/api/companies/${f.companyId}/agent-hires`).send({
        setupAgentId: draft.id,
        name: "Warm lifecycle setup",
        adapterType: "proprio_runner",
        runner: "proprio",
        adapterConfig: config,
        runtimeConfig: { aiConnection: f.binding, heartbeat: { enabled: false } },
        defaultEnvironmentId: environment!.id,
        setupVerificationProof: tested.body.setupVerificationProof,
      });
      expect(hired.status, JSON.stringify(hired.body)).toBe(201);
      expect(hired.body.agent.adapterConfig).toMatchObject({ lifecycleMode: "warm" });
    } finally {
      environmentTestSpy.mockRestore();
      await settings.updateExperimental(previousExperimental);
    }
  });

  it.each(["OPENAI_API_KEY", "ANTHROPIC_API_KEY"])("pool inheritance honors only the child's own provider auth override (%s)", async (key) => {
    const f = await fixture("openai");
    const p = await poolFixture(f);
    await db.update(agents).set({ runtimeConfig: { aiConnection: p.binding } }).where(eq(agents.id, f.agentId));
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({ name: "Explicit auth teammate", role: "engineer", adapterType: f.adapterType, adapterConfig: { env: { [key]: "fixture-explicit-key" } } }));
    expect(agent.runtimeConfig.aiConnection).toEqual(key === "OPENAI_API_KEY" ? undefined : p.binding);
    expect(agent.adapterConfig.env[key]).toEqual({ type: "plain", value: "fixture-explicit-key" });
  });

  it.each([
    ["opencode_local", { model: "anthropic/claude-sonnet-5" }, "PROPRIO_OPENCODE_PROVIDERS"],
    ["opencode_local", { model: "anthropic/claude-sonnet-5" }, "OPENCODE_AUTH_JSON"],
    ["proprio_runner", { provider: "opencode", model: "anthropic/claude-sonnet-5" }, "OPENCODE_CONFIG_CONTENT"],
  ] as const)("%s hires with %j apply the host boundary to explicit %s auth", async (adapterType, config, key) => {
    const f = await fixture("openai");
    const p = await poolFixture(f);
    await db.update(agents).set({ runtimeConfig: { aiConnection: p.binding } }).where(eq(agents.id, f.agentId));
    const provider = { npm: "@ai-sdk/anthropic", options: { apiKey: "fixture-explicit-key" }, models: { "claude-sonnet-5": { name: "Claude fixture" } } };
    const value = JSON.stringify(key === "PROPRIO_OPENCODE_PROVIDERS" ? { anthropic: provider }
      : key === "OPENCODE_CONFIG_CONTENT" ? { provider: { anthropic: provider } }
      : { anthropic: { type: "api", key: "fixture-explicit-key" } });
    const response = await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({
      name: "Independent OpenCode teammate", role: "engineer", adapterType, adapterConfig: { ...config, env: { [key]: value } },
    });
    if (adapterType === "proprio_runner") {
      expect(response.status).toBe(403);
      expect(response.body.error).toContain("host-executed local adapter settings");
      const savedAgents = await db.select({ id: agents.id }).from(agents).where(eq(agents.companyId, f.companyId));
      expect(savedAgents.map(agent => agent.id)).toEqual([f.agentId]);
      return;
    }
    const agent = hired(response);
    expect(agent.runtimeConfig.aiConnection).toBeUndefined();
    expect(agent.adapterConfig.env[key]).toEqual({ type: "plain", value });
    expect(await db.select().from(toolConnectionInstalls).where(eq(toolConnectionInstalls.targetId, agent.id))).toEqual([]);
  });

  it.each(["agent-hires", "agents"])("%s installs authorized pool members atomically with the new agent", async (endpoint) => {
    const f = await fixture("openai");
    const p = await poolFixture(f);
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/${endpoint}`).send({ name: "Pool teammate", role: "engineer", adapterType: f.adapterType, reportsTo: f.agentId, runtimeConfig: { aiConnection: p.binding } }));
    expect(agent.runtimeConfig.aiConnection).toEqual(p.binding);
    const installs = await db.select().from(toolConnectionInstalls).where(and(eq(toolConnectionInstalls.companyId, f.companyId), eq(toolConnectionInstalls.targetType, "agent"), eq(toolConnectionInstalls.targetId, agent.id)));
    expect(installs.map(i => i.connectionId).sort()).toEqual([p.pool.id, f.account.connectionId].sort());
    const [creation] = await db.select().from(activityLog).where(and(eq(activityLog.companyId, f.companyId), eq(activityLog.entityId, agent.id), eq(activityLog.action, endpoint === "agent-hires" ? "agent.hire_created" : "agent.created")));
    expect(creation.details).toMatchObject({ aiConnectionPoolId: p.pool.id, aiConnectionMemberInstallIds: [f.account.connectionId] });
    const runtime = await prepareManagedAiRuntime(db, { companyId: f.companyId, agentId: agent.id, responsibleUserId: f.userId, adapterType: f.adapterType, binding: p.member.binding, config: {} });
    try { expect(runtime.attribution.connectionId).toBe(f.account.connectionId); } finally { await runtime.cleanup(); }
  });

  it("rejects a saved pool binding when no member is installed for that agent", async () => {
    const f = await fixture("openai");
    const p = await poolFixture(f);
    await db.insert(principalPermissionGrants).values({ companyId: f.companyId, principalType: "user", principalId: f.userId, permissionKey: "agents:configure" });
    await db.delete(toolConnectionInstalls).where(eq(toolConnectionInstalls.connectionId, f.account.connectionId));
    const response = await request(f.app).patch(`/api/agents/${f.agentId}`).send({ runtimeConfig: { aiConnection: p.binding } });
    expect(response.status, JSON.stringify(response.body)).toBe(422);
    expect(response.body.details).toMatchObject({ code: "ai_connection_pool_no_eligible_member" });
    const [saved] = await db.select().from(agents).where(eq(agents.id, f.agentId));
    expect(saved.runtimeConfig.aiConnection).toEqual(f.binding);
  });

  it.each(["shared", "delegated", "responsible_user", "router"] as const)("saves unrelated edits without probing an unchanged %s connection read from PostgreSQL", async (mode) => {
    const f = await fixture("openai");
    await db.insert(principalPermissionGrants).values({ companyId: f.companyId, principalType: "user", principalId: f.userId, permissionKey: "agents:configure" });
    const account = mode === "shared"
      ? await aiConnectionService(db).save(f.companyId, f.userId, {
        provider: "openai", method: "api_key", ownership: "shared", name: "Shared save fixture",
        apiKey: "fixture", agentIds: [f.agentId], allAgents: false,
      }, "fixture")
      : f.account;
    const binding = mode === "router" ? (await poolFixture(f)).binding
      : mode === "responsible_user" ? f.binding
        : { provider: "openai", method: "api_key", mode, ...account };
    const adapterType = mode === "shared" ? "proprio_runner" : f.adapterType;
    await db.update(agents).set({ adapterType,
      ...(adapterType === "proprio_runner" ? { adapterConfig: { provider: "codex", model: "gpt-5.6-sol" } } : {}),
      runtimeConfig: { aiConnection: binding },
    }).where(eq(agents.id, f.agentId));
    const [before] = await db.select().from(agents).where(eq(agents.id, f.agentId));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.actor = { type: "board", userId: f.userId, companyIds: [f.companyId], source: "session" };
      next();
    });
    app.use("/api", agentRoutes(db));
    app.use(errorHandler);
    const original = getServerAdapter(adapterType);
    const probe = vi.fn(async () => { throw new Error("The runtime is unavailable; unrelated edits must still save"); });
    registerServerAdapter({ ...original, testEnvironment: probe });
    try {
      for (const patch of [
        { title: "Updated title" },
        { adapterConfig: { reasoningEffort: "high" } },
        { defaultEnvironmentId: null },
        { runtimeConfig: { ...before.runtimeConfig, heartbeat: { enabled: false } } },
      ]) {
        const response = await request(app).patch(`/api/agents/${f.agentId}`).send(patch);
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        expect(response.body.runtimeConfig.aiConnection).toEqual(binding);
      }
      expect(probe).not.toHaveBeenCalled();
      const [saved] = await db.select().from(agents).where(eq(agents.id, f.agentId));
      expect(saved).toMatchObject({ title: "Updated title", adapterConfig: { reasoningEffort: "high" },
        runtimeConfig: { aiConnection: binding, heartbeat: { enabled: false } } });
      expect(await db.select().from(activityLog).where(and(eq(activityLog.entityId, f.agentId), eq(activityLog.action, "agent.updated")))).toHaveLength(4);
    } finally { unregisterServerAdapter(adapterType); }
  });

  it.each((["model", "engine", "environment", "harness", "connection"] as const).flatMap(selection =>
    [false, true].map(legacy => ({ selection, legacy }))))("checks a changed $selection selection (legacy: $legacy)", async ({ selection, legacy }) => {
    const f = await fixture("openai");
    if (legacy) await markLegacyAdoption(f.account.connectionId);
    await db.insert(principalPermissionGrants).values({ companyId: f.companyId, principalType: "user", principalId: f.userId, permissionKey: "agents:configure" });
    const [environment] = await db.select().from(environments).where(eq(environments.driver, "local"));
    const adapterType = selection === "harness" ? "proprio_runner" : f.adapterType;
    const original = getServerAdapter(adapterType);
    const probe = vi.fn(async () => ({ adapterType, status: "fail" as const, testedAt: new Date().toISOString(),
      checks: [{ code: "fixture_runtime_unavailable", level: "error" as const, message: "The selected runtime is unavailable" }],
    }));
    registerServerAdapter({ ...original, testEnvironment: probe });
    const patch = selection === "environment" ? { defaultEnvironmentId: environment.id }
      : selection === "harness" ? { adapterType, adapterConfig: { provider: "codex", model: "gpt-5.6-sol" } }
        : selection === "connection" ? { runtimeConfig: { aiConnection: { ...f.binding, mode: "delegated", ...f.account } } }
        : { adapterConfig: { [selection]: selection === "model" ? "changed-model" : "cli" } };
    try {
      const response = await request(f.app).patch(`/api/agents/${f.agentId}`).send(patch);
      expect(response.status, JSON.stringify(response.body)).toBe(legacy ? 422 : 200);
      expect(probe).toHaveBeenCalledTimes(legacy ? 1 : 0);
      const [saved] = await db.select().from(agents).where(eq(agents.id, f.agentId));
      if (legacy) {
        expect(saved).toMatchObject({ adapterType: f.adapterType, adapterConfig: {}, defaultEnvironmentId: null,
          runtimeConfig: { aiConnection: f.binding } });
      } else {
        expect(saved).toMatchObject(patch);
      }
    } finally { unregisterServerAdapter(adapterType); }
  });

  it("does not install a restricted shared connection through pool membership", async () => {
    const f = await fixture("openai");
    const otherOwner = `other-${f.companyId}`;
    await db.insert(companyMemberships).values({ companyId: f.companyId, principalType: "user", principalId: otherOwner, membershipRole: "member", status: "active" });
    const account = await aiConnectionService(db).save(f.companyId, otherOwner, { provider: "openai", method: "api_key", ownership: "shared", name: "Shared credential, restricted installation", apiKey: "fixture", agentIds: [f.agentId], allAgents: false }, "fixture");
    await toolAccessService(db).replaceConnectionGrantMembers(account.connectionId, account.grantId, [f.userId], { actorType: "user", actorId: otherOwner });
    const member: AiConnectionPoolMember = { id: randomUUID(), binding: { ...account, provider: "openai", method: "api_key", mode: "shared" }, profile: { provider: "codex", model: "gpt-5.6-sol" } };
    const p = await poolFixture(f, [member]);
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/agents`).send({ name: "Restricted pool teammate", role: "engineer", adapterType: f.adapterType, runtimeConfig: { aiConnection: p.binding } }));
    const input = { companyId: f.companyId, userId: f.userId, adapterType: f.adapterType, binding: member.binding };
    expect((await aiConnectionService(db).select({ ...input, agentId: f.agentId })).connection.id).toBe(account.connectionId);
    await expect(aiConnectionService(db).select({ ...input, agentId: agent.id })).rejects.toThrow("not permitted for this agent");
    const installs = await db.select().from(toolConnectionInstalls).where(eq(toolConnectionInstalls.connectionId, account.connectionId));
    expect(installs.map(i => i.targetId)).toEqual([f.agentId]);
  });

  it.each([false, true])("rechecks an unchanged pool when the agent harness changes (compatible member: %s)", async (compatible) => {
    const f = await fixture("openai");
    const extra: AiConnectionPoolMember[] = [];
    if (compatible) {
      const account = await aiConnectionService(db).save(f.companyId, f.userId, { provider: "anthropic", method: "api_key", ownership: "personal", name: "Claude fixture", apiKey: "fixture", allAgents: true, agentIds: [] }, "fixture");
      extra.push({ id: randomUUID(), binding: { ...account, provider: "anthropic", method: "api_key", mode: "delegated" }, profile: { provider: "acpx", acpxAgent: "claude", model: "claude-sonnet-5" } });
    }
    const p = await poolFixture(f, extra);
    await db.insert(principalPermissionGrants).values({ companyId: f.companyId, principalType: "user", principalId: f.userId, permissionKey: "agents:configure" });
    await db.update(agents).set({ runtimeConfig: { aiConnection: p.binding } }).where(eq(agents.id, f.agentId));
    const response = await request(f.app).patch(`/api/agents/${f.agentId}`).send({ adapterType: "claude_local", adapterConfig: { model: "claude-sonnet-5" } });
    expect(response.status, JSON.stringify(response.body)).toBe(compatible ? 200 : 422);
    const [saved] = await db.select().from(agents).where(eq(agents.id, f.agentId));
    expect(saved.adapterType).toBe(compatible ? "claude_local" : "codex_local");
    expect(saved.runtimeConfig.aiConnection).toEqual(p.binding);
  });

  for (const operation of ["test", "save"] as const) {
    it.each([401, 403, 429, 503, null])(`${operation} changes API-key health only for a provider rejection (legacy save; status: %s)`, async (status) => {
      const f = await fixture("anthropic", "api_key");
      if (operation === "save") await markLegacyAdoption(f.account.connectionId);
      await db.insert(principalPermissionGrants).values({ companyId: f.companyId, principalType: "user", principalId: f.userId, permissionKey: "agents:configure" });
      const original = getServerAdapter(f.adapterType);
      registerServerAdapter({ ...original, testEnvironment: async () => ({ adapterType: f.adapterType, status: "pass", checks: [], testedAt: new Date().toISOString() }) });
      const network = vi.spyOn(globalThis, "fetch");
      if (status === null) network.mockRejectedValue(new Error("Network unavailable"));
      else network.mockResolvedValue(new Response(null, { status }));
      try {
        const response = operation === "test"
          ? await request(f.app).post(`/api/companies/${f.companyId}/adapters/${f.adapterType}/test-environment`).send({ agentId: f.agentId, aiConnection: f.binding, adapterConfig: {} })
          : await request(f.app).patch(`/api/agents/${f.agentId}`).send({ adapterConfig: { model: "changed-model" } });
        expect(response.status, JSON.stringify(response.body)).toBe(operation === "test" ? 200 : 422);
        const rejected = status === 401 || status === 403;
        expect(await aiConnectionService(db).list(f.companyId, f.userId)).toEqual([expect.objectContaining({ status: rejected ? "needs_attention" : "connected" })]);
      } finally { network.mockRestore(); unregisterServerAdapter(f.adapterType); }
    });
  }

  it.each(["test", "save"] as const)("%s marks a hello-test authentication rejection as needing attention and reconnect repairs the same default (legacy save)", async (operation) => {
    const f = await fixture("anthropic", "subscription");
    if (operation === "save") await markLegacyAdoption(f.account.connectionId);
    await db.insert(principalPermissionGrants).values({ companyId: f.companyId, principalType: "user", principalId: f.userId, permissionKey: "agents:configure" });
    const original = getServerAdapter(f.adapterType);
    registerServerAdapter({ ...original, testEnvironment: async () => ({
      adapterType: f.adapterType, status: "fail", testedAt: new Date().toISOString(),
      checks: [{ code: "claude_hello_probe_auth_required", level: "error", message: "The account needs sign-in." }],
    }) });
    try {
      const response = operation === "test"
        ? await request(f.app).post(`/api/companies/${f.companyId}/adapters/${f.adapterType}/test-environment`).send({ agentId: f.agentId, aiConnection: f.binding, adapterConfig: {} })
        : await request(f.app).patch(`/api/agents/${f.agentId}`).send({ adapterConfig: { model: "changed-model" } });
      expect(response.status, JSON.stringify(response.body)).toBe(operation === "test" ? 200 : 422);
      if (operation === "test") expect(response.body.status).toBe("fail");
      const service = aiConnectionService(db);
      expect(await service.list(f.companyId, f.userId)).toEqual([expect.objectContaining({ id: f.account.connectionId, isDefault: true, status: "needs_attention" })]);
      await expect(service.select({ companyId: f.companyId, userId: f.userId, agentId: f.agentId, adapterType: f.adapterType, binding: f.binding })).rejects.toThrow("Reconnect");
      const repaired = await service.save(f.companyId, f.userId, {
        provider: "anthropic", method: "subscription", name: "Ignored reconnect name", ownership: "personal",
        connectionId: f.account.connectionId, allAgents: true, agentIds: [], loginSessionId: "fixture",
      }, "repaired-token");
      expect(repaired).toEqual(f.account);
      expect(await service.list(f.companyId, f.userId)).toEqual([expect.objectContaining({ id: f.account.connectionId, isDefault: true, status: "connected" })]);
      const installs = await db.select().from(toolConnectionInstalls).where(eq(toolConnectionInstalls.connectionId, f.account.connectionId));
      expect(installs).toEqual([expect.objectContaining({ targetType: "agent", targetId: f.agentId })]);
      registerServerAdapter({ ...original, testEnvironment: async () => ({
        adapterType: f.adapterType, status: "pass", testedAt: new Date().toISOString(),
        checks: [{ code: "claude_hello_probe_passed", level: "info", message: "hello" }],
      }) });
      const saved = await request(f.app).patch(`/api/agents/${f.agentId}`).send({ adapterConfig: { model: "changed-model" } });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const runtime = await prepareManagedAiRuntime(db, { companyId: f.companyId, agentId: f.agentId, responsibleUserId: f.userId, adapterType: f.adapterType, binding: f.binding, config: saved.body.adapterConfig });
      try {
        expect(runtime.attribution.grantId).toBe(f.account.grantId);
        expect((runtime.config.env as Record<string, string>).CLAUDE_CODE_OAUTH_TOKEN).toBe("repaired-token");
      } finally { await runtime.cleanup(); }
    } finally { unregisterServerAdapter(f.adapterType); }
  });

  it.each([false, true])("a failed environment test preserves connection health for a runtime failure or a newer reconnect (reconnected: %s)", async (reconnected) => {
    const f = await fixture("anthropic", "subscription");
    await db.insert(principalPermissionGrants).values({ companyId: f.companyId, principalType: "user", principalId: f.userId, permissionKey: "agents:configure" });
    const original = getServerAdapter(f.adapterType);
    registerServerAdapter({ ...original, testEnvironment: async () => {
      if (reconnected) await aiConnectionService(db).save(f.companyId, f.userId, {
        provider: "anthropic", method: "subscription", name: "My Claude", ownership: "personal",
        connectionId: f.account.connectionId, allAgents: false, agentIds: [f.agentId], loginSessionId: "fixture",
      }, "newer-token");
      return {
        adapterType: f.adapterType, status: "fail", testedAt: new Date().toISOString(),
        checks: [{ code: reconnected ? "claude_hello_probe_auth_required" : "claude_cli_not_found", level: "error", message: "Test failed." }],
      };
    } });
    try {
      const response = await request(f.app).post(`/api/companies/${f.companyId}/adapters/${f.adapterType}/test-environment`).send({ agentId: f.agentId, aiConnection: f.binding, adapterConfig: {} });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.status).toBe("fail");
      expect(await aiConnectionService(db).list(f.companyId, f.userId)).toEqual([expect.objectContaining({ status: "connected" })]);
    } finally { unregisterServerAdapter(f.adapterType); }
  });

  for (const endpoint of ["agent-hires", "agents"]) {
    it.each([
      ["anthropic", "api_key"], ["anthropic", "subscription"],
      ["openai", "api_key"], ["openai", "subscription"],
    ] as const)(`${endpoint}: %s hires its own provider using the same %s binding`, async (provider, method) => {
      const f = await fixture(provider, method);
      const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/${endpoint}`).send({ name: "Teammate", role: "engineer", adapterType: f.adapterType, reportsTo: f.agentId }));
      expect(agent.runtimeConfig.aiConnection).toEqual(f.binding);
      const runtime = await prepareManagedAiRuntime(db, { companyId: f.companyId, agentId: agent.id, responsibleUserId: f.userId, adapterType: agent.adapterType, binding: agent.runtimeConfig.aiConnection, config: agent.adapterConfig });
      try {
        expect(runtime.attribution).toMatchObject({ connectionId: f.account.connectionId, grantId: f.account.grantId, method, responsibleUserId: f.userId });
      } finally { await runtime.cleanup(); }
    });
  }

  for (const endpoint of ["agent-hires", "agents"]) {
    it.each([
      ["ANTHROPIC_API_KEY", "child-key"],
      ["ANTHROPIC_API_KEY", ""],
      ["CLAUDE_CONFIG_DIR", "/tmp/child-claude-home"],
      ["ANTHROPIC_BASE_URL", "https://example.invalid"],
    ])(`${endpoint}: rejects an agent-supplied local environment setting %s=%s`, async (key, value) => {
      const f = await fixture("anthropic");
      const response = await request(f.app).post(`/api/companies/${f.companyId}/${endpoint}`).send({
        name: "Explicit auth", role: "engineer", adapterType: f.adapterType,
        adapterConfig: { env: { [key]: value } },
      });
      expect(response.status).toBe(403);
      expect(response.body.error).toContain("host-executed local adapter settings");
      expect(await db.select().from(agents).where(eq(agents.companyId, f.companyId))).toHaveLength(1);
    });
  }

  it.each([true, false])("managed bindings do not inherit legacy credentials (managed parent: %s)", async (managedParent) => {
    const f = await fixture("openai");
    const secret = await secretService(db).create(f.companyId, {
      name: "Legacy parent key", provider: "local_encrypted", value: "fixture-legacy-key",
    });
    await db.update(agents).set({
      runtimeConfig: managedParent ? { aiConnection: f.binding } : {},
      adapterConfig: { env: { OPENAI_API_KEY: { type: "secret_ref", secretId: secret.id } } },
    }).where(eq(agents.id, f.agentId));
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({
      name: "Managed child", role: "engineer", adapterType: f.adapterType,
      ...(managedParent ? {} : { runtimeConfig: { aiConnection: f.binding } }),
    }));
    expect(agent.runtimeConfig.aiConnection).toEqual(f.binding);
    expect(agent.adapterConfig.env?.OPENAI_API_KEY).toBeUndefined();
  });

  it.each([
    ["agent-hires", "legacy"], ["agents", "legacy"],
    ["agent-hires", "auto"], ["agents", "auto"],
  ])("%s (%s) uses the responsible user's saved default for a Codex hire from a host-login manager", async (endpoint, runner) => {
    const f = await fixture("openai", "subscription");
    await db.update(agents).set({ runtimeConfig: {} }).where(eq(agents.id, f.agentId));
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/${endpoint}`).send({
      name: "Codex teammate", role: "engineer", adapterType: f.adapterType, runner,
    }));
    expect(agent.runtimeConfig.aiConnection).toEqual({ provider: "openai", method: "api_key", mode: "responsible_user" });
    const runtime = await prepareManagedAiRuntime(db, {
      companyId: f.companyId, agentId: agent.id, responsibleUserId: f.userId,
      adapterType: agent.adapterType, binding: agent.runtimeConfig.aiConnection, config: agent.adapterConfig,
    });
    try {
      expect(runtime.attribution).toMatchObject({ ...f.account, method: "subscription", responsibleUserId: f.userId });
    } finally { await runtime.cleanup(); }
  });

  it("records the Codex connection choice even when the responsible user has not configured a default", async () => {
    const f = await fixture("anthropic");
    await db.update(agents).set({ runtimeConfig: {} }).where(eq(agents.id, f.agentId));
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({
      name: "Codex teammate", role: "engineer", adapterType: "codex_local",
    }));
    expect(agent.runtimeConfig.aiConnection).toMatchObject({ provider: "openai", mode: "responsible_user" });
    expect(agent).toMatchObject({ lifecycleState: "preparing", status: "paused" });
    await expect(prepareManagedAiRuntime(db, {
      companyId: f.companyId, agentId: agent.id, responsibleUserId: f.userId,
      adapterType: agent.adapterType, binding: agent.runtimeConfig.aiConnection, config: agent.adapterConfig,
    })).rejects.toMatchObject({ details: { code: "ai_connection_default_missing" } });
  });

  it.each(["anthropic", "openai"] as const)("%s can hire the other provider before that user connects it", async (provider) => {
    const f = await fixture(provider);
    const otherProvider = provider === "anthropic" ? "openai" : "anthropic";
    const adapterType = otherProvider === "anthropic" ? "claude_local" : "codex_local";
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({ name: "Other provider", role: "engineer", adapterType }));
    expect(agent.runtimeConfig.aiConnection).toMatchObject({ provider: otherProvider, mode: "responsible_user" });
    await expect(prepareManagedAiRuntime(db, { companyId: f.companyId, agentId: agent.id, responsibleUserId: f.userId, adapterType, binding: agent.runtimeConfig.aiConnection, config: agent.adapterConfig })).rejects.toMatchObject({ details: { code: "ai_connection_default_missing" } });
    expect(agent).toMatchObject({ status: "paused", lifecycleState: "preparing" });
  });

  for (const endpoint of ["agent-hires", "agents"]) {
    it.each([
      ["anthropic", "codex_local", {}, "ANTHROPIC_API_KEY"],
      ["openai", "claude_local", {}, "OPENAI_API_KEY"],
      ["anthropic", "proprio_runner", { provider: "codex" }, "ANTHROPIC_API_KEY"],
      ["openai", "proprio_runner", { provider: "acpx", acpxAgent: "claude" }, "OPENAI_API_KEY"],
    ] as const)(`${endpoint}: rejects host env settings for a %s caller hiring %s`, async (provider, adapterType, config, key) => {
      const f = await fixture(provider);
      const response = await request(f.app).post(`/api/companies/${f.companyId}/${endpoint}`).send({
        name: "Cross-provider config", role: "engineer", adapterType,
        adapterConfig: { ...config, env: { [key]: "leftover-parent-setting" } },
      });
      expect(response.status).toBe(403);
      expect(response.body.error).toContain("host-executed local adapter settings");
      const savedAgents = await db.select({ id: agents.id }).from(agents).where(eq(agents.companyId, f.companyId));
      expect(savedAgents.map(agent => agent.id)).toEqual([f.agentId]);
    });
  }

  it("accepts an explicit personal default before authentication, including approval-gated hires", async () => {
    const f = await fixture("anthropic");
    await db.update(companies).set({ requireBoardApprovalForNewAgents: true }).where(eq(companies.id, f.companyId));
    const binding: AiConnectionBinding = { provider: "openai", method: "subscription", mode: "responsible_user" };
    const response = await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({ name: "Future Codex", role: "engineer", adapterType: "codex_local", runtimeConfig: { aiConnection: binding } });
    const agent = hired(response);
    expect(agent.runtimeConfig.aiConnection).toEqual(binding);
    expect(agent.status).toBe("pending_approval");
    expect(response.body.approval.payload.runtimeConfig.aiConnection).toEqual(binding);
    expect(await db.select().from(toolConnectionInstalls).where(eq(toolConnectionInstalls.targetId, agent.id))).toEqual([]);
  });

  it.each(["anthropic", "openai"] as const)("inherits %s when the hire uses the native runner", async (provider) => {
    const f = await fixture(provider, "subscription");
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({ name: "Native teammate", role: "engineer", adapterType: "proprio_runner", adapterConfig: provider === "anthropic" ? { provider: "acpx", acpxAgent: "claude" } : { provider: "codex" } }));
    expect(agent.runtimeConfig.aiConnection).toEqual(f.binding);
    const runtime = await prepareManagedAiRuntime(db, { companyId: f.companyId, agentId: agent.id, responsibleUserId: f.userId, adapterType: agent.adapterType, binding: agent.runtimeConfig.aiConnection, config: agent.adapterConfig });
    try { expect(runtime.attribution.connectionId).toBe(f.account.connectionId); } finally { await runtime.cleanup(); }
  });

  it.each([
    ["codex", { provider: "codex", model: "gpt-5.6-sol", codexPermissionMode: "never", lifecycleMode: "per_turn" }],
    ["claude", { provider: "acpx", acpxAgent: "claude", model: "claude-sonnet-5", acpxPermissionMode: "approve-all", lifecycleMode: "per_turn" }],
  ] as const)("caller runtime inheritance preserves safe %s settings only", async (_name, parentConfig) => {
    const f = await fixture("anthropic", "subscription");
    await db.update(agents).set({
      adapterType: "proprio_runner",
      adapterConfig: {
        ...parentConfig,
        cwd: "/private/parent-workspace",
        env: { ANTHROPIC_API_KEY: { type: "secret_ref", secretId: "parent-secret" } },
        instructionsFilePath: "/private/parent-instructions.md",
        runtimeSessionId: "parent-session",
      },
    }).where(eq(agents.id, f.agentId));
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({
      name: "Inherited teammate", role: "engineer", adapterType: "proprio_runner", inheritRuntimeFrom: "caller",
    }));
    expect(agent.adapterConfig).toMatchObject(parentConfig);
    expect(agent.adapterConfig).not.toHaveProperty("cwd");
    expect(agent.adapterConfig).not.toHaveProperty("env");
    expect(agent.adapterConfig.instructionsFilePath).not.toBe("/private/parent-instructions.md");
    expect(agent.adapterConfig).not.toHaveProperty("runtimeSessionId");
    expect(agent.runtimeConfig.aiConnection).toMatchObject({
      provider: parentConfig.provider === "codex" ? "openai" : "anthropic",
      mode: "responsible_user",
    });
  });

  it("rejects caller inheritance when the request supplies competing runtime settings", async () => {
    const f = await fixture("anthropic", "subscription");
    await db.update(agents).set({ adapterType: "proprio_runner", adapterConfig: { provider: "acpx", acpxAgent: "claude" } }).where(eq(agents.id, f.agentId));
    const response = await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({
      name: "Conflicting teammate", role: "engineer", adapterType: "proprio_runner", inheritRuntimeFrom: "caller",
      adapterConfig: { model: "caller.override" },
    });
    expect(response.status).toBe(422);
    expect(response.body.error).toContain("cannot be combined");
  });

  it.each([true, false])("preserves shared connection access boundaries (company access: %s)", async (allAgents) => {
    const f = await fixture("anthropic");
    const account = await aiConnectionService(db).save(f.companyId, f.userId, { provider: "anthropic", method: "api_key", name: "Shared Claude", ownership: "shared", apiKey: "fixture", agentIds: [f.agentId], allAgents }, "fixture");
    const binding = { provider: "anthropic", method: "api_key", mode: "shared", ...account };
    await db.update(agents).set({ runtimeConfig: { aiConnection: binding } }).where(eq(agents.id, f.agentId));
    const response = await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({ name: "Shared teammate", role: "engineer", adapterType: f.adapterType });
    if (!allAgents) {
      expect(response.status).toBe(403);
      expect(await db.select().from(agents).where(eq(agents.companyId, f.companyId))).toHaveLength(1);
    } else {
      const agent = hired(response);
      expect(agent.runtimeConfig.aiConnection).toEqual(binding);
      const runtime = await prepareManagedAiRuntime(db, { companyId: f.companyId, agentId: agent.id, responsibleUserId: f.userId, adapterType: agent.adapterType, binding: agent.runtimeConfig.aiConnection, config: agent.adapterConfig });
      try { expect(runtime.attribution.connectionId).toBe(account.connectionId); } finally { await runtime.cleanup(); }
    }
  });

  it("still rejects an explicitly incompatible provider without creating a hire", async () => {
    const f = await fixture("anthropic");
    const response = await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({ name: "Wrong provider", role: "engineer", adapterType: "codex_local", runtimeConfig: { aiConnection: f.binding } });
    expect(response.status).toBe(422);
    expect(response.body.details.code).toBe("ai_connection_incompatible");
    expect(await db.select().from(agents).where(eq(agents.companyId, f.companyId))).toHaveLength(1);
  });
});

describe("hired agents sharing a subscription", () => {
  async function finishSetup(agentId: string) {
    // These tests cover task credentials after setup; lifecycle tests cover verification.
    const worker = configureAgentLifecycle(db, { requiredPluginIds: async () => [], runPlugin: async () => "complete", runHost: async () => "complete" });
    try { await worker.process(agentId); } finally { await worker.stop(); }
  }
  it("starts a hired agent without acquiring an AI connection execution lock", async () => {
    const f = await fixture("openai", "subscription");
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({ name: "Concurrent teammate", role: "engineer", adapterType: f.adapterType, runner: "legacy", reportsTo: f.agentId, adapterConfig: { engine: "cli" }, runtimeConfig: { heartbeat: { enabled: false } } }));
    // Only an operator may set host execution paths after the agent is hired.
    await db.update(agents).set({ adapterConfig: { ...agent.adapterConfig, cwd: home } }).where(eq(agents.id, agent.id));
    await finishSetup(agent.id);
    const [issue] = await db.insert(issues).values({ companyId: f.companyId, title: "Use the account concurrently", status: "todo", assigneeAgentId: agent.id, responsibleUserId: f.userId, createdByUserId: f.userId }).returning();
    const execute = vi.fn(async () => {
      await db.update(issues).set({ status: "done", completedAt: new Date() }).where(eq(issues.id, issue.id));
      return { exitCode: 0, signal: null, timedOut: false, resultJson: {} };
    });
    registerServerAdapter({ ...getServerAdapter(f.adapterType), execute });
    const lock = vi.spyOn(codexAdapter, "withAccountHomeSecretMutationLock")
      .mockRejectedValueOnce(Object.assign(new Error("quota refresh holds company lock"), { code: WORKSPACE_RESTORE_LOCK_TIMEOUT_CODE }));
    const heartbeat = heartbeatService(db);
    try {
      const run = await heartbeat.invoke(agent.id, "assignment", { issueId: issue.id, wakeReason: "issue_assigned", responsibleUserId: f.userId }, "system");
      expect(run).not.toBeNull();
      await expect.poll(async () => (await heartbeat.getRun(run!.id))?.status, { timeout: 20_000 }).toBe("succeeded");
      await heartbeat.drainActiveRunExecutions();
      const completed = await heartbeat.getRun(run!.id);
      expect(completed?.errorCode).toBeNull();
      await waitForPendingRunFailureReports();
      expect(captureRunFailure.mock.calls.filter(([report]) => report.runId === run!.id)).toHaveLength(0);
      expect(await db.select({ id: heartbeatRuns.id }).from(heartbeatRuns).where(and(
        eq(heartbeatRuns.retryOfRunId, run!.id), eq(heartbeatRuns.scheduledRetryReason, "ai_connection_busy"),
      ))).toEqual([]);
      expect(execute).toHaveBeenCalledOnce();
      expect(lock).not.toHaveBeenCalled();
      expect(await aiConnectionService(db).list(f.companyId, f.userId)).toEqual([expect.objectContaining({ status: "connected" })]);
    } finally {
      lock.mockRestore();
      await heartbeat.drainActiveRunExecutions();
      unregisterServerAdapter(f.adapterType);
    }
  });

  it.each(["openai", "anthropic"] as const)("runs the %s child alongside a live parent and inherits its connection", async (provider) => {
    const f = await fixture(provider, "subscription");
    const agent = hired(await request(f.app).post(`/api/companies/${f.companyId}/agent-hires`).send({ name: "Concurrent teammate", role: "engineer", adapterType: f.adapterType, runner: "legacy", reportsTo: f.agentId, adapterConfig: { engine: "cli" }, runtimeConfig: { heartbeat: { enabled: false } } }));
    // Host working directories are configured by an operator, not an agent key.
    await db.update(agents).set({ adapterConfig: { ...agent.adapterConfig, cwd: home } }).where(eq(agents.id, agent.id));
    await finishSetup(agent.id);
    const [issue] = await db.insert(issues).values({ companyId: f.companyId, title: "Subscription child task", status: "todo", assigneeAgentId: agent.id, responsibleUserId: f.userId, createdByUserId: f.userId }).returning();
    const parentRuntime = await prepareManagedAiRuntime(db, { companyId: f.companyId, agentId: f.agentId, responsibleUserId: f.userId, adapterType: f.adapterType, binding: f.binding, config: { cwd: home } });
    const execute = vi.fn(async () => {
      await db.update(issues).set({ status: "done", completedAt: new Date() }).where(eq(issues.id, issue.id));
      return { exitCode: 0, signal: null, timedOut: false, resultJson: {} };
    });
    registerServerAdapter({ ...getServerAdapter(f.adapterType), execute });
    const heartbeat = heartbeatService(db);
    try {
      const run = await heartbeat.invoke(agent.id, "assignment", { issueId: issue.id, wakeReason: "issue_assigned", responsibleUserId: f.userId }, "system");
      expect(run).not.toBeNull();
      await expect.poll(async () => (await heartbeat.getRun(run!.id))?.status, { timeout: 20_000 }).toBe("succeeded");
      expect(execute).toHaveBeenCalledTimes(1);
      const finished = await heartbeat.getRun(run!.id);
      expect(finished?.errorCode).not.toBe("ai_connection_busy");
      expect(finished?.contextSnapshot?.aiConnection).toMatchObject({ connectionId: f.account.connectionId, responsibleUserId: f.userId, method: "subscription" });
      expect(await db.select().from(heartbeatRuns).where(and(eq(heartbeatRuns.agentId, agent.id), eq(heartbeatRuns.scheduledRetryReason, "ai_connection_busy")))).toEqual([]);
    } finally {
      await parentRuntime.cleanup();
      await db.update(heartbeatRuns).set({ status: "cancelled", finishedAt: new Date() }).where(eq(heartbeatRuns.id, f.runId));
      await heartbeat.drainActiveRunExecutions();
      unregisterServerAdapter(f.adapterType);
    }
  });
});


enableRunFailureReporting();
