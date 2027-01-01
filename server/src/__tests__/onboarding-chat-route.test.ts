import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { eq, sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { activityLog, agents, agentWakeupRequests, authUsers, companies, companyOnboardingSeeds, companySecrets, connectionGrants, environments, goals, heartbeatRuns, issues, projects } from "@groktopus/db";
import { onboardingChatRoutes } from "../routes/onboarding-chat.js";
import { issueService } from "../services/issues.js";
import { aiConnectionService } from "../services/ai-connections.js";
import { environmentService } from "../services/environments.js";
import { secretService } from "../services/secrets.js";
import { issueThreadInteractionService } from "../services/issue-thread-interactions.js";
import { documentService } from "../services/documents.js";
import { heartbeatService } from "../services/heartbeat.js";
import { agentEnvironmentTestService } from "../services/agent-environment-test.js";
import { ONBOARDING_CHAT_GREETING_REASON } from "../services/onboarding-chat-prompt.js";
import { lockAgentOnboardingReadiness } from "../lib/agent-onboarding-readiness-lock.js";
import { agentConfigurationRevision } from "../lib/agent-configuration-revision.js";
import { harnessRunnerRevisionHash, harnessVerificationDependencyRevision, readHarnessVerificationDependencies } from "../services/agent-harness-verification.js";
import { prepareConversationTurn, settleConversationTurn } from "../services/agent-conversations.js";
import { createHeartbeatQueue } from "../services/heartbeat/queue.js";
import { getServerAdapter, registerServerAdapter, unregisterServerAdapter } from "../adapters/index.js";
import { createHeartbeatQueueTestDependencies } from "./helpers/heartbeat-queue.js";
import { describeEmbeddedPostgres, routeApp, seedCompanyWithBoardAccess, useEmbeddedPostgres } from "./helpers/route-test-harness.js";

describeEmbeddedPostgres("onboarding chat", () => {
  const ctx = useEmbeddedPostgres("onboarding-chat");
  async function waitForAdvisoryWaiter() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [row] = await ctx.db.execute<{ waiting: boolean }>(sql`
        select exists(
          select 1 from pg_locks
          where locktype = 'advisory' and granted = false
        ) as waiting
      `);
      if (row?.waiting === true) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("Timed out waiting for onboarding readiness lock contention");
  }

  async function setCurrentProof(agentId: string, runnerRevision = harnessRunnerRevisionHash(null), verifiedAt = new Date()) {
    const [agent] = await ctx.db.select().from(agents).where(eq(agents.id, agentId));
    const rawBinding = agent!.runtimeConfig?.aiConnection;
    const binding = rawBinding && typeof rawBinding === "object" && !Array.isArray(rawBinding)
      ? rawBinding as Record<string, unknown> : null;
    const environmentId = await agentEnvironmentTestService(ctx.db).resolveAdapterTestEnvironmentId(
      agent!.companyId,
      agent!.defaultEnvironmentId,
      agent!.adapterType === "proprio_runner" && agent!.adapterConfig.provider === "acpx" && agent!.adapterConfig.acpxAgent === "copilot",
    );
    const dependencies = await readHarnessVerificationDependencies(ctx.db, {
      companyId: agent!.companyId, binding, environmentId,
    });
    const [verified] = await ctx.db.update(agents).set({
      harnessVerifiedDigest: `v4:hmac-sha256:${agentConfigurationRevision(agent!)}:${runnerRevision}:${harnessVerificationDependencyRevision(dependencies)}:${"a".repeat(64)}`,
      harnessVerifiedAt: verifiedAt,
    }).where(eq(agents.id, agentId)).returning();
    return verified!;
  }

  async function setup() {
    const owner = await seedCompanyWithBoardAccess(ctx.db, "New company");
    await ctx.db.insert(authUsers).values({ id: owner.userId, name: "Owner", email: `${owner.userId}@example.test`,
      createdAt: new Date(), updatedAt: new Date() });
    const [insertedAgent] = await ctx.db.insert(agents).values({ companyId: owner.companyId, name: "Ada", role: "ceo", status: "idle", adapterType: "process" }).returning();
    const agent = await setCurrentProof(insertedAgent.id);
    const wakeup = vi.fn(async (_agentId, options) => {
      await ctx.db.insert(agentWakeupRequests).values({ companyId: owner.companyId, agentId: agent.id,
        source: options.source, reason: options.reason, status: "pending", idempotencyKey: options.idempotencyKey });
      return { id: randomUUID() };
    });
    const app = routeApp(ctx.db, owner.actor, db => onboardingChatRoutes(db, { wakeup } as never));
    const path = `/api/companies/${owner.companyId}/chats/${agent.id}/onboarding`;
    return { ...owner, agent, wakeup, app, path };
  }

  it("keeps chats out of the task sequence, including repeated and concurrent onboarding opens", async () => {
    const { companyId, app, path } = await setup();
    const opened = await Promise.all([request(app).post(path), request(app).post(path)]);
    for (const response of opened) {
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ identifier: null, issueNumber: null });
    }
    const [insertedColleague] = await ctx.db.insert(agents).values({ companyId, name: "Grace", role: "engineer", status: "idle", adapterType: "process" }).returning();
    const colleague = await setCurrentProof(insertedColleague.id);
    const secondChat = await request(app).post(`/api/companies/${companyId}/chats/${colleague.id}/onboarding`);
    expect(secondChat.status).toBe(200);
    expect(secondChat.body).toMatchObject({ identifier: null, issueNumber: null });
    const [company] = await ctx.db.select().from(companies).where(eq(companies.id, companyId));
    expect(company.issueCounter).toBe(0);
    const tasks = await Promise.all(Array.from({ length: 3 }, (_, index) =>
      issueService(ctx.db).create(companyId, { title: `Accepted task ${index}`, status: "backlog" }),
    ));
    expect(tasks.map(task => task.issueNumber).sort()).toEqual([1, 2, 3]);
    expect(tasks.map(task => task.identifier).sort()).toEqual([1, 2, 3].map(number => `${company.issuePrefix}-${number}`));
  });

  it("opens one owner-bound chat with signup context, zero execution tasks, zero projects, and no early wake", async () => {
    const { companyId, userId, agent, app, path, wakeup } = await setup();
    await ctx.db.insert(goals).values({ companyId, title: "Launch a robotics newsletter", level: "company", status: "active" });
    await ctx.db.insert(companyOnboardingSeeds).values({ companyId, revision: "one", firstTaskTitle: "Draft an editorial plan", firstTaskDetails: "One page" });
    const [first, retry] = await Promise.all([request(app).post(path), request(app).post(path)]);
    expect(first.status).toBe(200);
    expect(retry.body.id).toBe(first.body.id);
    expect(first.body).toMatchObject({ conversationAgentId: agent.id, conversationUserId: userId,
      originKind: "onboarding_chat", projectId: null, parentId: null });
    expect(JSON.parse(first.body.description)).toMatchObject({ initialIdea: "Draft an editorial plan", initialDetails: "One page",
      goals: [{ title: "Launch a robotics newsletter" }] });
    expect(await issueService(ctx.db).list(companyId)).toEqual([]);
    expect(await ctx.db.select().from(projects).where(eq(projects.companyId, companyId))).toHaveLength(0);
    expect(wakeup).not.toHaveBeenCalled();
    await Promise.all([request(app).post(`${path}/greeting`), request(app).post(`${path}/greeting`)]);
    expect(wakeup).toHaveBeenCalledTimes(1);
    expect(wakeup).toHaveBeenCalledWith(agent.id, expect.objectContaining({
      reason: ONBOARDING_CHAT_GREETING_REASON, requestedByActorId: userId, manualUserWake: true,
      contextSnapshot: expect.objectContaining({ issueId: first.body.id }),
    }));
  });

  it("accepts a current proof for a local environment without an immutable runner revision", async () => {
    const { agent, app, path, companyId } = await setup();
    const environment = await environmentService(ctx.db).ensureLocalEnvironment(companyId);
    await ctx.db.update(agents).set({ defaultEnvironmentId: environment.id })
      .where(eq(agents.id, agent.id)).returning();
    await setCurrentProof(agent.id, harnessRunnerRevisionHash(null), new Date(Date.now() + 1_000));

    const response = await request(app).post(path);

    expect(response.status).toBe(200);
    expect(await ctx.db.select().from(issues).where(eq(issues.companyId, companyId))).toHaveLength(1);
  });

  it.each([
    { name: "lifecycle verification", patch: { lifecycleState: "verifying" as const, status: "paused" as const }, reason: "lifecycle_in_progress" },
    { name: "a held agent", patch: { lifecycleHolds: ["manual"] }, reason: "lifecycle_held" },
    { name: "an unverified agent", patch: { harnessVerifiedDigest: null }, reason: "harness_unverified" },
    { name: "a legacy v2 harness proof", patch: { harnessVerifiedDigest: `v2:hmac-sha256:${"c".repeat(64)}` }, reason: "harness_unverified" },
    { name: "a stale harness proof", patch: { harnessVerifiedDigest: `v3:hmac-sha256:${"b".repeat(64)}:${harnessRunnerRevisionHash(null)}:${"c".repeat(64)}` }, reason: "harness_unverified" },
    { name: "a paused agent", patch: { status: "paused" as const }, reason: "agent_not_invokable" },
  ])("denies onboarding for $name without creating durable work", async ({ patch, reason }) => {
    const { companyId, app, path, wakeup } = await setup();
    await ctx.db.update(agents).set(patch).where(eq(agents.companyId, companyId));
    const response = await request(app).post(path);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "onboarding_agent_not_ready", details: { code: "onboarding_agent_not_ready", reason } });
    expect(JSON.stringify(response.body)).not.toMatch(/provider|credential|config/i);
    expect(await ctx.db.select().from(issues).where(eq(issues.companyId, companyId))).toHaveLength(0);
    expect(await ctx.db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.companyId, companyId))).toHaveLength(0);
    expect(await ctx.db.select().from(activityLog).where(eq(activityLog.companyId, companyId))).toHaveLength(0);
    expect(wakeup).not.toHaveBeenCalled();
  });

  it("does not admit a host-only CLI probe receipt without a saved account binding", async () => {
    const { agent, companyId, app, path, wakeup } = await setup();
    await ctx.db.update(agents).set({ adapterType: "opencode_local" }).where(eq(agents.id, agent.id));
    const [current] = await ctx.db.select().from(agents).where(eq(agents.id, agent.id));
    const dependencies = await readHarnessVerificationDependencies(ctx.db, {
      companyId, binding: null, environmentId: current!.defaultEnvironmentId,
    });
    await ctx.db.update(agents).set({
      harnessVerifiedDigest: `v4-admission-only:${agentConfigurationRevision(current!)}:${harnessRunnerRevisionHash(null)}:${harnessVerificationDependencyRevision(dependencies)}`,
    }).where(eq(agents.id, agent.id));

    const response = await request(app).post(path);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ details: { reason: "harness_unverified" } });
    expect(await ctx.db.select().from(issues).where(eq(issues.companyId, companyId))).toHaveLength(0);
    expect(await ctx.db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.companyId, companyId))).toHaveLength(0);
    expect(wakeup).not.toHaveBeenCalled();
  });

  it("admits a process agent with its current proof", async () => {
    const { app, path, companyId } = await setup();

    const response = await request(app).post(path);

    expect(response.status).toBe(200);
    expect(await ctx.db.select().from(issues).where(eq(issues.companyId, companyId))).toHaveLength(1);
  });

  it("rejects a nonempty proof after an agent configuration revision changes", async () => {
    const { agent, app, path, companyId } = await setup();
    await ctx.db.update(agents).set({
      adapterConfig: { ...agent.adapterConfig, model: "changed-after-verification" },
    }).where(eq(agents.id, agent.id));
    const response = await request(app).post(path);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ details: { reason: "harness_unverified" } });
    expect(await ctx.db.select().from(issues).where(eq(issues.companyId, companyId))).toHaveLength(0);
  });

  it("rejects a proof after a credential dependency rotates", async () => {
    const { agent, app, path, companyId, userId } = await setup();
    const account = await aiConnectionService(ctx.db).save(companyId, userId, {
      provider: "openrouter", method: "api_key", ownership: "personal", name: "Harness fixture",
      apiKey: "fixture-harness-key", allAgents: true, agentIds: [],
    }, "fixture-harness-key");
    await ctx.db.update(agents).set({ adapterType: "opencode_local", runtimeConfig: {
      aiConnection: { provider: "openrouter", method: "api_key", mode: "responsible_user", connectionId: account.connectionId, grantId: account.grantId },
    } }).where(eq(agents.id, agent.id));
    const [grant] = await ctx.db.select({ refs: connectionGrants.credentialSecretRefs }).from(connectionGrants).where(eq(connectionGrants.id, account.grantId));
    const secretId = grant!.refs[0]!.secretId;
    const verifiedAt = new Date();
    await setCurrentProof(agent.id, harnessRunnerRevisionHash(null), verifiedAt);
    await secretService(ctx.db).rotate(secretId, { value: "rotated-harness-key" }, { userId });
    const response = await request(app).post(path);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ details: { reason: "harness_unverified" } });
    // A secret not referenced by the selected connection is not a harness
    // dependency and must not deny an otherwise matching receipt.
    const [unrelated] = await ctx.db.insert(companySecrets).values({ companyId, key: "unrelated-fixture", name: "Unrelated fixture" }).returning();
    const refreshedAt = new Date();
    await setCurrentProof(agent.id, harnessRunnerRevisionHash(null), refreshedAt);
    await ctx.db.update(companySecrets).set({ updatedAt: new Date(refreshedAt.getTime() + 1000) }).where(eq(companySecrets.id, unrelated.id));
    expect((await request(app).post(path)).status).toBe(200);
  });

  it("rejects a proof after the selected runner environment changes", async () => {
    const { agent, app, path } = await setup();
    const [environment] = await ctx.db.insert(environments).values({ name: `Harness runner ${agent.id}`, driver: "sandbox" }).returning();
    await ctx.db.update(agents).set({ defaultEnvironmentId: environment.id }).where(eq(agents.id, agent.id));
    const verifiedAt = new Date();
    await setCurrentProof(agent.id, harnessRunnerRevisionHash(environment.updatedAt.toISOString()), verifiedAt);
    await ctx.db.update(environments).set({ config: { image: "registry.example/runner@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }, updatedAt: new Date(verifiedAt.getTime() + 1000) })
      .where(eq(environments.id, environment.id));
    const response = await request(app).post(path);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ details: { reason: "harness_unverified" } });
  });

  it("serializes conversation creation with a competing proof invalidation", async () => {
    const { agent, app, path, companyId, wakeup } = await setup();
    let release!: () => void;
    let acquired!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const lockAcquired = new Promise<void>(resolve => { acquired = resolve; });
    const competingUpdate = ctx.db.transaction(async tx => {
      await lockAgentOnboardingReadiness(tx, agent.id);
      acquired();
      await held;
      await tx.update(agents).set({ harnessVerifiedDigest: null, harnessVerifiedAt: null }).where(eq(agents.id, agent.id));
    });
    await lockAcquired;
    const opening = request(app).post(path).then(response => response);
    try {
      await waitForAdvisoryWaiter();
      expect(await ctx.db.select().from(issues).where(eq(issues.companyId, companyId))).toHaveLength(0);
    } finally {
      release();
      await competingUpdate;
    }
    expect((await opening).status).toBe(409);
    expect(await ctx.db.select().from(issues).where(eq(issues.companyId, companyId))).toHaveLength(0);
    expect(await ctx.db.select().from(activityLog).where(eq(activityLog.companyId, companyId))).toHaveLength(0);
    expect(wakeup).not.toHaveBeenCalled();
  });

  it("serializes greeting admission with a competing proof invalidation", async () => {
    const { agent, app, path, wakeup } = await setup();
    await request(app).post(path).expect(200);
    let release!: () => void;
    let acquired!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const lockAcquired = new Promise<void>(resolve => { acquired = resolve; });
    const competingUpdate = ctx.db.transaction(async tx => {
      await lockAgentOnboardingReadiness(tx, agent.id);
      acquired();
      await held;
      await tx.update(agents).set({ harnessVerifiedDigest: null, harnessVerifiedAt: null }).where(eq(agents.id, agent.id));
    });
    await lockAcquired;
    const greeting = request(app).post(`${path}/greeting`).then(response => response);
    try {
      await waitForAdvisoryWaiter();
      expect(wakeup).not.toHaveBeenCalled();
    } finally {
      release();
      await competingUpdate;
    }
    expect((await greeting).status).toBe(409);
    expect(wakeup).not.toHaveBeenCalled();
    expect(await ctx.db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.agentId, agent.id))).toHaveLength(0);
  });

  it.each([
    { name: "setup hold", patch: { lifecycleHolds: ["setup"] as string[] }, reason: "lifecycle_held" },
    { name: "verification lifecycle", patch: { lifecycleState: "verifying" as const }, reason: "lifecycle_in_progress" },
  ])("does not queue the onboarding greeting while $name is active", async ({ patch, reason }) => {
    const { agent, app, path, wakeup, companyId } = await setup();
    await request(app).post(path);
    await ctx.db.update(agents).set(patch).where(eq(agents.id, agent.id));

    const response = await request(app).post(`${path}/greeting`);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: "onboarding_agent_not_ready",
      details: { code: "onboarding_agent_not_ready", reason },
    });
    expect(wakeup).not.toHaveBeenCalled();
    expect(await ctx.db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.companyId, companyId))).toHaveLength(0);
  });

  it("respects company access, keeps another person's chat private, and skips a welcome after a user reply", async () => {
    const { companyId, app, path, wakeup, actor } = await setup();
    const opened = await request(app).post(path);
    const stranger = routeApp(ctx.db, { ...actor, companyIds: [], memberships: [] }, db => onboardingChatRoutes(db, { wakeup } as never));
    expect((await request(stranger).post(path)).status).toBe(403);
    const colleague = routeApp(ctx.db, { ...actor, userId: "another-person" }, db => onboardingChatRoutes(db, { wakeup } as never));
    expect((await request(colleague).post(`${path}/greeting`)).status).toBe(404);
    await issueService(ctx.db).addComment(opened.body.id, "Interview me", { userId: actor.userId });
    expect((await request(app).post(`${path}/greeting`)).body.started).toBe(false);
    expect(wakeup).not.toHaveBeenCalled();
    expect(await ctx.db.select().from(issues).where(eq(issues.companyId, companyId))).toHaveLength(1);
  });

  it.each(["request", "run"])("retries a timed-out welcome recorded on its %s", async timedOutRecord => {
    const { companyId, agent, app, path, wakeup } = await setup();
    await request(app).post(path);
    await request(app).post(`${path}/greeting`);
    const [receipt] = await ctx.db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.agentId, agent.id));
    const [run] = await ctx.db.insert(heartbeatRuns).values({ companyId, agentId: agent.id, status: "timed_out",
      wakeupRequestId: receipt.id, finishedAt: new Date() }).returning();
    await ctx.db.update(agentWakeupRequests).set(timedOutRecord === "request" ? { status: "timed_out" } : { runId: run.id })
      .where(eq(agentWakeupRequests.id, receipt.id));
    expect((await request(app).post(`${path}/greeting`)).status).toBe(200);
    expect(wakeup).toHaveBeenCalledTimes(2);
  });

  it.each(["message", "new session"])("skips a queued welcome superseded by a %s before dispatch", async superseding => {
    const { companyId, agent, userId, app, path } = await setup();
    const opened = await request(app).post(path);
    const [receipt] = await ctx.db.insert(agentWakeupRequests).values({ companyId, agentId: agent.id,
      source: "on_demand", reason: ONBOARDING_CHAT_GREETING_REASON, status: "pending" }).returning();
    const [run] = await ctx.db.insert(heartbeatRuns).values({ companyId, agentId: agent.id, status: "queued",
      wakeupRequestId: receipt.id, contextSnapshot: { issueId: opened.body.id, wakeReason: ONBOARDING_CHAT_GREETING_REASON } }).returning();
    if (superseding === "message") await issueService(ctx.db).addComment(opened.body.id, "Interview me", { userId });
    else await ctx.db.update(issues).set({ conversationSessionGeneration: 1 }).where(eq(issues.id, opened.body.id));
    const deps = createHeartbeatQueueTestDependencies(ctx.db);
    deps.getAgent.mockResolvedValue(agent);
    const queue = createHeartbeatQueue(ctx.db, deps);
    expect(await queue.claimQueuedRun(run)).toBeNull();
    expect((await ctx.db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, run.id)))[0])
      .toMatchObject({ status: "cancelled", startedAt: null, errorCode: "onboarding_welcome_superseded" });
    expect(deps.setWakeupStatus).toHaveBeenCalledWith(receipt.id, "skipped", expect.anything());
    expect(deps.releaseIssueExecutionAndPromote).toHaveBeenCalledWith(expect.objectContaining({ id: run.id }),
      expect.objectContaining({ suppressImmediateRecovery: true }));
    expect(deps.executeRun).not.toHaveBeenCalled();
  });

  it("admits a real greeting run without a synthetic human message", async () => {
    const { agent, actor, app, path, companyId } = await setup();
    const opened = await request(app).post(path);
    const provider = express();
    provider.use(express.json());
    provider.post("/reply", async (req, res) => {
      await issueService(ctx.db).addComment(opened.body.id, "Welcome! What would you like to achieve?", { agentId: agent.id, runId: req.body.runId });
      res.json({ ok: true });
    });
    const listener = provider.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => listener.once("listening", resolve));
    const port = (listener.address() as { port: number }).port;
    const script = `fetch("http://127.0.0.1:${port}/reply", {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({runId:process.env.PROPRIO_RUN_ID})}).then(r=>{if(!r.ok)process.exitCode=1})`;
    await ctx.db.update(agents).set({ adapterConfig: { command: process.execPath, args: ["-e", script] },
      runtimeConfig: { heartbeat: { enabled: false, wakeOnDemand: true } } }).where(eq(agents.id, agent.id));
    await setCurrentProof(agent.id);
    const runtimeApp = routeApp(ctx.db, actor, db => onboardingChatRoutes(db, heartbeatService(db)));
    try {
    const response = await request(runtimeApp).post(`${path}/greeting`);
    expect(response.status).toBe(200);
    await vi.waitFor(async () => {
      const [run] = await ctx.db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, agent.id));
      expect(run?.status).toBe("succeeded");
      expect(run?.contextSnapshot).toMatchObject({ issueId: opened.body.id, conversationMode: true });
      const current = await issueService(ctx.db).getById(opened.body.id);
      expect(current?.conversationState).toBe("waiting");
      expect(current?.executionRunId).toBeNull();
    }, { timeout: 10000 });
    expect(await issueService(ctx.db).list(companyId)).toEqual([]);
    expect(await ctx.db.select().from(projects).where(eq(projects.companyId, companyId))).toHaveLength(0);
    } finally { await new Promise<void>(resolve => listener.close(() => resolve())); }
  });

  it("admits a Compose-shaped Codex CLI greeting through the real wake path", async () => {
    const { agent, actor, app, path, userId, companyId } = await setup();
    const account = await aiConnectionService(ctx.db).save(companyId, userId, {
      provider: "openai", method: "api_key", ownership: "personal", name: "Codex wake fixture",
      apiKey: "fixture-only-openai-key", allAgents: true, agentIds: [],
    }, "fixture-only-openai-key");
    await aiConnectionService(ctx.db).setDefault(companyId, userId, account.grantId);
    await ctx.db.update(agents).set({ adapterType: "codex_local",
      adapterConfig: { model: "gpt-5-codex", engine: "cli", command: "/proprio-onboarding-fixture/codex" },
      runtimeConfig: { heartbeat: { enabled: false, wakeOnDemand: true },
        aiConnection: { mode: "responsible_user", provider: "openai", method: "api_key" } },
    }).where(eq(agents.id, agent.id));
    await setCurrentProof(agent.id);
    const opened = await request(app).post(path);
    expect(opened.status).toBe(200);

    const execute = async (input: import("../adapters/index.js").AdapterExecutionContext) => {
      await issueService(ctx.db).addComment(String(input.context.issueId), "Welcome! What would you like to achieve?",
        { agentId: agent.id, runId: input.runId });
      return { exitCode: 0, signal: null, timedOut: false, resultJson: {} };
    };
    registerServerAdapter({ ...getServerAdapter("codex_local"), execute });
    const heartbeat = heartbeatService(ctx.db);
    const runtimeApp = routeApp(ctx.db, actor, db => onboardingChatRoutes(db, heartbeat));
    try {
      const response = await request(runtimeApp).post(`${path}/greeting`).timeout({ response: 12_000, deadline: 15_000 });
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ started: true });
      const idempotencyKey = `onboarding-chat-greeting:${opened.body.id}`;
      let receipt: typeof agentWakeupRequests.$inferSelect | undefined;
      let run: typeof heartbeatRuns.$inferSelect | undefined;
      await vi.waitFor(async () => {
        [receipt] = await ctx.db.select().from(agentWakeupRequests)
          .where(eq(agentWakeupRequests.idempotencyKey, idempotencyKey));
        expect(receipt).toMatchObject({ companyId, agentId: agent.id, reason: ONBOARDING_CHAT_GREETING_REASON,
          runId: expect.any(String) });
        [run] = await ctx.db.select().from(heartbeatRuns).where(eq(heartbeatRuns.wakeupRequestId, receipt!.id));
        expect(run?.contextSnapshot).toMatchObject({ issueId: opened.body.id, wakeReason: ONBOARDING_CHAT_GREETING_REASON });
        const activities = await ctx.db.select().from(activityLog).where(eq(activityLog.action, "issue.onboarding_welcome_started"));
        const welcomeActivity = activities.find(activity => activity.companyId === companyId && activity.entityId === opened.body.id);
        expect(welcomeActivity).toMatchObject({ details: { runId: run!.id } });
      }, { timeout: 5_000 });
      expect(await issueService(ctx.db).list(companyId)).toEqual([]);
      await heartbeat.drainActiveRunExecutions();
    } finally {
      await heartbeat.drainActiveRunExecutions().catch(() => {});
      unregisterServerAdapter("codex_local");
    }
  }, 30_000);

  it.each([false, true])("keeps a reply sent during the welcome actionable (reply=%s)", async hasReply => {
    const { app, path, companyId, agent, userId } = await setup();
    const opened = await request(app).post(path);
    const [run] = await ctx.db.insert(heartbeatRuns).values({ companyId, agentId: agent.id, status: "running",
      contextSnapshot: { issueId: opened.body.id, wakeReason: ONBOARDING_CHAT_GREETING_REASON } }).returning();
    const prepared = await prepareConversationTurn(ctx.db, run);
    if (hasReply) await issueService(ctx.db).addComment(opened.body.id, "Interview me", { userId });
    await issueService(ctx.db).addComment(opened.body.id, "Welcome!", { agentId: agent.id, runId: run.id });
    expect(await settleConversationTurn(ctx.db, { ...run, status: "succeeded", contextSnapshot: prepared.context })).toBe(true);
    const current = await issueService(ctx.db).getById(opened.body.id);
    expect(current?.conversationState).toBe(hasReply ? "active" : "waiting");
  });

  it("keeps a suggestion as chat context until acceptance creates its standalone task once", async () => {
    const { app, path, companyId, agent, userId } = await setup();
    const opened = await request(app).post(path);
    const chat = (await issueService(ctx.db).getById(opened.body.id))!;
    const interactions = issueThreadInteractionService(ctx.db);
    const plan = "Goal: launch a newsletter. Done: a one-page editorial plan with three topics and a publishing schedule.";
    const proposal = await interactions.create(chat, { kind: "suggest_tasks", idempotencyKey: "editorial-plan",
      payload: { version: 1, tasks: [{ clientKey: "plan", title: "Draft the editorial plan", description: plan,
        initialPlan: plan, assigneeAgentId: agent.id }] } }, { userId });
    expect(await issueService(ctx.db).list(companyId)).toEqual([]);
    expect(await ctx.db.select().from(projects).where(eq(projects.companyId, companyId))).toHaveLength(0);
    const accepted = await interactions.acceptInteraction(chat, proposal.id, {}, { userId });
    expect(accepted.createdIssues).toHaveLength(1);
    const [task] = await issueService(ctx.db).list(companyId);
    expect(task).toMatchObject({ title: "Draft the editorial plan", parentId: null, assigneeAgentId: agent.id, issueNumber: 1 });
    expect((await documentService(ctx.db).getIssueDocumentByKey(task.id, "plan"))?.body).toBe(plan);
    await expect(interactions.acceptInteraction(chat, proposal.id, {}, { userId })).rejects.toThrow("already been resolved");
    expect(await issueService(ctx.db).list(companyId)).toHaveLength(1);
  });
});
