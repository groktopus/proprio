import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { experimental_decide } from "ai";
import { and, eq, sql } from "drizzle-orm";
import {
  createDb, companies, agents, companyMemberships, companyDecisionModels, costEvents, costAdjustments, decisionInvocations,
  connectionGrants, connectionGrantMembers, toolConnectionInstalls, budgetPolicies, budgetReservations,
  heartbeatRuns, issues, projects, runIdentityContexts, secretAccessEvents, companySecrets, activityLog,
} from "@groktopus/db";
import { startEmbeddedPostgresTestDatabase } from "@groktopus/db/test-embedded-postgres";
import { DECISION_MODELS, DECISION_TEST_REQUEST, updateDecisionModelSchema, createCostEventSchema } from "@groktopus/shared";
import { aiConnectionService } from "../services/ai-connections.js";
import { agentService } from "../services/agents.js";
import { decisionModelService, settingsDecisionTest, defineDecisionFeature, type DecisionContext } from "../services/decision-models.js";
import { decisionReceipt, runDecisionProvider, type DecisionProviderOutcome } from "../services/decision-model-provider.js";
import { costService } from "../services/costs.js";
import { billingReconciliationService } from "../services/billing-reconciliation.js";
import { withAccountingTransaction } from "../services/accounting-transaction.js";
import { deleteAgentDependencies } from "../services/agent-deletion.js";
import express from "express";
import request from "supertest";
import { decisionModelRoutes } from "../routes/decision-models.js";
import { errorHandler } from "../middleware/index.js";
import { deliverBudgetEnforcement, flushBudgetEvaluationWork } from "../services/budgets.js";

let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
let db: ReturnType<typeof createDb>;
let home: string;
const backgroundFeature = defineDecisionFeature("test.background", { background: true });
const outcome: DecisionProviderOutcome = { answers: { billing: { type: "boolean", probability: 0.9 } }, receipt: decisionReceipt("openai", {
  usage: { inputTokens: 100, outputTokens: 0 }, response: { body: { model: DECISION_MODELS.openai.id } },
}, DECISION_MODELS.openai.id) };
beforeAll(async () => {
  home = await realpath(await mkdtemp(path.join(os.tmpdir(), "proprio-decisions-")));
  vi.stubEnv("PROPRIO_HOME", home);
  vi.stubEnv("PROPRIO_INSTANCE_ID", "decisions-fixture");
  database = await startEmbeddedPostgresTestDatabase("proprio-decisions-db-");
  db = createDb(database.connectionString);
}, 90000);
afterAll(async () => { await database?.cleanup(); vi.unstubAllEnvs(); if (home) await rm(home, { recursive: true, force: true }); });
let sequence = 0;
async function fixture(connectionProvider: "openai" | "openrouter" = "openai") {
  const companyId = randomUUID(), agentId = randomUUID();
  await db.insert(companies).values({ id: companyId, name: "Decision tests", issuePrefix: `DC${++sequence}` });
  await db.insert(agents).values({ id: agentId, companyId, name: "Test agent", adapterType: "codex_local" });
  await db.insert(companyMemberships).values(["alice", "bob"].map(principalId => ({ companyId, principalId, principalType: "user", status: "active", membershipRole: "owner" })));
  const connections = aiConnectionService(db);
  const binding = await connections.save(companyId, "alice", { provider: connectionProvider, method: "api_key", name: "Decision key", ownership: "shared", apiKey: "fixture-key", agentIds: [], allAgents: true }, "fixture-key");
  const provider = vi.fn().mockResolvedValue(structuredClone(outcome));
  const service = decisionModelService(db, { provider });
  const context: DecisionContext = { companyId, feature: settingsDecisionTest,
    actor: { type: "board", userId: "alice", source: "session", companyIds: [companyId], memberships: [{ companyId, membershipRole: "owner", status: "active" }] } };
  const config = { ...binding, enabled: true, allowBackground: true };
  await service.configure(companyId, "alice", config);
  return { companyId, agentId, binding, provider, service, context, config, connections };
}
describe("company decision service", () => {
  it("returns answers and a committed charge before slow budget stop delivery", async () => {
    const f = await fixture();
    await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId,
      windowKind: "calendar_month_utc", amount: 1, notifyEnabled: false });
    f.provider.mockResolvedValue({ ...structuredClone(outcome), receipt: { ...outcome.receipt, costCents: "2.0000000" } });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const cancelWorkForScope = vi.fn(() => gate);
    const service = decisionModelService(db, { provider: f.provider, budgetHooks: { cancelWorkForScope } });
    const pending = service.decide(f.context, DECISION_TEST_REQUEST);
    let delivery: Promise<void> | undefined;
    let finished = false;
    void pending.then(() => { finished = true; }, () => { finished = true; });
    try {
      await vi.waitFor(() => expect(finished).toBe(true), { timeout: 3000 });
      expect(await pending).toMatchObject({ status: "succeeded", answers: outcome.answers });
      expect(f.provider).toHaveBeenCalledOnce();
      expect(cancelWorkForScope).not.toHaveBeenCalled();
      const events = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ usageKind: "decision", costCents: 2 });
      await flushBudgetEvaluationWork(db, { companyId: f.companyId });
      const [policy] = await db.select().from(budgetPolicies).where(eq(budgetPolicies.companyId, f.companyId));
      expect(policy.enforcementVersion).toBeGreaterThan(policy.enforcementDeliveredVersion);
      delivery = deliverBudgetEnforcement(db, { cancelWorkForScope }, f.companyId);
      await vi.waitFor(() => expect(cancelWorkForScope).toHaveBeenCalledOnce());
      expect((await db.select().from(budgetPolicies).where(eq(budgetPolicies.id, policy.id)))[0].enforcementDeliveredVersion).toBe(policy.enforcementDeliveredVersion);
      release(); await delivery;
      expect((await db.select().from(budgetPolicies).where(eq(budgetPolicies.id, policy.id)))[0].enforcementDeliveredVersion).toBe(policy.enforcementVersion);
    } finally { release(); await pending.catch(() => undefined); await delivery?.catch(() => undefined); }
  });
  it.each(["company", "agent", "policy"] as const)("settles while an unrelated %s accounting row is locked", async locked => {
    const f = await fixture(), runId = randomUUID();
    await db.insert(heartbeatRuns).values({ id: runId, companyId: f.companyId, agentId: f.agentId,
      status: "running", invocationSource: "on_demand", responsibleUserId: "alice" });
    const [policy] = await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId,
      windowKind: "calendar_month_utc", amount: 100, notifyEnabled: false }).returning();
    let providerEntered!: () => void, finishProvider!: () => void, unlock!: () => void, lockedRow!: () => void;
    const entered = new Promise<void>(resolve => { providerEntered = resolve; });
    const providerGate = new Promise<void>(resolve => { finishProvider = resolve; });
    const lockGate = new Promise<void>(resolve => { unlock = resolve; });
    const acquired = new Promise<void>(resolve => { lockedRow = resolve; });
    f.provider.mockImplementationOnce(async () => { providerEntered(); await providerGate; return structuredClone(outcome); });
    const context: DecisionContext = { ...f.context, actor: { type: "agent", companyId: f.companyId, agentId: f.agentId, runId, source: "agent_jwt" } };
    const pending = f.service.decide(context, DECISION_TEST_REQUEST);
    await entered;
    const blocker = db.transaction(async tx => {
      if (locked === "company") await tx.select().from(companies).where(eq(companies.id, f.companyId)).for("no key update");
      if (locked === "agent") await tx.select().from(agents).where(eq(agents.id, f.agentId)).for("no key update");
      if (locked === "policy") await tx.select().from(budgetPolicies).where(eq(budgetPolicies.id, policy.id)).for("no key update");
      lockedRow(); await lockGate;
    });
    let finished = false;
    void pending.finally(() => { finished = true; }).catch(() => undefined);
    try {
      await acquired; finishProvider();
      await vi.waitFor(() => expect(finished).toBe(true), { timeout: 3000 });
      expect(await pending).toMatchObject({ status: "succeeded" });
      expect((await db.select().from(budgetReservations).where(eq(budgetReservations.companyId, f.companyId)))[0].state).toBe("settled");
    } finally { unlock(); finishProvider(); await blocker; await pending.catch(() => undefined); }
  });
  it.each(["company", "project"] as const)("denies paid admission when %s manual pause wins its control fence", async scope => {
    const f = await fixture();
    const [project] = await db.insert(projects).values({ companyId: f.companyId, name: "Control fence" }).returning();
    let unlock!: () => void, locked!: (pid: number) => void;
    const gate = new Promise<void>(resolve => { unlock = resolve; });
    const acquired = new Promise<number>(resolve => { locked = resolve; });
    const holding = db.transaction(async tx => {
      if (scope === "company") await tx.select().from(companies).where(eq(companies.id, f.companyId)).for("no key update");
      else await tx.select().from(projects).where(eq(projects.id, project.id)).for("no key update");
      const [row] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      locked(row.pid); await gate;
      if (scope === "company") await tx.update(companies).set({ status: "paused", pauseReason: "manual", pausedAt: new Date() }).where(eq(companies.id, f.companyId));
      else await tx.update(projects).set({ pauseReason: "manual", pausedAt: new Date() }).where(eq(projects.id, project.id));
    });
    const pid = await acquired;
    const pending = f.service.decide({ ...f.context, projectId: project.id }, DECISION_TEST_REQUEST);
    try {
      await vi.waitFor(async () => {
        const [row] = await db.execute<{ count: number }>(sql`select count(*)::int as count from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`);
        expect(row.count).toBeGreaterThan(0);
      }, { timeout: 3000 });
      unlock(); await holding;
      expect(await pending).toMatchObject({ status: "unavailable" });
      expect(f.provider).not.toHaveBeenCalled();
      expect(await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId))).toHaveLength(0);
    } finally { unlock(); await holding; await pending.catch(() => undefined); }
  });
  it("settles an independent decision for the same agent while another invocation is locked", async () => {
    const f = await fixture(), runId = randomUUID();
    await db.insert(heartbeatRuns).values({ id: runId, companyId: f.companyId, agentId: f.agentId,
      status: "running", invocationSource: "on_demand", responsibleUserId: "alice" });
    const context: DecisionContext = { ...f.context, actor: { type: "agent", companyId: f.companyId, agentId: f.agentId, runId, source: "agent_jwt" } };
    let firstEntered!: () => void, finishFirst!: () => void, unlock!: () => void, lockedRow!: () => void;
    const entered = new Promise<void>(resolve => { firstEntered = resolve; });
    const providerGate = new Promise<void>(resolve => { finishFirst = resolve; });
    const lockGate = new Promise<void>(resolve => { unlock = resolve; });
    const acquired = new Promise<void>(resolve => { lockedRow = resolve; });
    f.provider.mockImplementationOnce(async () => { firstEntered(); await providerGate; return structuredClone(outcome); });
    const first = f.service.decide(context, DECISION_TEST_REQUEST);
    await entered;
    const [invocation] = await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId));
    const blocker = db.transaction(async tx => {
      await tx.select().from(decisionInvocations).where(eq(decisionInvocations.id, invocation.id)).for("update");
      lockedRow(); await lockGate;
    });
    let second: ReturnType<typeof f.service.decide> | undefined;
    try {
      await acquired; finishFirst();
      second = f.service.decide(context, DECISION_TEST_REQUEST);
      let finished = false;
      void second.finally(() => { finished = true; }).catch(() => undefined);
      await vi.waitFor(() => expect(finished).toBe(true), { timeout: 3000 });
      expect(await second).toMatchObject({ status: "succeeded" });
    } finally { unlock(); finishFirst(); await blocker; await first; await second; }
    expect(await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId))).toHaveLength(2);
  });
  it("retries a rolled-back settlement without repeating the provider or charge", async () => {
    const f = await fixture(), suffix = randomUUID().replaceAll("-", "");
    const sequenceName = `decision_rollback_${suffix}`, functionName = `fail_decision_${suffix}`, triggerName = `decision_retry_${suffix}`;
    await db.execute(sql.raw(`CREATE SEQUENCE ${sequenceName}`));
    await db.execute(sql.raw(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.company_id = '${f.companyId}'::uuid AND NEW.status <> 'running' AND nextval('${sequenceName}') = 1 THEN
          RAISE EXCEPTION 'retry injected after ledger insert' USING ERRCODE = '40001';
        END IF;
        RETURN NEW;
      END $$`));
    await db.execute(sql.raw(`CREATE TRIGGER ${triggerName} BEFORE UPDATE ON decision_invocations FOR EACH ROW EXECUTE FUNCTION ${functionName}()`));
    try {
      expect(await f.service.decide(f.context, DECISION_TEST_REQUEST)).toMatchObject({ status: "succeeded" });
      expect(f.provider).toHaveBeenCalledOnce();
      const events = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
      expect(events).toHaveLength(1);
      expect((await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId)))[0].costEventId).toBe(events[0].id);
      expect((await db.select().from(budgetReservations).where(eq(budgetReservations.companyId, f.companyId)))[0].state).toBe("settled");
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER ${triggerName} ON decision_invocations`));
      await db.execute(sql.raw(`DROP FUNCTION ${functionName}()`));
      await db.execute(sql.raw(`DROP SEQUENCE ${sequenceName}`));
    }
  });
  it.each([
    { recoveryFirst: true, priced: true, corrected: false, reportedUnpriced: false, sameUsage: false },
    { recoveryFirst: false, priced: true, corrected: false, reportedUnpriced: false, sameUsage: false },
    { recoveryFirst: true, priced: false, corrected: false, reportedUnpriced: false, sameUsage: false },
    { recoveryFirst: false, priced: false, corrected: false, reportedUnpriced: false, sameUsage: false },
    { recoveryFirst: true, priced: false, corrected: false, reportedUnpriced: true, sameUsage: false },
    { recoveryFirst: true, priced: false, corrected: false, reportedUnpriced: true, sameUsage: true },
    { recoveryFirst: true, priced: true, corrected: true, reportedUnpriced: false, sameUsage: false },
  ])("keeps a real result with recovery first: $recoveryFirst, priced: $priced, corrected: $corrected, reported unpriced: $reportedUnpriced, same usage: $sameUsage",
    async ({ recoveryFirst, priced, corrected, reportedUnpriced, sameUsage }) => {
    const f = await fixture();
    const realOutcome: DecisionProviderOutcome = priced ? structuredClone(outcome) : { ...structuredClone(outcome), receipt: {
      ...outcome.receipt, ...(sameUsage ? { inputTokens: 0, outputTokens: 0, providerRequestId: null } : {}),
      costCents: null, costStatus: "unpriced",
      pricingProvenance: reportedUnpriced
        ? { source: "provider_reported", evidence: "Provider-reported cost was not representable as ledger cents" }
        : { source: "unknown" } } };
    let finishProvider!: () => void, providerEntered!: () => void;
    const gate = new Promise<void>(resolve => { finishProvider = resolve; });
    const entered = new Promise<void>(resolve => { providerEntered = resolve; });
    f.provider.mockImplementationOnce(async () => { providerEntered(); await gate; return realOutcome; });
    const pending = f.service.decide(f.context, DECISION_TEST_REQUEST);
    await entered;
    await db.update(decisionInvocations).set({ startedAt: new Date(Date.now() - 180_000) }).where(eq(decisionInvocations.companyId, f.companyId));
    let originalHash: string | null = null;
    try {
      if (recoveryFirst) {
        await Promise.all([f.service.recoverInterrupted(), f.service.recoverInterrupted()]);
        const [event] = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
        expect(event.costStatus).toBe("unpriced"); originalHash = event.receiptHash;
        if (corrected) await billingReconciliationService(db).adjust(f.companyId, event.id, { idempotencyKey: "invoice-before-receipt",
          expectedCents: "0", correctedCents: "0.005", reason: "Verified invoice before provider completed", pricing: { source: "operator" } }, "alice");
      }
      finishProvider();
      expect(await pending).toMatchObject({ status: "succeeded" });
      await f.service.recoverInterrupted();
      const events = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ costStatus: corrected ? "reported" : priced ? "estimated" : "unpriced", costCents: corrected ? 0.005 : priced ? 0.001 : 0 });
      expect(events[0]).toMatchObject({ inputTokens: sameUsage ? 0 : 100, cachedInputTokens: 0, outputTokens: 0,
        providerRequestId: sameUsage ? null : outcome.receipt.providerRequestId });
      const corrections = await db.select().from(costAdjustments).where(eq(costAdjustments.companyId, f.companyId));
      expect(corrections).toHaveLength(recoveryFirst ? corrected ? 2 : sameUsage && !reportedUnpriced ? 0 : 1 : 0);
      if (recoveryFirst) {
        expect(events[0]).toMatchObject({ receiptHash: originalHash, reportedCostCents: "0.0000000",
          reportedUsageJson: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, providerRequestId: null } });
        const lateCorrection = corrections.find(row => row.idempotencyKey.endsWith(":late-receipt") || row.idempotencyKey.endsWith(":late-usage"));
        if (lateCorrection) expect(lateCorrection.previousUsageJson)
          .toMatchObject({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, providerRequestId: null });
        if (priced && !corrected) expect(JSON.parse(corrections[0].pricing.evidence as string)).toMatchObject({ inputTokens: 100, outputTokens: 0 });
      }
      if (reportedUnpriced) expect(events[0].pricingProvenance).toMatchObject({ source: "provider_reported",
        evidence: expect.stringContaining("not representable") });
      if (corrected) {
        expect(events[0].pricingProvenance).toEqual({ source: "operator" });
        const observed = await db.select().from(activityLog).where(and(eq(activityLog.companyId, f.companyId), eq(activityLog.action, "accounting.late_receipt_observed")));
        expect(observed).toHaveLength(1);
        expect(observed[0].details).toMatchObject({ effectiveCostCents: "0.0050000", costCents: "0.0010000", inputTokens: 100 });
      }
      expect((await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId)))[0]).toMatchObject({
        status: "succeeded", costEventId: events[0].id, inputTokens: sameUsage ? 0 : 100, outputTokens: 0 });
      expect((await db.select().from(budgetReservations).where(eq(budgetReservations.companyId, f.companyId)))[0].state).toBe(priced ? "settled" : "held");
      expect(f.provider).toHaveBeenCalledOnce();
    } finally { finishProvider(); await pending.catch(() => undefined); }
  });
  it("starts unconfigured with background sponsorship on and makes availability free", async () => {
    const f = await fixture();
    await db.delete(companyDecisionModels).where(eq(companyDecisionModels.companyId, f.companyId));
    expect(await f.service.settings(f.companyId)).toMatchObject({ enabled: false, allowBackground: true, connectionId: null });
    expect(await f.service.availability(f.context)).toEqual({ available: false, reason: "not_configured" });
    await f.service.configure(f.companyId, "alice", updateDecisionModelSchema.parse({ ...f.binding, enabled: true }));
    const before = await db.select().from(secretAccessEvents).where(eq(secretAccessEvents.companyId, f.companyId));
    const memo = f.service.availabilityForRequest();
    expect(memo(f.context)).toBe(memo(f.context));
    expect(await memo(f.context)).toEqual({ available: true });
    expect(await db.select().from(secretAccessEvents).where(eq(secretAccessEvents.companyId, f.companyId))).toHaveLength(before.length);
    expect(f.provider).not.toHaveBeenCalled();
  });
  it("records a human service charge without an agent, exact cost and no input or answer content", async () => {
    const f = await fixture();
    const result = await f.service.decide(f.context, { ...DECISION_TEST_REQUEST, state: "PRIVATE PAYLOAD" });
    expect(result.status).toBe("succeeded");
    expect(f.provider.mock.calls[0][0].apiKey).toBe("fixture-key");
    const [event] = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
    expect(event).toMatchObject({ agentId: null, responsibleUserId: "alice", usageKind: "decision", costCents: 0.001, costStatus: "estimated", heartbeatRunId: null });
    const rows = await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId));
    expect(rows[0]).toMatchObject({ status: "succeeded", actorType: "user", responsibleUserId: "alice", costEventId: event.id });
    expect(JSON.stringify(rows)).not.toContain("PRIVATE PAYLOAD"); expect(JSON.stringify(rows)).not.toContain("probability");
    expect((await costService(db).byUser(f.companyId)).rows.find(r => r.userId === "alice")?.costCentsExact).toBe("0.0010000");
    expect((await costService(db).byAgent(f.companyId))[0].agentId).toBeNull();
    expect((await db.select().from(budgetReservations).where(eq(budgetReservations.companyId, f.companyId)))[0].state).toBe("settled");
  });
  it("records a model mismatch and holds an unverified OpenAI charge for reconciliation", async () => {
    const f = await fixture();
    // A historical row with no reported identity keeps null instead of inheriting the requested alias.
    await f.service.decide(f.context, DECISION_TEST_REQUEST);
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      model: "gpt-other", usage: { input_tokens: 101, output_tokens: 0 },
      answers: [
        { type: "predicate", name: "billing", probability: 0.99 },
        { type: "choice", name: "team", choice: "billing", confidence: 0.9,
          probabilities: [{ value: "billing", probability: 0.9 }, { value: "technical", probability: 0.1 }] },
        { type: "score", name: "severity", score: 0.1,
          probabilities: [{ value: 0, probability: 0.9 }, { value: 1, probability: 0.1 }, { value: 2, probability: 0 }] },
      ],
    }, { headers: { "x-request-id": "mismatch-receipt" } }));
    const service = decisionModelService(db, { provider: input => runDecisionProvider(input, { fetch: transport }) });
    const result = await service.decide(f.context, DECISION_TEST_REQUEST);
    expect(result).toMatchObject({ status: "failed", errorCode: "provider_model_mismatch", reportedModel: "gpt-other",
      usage: { inputTokens: 101, costStatus: "unpriced", costCents: null } });
    expect(result).not.toHaveProperty("answers");
    if (f.context.actor.type !== "board") throw new Error("Expected a board user for history");
    const history = await service.history(f.companyId, f.context.actor);
    expect(history).toHaveLength(2);
    expect(history).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: "unknown", model: "gpt-6-luna", reportedModel: "gpt-other",
        inputTokens: 101, costStatus: "unpriced", costCents: null }),
      expect.objectContaining({ status: "succeeded", model: "gpt-6-luna", reportedModel: null }),
    ]));
    const [invocation] = await db.select().from(decisionInvocations).where(and(eq(decisionInvocations.companyId, f.companyId),
      eq(decisionInvocations.errorCode, "provider_model_mismatch")));
    expect(invocation).toMatchObject({ providerRequestId: "mismatch-receipt" });
    const [reservation] = await db.select().from(budgetReservations).where(eq(budgetReservations.decisionInvocationId, invocation.id));
    expect(reservation.state).toBe("held");
  });
  it("allows real background use, preserves explicit off, and never sponsors a denied human", async () => {
    const f = await fixture();
    const context: DecisionContext = { companyId: f.companyId, feature: backgroundFeature, actor: { type: "system" } };
    expect((await f.service.decide(context, DECISION_TEST_REQUEST)).status).toBe("succeeded");
    expect((await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId)))[0]).toMatchObject({ actorType: "system", responsibleUserId: null });
    await f.service.configure(f.companyId, "alice", { ...f.config, allowBackground: false });
    expect(await f.service.availability(context)).toEqual({ available: false, reason: "background_disabled" });
    const second = await f.connections.save(f.companyId, "alice", { provider: "openrouter", method: "api_key", name: "Other key", ownership: "shared", apiKey: "other", agentIds: [], allAgents: true }, "other");
    await f.service.configure(f.companyId, "alice", { ...second, enabled: true, allowBackground: false });
    expect((await f.service.settings(f.companyId)).allowBackground).toBe(false);
    await f.service.configure(f.companyId, "alice", f.config);
    await db.insert(connectionGrantMembers).values({ companyId: f.companyId, grantId: f.binding.grantId, subjectType: "user", subjectId: "bob" });
    expect(await f.service.decide({ ...f.context, feature: backgroundFeature }, DECISION_TEST_REQUEST)).toMatchObject({ status: "unavailable", reason: "access_denied" });
    expect(f.provider).toHaveBeenCalledTimes(1);
  });
  it("retains the charge and dispatch snapshot when the task is deleted during provider work", async () => {
    const f = await fixture(), issueId = randomUUID();
    await db.insert(issues).values({ id: issueId, companyId: f.companyId, title: "Temporary task" });
    f.provider.mockImplementationOnce(async () => {
      await db.delete(issues).where(eq(issues.id, issueId));
      return structuredClone(outcome);
    });
    expect((await f.service.decide({ ...f.context, issueId }, DECISION_TEST_REQUEST)).status).toBe("succeeded");
    const [event] = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
    expect(event).toMatchObject({ issueId: null, costCents: 0.001 });
    const [invocation] = await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId));
    expect(invocation).toMatchObject({ issueId, status: "succeeded", costEventId: event.id });
  });
  it("rechecks revoked grants after availability, and can disable a revoked connection", async () => {
    const f = await fixture(); expect(await f.service.availability(f.context)).toEqual({ available: true });
    await db.update(connectionGrants).set({ status: "revoked" }).where(eq(connectionGrants.id, f.binding.grantId));
    expect(await f.service.decide(f.context, DECISION_TEST_REQUEST)).toMatchObject({ status: "unavailable", reason: "connection_unavailable" });
    await f.service.configure(f.companyId, "alice", { ...f.config, enabled: false });
    expect(await f.service.availability(f.context)).toEqual({ available: false, reason: "disabled" }); expect(f.provider).not.toHaveBeenCalled();
  });
  it.each(["disabled", "rotated"])("rejects a secret %s while final admission waits for configuration", async change => {
    const f = await fixture();
    const [secret] = await db.select().from(companySecrets).where(eq(companySecrets.companyId, f.companyId));
    let release!: () => void, locked!: (pid: number) => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const acquired = new Promise<number>(resolve => { locked = resolve; });
    const holding = db.transaction(async tx => {
      await tx.select().from(companyDecisionModels).where(eq(companyDecisionModels.companyId, f.companyId)).for("no key update");
      const [row] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      locked(row.pid); await gate;
    });
    const pid = await acquired;
    const pending = f.service.decide(f.context, DECISION_TEST_REQUEST);
    try {
      await vi.waitFor(async () => {
        const [row] = await db.execute<{ count: number }>(sql`select count(*)::int as count from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`);
        expect(row.count).toBeGreaterThan(0);
      }, { timeout: 5000 });
      await db.update(companySecrets).set(change === "disabled" ? { status: "disabled" } : { latestVersion: secret.latestVersion + 1 }).where(eq(companySecrets.id, secret.id));
    } finally { release(); await holding; }
    expect(await pending).toMatchObject({ status: "unavailable", reason: "connection_unavailable" });
    expect(f.provider).not.toHaveBeenCalled();
    expect(await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId))).toHaveLength(0);
  });
  it("preserves sponsorship off when a deleted grant is replaced", async () => {
    const f = await fixture();
    await f.service.configure(f.companyId, "alice", { ...f.config, allowBackground: false });
    await db.delete(connectionGrants).where(eq(connectionGrants.id, f.binding.grantId));
    expect(await f.service.availability(f.context)).toMatchObject({ available: false, reason: "connection_unavailable" });
    expect((await f.service.settings(f.companyId)).allowBackground).toBe(false);
    const next = await f.connections.save(f.companyId, "alice", { provider: "openrouter", method: "api_key", name: "Replacement", ownership: "shared", apiKey: "other", agentIds: [], allAgents: true }, "other");
    await f.service.configure(f.companyId, "alice", { ...next, enabled: true });
    expect((await f.service.settings(f.companyId)).allowBackground).toBe(false);
    expect(f.provider).not.toHaveBeenCalled();
  });
  it("rejects foreign-company credentials, membership loss, and invented feature handles", async () => {
    const f = await fixture(), other = await fixture();
    await expect(f.service.configure(f.companyId, "alice", { ...other.config })).rejects.toThrow();
    await db.update(companyMemberships).set({ status: "inactive" }).where(and(eq(companyMemberships.companyId, f.companyId), eq(companyMemberships.principalId, "alice")));
    expect(await f.service.availability(f.context)).toMatchObject({ available: false, reason: "access_denied" });
    expect(await f.service.decide({ ...f.context, feature: { id: "settings.test", background: true }, actor: { type: "system" } }, DECISION_TEST_REQUEST)).toMatchObject({ status: "unavailable", reason: "access_denied" });
  });
  it("captures the active run identity and checks both human and agent access", async () => {
    const f = await fixture(), issueId = randomUUID(), runId = randomUUID();
    await db.insert(issues).values({ id: issueId, companyId: f.companyId, title: "Decision task", status: "in_progress", assigneeAgentId: f.agentId });
    await db.insert(heartbeatRuns).values({ id: runId, companyId: f.companyId, agentId: f.agentId, status: "running", invocationSource: "on_demand", responsibleUserId: "alice", contextSnapshot: { issueId } });
    const [identity] = await db.insert(runIdentityContexts).values({ companyId: f.companyId, runId, revision: 1, responsibleUserId: "bob", cause: "steering", correlationId: "test", acceptedAt: new Date() }).returning();
    await db.update(heartbeatRuns).set({ responsibleUserId: "bob", activeIdentityContextId: identity.id }).where(eq(heartbeatRuns.id, runId));
    const context: DecisionContext = { companyId: f.companyId, feature: settingsDecisionTest, actor: { type: "agent", agentId: f.agentId, runId, companyId: f.companyId, source: "agent_jwt", onBehalfOfUserId: "alice" } };
    expect((await f.service.decide(context, DECISION_TEST_REQUEST)).status).toBe("succeeded");
    expect((await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId)))[0]).toMatchObject({ responsibleUserId: "bob", runId, issueId, identityContextId: identity.id });
    await db.delete(toolConnectionInstalls).where(eq(toolConnectionInstalls.connectionId, f.binding.connectionId));
    expect(await f.service.availability(context)).toMatchObject({ available: false, reason: "access_denied" });
    await db.update(heartbeatRuns).set({ responsibleUserId: null }).where(eq(heartbeatRuns.id, runId));
    expect(await f.service.availability(context)).toMatchObject({ available: false, reason: "responsible_user_missing" });
  });
  it("admits concurrent work without a company writer mutex and records both obligations", async () => {
    const f = await fixture();
    await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId,
      windowKind: "calendar_month_utc", amount: 2, reservationCents: "1", notifyEnabled: false });
    let unlock!: () => void, locked!: (pid: number) => void, finishProviders!: () => void;
    const lockGate = new Promise<void>(resolve => { unlock = resolve; });
    const acquired = new Promise<number>(resolve => { locked = resolve; });
    const providerGate = new Promise<void>(resolve => { finishProviders = resolve; });
    const holding = db.transaction(async tx => {
      await tx.select().from(companyDecisionModels).where(eq(companyDecisionModels.companyId, f.companyId)).for("no key update");
      const [row] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      locked(row.pid); await lockGate;
    });
    const pid = await acquired;
    let providersEntered = 0, bothEntered!: () => void;
    const bothProvidersEntered = new Promise<void>(resolve => { bothEntered = resolve; });
    f.provider.mockImplementation(async () => {
      if (++providersEntered === 2) bothEntered();
      await providerGate; return structuredClone(outcome);
    });
    const first = f.service.decide(f.context, DECISION_TEST_REQUEST), second = f.service.decide(f.context, DECISION_TEST_REQUEST);
    try {
      await vi.waitFor(async () => {
        const [row] = await db.execute<{ count: number }>(sql`select count(*)::int as count from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`);
        expect(row.count).toBe(2);
      }, { timeout: 3000 });
      unlock(); await holding;
      await bothProvidersEntered;
      expect(f.provider).toHaveBeenCalledTimes(2);
      const holds = await db.select().from(budgetReservations).where(eq(budgetReservations.companyId, f.companyId));
      expect(holds).toHaveLength(2);
      expect(holds.every(row => row.state === "held" && row.amountCents === "1.0000000")).toBe(true);
      expect(await f.service.decide(f.context, DECISION_TEST_REQUEST)).toMatchObject({ status: "unavailable", reason: "budget_blocked" });
    } finally { unlock(); finishProviders(); await holding; await Promise.allSettled([first, second]); }
    expect((await first).status).toBe("succeeded"); expect((await second).status).toBe("succeeded");
    expect(await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId))).toHaveLength(2);
  });
  it("keeps an admission's budget observation when another decision reads the same credential mid-admission", async () => {
    const f = await fixture();
    await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId,
      windowKind: "calendar_month_utc", amount: 1, reservationCents: "1", notifyEnabled: false });
    let unlock!: () => void, locked!: (pid: number) => void, finishProviders!: () => void;
    const lockGate = new Promise<void>(resolve => { unlock = resolve; });
    const acquired = new Promise<number>(resolve => { locked = resolve; });
    const providerGate = new Promise<void>(resolve => { finishProviders = resolve; });
    const holding = db.transaction(async tx => {
      await tx.select().from(companyDecisionModels).where(eq(companyDecisionModels.companyId, f.companyId)).for("no key update");
      const [row] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      locked(row.pid); await lockGate;
    });
    const pid = await acquired;
    const waitingAdmissions = (count: number) => vi.waitFor(async () => {
      const [row] = await db.execute<{ count: number }>(sql`select count(*)::int as count from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`);
      expect(row.count).toBe(count);
    }, { timeout: 10_000 });
    let providersEntered = 0, bothEntered!: () => void;
    const bothProvidersEntered = new Promise<void>(resolve => { bothEntered = resolve; });
    f.provider.mockImplementation(async () => {
      if (++providersEntered === 2) bothEntered();
      await providerGate; return structuredClone(outcome);
    });
    // Order the two admissions so the second one's credential read happens
    // after the first admission took its budget observation. Reading a
    // credential must not invalidate that observation.
    const first = f.service.decide(f.context, DECISION_TEST_REQUEST);
    let second: ReturnType<typeof f.service.decide> | undefined;
    try {
      await waitingAdmissions(1);
      second = f.service.decide(f.context, DECISION_TEST_REQUEST);
      await waitingAdmissions(2);
      // An obligation committed after both observations. An admission that
      // keeps its observation ignores it; one that restarts is denied by it.
      await db.insert(budgetReservations).values({ companyId: f.companyId, decisionInvocationId: randomUUID(), amountCents: "1" });
      unlock(); await holding;
      // Before the providers finish, a decision settles only if admission denied it.
      const settledEarly = (name: string, pending: typeof first) => pending.then(result => `${name} settled before its provider call: ${JSON.stringify(result)}`);
      expect(await Promise.race([bothProvidersEntered.then(() => "both admitted"), settledEarly("first", first), settledEarly("second", second)])).toBe("both admitted");
      expect(f.provider).toHaveBeenCalledTimes(2);
      const holds = await db.select().from(budgetReservations).where(and(eq(budgetReservations.companyId, f.companyId), sql`${budgetReservations.decisionInvocationId} in (select id from decision_invocations)`));
      expect(holds).toHaveLength(2);
      expect(holds.every(row => row.state === "held" && row.amountCents === "1.0000000")).toBe(true);
    } finally { unlock(); finishProviders(); await holding; await Promise.allSettled([first, second]); }
    expect((await first).status).toBe("succeeded"); expect((await second!).status).toBe("succeeded");
    expect(await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId))).toHaveLength(2);
  });
  it("denies new work when an already committed reservation consumes the observed budget", async () => {
    const f = await fixture();
    await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId, windowKind: "calendar_month_utc", amount: 1, reservationCents: "1", notifyEnabled: false });
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
    f.provider.mockImplementationOnce(async () => { entered(); await gate; return structuredClone(outcome); });
    const first = f.service.decide(f.context, DECISION_TEST_REQUEST);
    await started;
    try { expect(await f.service.decide(f.context, DECISION_TEST_REQUEST)).toMatchObject({ status: "unavailable", reason: "budget_blocked" }); }
    finally { release(); }
    expect((await first).status).toBe("succeeded"); expect(f.provider).toHaveBeenCalledTimes(1);
  });
  it("checks deletion holds after an admission waiting on its scoped identity fence commits", async () => {
    const f = await fixture(), runId = randomUUID();
    await db.insert(heartbeatRuns).values({ id: runId, companyId: f.companyId, agentId: f.agentId,
      status: "running", invocationSource: "on_demand", responsibleUserId: "alice" });
    let unlock!: () => void, locked!: (pid: number) => void, finishProvider!: () => void;
    const gate = new Promise<void>(resolve => { unlock = resolve; });
    const acquired = new Promise<number>(resolve => { locked = resolve; });
    const providerGate = new Promise<void>(resolve => { finishProvider = resolve; });
    // Keep the admitted reservation held while deletion checks it. A provider
    // that already settled may legitimately allow deletion past this guard.
    f.provider.mockImplementationOnce(async () => { await providerGate; return structuredClone(outcome); });
    const blocker = db.transaction(async tx => {
      await tx.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, runId)).for("no key update");
      const [row] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      locked(row.pid); await gate;
    });
    const blockerPid = await acquired;
    const context: DecisionContext = { ...f.context, actor: { type: "agent", companyId: f.companyId, agentId: f.agentId, runId, source: "agent_jwt" } };
    const pending = f.service.decide(context, DECISION_TEST_REQUEST);
    let deletion: Promise<unknown> | undefined;
    try {
      let admissionPid: number | undefined;
      await vi.waitFor(async () => {
        const [row] = await db.execute<{ pid: number }>(sql`select pid from pg_stat_activity where ${blockerPid} = any(pg_blocking_pids(pid))`);
        expect(row).toBeDefined(); admissionPid = row?.pid;
      }, { timeout: 3000 });
      deletion = withAccountingTransaction(db, f.companyId, tx => deleteAgentDependencies(tx, f.companyId, f.agentId)).catch(error => error);
      await vi.waitFor(async () => {
        const [row] = await db.execute<{ count: number }>(sql`select count(*)::int as count from pg_stat_activity where ${admissionPid} = any(pg_blocking_pids(pid))`);
        expect(row.count).toBeGreaterThan(0);
      }, { timeout: 3000 });
      unlock(); await blocker;
      expect(await deletion).toMatchObject({ status: 409, details: { code: "agent_decision_accounting_pending" } });
      finishProvider();
      expect(await pending).toMatchObject({ status: "succeeded" });
      expect((await db.select().from(agents).where(eq(agents.id, f.agentId)))[0]).toBeDefined();
      expect(await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId))).toHaveLength(1);
    } finally { unlock(); finishProvider(); await blocker; await deletion; await pending.catch(() => undefined); }
  });
  it("blocks agent deletion while an in-flight or unknown decision retains a budget hold", async () => {
    const f = await fixture(), runId = randomUUID();
    await db.insert(heartbeatRuns).values({ id: runId, companyId: f.companyId, agentId: f.agentId, status: "running", invocationSource: "on_demand", responsibleUserId: "alice" });
    await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId, windowKind: "calendar_month_utc", amount: 1, reservationCents: "1", notifyEnabled: false });
    const context: DecisionContext = { companyId: f.companyId, feature: settingsDecisionTest,
      actor: { type: "agent", agentId: f.agentId, runId, companyId: f.companyId, source: "agent_jwt" } };
    const remove = () => agentService(db).remove(f.agentId);
    let inFlightDeletionError: unknown;
    f.provider.mockImplementationOnce(async () => {
      // Exercise the accounting guard after lifecycle termination.
      await db.update(agents).set({ status: "terminated", lifecycleState: "terminated" }).where(eq(agents.id, f.agentId));
      inFlightDeletionError = await remove().catch(error => error);
      expect(await f.service.decide(f.context, DECISION_TEST_REQUEST)).toMatchObject({ status: "unavailable", reason: "budget_blocked" });
      return { errorCode: "timeout", receipt: decisionReceipt("openai", null) };
    });
    expect((await f.service.decide(context, DECISION_TEST_REQUEST)).status).toBe("failed");
    expect(inFlightDeletionError).toMatchObject({ status: 409, details: { code: "agent_decision_accounting_pending" } });
    await expect(remove()).rejects.toMatchObject({ status: 409, details: { code: "agent_decision_accounting_pending" } });
    expect((await db.select().from(budgetReservations).where(eq(budgetReservations.companyId, f.companyId)))[0]).toMatchObject({ state: "held", amountCents: "1.0000000" });
  });
  it("holds unknown billing until an audited correction, without rerunning the provider", async () => {
    const f = await fixture(); f.provider.mockResolvedValue({ errorCode: "timeout", receipt: decisionReceipt("openai", null) });
    expect((await f.service.decide(f.context, DECISION_TEST_REQUEST)).status).toBe("failed");
    const [event] = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
    expect(event.costStatus).toBe("unpriced");
    expect((await db.select().from(budgetReservations).where(eq(budgetReservations.companyId, f.companyId)))[0].state).toBe("held");
    await billingReconciliationService(db).adjust(f.companyId, event.id, { idempotencyKey: "correction", expectedCents: "0", correctedCents: "0.002", reason: "Verified provider invoice", pricing: { source: "operator" } }, "alice");
    expect((await db.select().from(budgetReservations).where(eq(budgetReservations.companyId, f.companyId)))[0].state).toBe("settled");
    expect(f.provider).toHaveBeenCalledTimes(1);
  });
  it("recovers an interrupted dispatch once without paying for a retry", async () => {
    const f = await fixture();
    const [invocation] = await db.insert(decisionInvocations).values({ companyId: f.companyId, feature: "test.background", actorType: "system", actorId: "proprio-decisions",
      ...f.binding, provider: "openai", model: "gpt-6-luna", questionTypes: ["boolean"], startedAt: new Date(Date.now() - 180_000) }).returning();
    await db.insert(budgetReservations).values({ companyId: f.companyId, decisionInvocationId: invocation.id, amountCents: "0.01", providerStartedAt: invocation.startedAt });
    await Promise.all([f.service.recoverInterrupted(), f.service.recoverInterrupted()]);
    const events = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
    expect(events).toHaveLength(1); expect(events[0].costStatus).toBe("unpriced"); expect(f.provider).not.toHaveBeenCalled();
  });
  it("keeps public cost reporting agent-scoped and bounds decision input before payment", async () => {
    expect(createCostEventSchema.safeParse({ agentId: null, provider: "openai", model: "gpt-6-luna", costCents: 1, occurredAt: new Date().toISOString() }).success).toBe(false);
    const f = await fixture(); await expect(f.service.decide(f.context, { ...DECISION_TEST_REQUEST, state: "x".repeat(32_001) })).rejects.toThrow(); expect(f.provider).not.toHaveBeenCalled();
  });
  it("preserves an explicit sponsorship opt-out when a subsequent edit omits the field", async () => {
    const f = await fixture();
    await f.service.configure(f.companyId, "alice", { ...f.config, allowBackground: false });
    const second = await f.connections.save(f.companyId, "alice", { provider: "openrouter", method: "api_key", name: "Other", ownership: "shared", apiKey: "other", agentIds: [], allAgents: true }, "other");
    await f.service.configure(f.companyId, "alice", { ...second, enabled: true });
    expect((await f.service.settings(f.companyId)).allowBackground).toBe(false);
  });
  it("rejects revoked secrets without provider work and returns usage on successful calls", async () => {
    const f = await fixture();
    expect(await f.service.decide(f.context, DECISION_TEST_REQUEST)).toMatchObject({ status: "succeeded", usage: { costCents: "0.0010000", costStatus: "estimated", inputTokens: 100 } });
    await db.update(companySecrets).set({ status: "revoked" }).where(eq(companySecrets.companyId, f.companyId));
    expect(await f.service.decide(f.context, DECISION_TEST_REQUEST)).toMatchObject({ status: "unavailable" });
    expect(f.provider).toHaveBeenCalledTimes(1);
  });
  it.each(["agent", "project"] as const)("reserves and enforces applicable %s budgets", async scopeType => {
    const f = await fixture(), projectId = randomUUID(), issueId = randomUUID(), runId = randomUUID();
    await db.insert(projects).values({ id: projectId, companyId: f.companyId, name: "Decisions project" });
    await db.insert(issues).values({ id: issueId, companyId: f.companyId, projectId, title: "Budgeted task", assigneeAgentId: f.agentId });
    await db.insert(heartbeatRuns).values({ id: runId, companyId: f.companyId, agentId: f.agentId, status: "running", invocationSource: "on_demand", responsibleUserId: "alice", contextSnapshot: { issueId } });
    const context: DecisionContext = { companyId: f.companyId, feature: settingsDecisionTest, actor: { type: "agent", agentId: f.agentId, runId, companyId: f.companyId, source: "agent_jwt" } };
    const [policy] = await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType, scopeId: scopeType === "agent" ? f.agentId : projectId, windowKind: "calendar_month_utc", amount: 1, reservationCents: "2", notifyEnabled: false }).returning();
    expect(await f.service.availability(context)).toEqual({ available: true });
    expect(await f.service.decide(context, DECISION_TEST_REQUEST)).toMatchObject({ status: "unavailable", reason: "budget_blocked" });
    expect(f.provider).not.toHaveBeenCalled();
    await db.update(budgetPolicies).set({ amount: 5 }).where(eq(budgetPolicies.id, policy.id));
    expect((await f.service.decide(context, DECISION_TEST_REQUEST)).status).toBe("succeeded");
    expect((await db.select().from(budgetReservations).where(eq(budgetReservations.companyId, f.companyId)))[0]).toMatchObject({ agentId: f.agentId, projectId, amountCents: "2.0000000", state: "settled" });
  });
  it("releases reservations when the provider rejects a request before model work", async () => {
    const f = await fixture();
    f.provider.mockResolvedValue({ noProviderWork: true, errorCode: "provider_auth_failed", receipt: { ...outcome.receipt, inputTokens: 0, costCents: "0", pricingProvenance: { source: "unknown", evidence: "HTTP 401" } } });
    expect((await f.service.decide(f.context, DECISION_TEST_REQUEST)).status).toBe("failed");
    expect((await db.select().from(budgetReservations).where(eq(budgetReservations.companyId, f.companyId)))[0].state).toBe("released");
    expect((await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId)))[0].costCents).toBe(0);
  });
  it("keeps an unrepresentable reported OpenRouter 429 cost unpriced and held", async () => {
    const f = await fixture("openrouter");
    await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId,
      windowKind: "calendar_month_utc", amount: 1, reservationCents: "1", notifyEnabled: false });
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      id: "rate-limited-charge", error: { code: 429, message: "Rate limited" },
      usage: { input_tokens: 123, output_tokens: 4, cost: Number.MAX_VALUE },
    }, { status: 429 }));
    const service = decisionModelService(db, { provider: input => runDecisionProvider(input, { fetch: transport }) });
    const result = await service.decide(f.context, DECISION_TEST_REQUEST);
    expect(result).toMatchObject({ status: "failed", errorCode: "provider_rate_limited", usage: {
      inputTokens: 123, outputTokens: 4, costStatus: "unpriced", costCents: null,
    } });
    const [invocation] = await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId));
    const [event] = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
    const [reservation] = await db.select().from(budgetReservations).where(eq(budgetReservations.decisionInvocationId, invocation.id));
    expect(invocation).toMatchObject({ status: "unknown", errorCode: "provider_rate_limited", providerRequestId: "rate-limited-charge",
      inputTokens: 123, outputTokens: 4 });
    expect(event).toMatchObject({ providerRequestId: "rate-limited-charge", inputTokens: 123, outputTokens: 4,
      costStatus: "unpriced", costCents: 0, pricingProvenance: { source: "provider_reported" } });
    expect(reservation).toMatchObject({ state: "held" });
    expect(await service.decide(f.context, DECISION_TEST_REQUEST)).toMatchObject({ status: "unavailable", reason: "budget_blocked" });
    expect(transport).toHaveBeenCalledOnce();
  });
  it.each([
    { status: 403, errorCode: "provider_auth_failed", id: "auth-usage" },
    { status: 429, errorCode: "provider_rate_limited", id: "rate-limited-usage" },
  ] as const)("keeps a usage-bearing OpenRouter $status without a reported price unpriced and held", async ({ status, errorCode, id }) => {
    const f = await fixture("openrouter");
    await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId,
      windowKind: "calendar_month_utc", amount: 1, reservationCents: "1", notifyEnabled: false });
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      id, error: { code: status, message: status === 403 ? "Forbidden" : "Rate limited" },
      usage: { input_tokens: 123, output_tokens: 4 },
    }, { status }));
    const service = decisionModelService(db, { provider: input => runDecisionProvider(input, { fetch: transport }) });
    expect(await service.decide(f.context, DECISION_TEST_REQUEST)).toMatchObject({ status: "failed", errorCode, usage: {
      inputTokens: 123, outputTokens: 4, costStatus: "unpriced", costCents: null,
    } });
    const [invocation] = await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId));
    const [event] = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
    const [reservation] = await db.select().from(budgetReservations).where(eq(budgetReservations.decisionInvocationId, invocation.id));
    expect(invocation).toMatchObject({ status: "unknown", errorCode, providerRequestId: id,
      inputTokens: 123, outputTokens: 4 });
    expect(event).toMatchObject({ providerRequestId: id, inputTokens: 123, outputTokens: 4,
      costStatus: "unpriced", costCents: 0, pricingProvenance: { source: "unknown" } });
    expect(reservation).toMatchObject({ state: "held" });
    expect(await service.decide(f.context, DECISION_TEST_REQUEST)).toMatchObject({ status: "unavailable", reason: "budget_blocked" });
    expect(transport).toHaveBeenCalledOnce();
  });
  it("persists the captured OpenRouter receipt when SDK answer validation fails", async () => {
    const f = await fixture("openrouter");
    await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId,
      windowKind: "calendar_month_utc", amount: 1, reservationCents: "1", notifyEnabled: false });
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      id: "captured-before-validation", model: DECISION_MODELS.openrouter.id,
      usage: { input_tokens: 123, output_tokens: 4 },
      answers: {
        billing: { type: "noul", noul: 0.99 },
        team: { type: "choice", choice: "invented", confidence: 0.85, probabilities: { billing: 0.9, technical: 0.1 } },
        severity: { type: "score", score: 0.1, probabilities: { "0": 0.9, "1": 0.1, "2": 0 } },
      },
    }));
    const service = decisionModelService(db, { provider: input => runDecisionProvider(input, { fetch: transport }) });
    const result = await service.decide(f.context, DECISION_TEST_REQUEST);
    expect(result).toMatchObject({ status: "failed", usage: {
      inputTokens: 123, outputTokens: 4, costStatus: "unpriced", costCents: null,
    } });
    const [invocation] = await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId));
    const [event] = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
    const [reservation] = await db.select().from(budgetReservations).where(eq(budgetReservations.decisionInvocationId, invocation.id));
    expect(invocation).toMatchObject({ status: "unknown", providerRequestId: "captured-before-validation", inputTokens: 123, outputTokens: 4 });
    expect(event).toMatchObject({ providerRequestId: "captured-before-validation", inputTokens: 123, outputTokens: 4, costStatus: "unpriced" });
    expect(reservation).toMatchObject({ state: "held" });
    expect(await service.decide(f.context, DECISION_TEST_REQUEST)).toMatchObject({ status: "unavailable", reason: "budget_blocked" });
    expect(transport).toHaveBeenCalledOnce();
  });
  it.each([402, 413] as const)("keeps a foreign SDK HTTP %i abort request ID out of service accounting", async status => {
    const f = await fixture("openrouter"), controller = new AbortController();
    await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId,
      windowKind: "calendar_month_utc", amount: 1, reservationCents: "1", notifyEnabled: false });
    const foreignTransport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code: status, message: "Foreign fixture rejection" },
    }, { status, headers: { "x-request-id": "foreign-request-id" } }));
    let foreignError: unknown;
    try {
      await experimental_decide({
        model: createOpenRouter({ apiKey: "fixture-key", fetch: foreignTransport }).evaluationModel(DECISION_MODELS.openrouter.id),
        ...DECISION_TEST_REQUEST,
        maxRetries: 0,
        telemetry: { isEnabled: false, recordInputs: false, recordOutputs: false },
      });
    } catch (error) {
      foreignError = error;
    }
    expect(foreignError).toMatchObject({ statusCode: status, responseHeaders: { "x-request-id": "foreign-request-id" } });
    expect(foreignTransport).toHaveBeenCalledOnce();
    const currentTransport = vi.fn<typeof fetch>();
    const service = decisionModelService(db, { provider: input => {
      controller.abort(foreignError);
      return runDecisionProvider(input, { fetch: currentTransport });
    } });
    const result = await service.decide(f.context, DECISION_TEST_REQUEST, controller.signal);
    expect(currentTransport).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "failed", errorCode: "timeout", usage: { costStatus: "unpriced", costCents: null } });
    const [invocation] = await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId));
    const [event] = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
    const [reservation] = await db.select().from(budgetReservations).where(eq(budgetReservations.decisionInvocationId, invocation.id));
    expect(invocation).toMatchObject({ status: "unknown", errorCode: "timeout", costEventId: event.id });
    expect(event).toMatchObject({ providerRequestId: null, costStatus: "unpriced" });
    expect(reservation).toMatchObject({ amountCents: "1.0000000", state: "held" });
  });
  it.each([
    { scenario: "unpriced", bodyId: "current-invocation-id", headerId: "current-response-header", expectedRequestId: "current-invocation-id",
      cost: undefined, costStatus: "unpriced" as const, resultCostCents: null, eventCostCents: 0, state: "held" as const, invocationStatus: "unknown" as const },
    { scenario: "unpriced with empty body ID and valid header", bodyId: "", headerId: "current-response-header", expectedRequestId: "current-response-header",
      cost: undefined, costStatus: "unpriced" as const, resultCostCents: null, eventCostCents: 0, state: "held" as const, invocationStatus: "unknown" as const },
    { scenario: "unpriced with empty body and header IDs", bodyId: "", headerId: "", expectedRequestId: null,
      cost: undefined, costStatus: "unpriced" as const, resultCostCents: null, eventCostCents: 0, state: "held" as const, invocationStatus: "unknown" as const },
    { scenario: "unrepresentable reported", bodyId: "current-invocation-id", headerId: "current-response-header", expectedRequestId: "current-invocation-id",
      cost: Number.MAX_VALUE, costStatus: "unpriced" as const, resultCostCents: null, eventCostCents: 0, state: "held" as const, invocationStatus: "unknown" as const },
    { scenario: "positive reported", bodyId: "current-invocation-id", headerId: "current-response-header", expectedRequestId: "current-invocation-id",
      cost: 0.000005166, costStatus: "reported" as const, resultCostCents: "0.0005166", eventCostCents: 0.0005166, state: "settled" as const, invocationStatus: "failed" as const },
    { scenario: "zero reported", bodyId: "current-invocation-id", headerId: "current-response-header", expectedRequestId: "current-invocation-id",
      cost: 0, costStatus: "reported" as const, resultCostCents: "0.0000000", eventCostCents: 0, state: "settled" as const, invocationStatus: "failed" as const },
  ])("preserves a current $scenario receipt through a foreign post-call abort", async ({ bodyId, headerId, expectedRequestId, cost, costStatus, resultCostCents, eventCostCents, state, invocationStatus }) => {
    const f = await fixture("openrouter"), controller = new AbortController();
    await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId,
      windowKind: "calendar_month_utc", amount: 1, reservationCents: "1", notifyEnabled: false });
    const foreignTransport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code: 402, message: "Foreign fixture rejection" },
    }, { status: 402, headers: { "x-request-id": "foreign-request-id" } }));
    let foreignError: unknown;
    try {
      await experimental_decide({
        model: createOpenRouter({ apiKey: "fixture-key", fetch: foreignTransport }).evaluationModel(DECISION_MODELS.openrouter.id),
        ...DECISION_TEST_REQUEST,
        maxRetries: 0,
        telemetry: { isEnabled: false, recordInputs: false, recordOutputs: false },
      });
    } catch (error) {
      foreignError = error;
    }
    expect(foreignError).toMatchObject({ statusCode: 402, responseHeaders: { "x-request-id": "foreign-request-id" } });
    const currentTransport = vi.fn<typeof fetch>();
    let headerIterations = 0;
    currentTransport.mockImplementation(async () => {
      const response = Response.json({
        id: bodyId,
        model: DECISION_MODELS.openrouter.id,
        usage: { input_tokens: 123, output_tokens: 4, ...(cost === undefined ? {} : { cost }) },
        answers: {
          billing: { type: "noul", noul: 0.99 },
          team: { type: "choice", choice: "billing", confidence: 0.85, probabilities: { billing: 0.9, technical: 0.1 } },
          severity: { type: "score", score: 0.1, probabilities: { "0": 0.9, "1": 0.1, "2": 0 } },
        },
      }, { headers: { "x-request-id": headerId } });
      const headers = response.headers;
      Object.defineProperty(response, "headers", { configurable: true, value: new Proxy(headers, {
        get(target, property) {
          if (property === Symbol.iterator) return function* () {
            const iteration = ++headerIterations;
            yield* target.entries();
            // The SDK reads headers again after parsing; abort at its post-call signal check.
            if (iteration === 2) controller.abort(foreignError);
          };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) });
      return response;
    });
    const service = decisionModelService(db, { provider: input => runDecisionProvider(input, { fetch: currentTransport }) });
    const result = await service.decide(f.context, DECISION_TEST_REQUEST, controller.signal);
    expect(currentTransport).toHaveBeenCalledOnce();
    expect(headerIterations).toBe(2);
    expect(controller.signal.reason).toBe(foreignError);
    expect(result).toMatchObject({ status: "failed", errorCode: "timeout", usage: {
      inputTokens: 123, outputTokens: 4, costStatus, costCents: resultCostCents,
    } });
    const [invocation] = await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId));
    const [event] = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
    const [reservation] = await db.select().from(budgetReservations).where(eq(budgetReservations.decisionInvocationId, invocation.id));
    expect(invocation).toMatchObject({ status: invocationStatus, errorCode: "timeout", providerRequestId: expectedRequestId,
      inputTokens: 123, outputTokens: 4, costEventId: event.id });
    expect(event).toMatchObject({ providerRequestId: expectedRequestId, inputTokens: 123, outputTokens: 4, costStatus, costCents: eventCostCents });
    expect(reservation).toMatchObject({ amountCents: "1.0000000", state });
  });
  it.each([
    { scenario: "HTTP 402 with a correlation header only", status: 402, headerId: "fixture-correlation", errorCode: "provider_insufficient_credits", state: "released", costStatus: "estimated", costCents: 0 },
    { scenario: "HTTP 413 with a correlation header only", status: 413, headerId: "fixture-correlation", errorCode: "provider_payload_too_large", state: "released", costStatus: "estimated", costCents: 0 },
    { scenario: "HTTP 402 with a payload ID only", status: 402, payloadId: "gen-fixture", errorCode: "provider_billing_unresolved", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "HTTP 413 with a payload ID only", status: 413, payloadId: "opaque-fixture", errorCode: "provider_billing_unresolved", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "HTTP 500", status: 500, errorCode: "provider_failed", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "transport failure", status: null, errorCode: "provider_failed", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "HTTP 402 with a charge", status: 402, errorCode: "provider_failed", state: "settled", costStatus: "reported", costCents: 0.0005166 },
    { scenario: "HTTP 413 with a charge", status: 413, errorCode: "provider_failed", state: "settled", costStatus: "reported", costCents: 0.0005166 },
    { scenario: "HTTP 402 with a reported zero", status: 402, errorCode: "provider_failed", state: "settled", costStatus: "reported", costCents: 0 },
    { scenario: "HTTP 413 with a reported zero", status: 413, errorCode: "provider_failed", state: "settled", costStatus: "reported", costCents: 0 },
    { scenario: "HTTP 402 with documented direct limit metadata", status: 402, directLimitMetadata: true, errorCode: "provider_insufficient_credits", state: "released", costStatus: "estimated", costCents: 0 },
    { scenario: "HTTP 402 with documented in-flight budget metadata", status: 402, inFlightBudget: true, retryAfterSeconds: 60, errorCode: "provider_in_flight_budget", state: "released", costStatus: "estimated", costCents: 0 },
    { scenario: "HTML HTTP 402", status: 402, rawBody: "<html>Payment Required</html>", errorCode: "provider_billing_unresolved", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "HTTP 413 with partial usage", status: 413, partialUsage: true, errorCode: "provider_billing_unresolved", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "relayed HTTP 402 with a raw object", status: 402, relay: "object", errorCode: "provider_billing_unresolved", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "relayed HTTP 413 with a raw JSON string", status: 413, relay: "json", errorCode: "provider_billing_unresolved", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "relayed HTTP 413 with a top-level charge", status: 413, relay: "json", errorCode: "provider_failed", state: "settled", costStatus: "reported", costCents: 0.0005166 },
    { scenario: "HTTP 402 with upstream provider_code only", status: 402, providerCode: true, errorCode: "provider_billing_unresolved", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "HTTP 413 with upstream provider_code only", status: 413, providerCode: true, errorCode: "provider_billing_unresolved", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "HTTP 402 with a provider citation only", status: 402, citation: true, errorCode: "provider_billing_unresolved", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "HTTP 413 with a provider citation only", status: 413, citation: true, errorCode: "provider_billing_unresolved", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "HTTP 402 provider_code plus a reported charge", status: 402, providerCode: true, errorCode: "provider_failed", state: "settled", costStatus: "reported", costCents: 0.0005166 },
    { scenario: "HTTP 413 citation plus an authoritative reported zero", status: 413, citation: true, errorCode: "provider_failed", state: "settled", costStatus: "reported", costCents: 0 },
    { scenario: "timeout without a receipt", status: null, expires: true, errorCode: "timeout", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "timeout with a late confirmed uncharged 402", status: 402, expires: true, errorCode: "timeout", state: "released", costStatus: "estimated", costCents: 0 },
    { scenario: "timeout with a late confirmed uncharged 413", status: 413, expires: true, errorCode: "timeout", state: "released", costStatus: "estimated", costCents: 0 },
    { scenario: "timeout with a late payload ID", status: 402, payloadId: "late-generation", expires: true, errorCode: "timeout", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "timeout with late partial usage", status: 413, partialUsage: true, expires: true, errorCode: "timeout", state: "held", costStatus: "unpriced", costCents: 0 },
    { scenario: "timeout with a late charge", status: 402, expires: true, errorCode: "timeout", state: "settled", costStatus: "reported", costCents: 0.0005166 },
    { scenario: "timeout with a late reported zero", status: 413, expires: true, errorCode: "timeout", state: "settled", costStatus: "reported", costCents: 0 },
  ])("accounts for OpenRouter $scenario in the manual setup route", async ({ status, rawBody, partialUsage, relay, providerCode, citation, directLimitMetadata, inFlightBudget, retryAfterSeconds, payloadId, headerId, expires, errorCode, state, costStatus, costCents }) => {
    const f = await fixture("openrouter");
    const reported = costStatus === "reported";
    const admitsSecondRequest = state === "released" || (reported && costCents === 0);
    await db.insert(budgetPolicies).values({ companyId: f.companyId, scopeType: "company", scopeId: f.companyId,
      windowKind: "calendar_month_utc", amount: 1, reservationCents: "1", notifyEnabled: false });
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
      id: "second-setup-attempt", model: "typesafe/jev-1.13", usage: { input_tokens: 123, output_tokens: 0, cost: 0.000005166 },
      answers: {
        billing: { type: "noul", noul: 0.99 },
        team: { type: "choice", choice: "billing", confidence: 0.85, probabilities: { billing: 0.9, technical: 0.1 } },
        severity: { type: "score", score: 0.1, probabilities: { "0": 0.9, "1": 0.1, "2": 0 } },
      },
    }));
    const raw = { usage: { input_tokens: 456, output_tokens: 7, cost: 0.27 }, detail: "PRIVATE UPSTREAM CONTENT" };
    const deadline = expires ? new AbortController() : null;
    const timeout = deadline ? vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal) : null;
    transport.mockImplementationOnce(async () => {
      deadline?.abort(new DOMException("Fixture timed out", "TimeoutError"));
      if (status === null) throw deadline?.signal.reason ?? new TypeError("Simulated transport failure");
      if (rawBody) return new Response(rawBody, { status });
      return Response.json({
        error: { code: status, message: status === 402 ? "Insufficient credits" : status === 413 ? "Request payload too large" : "Server error",
          type: null, param: null,
          ...(relay ? { metadata: { provider_name: "Fixture upstream", raw: relay === "object" ? raw : JSON.stringify(raw) } }
            : providerCode ? { metadata: { provider_code: "rate_limited" } }
              : directLimitMetadata ? { metadata: { limit_source: "openrouter_credits", reason: "weight_exceeds_budget", remedy_hint: "Reduce the request or add credits." } }
                : inFlightBudget ? { metadata: { limit_source: "openrouter_in_flight_budget", reason: "in_flight_budget_exhausted", remedy_hint: "Wait for outstanding requests to settle." } } : {}) },
        id: reported ? "first-setup-charge" : payloadId,
        ...(citation ? { annotations: [{ type: "url_citation", url: "https://example.com/source", title: "Source", start_index: 0, end_index: 6 }] } : {}),
        ...(reported ? { usage: { input_tokens: 123, output_tokens: 0, cost: costCents === 0 ? 0 : 0.000005166 } }
          : partialUsage ? { usage: { input_tokens: 123, output_tokens: 0 } } : {}),
      }, { status, headers: { ...(headerId ? { "x-request-id": headerId } : {}),
        ...(retryAfterSeconds !== undefined ? { "retry-after": String(retryAfterSeconds) } : {}) } });
    });
    vi.stubGlobal("fetch", transport);
    try {
      const app = express();
      app.use((req, _res, next) => { req.actor = f.context.actor as typeof req.actor; next(); });
      app.use("/api", decisionModelRoutes(db)); app.use(errorHandler);
      const url = `/api/companies/${f.companyId}/decision-model/test`;
      const first = await request(app).post(url);
      expect(first.status).toBe(200);
      expect(transport).toHaveBeenCalledOnce();
      expect(String(transport.mock.calls[0][0])).toBe("https://openrouter.ai/api/alpha/decisions");
      expect(JSON.parse(String(transport.mock.calls[0][1]?.body)).state).toBe(DECISION_TEST_REQUEST.state);
      const [event] = await db.select().from(costEvents).where(eq(costEvents.companyId, f.companyId));
      const [invocation] = await db.select().from(decisionInvocations).where(eq(decisionInvocations.companyId, f.companyId));
      const [reservation] = await db.select().from(budgetReservations).where(eq(budgetReservations.decisionInvocationId, invocation.id));
      const second = await request(app).post(url);
      expect(second.status).toBe(200);
      expect(second.body).toMatchObject(admitsSecondRequest
        ? { status: "succeeded", usage: { costStatus: "reported", costCents: "0.0005166" } }
        : { status: "unavailable", reason: "budget_blocked" });
      expect(transport).toHaveBeenCalledTimes(admitsSecondRequest ? 2 : 1);
      expect(first.body).toMatchObject({ status: "failed", errorCode, invocationId: invocation.id, usage: { costStatus } });
      if (retryAfterSeconds !== undefined) expect(first.body.retryAfterSeconds).toBe(retryAfterSeconds);
      if (inFlightBudget) expect(JSON.stringify(first.body)).not.toMatch(/limit_source|openrouter_in_flight_budget|in_flight_budget_exhausted|remedy_hint/);
      expect(invocation).toMatchObject({ errorCode, status: state === "held" ? "unknown" : "failed", costEventId: event.id });
      expect(event).toMatchObject({ usageKind: "decision", costCents, costStatus });
      if (reported) {
        expect(first.body.usage.costCents).toBe(costCents === 0 ? "0.0000000" : "0.0005166");
        expect(event).toMatchObject({ providerRequestId: "first-setup-charge", inputTokens: 123, outputTokens: 0 });
      }
      if (partialUsage) expect(event).toMatchObject({ inputTokens: 123, outputTokens: 0 });
      if (payloadId || headerId) expect(event.providerRequestId).toBe(payloadId ?? headerId);
      if (relay) expect(JSON.stringify({ result: first.body, invocation, event })).not.toMatch(/Fixture upstream|PRIVATE UPSTREAM CONTENT/);
      expect(reservation).toMatchObject({ amountCents: "1.0000000", state });
    } finally { timeout?.mockRestore(); vi.unstubAllGlobals(); }
  });
  it("enforces manager-only configuration and tests, company isolation, and fixed sample execution", async () => {
    const f = await fixture(), other = await fixture();
    const app = express(); app.use(express.json());
    let actor = f.context.actor;
    app.use((req, _res, next) => { req.actor = actor as typeof req.actor; next(); });
    app.use("/api", decisionModelRoutes(db)); app.use(errorHandler);
    const url = `/api/companies/${f.companyId}/decision-model`;
    expect((await request(app).get(url)).body.canManage).toBe(true);
    expect((await request(app).get(`/api/companies/${other.companyId}/decision-model`)).status).toBe(403);
    await db.update(companyMemberships).set({ membershipRole: "viewer" }).where(and(eq(companyMemberships.companyId, f.companyId), eq(companyMemberships.principalId, "alice")));
    actor = { type: "board", userId: "alice", source: "session", companyIds: [f.companyId], memberships: [{ companyId: f.companyId, status: "active", membershipRole: "viewer" }] };
    expect((await request(app).get(url)).body).toEqual({ canManage: false, settings: null, choices: [] });
    expect((await request(app).put(url).send(f.config)).status).toBe(403);
    expect((await request(app).post(`${url}/test`).send({ actor: { type: "system" } })).status).toBe(403);
    await db.update(companyMemberships).set({ membershipRole: "owner" }).where(and(eq(companyMemberships.companyId, f.companyId), eq(companyMemberships.principalId, "alice")));
    actor = f.context.actor;
    await f.service.configure(f.companyId, "alice", { ...f.config, enabled: false });
    expect((await request(app).post(`${url}/test`).send({ state: "untrusted", actor: { type: "system" }, model: "untrusted" })).body).toEqual({ status: "unavailable", reason: "disabled" });
    expect((await request(app).post(`${url}/decide`).send(DECISION_TEST_REQUEST)).status).toBe(404);
    expect((await request(app).get(`${url}/history?limit=501`)).status).toBe(400);
    expect((await request(app).get(`${url}/history?from=2026-10-01T00:00:00.000Z&to=2026-10-31T23:59:59.000Z`)).status).toBe(200);
  });
  it("keeps private task links out of company cost history for unauthorized readers", async () => {
    const f = await fixture(), projectId = randomUUID(), issueId = randomUUID();
    await db.insert(projects).values({ id: projectId, companyId: f.companyId, name: "Private project", visibility: "private", privacyOwnerUserId: "bob" });
    await db.insert(issues).values({ id: issueId, companyId: f.companyId, projectId, title: "PRIVATE TITLE", identifier: "SECRET-1" });
    await f.service.decide({ companyId: f.companyId, feature: backgroundFeature, actor: { type: "system" }, issueId }, DECISION_TEST_REQUEST);
    await db.update(companyMemberships).set({ membershipRole: "member" }).where(and(eq(companyMemberships.companyId, f.companyId), eq(companyMemberships.principalId, "alice")));
    const actor = { type: "board" as const, userId: "alice", source: "session" as const, companyIds: [f.companyId], memberships: [{ companyId: f.companyId, status: "active", membershipRole: "member" }] };
    expect(await f.service.availability({ ...f.context, actor, issueId })).toMatchObject({ available: false, reason: "access_denied" });
    const history = await f.service.history(f.companyId, actor);
    expect(history[0]).toMatchObject({ issueId: null, issueIdentifier: null, runId: null });
    expect(JSON.stringify(history)).not.toContain("SECRET");
  });
});
