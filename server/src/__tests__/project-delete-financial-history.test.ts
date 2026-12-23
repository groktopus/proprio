import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activityLog, agents, companies, companyMemberships, costEvents, createDb, executionWorkspaces, financeEvents, heartbeatRuns, issues, projects, resourceLifecycleEvents } from "@groktopus/db";
import { prepareAdmissionRecord } from "../modules/execution-admission/domain/admission.js";
import { recordAdmission } from "../modules/execution-admission/adapters/postgres.js";
import { errorHandler } from "../middleware/index.js";
import { projectRoutes } from "../routes/projects.js";
import { costService } from "../services/costs.js";
import { financeService } from "../services/finance.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

const support = await getEmbeddedPostgresTestSupport();
const userId = "project-delete-operator";
const occurredAt = new Date("2026-01-01T12:00:00Z");

function boardActor(companyId: string, membershipRole = "operator"): Express.Request["actor"] {
  return { type: "board", userId, source: "session", isInstanceAdmin: false,
    companyIds: [companyId], memberships: [{ companyId, membershipRole, status: "active" }] };
}

describe.skipIf(!support.supported)("DELETE /api/projects/:id financial history", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;

  beforeAll(async () => {
    database = await startEmbeddedPostgresTestDatabase("project-delete-financial-history");
    db = createDb(database.connectionString);
  }, 120_000);
  afterAll(async () => { await db?.$client.end(); await database?.cleanup(); });

  function api(actor: Express.Request["actor"]) {
    const app = express();
    app.use(express.json(), (req, _res, next) => { req.actor = actor; next(); });
    app.use("/api", projectRoutes(db));
    app.use(errorHandler);
    return request(app);
  }

  async function seed(membershipRole = "operator") {
    const companyId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Deletion fixture", issuePrefix: `D${companyId.slice(0, 8)}` });
    await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: userId,
      membershipRole, status: "active" });
    const [project] = await db.insert(projects).values({ companyId, name: "Synthetic project" }).returning();
    return { companyId, project, path: `/api/projects/${project.id}`, client: api(boardActor(companyId, membershipRole)) };
  }

  function cost(companyId: string, projectId: string) {
    return { companyId, projectId, usageKind: "decision", provider: "fixture", model: "fixture", costCents: 123.4567, occurredAt };
  }

  function finance(companyId: string, projectId: string) {
    return { companyId, projectId, eventKind: "fixture", biller: "fixture", amountCents: 432.1098, occurredAt };
  }

  async function state(projectId: string) {
    return {
      projects: await db.select().from(projects).where(eq(projects.id, projectId)),
      costs: await db.select().from(costEvents).where(eq(costEvents.projectId, projectId)),
      finance: await db.select().from(financeEvents).where(eq(financeEvents.projectId, projectId)),
      activities: await db.select().from(activityLog).where(eq(activityLog.entityId, projectId)),
      lifecycle: await db.select().from(resourceLifecycleEvents).where(eq(resourceLifecycleEvents.resourceId, projectId)),
    };
  }

  async function reports(companyId: string) {
    const range = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-01-02T00:00:00Z") };
    return { costs: await costService(db).byProject(companyId, range), finance: await financeService(db).summary(companyId, range) };
  }

  it.each(["cost", "finance", "both"])("refuses deletion with %s history without mutation", async (kind) => {
    const { client, companyId, project, path } = await seed();
    if (kind !== "finance") await db.insert(costEvents).values(cost(companyId, project.id));
    if (kind !== "cost") await db.insert(financeEvents).values(finance(companyId, project.id));
    const before = await state(project.id);
    const beforeReports = await reports(companyId);

    const res = await client.delete(path);
    expect(res.body).toEqual({
      error: expect.stringMatching(/financial history.*Archive.*reporting/),
      code: "project_financial_history",
      details: { code: "project_financial_history" },
    });
    expect(res.status).toBe(409);
    expect(await state(project.id)).toEqual(before);
    expect(await reports(companyId)).toEqual(beforeReports);
  });

  it("does not disclose history to viewers or another company", async () => {
    const { client, companyId, project, path } = await seed("viewer");
    const foreign = await seed();
    await db.insert(financeEvents).values(finance(companyId, project.id));
    const before = await state(project.id);
    const viewer = await client.delete(path).expect(403);
    expect(viewer.body).toEqual({ error: "Viewer access is read-only" });
    const outsider = await foreign.client.delete(path).expect(404);
    expect(outsider.body).toEqual({ error: "Project not found" });
    expect(await state(project.id)).toEqual(before);
  });

  it("does not identify a foreign-company ledger row as financial history", async () => {
    const { client, project, path } = await seed();
    const foreign = await seed();
    // The project FK is not composite, so simulate a legacy inconsistent row.
    await db.insert(financeEvents).values(finance(foreign.companyId, project.id));
    const before = await state(project.id);
    expect((await client.delete(path).expect(500)).body).toEqual({ error: "Internal server error" });
    expect(await state(project.id)).toEqual(before);
  });

  it("preserves legacy inferred reporting without reclassifying the task's foreign key", async () => {
    const { client, companyId, project, path } = await seed();
    const [agent] = await db.insert(agents).values({ companyId, name: "Fixture agent", adapterType: "process" }).returning();
    const [run] = await db.insert(heartbeatRuns).values({ companyId, agentId: agent.id }).returning();
    const [issue] = await db.insert(issues).values({ companyId, projectId: project.id, title: "Fixture task" }).returning();
    await db.insert(activityLog).values({ companyId, actorType: "agent", actorId: agent.id,
      agentId: agent.id, runId: run.id, entityType: "issue", entityId: issue.id, action: "issue.updated" });
    await db.insert(costEvents).values({ ...cost(companyId, project.id), projectId: null, heartbeatRunId: run.id });
    const before = await state(project.id);
    const beforeReports = await reports(companyId);
    expect(before.costs).toEqual([]);
    expect(beforeReports.costs).toMatchObject([{ projectId: project.id, costCents: 123.4567 }]);

    expect((await client.delete(path).expect(500)).body).toEqual({ error: "Internal server error" });
    expect(await state(project.id)).toEqual(before);
    expect(await reports(companyId)).toEqual(beforeReports);
  });

  it("preserves retained-workspace and pending-admission precedence", async () => {
    const { client, companyId, project, path } = await seed();
    const [agent] = await db.insert(agents).values({ companyId, name: "Fixture agent", adapterType: "process" }).returning();
    const [run] = await db.insert(heartbeatRuns).values({ companyId, agentId: agent.id }).returning();
    const admission = prepareAdmissionRecord({ primaryProjectId: project.id, referencedProjectIds: [], contextRevision: "issue:1" });
    if (admission.kind !== "ok") throw new Error(admission.kind);
    await db.transaction(tx => recordAdmission(tx as unknown as typeof db, {
      companyId, runId: run.id, admissionId: randomUUID(), record: admission.record,
    }));
    const [workspace] = await db.insert(executionWorkspaces).values({ companyId, projectId: project.id,
      mode: "isolated_workspace", strategyType: "git_worktree", name: "Retained workspace" }).returning();
    await db.insert(costEvents).values(cost(companyId, project.id));
    const before = await state(project.id);

    const retained = await client.delete(path).expect(409);
    expect(retained.body).toEqual({ error: expect.stringContaining("retained task workspaces") });
    await db.delete(executionWorkspaces).where(eq(executionWorkspaces.id, workspace.id));
    const pending = await client.delete(path).expect(409);
    expect(pending.body.details).toEqual({ code: "project_execution_admission_pending" });
    expect(await state(project.id)).toEqual(before);
  });

  it.each(["cost", "finance"])("waits for a racing %s insert and safely refuses retry", async (kind) => {
    const { client, companyId, project, path } = await seed();
    let deletion: Promise<request.Response> | undefined;
    await db.transaction(async tx => {
      const [writer] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      if (kind === "cost") await tx.insert(costEvents).values(cost(companyId, project.id));
      else await tx.insert(financeEvents).values(finance(companyId, project.id));
      deletion = client.delete(path).then(response => response);
      await expect.poll(async () => {
        const [result] = await db.execute<{ blocked: boolean }>(sql`
          select exists (
            select 1 from pg_stat_activity
            where ${writer.pid} = any (pg_blocking_pids(pid)) and query like '%for update%'
          ) as blocked
        `);
        return result.blocked;
      }, { timeout: 3_000 }).toBe(true);
    });
    const res = await deletion;
    expect(res?.status).toBe(409);
    expect(res?.body.details).toEqual({ code: "project_financial_history" });
    const beforeRetry = await state(project.id);
    expect(beforeRetry.projects).toEqual([project]);
    expect(beforeRetry.activities).toEqual([]);
    expect(beforeRetry.lifecycle).toEqual([]);
    expect(beforeRetry.costs.length + beforeRetry.finance.length).toBe(1);
    expect((await client.delete(path).expect(409)).body).toEqual(res?.body);
    expect(await state(project.id)).toEqual(beforeRetry);
  });

  it("archives explicitly without moving the records or changing report totals", async () => {
    const { client, companyId, project, path } = await seed();
    await db.insert(costEvents).values(cost(companyId, project.id));
    await db.insert(financeEvents).values(finance(companyId, project.id));
    const before = await state(project.id);
    const beforeReports = await reports(companyId);
    expect(beforeReports.costs).toMatchObject([{ projectId: project.id, costCents: 123.4567 }]);
    expect(beforeReports.finance).toMatchObject({ eventCount: 1, debitCentsExact: "432.1098000" });
    await client.delete(path).expect(409);
    const archivedAt = new Date().toISOString();
    await client.patch(path).send({ archivedAt }).expect(200);
    expect((await client.get(path).expect(200)).body.archivedAt).toBe(archivedAt);
    const after = await state(project.id);
    expect(after.costs).toEqual(before.costs);
    expect(after.finance).toEqual(before.finance);
    expect(after.activities).toEqual([expect.objectContaining({ action: "project.updated" })]);
    expect(after.lifecycle).toEqual([expect.objectContaining({ action: "archive" })]);
    expect(await reports(companyId)).toEqual(beforeReports);
  });

  it("deletes an eligible project and records deletion", async () => {
    const { client, path, project } = await seed();
    const res = await client.delete(path).expect(200);
    expect(res.body.id).toBe(project.id);
    const after = await state(project.id);
    expect(after.projects).toEqual([]);
    expect(after.activities).toEqual([expect.objectContaining({ action: "project.deleted" })]);
    await client.delete(path).expect(404);
  });
});
