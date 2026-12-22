import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq } from "drizzle-orm";
import express from "express";
import { rateLimit } from "express-rate-limit";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  agentWakeupRequests, agents, authUsers, companies, companyMemberships, createDb,
  environmentLeases, heartbeatRuns, issueRecoveryActions, issues,
} from "@groktopus/db";
import { createLocalAgentJwt } from "../agent-auth-jwt.js";
import { getServerAdapter } from "../adapters/index.js";
import { actorMiddleware } from "../middleware/auth.js";
import { errorHandler } from "../middleware/error-handler.js";
import { issueRoutes } from "../routes/issues.js";
import { boardAuthService } from "../services/board-auth.js";
import { createDeliveryWorkCoordinator } from "../services/delivery-work-coordinator.js";
import { environmentService } from "../services/environments.js";
import { getExecutionBlocker } from "../services/execution-blocker.js";
import { heartbeatService } from "../services/heartbeat.js";
import * as services from "../services/index.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

const support = await getEmbeddedPostgresTestSupport();
const reviewerCompletionTimeout = 20_000;
const fixtureRequestLimit = 30;

const reviewerProgram = `
  async function review() {
    const response = await fetch(process.env.REVIEW_FIXTURE_URL, {
      method: "PATCH",
      headers: {
        authorization: "Bearer " + process.env.PROPRIO_API_KEY,
        "x-proprio-run-id": process.env.PROPRIO_RUN_ID,
        "content-type": "application/json",
      },
      body: JSON.stringify(process.env.REVIEW_COMMENT_ONLY
        ? {
            status: "blocked",
            comment: "I received the implementation request. Waiting on a fixture dependency.",
            unblockDescriptor: { owner: { agentId: process.env.PROPRIO_AGENT_ID }, action: "Obtain the fixture dependency." },
          }
        : process.env.REVIEW_LEAVE_OPEN
        ? { comment: "Reviewed the work. The decision is still pending." }
        : { status: "done", comment: "Reviewed and approved the saved work." }),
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

  async function handoff(leaseHeld: boolean, failAfterCommit = false, overlap = false, wakeOnDemand = true) {
    const companyId = randomUUID(), openerId = randomUUID(), reviewerId = randomUUID();
    const issueId = randomUUID(), runId = randomUUID(), stageId = randomUUID(), userId = randomUUID();
    await db.insert(authUsers).values({ id: userId, name: "Test operator", email: `${userId}@example.test`, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(companies).values({ id: companyId, name: "Review handoff", issuePrefix: `RV${companyId.slice(0, 6)}`, defaultResponsibleUserId: userId });
    await db.insert(agents).values([
      { id: openerId, companyId, name: "Implementer", status: "running", adapterType: "codex_local" },
      { id: reviewerId, companyId, name: "Reviewer", status: "idle", adapterType: "process",
        runtimeConfig: { heartbeat: { enabled: true, intervalSec: 0, wakeOnDemand } } },
    ]);
    await db.insert(companyMemberships).values([
      { companyId, principalType: "user", principalId: userId, membershipRole: "owner", status: "active" },
      ...[openerId, reviewerId].map(principalId => ({ companyId, principalType: "agent", principalId, membershipRole: "member", status: "active" })),
    ]);
    await db.insert(issues).values({ id: issueId, companyId, title: "Ready for review", status: "in_progress",
      assigneeAgentId: openerId, responsibleUserId: userId, executionPolicy: { mode: "normal", commentRequired: true,
        stages: [{ id: stageId, type: "review", approvalsNeeded: 1, participants: [{ type: "agent", agentId: reviewerId }] }] } });
    await db.insert(heartbeatRuns).values({ id: runId, companyId, agentId: openerId, issueId, scopeKind: "issue",
      status: overlap ? "cancelled" : "running", finishedAt: overlap ? new Date() : null,
      errorCode: overlap ? "issue_reassigned" : null,
      runtimeMode: "legacy", responsibleUserId: userId, startedAt: new Date(),
      // No provider process is started in this fixture. The lease is the only
      // unsettled execution resource, not proof of an unknown provider outcome.
      resultJson: { executionRecovery: { kind: "bootstrap", providerWorkStarted: false } },
      contextSnapshot: { issueId }, runnerProfileJson: { adapterDispatch: { adapterType: "codex_local" } } });
    if (!overlap) await db.update(issues).set({ executionRunId: runId, checkoutRunId: runId }).where(eq(issues.id, issueId));
    const [lease] = leaseHeld ? await db.insert(environmentLeases).values({
      companyId, issueId, heartbeatRunId: runId, provider: "local", status: "pending_cleanup",
    }).returning() : [];
    const app = express();
    app.use(rateLimit({ windowMs: 60_000, limit: fixtureRequestLimit, standardHeaders: "draft-7", legacyHeaders: false }));
    app.use(express.json());
    app.use(actorMiddleware(db, { deploymentMode: "authenticated" }));
    let arrived = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>(resolve => { releaseBarrier = resolve; });
    const createIssueService = services.issueService;
    const readBarrier = overlap ? vi.spyOn(services, "issueService").mockImplementation((...args) => {
      const issueService = createIssueService(...args);
      const getById = issueService.getById;
      return { ...issueService, async getById(...readArgs) {
        const snapshot = await getById(...readArgs);
        if (snapshot?.id === issueId && arrived < 2) {
          expect(snapshot.status).toBe("in_progress");
          arrived += 1;
          if (arrived === 2) releaseBarrier();
          await barrier;
        }
        return snapshot;
      } };
    }) : null;
    app.use("/api", issueRoutes(db, {} as Parameters<typeof issueRoutes>[1]));
    readBarrier?.mockRestore();
    app.use(errorHandler);
    const listener = await new Promise<Server>(resolve => {
      const started = app.listen(0, "127.0.0.1", () => resolve(started));
    });
    server = listener;
    const token = createLocalAgentJwt(openerId, companyId, "codex_local", runId, userId);
    const issuePath = `/api/issues/${issueId}`;
    const url = `http://127.0.0.1:${(listener.address() as AddressInfo).port}${issuePath}`;
    await db.update(agents).set({ adapterConfig: { command: process.execPath, args: ["-e", reviewerProgram],
      cwd: process.cwd(), env: { REVIEW_FIXTURE_URL: url, ...(overlap ? { REVIEW_LEAVE_OPEN: "1" } : {}) } } }).where(eq(agents.id, reviewerId));
    const operator = await boardAuthService(db).createNamedBoardApiKey({ userId, name: "Task operator" });
    const boardPatch = (data: { status: string; comment?: string; assigneeAgentId?: null; assigneeUserId?: string }) =>
      request(listener).patch(issuePath).set("Authorization", `Bearer ${operator.token}`).send(data);
    const transaction = db.transaction.bind(db);
    const crash = failAfterCommit ? vi.spyOn(db, "transaction").mockImplementation(async (callback, config) => {
      const result = await transaction(callback, config);
      if (result && typeof result === "object" && "id" in result && result.id === issueId &&
          "status" in result && result.status === "in_review") throw new Error("fixture: stopped after review commit");
      return result;
    }) : null;
    try {
      const responses = overlap
        ? await Promise.all(["First review request", "Second review request"].map(comment =>
          boardPatch({ status: "in_review", comment }).timeout({ deadline: 5_000 })))
        : [await request(listener).patch(issuePath).set("Authorization", `Bearer ${token}`)
          .set("X-Proprio-Run-Id", runId).send({ status: "in_review", comment: "Please review the saved work." })];
      if (overlap) expect(arrived).toBe(2);
      for (const response of responses) {
        expect(response.status, JSON.stringify(response.body)).toBe(failAfterCommit ? 500 : 200);
        const task = failAfterCommit
          ? (await db.select().from(issues).where(eq(issues.id, issueId)))[0] : response.body;
        expect(task).toMatchObject({ status: "in_review", assigneeAgentId: reviewerId,
          executionState: { status: "pending", currentStageId: stageId } });
      }
    } finally {
      releaseBarrier();
      crash?.mockRestore();
    }
    const wakes = () => db.select().from(agentWakeupRequests).where(and(
      eq(agentWakeupRequests.companyId, companyId), eq(agentWakeupRequests.agentId, reviewerId)));
    const runs = () => db.select().from(heartbeatRuns).where(and(
      eq(heartbeatRuns.companyId, companyId), eq(heartbeatRuns.agentId, reviewerId)));
    if (failAfterCommit) expect(await wakes()).toHaveLength(1);
    else await expect.poll(wakes).toHaveLength(1);
    return { listener, companyId, issueId, issuePath, lease, reviewerId, runId, stageId, userId, wakes, runs, boardPatch, operatorToken: operator.token };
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

  it("keeps the loopback API authenticated and rate-limited", async () => {
    const f = await handoff(true);
    const unauthenticated = () => request(f.listener).get(f.issuePath);
    const authenticated = () => request(f.listener).get(f.issuePath).set("Authorization", `Bearer ${f.operatorToken}`);
    expect((await authenticated()).status).toBe(200);
    expect((await unauthenticated()).status).toBe(404);
    let status = 404;
    for (let attempt = 0; attempt < fixtureRequestLimit && status === 404; attempt += 1) {
      status = (await unauthenticated()).status;
    }
    expect(status).toBe(429);
    const limited = await authenticated();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
  });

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
      await expect.poll(async () => (await f.runs())[0]?.status, { timeout: reviewerCompletionTimeout }).toBe("succeeded");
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
  }, 45_000);

  it("admits one reviewer without a retained lease", async () => {
    const f = await handoff(false);
    await expect.poll(async () => (await f.runs())[0]?.status, { timeout: reviewerCompletionTimeout }).toBe("succeeded");
    await heartbeatService(db).drainActiveRunExecutions();
    expect(await f.runs()).toEqual([expect.objectContaining({
      status: "succeeded", contextSnapshot: expect.objectContaining({ wakeReason: "execution_review_requested" }),
    })]);
  }, 45_000);

  it.each([true, false])(
    "honors disabled on-demand reviewer wake (retained lease: %s)",
    async (held) => {
      const f = await handoff(held, false, false, false);
      expect(await f.wakes()).toEqual([expect.objectContaining({
        status: "skipped", reason: "heartbeat.wakeOnDemand.disabled", runId: null,
      })]);
      await withRestartedController(async restart => {
        if (f.lease) await environmentService(restart.db).releaseLease(f.lease.id, "released", { cleanupStatus: "success" });
        await restart.reconcile();
        await restart.settle();
        expect(await f.runs()).toEqual([]);
        expect(await f.wakes()).toEqual([expect.objectContaining({
          status: "skipped", reason: "heartbeat.wakeOnDemand.disabled", runId: null,
        })]);
      }, true);
    },
    45_000,
  );

  it("rechecks the on-demand setting changed during cleanup", async () => {
    const f = await handoff(true);
    const [pending] = await f.wakes();
    expect(pending).toMatchObject({ status: "deferred_issue_execution", runId: null });
    await db.update(agents).set({ runtimeConfig: { heartbeat: { wakeOnDemand: false } } })
      .where(eq(agents.id, f.reviewerId));
    await withRestartedController(async restart => {
      await environmentService(restart.db).releaseLease(f.lease!.id, "released", { cleanupStatus: "success" });
      await restart.reconcile();
      await restart.settle();
      expect(await f.runs()).toEqual([]);
      expect(await f.wakes()).toEqual([expect.objectContaining({
        id: pending.id, status: "skipped", reason: "heartbeat.wakeOnDemand.disabled", runId: null,
      })]);
    }, true);
  });

  it("recovers the committed review after a failure before post-commit dispatch", async () => {
    const f = await handoff(true, true);
    const [wake] = await f.wakes();
    expect(wake).toMatchObject({ status: "deferred_issue_execution", runId: null });
    expect(await f.runs()).toEqual([]);
    await withRestartedController(async restart => {
      await environmentService(restart.db).releaseLease(f.lease!.id, "released", { cleanupStatus: "success" });
      await expect.poll(async () => (await f.runs())[0]?.status, { timeout: reviewerCompletionTimeout }).toBe("succeeded");
      await restart.settle();
      await restart.reconcile();
      await restart.reconcile();
      expect(await f.runs()).toEqual([expect.objectContaining({ wakeupRequestId: wake.id, status: "succeeded" })]);
      expect(await f.wakes()).toEqual([expect.objectContaining({ id: wake.id, runId: (await f.runs())[0].id })]);
    }, true);
  }, 45_000);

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

  async function withSupersededQueuedReviewer() {
    const f = await handoff(true);
    const slotId = randomUUID();
    const controller = heartbeatService(db, { runtimeEnv: {} });
    await db.update(agents).set({ runtimeConfig: { heartbeat: { maxConcurrentRuns: 1, wakeOnDemand: true } } })
      .where(eq(agents.id, f.reviewerId));
    await db.insert(heartbeatRuns).values({ id: slotId, companyId: f.companyId, agentId: f.reviewerId,
      status: "running", startedAt: new Date(), runtimeMode: "legacy" });
    await environmentService(db).releaseLease(f.lease!.id, "released", { cleanupStatus: "success" });
    await controller.resumeQueuedRuns();
    const queuedReview = async () => (await f.runs()).find(run => run.id !== slotId);
    await expect.poll(async () => (await queuedReview())?.status).toBe("queued");
    const [queuedWake] = await f.wakes();
    expect(queuedWake.runId).toBe((await queuedReview())?.id);
    const changed = await request(f.listener).patch(f.issuePath)
      .set("Authorization", `Bearer ${f.operatorToken}`).send({ status: "in_progress" });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body).toMatchObject({ status: "in_progress", assigneeAgentId: f.reviewerId, executionState: null });
    const freeSlot = async () => {
      await db.update(heartbeatRuns).set({ status: "succeeded", finishedAt: new Date() }).where(eq(heartbeatRuns.id, slotId));
      await controller.resumeQueuedRunsForAgent(f.companyId, f.reviewerId);
      await controller.drainActiveRunExecutions();
    };
    return { f, controller, queuedReview, queuedWake, freeSlot };
  }

  it("does not dispatch a promoted reviewer whose stage was superseded while queued", async () => {
    const { f, queuedReview, queuedWake, freeSlot } = await withSupersededQueuedReviewer();
    await freeSlot();
    expect(await queuedReview()).toMatchObject({ status: "cancelled", startedAt: null, errorCode: "issue_review_superseded" });
    expect(await f.wakes()).toEqual([expect.objectContaining({ id: queuedWake.id, runId: queuedWake.runId, status: "cancelled" })]);
  });

  it("delivers a comment after withdrawing the queued review without stale reviewer authority", async () => {
    const { f, controller, queuedWake, freeSlot } = await withSupersededQueuedReviewer();
    const [agent] = await db.select().from(agents).where(eq(agents.id, f.reviewerId));
    const adapterConfig = agent.adapterConfig as { env: Record<string, string> };
    await db.update(agents).set({ adapterConfig: { ...adapterConfig,
      env: { ...adapterConfig.env, REVIEW_COMMENT_ONLY: "1" } } }).where(eq(agents.id, f.reviewerId));
    const execute = vi.spyOn(getServerAdapter("process"), "execute");
    try {
      const comment = await request(f.listener).post(`${f.issuePath}/comments`)
        .set("Authorization", `Bearer ${f.operatorToken}`).send({ body: "Continue implementation, not review." });
      expect(comment.status, JSON.stringify(comment.body)).toBe(201);
      await expect.poll(f.wakes).toHaveLength(2);
      await freeSlot();
      await expect.poll(() => execute.mock.calls.length, { timeout: reviewerCompletionTimeout }).toBeGreaterThan(0)
        .catch(async error => {
          throw new Error(JSON.stringify({
            wakes: (await f.wakes()).map(wake => [wake.reason, wake.status, wake.error]),
            runs: (await f.runs()).map(run => [run.status, run.errorCode]),
            blocker: (await getExecutionBlocker(db, f.companyId, f.issueId))?.cause,
          }), { cause: error });
        });
      await controller.drainActiveRunExecutions();
      const [{ context }] = execute.mock.calls[0];
      expect(context.proprioWake).toMatchObject({
        executionStage: null,
        comments: [expect.objectContaining({ id: comment.body.id, body: "Continue implementation, not review." })],
      });
      expect(execute.mock.calls.map(([input]) => ({
        reason: input.context.wakeReason,
        comments: (input.context.proprioWake as { comments?: Array<{ id: string }> } | undefined)?.comments?.map(c => c.id),
      }))).toEqual([{ reason: "issue_commented", comments: [comment.body.id] }]);
      expect((await f.wakes()).find(wake => wake.id === queuedWake.id)).toMatchObject({ status: "cancelled" });
      expect((await f.runs()).find(run => run.id === queuedWake.runId)).toMatchObject({ status: "cancelled", startedAt: null });
      const [execution] = execute.mock.calls[0];
      const completed = (await f.runs()).find(run => run.id === execution.runId);
      expect(completed?.status, String(completed?.resultJson?.stderr ?? "")).toBe("succeeded");
      expect(completed?.stdoutExcerpt).toContain("review-handoff-canary");
      const [task] = await db.select({ status: issues.status }).from(issues).where(eq(issues.id, f.issueId));
      expect(task.status).toBe("blocked");
    } finally {
      execute.mockRestore();
    }
  }, 45_000);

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

  it("saves one wake for overlapping review requests and allows a later stage re-entry", async () => {
    const f = await handoff(true, false, true);
    expect(await f.runs()).toEqual([]);
    expect(await f.wakes()).toEqual([expect.objectContaining({
      reason: "execution_review_requested", runId: null, status: "deferred_issue_execution",
    })]);
    const stageRuns = async () => (await f.runs()).filter(run =>
      run.contextSnapshot?.wakeReason === "execution_review_requested");
    await withRestartedController(async restart => {
      await environmentService(restart.db).releaseLease(f.lease!.id, "released", { cleanupStatus: "success" });
      await expect.poll(async () => (await stageRuns())[0]?.status, { timeout: reviewerCompletionTimeout }).toBe("succeeded");
      await restart.settle();
      expect(await stageRuns()).toHaveLength(1);
      const [first] = await stageRuns();
      const [task] = await db.select().from(issues).where(eq(issues.id, f.issueId));
      // A no-verdict legacy run can enter the existing reviewer recovery policy.
      // It must leave this stage pending, regardless of that policy's task status.
      expect(task.executionState).toMatchObject({ status: "pending", currentStageId: f.stageId });
      await f.boardPatch({ status: "in_progress", assigneeAgentId: null, assigneeUserId: f.userId }).expect(200);
      const reentered = await f.boardPatch({ status: "in_review", comment: "Please review this new version." });
      expect(reentered.status, JSON.stringify(reentered.body)).toBe(200);
      await expect.poll(async () => (await stageRuns()).filter(run => run.status === "succeeded").length,
        { timeout: reviewerCompletionTimeout }).toBe(2);
      await restart.settle();
      expect(await stageRuns()).toHaveLength(2);
      const second = (await stageRuns()).find(run => run.id !== first.id)!;
      expect(second.contextSnapshot?.issueReviewWakeVersion).not.toBe(first.contextSnapshot?.issueReviewWakeVersion);
      const generationReceipts = (await f.wakes()).filter(wake => wake.idempotencyKey?.startsWith("legacy-stage-review:"));
      expect(generationReceipts).toHaveLength(2);
      expect(generationReceipts).toEqual(expect.arrayContaining([
        expect.objectContaining({ runId: first.id }),
        expect.objectContaining({ runId: second.id }),
      ]));
      expect(new Set(generationReceipts.map(wake => wake.idempotencyKey)).size).toBe(2);
    }, true);
  }, 60_000);
});
