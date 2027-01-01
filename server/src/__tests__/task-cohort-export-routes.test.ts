import express from "express";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  agents,
  activityLog,
  companyMemberships,
  companies,
  costEvents,
  createDb,
  heartbeatRuns,
  issues,
  principalPermissionGrants,
  taskCohortExportPageAccess,
  taskCohortExports,
} from "@groktopus/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { errorHandler } from "../middleware/index.js";
import { companyRoutes } from "../routes/companies.js";

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

describeEmbeddedPostgres("company task cohort export routes", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("proprio-task-cohort-export-");
    db = createDb(tempDb.connectionString);
  }, 20_000);

  afterEach(async () => {
    await db.delete(activityLog);
    await db.delete(taskCohortExportPageAccess);
    await db.delete(taskCohortExports);
    await db.delete(costEvents);
    await db.delete(heartbeatRuns);
    await db.delete(issues);
    await db.delete(agents);
    await db.delete(principalPermissionGrants);
    await db.delete(companyMemberships);
    await db.delete(companies);
  });

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  it("freezes task, retry, and exact cost rows, then serves immutable pages and audits page access", async () => {
    const companyId = "11111111-1111-4111-8111-111111111111";
    const otherCompanyId = "10101010-1010-4010-8010-101010101010";
    const agentId = "22222222-2222-4222-8222-222222222222";
    const issueId = "33333333-3333-4333-8333-333333333333";
    const firstRunId = "44444444-4444-4444-8444-444444444444";
    const retryRunId = "55555555-5555-4555-8555-555555555555";
    const now = new Date();
    const from = new Date(now.getTime() - 60_000);
    const to = new Date(now.getTime() + 60_000);
    await db.insert(companies).values([
      { id: companyId, name: "Export Co", issuePrefix: "EXP", requireBoardApprovalForNewAgents: false },
      { id: otherCompanyId, name: "Other Co", issuePrefix: "OTH", requireBoardApprovalForNewAgents: false },
    ]);
    await db.insert(companyMemberships).values([
      { companyId, principalType: "user", principalId: "export-user", membershipRole: "operator", status: "active" },
      { companyId: otherCompanyId, principalType: "user", principalId: "export-user", membershipRole: "operator", status: "active" },
      { companyId, principalType: "user", principalId: "other-reader", membershipRole: "operator", status: "active" },
    ]);
    await db.insert(principalPermissionGrants).values([
      { companyId, principalType: "user", principalId: "export-user", permissionKey: "audit:view_agent_actions" },
      { companyId: otherCompanyId, principalType: "user", principalId: "export-user", permissionKey: "audit:view_agent_actions" },
      { companyId, principalType: "user", principalId: "other-reader", permissionKey: "audit:view_agent_actions" },
    ]);
    await db.insert(agents).values({ id: agentId, companyId, name: "Worker", role: "engineer" });
    await db.insert(issues).values({ id: issueId, companyId, title: "Retry task", status: "done", createdAt: new Date(now.getTime() - 30_000) });
    await db.insert(heartbeatRuns).values([
      { id: firstRunId, companyId, agentId, issueId, status: "failed", createdAt: new Date(now.getTime() - 20_000) },
      { id: retryRunId, companyId, agentId, issueId, status: "succeeded", retryOfRunId: firstRunId, createdAt: new Date(now.getTime() - 10_000) },
    ]);
    await db.insert(costEvents).values({
      companyId, agentId, issueId, heartbeatRunId: retryRunId, provider: "fixture", model: "fixture-model",
      billingType: "metered_api", costStatus: "reported", costCents: 0, reportedCostCents: "0.0000000",
      occurredAt: new Date(now.getTime() - 5_000),
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.actor = { type: "board", userId: "export-user", source: "session", companyIds: [companyId, otherCompanyId],
        memberships: [
          { companyId, membershipRole: "admin", status: "active" },
          { companyId: otherCompanyId, membershipRole: "admin", status: "active" },
        ] };
      next();
    });
    app.use("/api/companies", companyRoutes(db));
    app.use(errorHandler);

    const created = await request(app).post(`/api/companies/${companyId}/task-exports`).send({ from: from.toISOString(), to: to.toISOString() });
    expect(created.status).toBe(201);
    expect(created.body.files.map((file: { name: string }) => file.name)).toContain("dispositions.ndjson");
    const manifest = created.body;
    const substituted = await request(app).get(`/api/companies/${otherCompanyId}/task-exports/${manifest.exportId}/files/tasks.ndjson`);
    expect(substituted.status).toBe(404);
    const secondReaderApp = express();
    secondReaderApp.use(express.json());
    secondReaderApp.use((req, _res, next) => {
      req.actor = { type: "board", userId: "other-reader", source: "session", companyIds: [companyId],
        memberships: [{ companyId, membershipRole: "admin", status: "active" }] };
      next();
    });
    secondReaderApp.use("/api/companies", companyRoutes(db));
    secondReaderApp.use(errorHandler);
    const otherReader = await request(secondReaderApp).get(`/api/companies/${companyId}/task-exports/${manifest.exportId}/files/tasks.ndjson`);
    expect(otherReader.status).toBe(404);
    const otherCorrection = await request(secondReaderApp).post(`/api/companies/${companyId}/task-exports`).send({
      from: from.toISOString(), to: to.toISOString(), supersedesExportId: manifest.exportId,
    });
    expect(otherCorrection.status).toBe(404);
    expect((await db.select({ invalidated: taskCohortExports.invalidated }).from(taskCohortExports).where(eq(taskCohortExports.id, manifest.exportId)))[0]?.invalidated).toBe(false);

    await db.update(issues).set({ status: "blocked" }).where(eq(issues.id, issueId));
    await db.insert(costEvents).values({
      companyId, agentId, issueId, heartbeatRunId: retryRunId, provider: "fixture", model: "later-model",
      billingType: "metered_api", costStatus: "unpriced", costCents: 0, occurredAt: new Date(),
    });

    const correction = await request(app).post(`/api/companies/${companyId}/task-exports`).send({
      from: from.toISOString(), to: to.toISOString(), supersedesExportId: manifest.exportId,
    });
    expect(correction.status).toBe(201);
    expect(correction.body.supersedesExportId).toBe(manifest.exportId);
    expect(correction.body.revision).toBe(manifest.revision + 1);
    const retriedCorrection = await request(app).post(`/api/companies/${companyId}/task-exports`).send({
      from: from.toISOString(), to: to.toISOString(), supersedesExportId: manifest.exportId,
    });
    expect(retriedCorrection.status).toBe(201);
    expect(retriedCorrection.body.exportId).toBe(correction.body.exportId);
    const resumedManifest = await request(app).get(`/api/companies/${companyId}/task-exports/${correction.body.exportId}`);
    expect(resumedManifest.status).toBe(200);
    expect(resumedManifest.body).toEqual(correction.body);

    const tasks = await request(app).get(`/api/companies/${companyId}/task-exports/${manifest.exportId}/files/tasks.ndjson?limit=1`);
    const attempts = await request(app).get(`/api/companies/${companyId}/task-exports/${manifest.exportId}/files/attempts.ndjson?limit=1`);
    const costs = await request(app).get(`/api/companies/${companyId}/task-exports/${manifest.exportId}/files/costs.ndjson?limit=10`);
    expect(tasks.body.rows).toHaveLength(1);
    expect(tasks.body.rows[0]).toMatchObject({ issueId, status: "done" });
    expect(attempts.body.rows).toHaveLength(1);
    expect(attempts.body.nextOffset).toBe(1);
    const attemptPageTwo = await request(app).get(`/api/companies/${companyId}/task-exports/${manifest.exportId}/files/attempts.ndjson?offset=1&limit=1`);
    expect(attemptPageTwo.body.rows[0]).toMatchObject({ heartbeatRunId: retryRunId, retryOfRunId: firstRunId });
    expect(costs.body.rows).toHaveLength(1);
    expect(costs.body.rows[0]).toMatchObject({ costCents: "0.0000000", costStatus: "reported", attributionStatus: "task_and_run" });
    const correctedCosts = await request(app).get(`/api/companies/${companyId}/task-exports/${correction.body.exportId}/files/costs.ndjson?limit=10`);
    expect(correctedCosts.body.rows).toHaveLength(2);
    expect(correctedCosts.body.rows.find((row: { costStatus: string }) => row.costStatus === "unpriced")).toMatchObject({ costCents: null });
    expect(await db.select().from(taskCohortExportPageAccess)).toHaveLength(5);
  });
});
