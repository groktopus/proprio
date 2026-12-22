import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq } from "drizzle-orm";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  agentWakeupRequests, agents, authUsers, companies, companyMemberships, createDb,
  environmentLeases, heartbeatRuns, issueRecoveryActions, issues,
} from "@groktopus/db";
import { createLocalAgentJwt } from "../agent-auth-jwt.js";
import { actorMiddleware } from "../middleware/auth.js";
import { errorHandler } from "../middleware/error-handler.js";
import { issueRoutes } from "../routes/issues.js";
import { boardAuthService } from "../services/board-auth.js";
import { createDeliveryWorkCoordinator } from "../services/delivery-work-coordinator.js";
import { environmentService } from "../services/environments.js";
import { getExecutionBlocker } from "../services/execution-blocker.js";
import { heartbeatService } from "../services/heartbeat.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

const support = await getEmbeddedPostgresTestSupport();

const reviewerProgram = `
  async function review() {
    const response = await fetch(process.env.REVIEW_FIXTURE_URL, {
      method: "PATCH",
      headers: {
        authorization: "Bearer " + process.env.PROPRIO_API_KEY,
        "x-proprio-run-id": process.env.PROPRIO_RUN_ID,
        "content-type": "application/json",
      },
      body: JSON.stringify({ status: "done", comment: "Reviewed and approved the saved work." }),
    });
    if (!response.ok) throw new Error("Review rejected: " + response.status + " " + await response.text());
    console.log("review-handoff-canary");
  }
  review().catch(error => { console.error(error.message); process.exitCode = 1; });
`;

describe.skipIf(!support.supported)("Legacy reviewer handoff through authenticated issue update", () => {
  let postgres: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let server: Server | undefined;

  beforeAll(async () => {
    vi.stubEnv("PROPRIO_AGENT_JWT_SECRET", "local-review-handoff-integration-fixture");
    postgres = await startEmbeddedPostgresTestDatabase("legacy-review-handoff-");
    db = createDb(postgres.connectionString);
  }, 90_000);

  afterAll(async () => {
    await db?.$client.end({ timeout: 1 });
    await postgres?.cleanup();
    vi.unstubAllEnvs();
  });

  afterEach(async () => {
    await heartbeatService(db).drainActiveRunExecutions();
    const listener = server;
    server = undefined;
    if (listener) await new Promise<void>(resolve => listener.close(() => resolve()));
  });

  async function handoff(leaseHeld: boolean) {
    const companyId = randomUUID(), openerId = randomUUID(), reviewerId = randomUUID();
    const issueId = randomUUID(), runId = randomUUID(), stageId = randomUUID(), userId = randomUUID();
    await db.insert(authUsers).values({ id: userId, name: "Test operator", email: `${userId}@example.test`, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(companies).values({ id: companyId, name: "Review handoff", issuePrefix: `RV${companyId.slice(0, 6)}`, defaultResponsibleUserId: userId });
    await db.insert(agents).values([
      { id: openerId, companyId, name: "Implementer", status: "running", adapterType: "codex_local" },
      { id: reviewerId, companyId, name: "Reviewer", status: "idle", adapterType: "process",
        runtimeConfig: { heartbeat: { enabled: true, intervalSec: 0, wakeOnDemand: true } } },
    ]);
    await db.insert(companyMemberships).values([
      { companyId, principalType: "user", principalId: userId, membershipRole: "owner", status: "active" },
      ...[openerId, reviewerId].map(principalId => ({ companyId, principalType: "agent", principalId, membershipRole: "member", status: "active" })),
    ]);
    await db.insert(issues).values({ id: issueId, companyId, title: "Ready for review", status: "in_progress",
      assigneeAgentId: openerId, responsibleUserId: userId, executionPolicy: { mode: "normal", commentRequired: true,
        stages: [{ id: stageId, type: "review", approvalsNeeded: 1, participants: [{ type: "agent", agentId: reviewerId }] }] } });
    await db.insert(heartbeatRuns).values({ id: runId, companyId, agentId: openerId, issueId, scopeKind: "issue",
      status: "running", runtimeMode: "legacy", responsibleUserId: userId, startedAt: new Date(),
      // No provider process is started in this fixture. The lease is the only
      // unsettled execution resource, not proof of an unknown provider outcome.
      resultJson: { executionRecovery: { kind: "bootstrap", providerWorkStarted: false } },
      contextSnapshot: { issueId }, runnerProfileJson: { adapterDispatch: { adapterType: "codex_local" } } });
    await db.update(issues).set({ executionRunId: runId, checkoutRunId: runId }).where(eq(issues.id, issueId));
    const [lease] = leaseHeld ? await db.insert(environmentLeases).values({
      companyId, issueId, heartbeatRunId: runId, provider: "local", status: "pending_cleanup",
    }).returning() : [];
    const app = express();
    app.use(express.json());
    app.use(actorMiddleware(db, { deploymentMode: "authenticated" }));
    app.use("/api", issueRoutes(db, {} as Parameters<typeof issueRoutes>[1]));
    app.use(errorHandler);
    const listener = await new Promise<Server>(resolve => {
      const started = app.listen(0, "127.0.0.1", () => resolve(started));
    });
    server = listener;
    const token = createLocalAgentJwt(openerId, companyId, "codex_local", runId, userId);
    const issuePath = `/api/issues/${issueId}`;
    const url = `http://127.0.0.1:${(listener.address() as AddressInfo).port}${issuePath}`;
    await db.update(agents).set({ adapterConfig: { command: process.execPath, args: ["-e", reviewerProgram],
      cwd: process.cwd(), env: { REVIEW_FIXTURE_URL: url } } }).where(eq(agents.id, reviewerId));
    const response = await request(listener).patch(issuePath).set("Authorization", `Bearer ${token}`)
      .set("X-Proprio-Run-Id", runId).send({ status: "in_review", comment: "Please review the saved work." });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body).toMatchObject({ status: "in_review", assigneeAgentId: reviewerId });
    expect(response.body.executionState).toMatchObject({ status: "pending", currentStageId: stageId });
    const wakes = () => db.select().from(agentWakeupRequests).where(and(
      eq(agentWakeupRequests.companyId, companyId), eq(agentWakeupRequests.agentId, reviewerId)));
    const runs = () => db.select().from(heartbeatRuns).where(and(
      eq(heartbeatRuns.companyId, companyId), eq(heartbeatRuns.agentId, reviewerId)));
    await expect.poll(wakes).toHaveLength(1);
    const operator = await boardAuthService(db).createNamedBoardApiKey({ userId, name: "Diagnostics operator" });
    return { listener, companyId, issueId, issuePath, lease, reviewerId, runId, stageId, wakes, runs, operatorToken: operator.token };
  }

  async function withRestartedController(check: (restart: {
    db: ReturnType<typeof createDb>; reconcile: () => Promise<void>; settle: () => Promise<void>;
  }) => Promise<void>, registerWorker = false) {
    const freshDb = createDb(postgres.connectionString);
    const freshController = heartbeatService(freshDb, { runtimeEnv: {} });
    const workerErrors: unknown[] = [];
    const worker = registerWorker ? createDeliveryWorkCoordinator({
      owner: freshDb, canRun: () => true, onError: error => workerErrors.push(error),
    }) : null;
    try {
      if (worker) await freshController.registerDeferredReceiptWork(worker, () => true).ready;
      await check({ db: freshDb, reconcile: freshController.resumeQueuedRuns, settle: freshController.drainActiveRunExecutions });
    } finally {
      await worker?.stop();
      await freshController.drainActiveRunExecutions();
      await freshDb.$client.end({ timeout: 1 });
    }
    expect(workerErrors).toEqual([]);
  }

  it("saves the first reviewer wake during cleanup and admits it once after restart and lease release", async () => {
    const f = await handoff(true);
    const [source] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, f.runId));
    expect(source).toMatchObject({ status: "cancelled", errorCode: "issue_reassigned" });
    expect(await f.runs()).toEqual([]);
    const [wake] = await f.wakes();
    expect(wake).toEqual(expect.objectContaining({
      agentId: f.reviewerId, runId: null, status: "deferred_issue_execution", reason: "execution_review_requested",
      payload: expect.objectContaining({ executionWait: expect.objectContaining({ message: expect.stringContaining("environment lease") }) }),
    }));
    const diagnostic = await request(f.listener).get(`${f.issuePath}/diagnostics/wakes`)
      .set("Authorization", `Bearer ${f.operatorToken}`).expect(200);
    expect(diagnostic.body).toMatchObject({ diagnosis: expect.stringContaining("is deferred for execution_review_requested"),
      events: expect.arrayContaining([expect.objectContaining({ status: "deferred_issue_execution", runId: null })]) });

    await withRestartedController(async restart => {
      await restart.reconcile();
      expect(await f.runs()).toEqual([]);
      expect((await f.wakes())[0]).toMatchObject({ id: wake.id, runId: null, status: "deferred_issue_execution" });
      const released = await environmentService(restart.db).releaseLease(f.lease!.id, "released", { cleanupStatus: "success" });
      expect(await getExecutionBlocker(restart.db, f.companyId, f.issueId)).toBeNull();
      await expect.poll(async () => (await f.runs())[0]?.status, { timeout: 8_000 }).toBe("succeeded");
      await restart.reconcile();
      await restart.reconcile();
      await restart.settle();
      await restart.reconcile();
      expect(await f.runs()).toEqual([expect.objectContaining({
        wakeupRequestId: wake.id, status: "succeeded", stdoutExcerpt: expect.stringContaining("review-handoff-canary"),
        contextSnapshot: expect.objectContaining({
          wakeReason: "execution_review_requested", executionStage: expect.objectContaining({ stageId: f.stageId }),
        }),
      })]);
      const [run] = await f.runs();
      expect(run.startedAt!.getTime()).toBeGreaterThanOrEqual(new Date(released!.releasedAt!).getTime());
      expect((await f.wakes())[0]).toMatchObject({ id: wake.id, runId: run.id });
      const [task] = await restart.db.select().from(issues).where(eq(issues.id, f.issueId));
      expect(task).toMatchObject({ status: "done", executionState: { status: "completed", lastDecisionOutcome: "approved" } });
    }, true);
  });

  it("admits one reviewer without a retained lease", async () => {
    const f = await handoff(false);
    await heartbeatService(db).drainActiveRunExecutions();
    expect(await f.runs()).toEqual([expect.objectContaining({
      status: "succeeded", contextSnapshot: expect.objectContaining({ wakeReason: "execution_review_requested" }),
    })]);
  });

  it("cannot promote the former stage when the same reviewer is still assigned", async () => {
    const f = await handoff(true);
    const [before] = await db.select().from(issues).where(eq(issues.id, f.issueId));
    // Same status, version and assignee isolate the stage check.
    await db.update(issues).set({ executionState: { ...before.executionState, currentStageId: randomUUID() } })
      .where(eq(issues.id, f.issueId));
    await withRestartedController(async restart => {
      await environmentService(restart.db).releaseLease(f.lease!.id, "released", { cleanupStatus: "success" });
      await restart.reconcile();
      await restart.reconcile();
      expect(await f.runs()).toEqual([]);
      expect(await f.wakes()).toEqual([expect.objectContaining({ status: "cancelled", runId: null,
        error: "The requested review stage is no longer current" })]);
    });
  });

  it("does not bypass a genuine execution-reconciliation hold after cleanup", async () => {
    const f = await handoff(true);
    await db.insert(issueRecoveryActions).values({
      companyId: f.companyId, sourceIssueId: f.issueId, kind: "active_run_watchdog", status: "active",
      cause: "legacy_execution_requires_reconciliation", fingerprint: f.runId, ownerType: "board", nextAction: "Verify the stopped execution.",
    });
    await withRestartedController(async restart => {
      await environmentService(restart.db).releaseLease(f.lease!.id, "released", { cleanupStatus: "success" });
      await restart.reconcile();
      await restart.reconcile();
      expect(await f.runs()).toEqual([]);
      expect(await f.wakes()).toEqual([expect.objectContaining({ status: "deferred_issue_execution", runId: null })]);
    });
  });
});
