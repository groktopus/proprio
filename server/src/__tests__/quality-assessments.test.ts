import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activityLog, agents, companies, createDb, documentRevisions, documents, heartbeatRuns, issueDocuments, issues } from "@groktopus/db";
import { createQualityAssessmentSchema, qualityAssessmentSchema, type CreateQualityAssessment } from "@groktopus/shared";
import { eq } from "drizzle-orm";
import { qualityAssessmentService } from "../services/quality-assessments.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

const support = await getEmbeddedPostgresTestSupport();
const grader = { actorType: "user", actorId: "reviewer-one" } as const;
const peer = { actorType: "user", actorId: "reviewer-two" } as const;
const outsider = { actorType: "user", actorId: "reviewer-three" } as const;
const authorized = async () => true;

describe.skipIf(!support.supported)("task quality assessments", () => {
  let temporary: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  beforeAll(async () => {
    temporary = await startEmbeddedPostgresTestDatabase("quality-assessment-");
    db = createDb(temporary.connectionString);
  }, 90_000);
  afterAll(async () => {
    await db?.$client.end({ timeout: 1 });
    await temporary?.cleanup();
  });

  async function fixture() {
    const [company] = await db.insert(companies).values({ name: "Quality evidence", issuePrefix: randomUUID().slice(0, 8) }).returning();
    const [agent] = await db.insert(agents).values({ companyId: company!.id, name: "Builder", role: "engineer" }).returning();
    const [issue] = await db.insert(issues).values({ companyId: company!.id, title: "Deliver result", assigneeAgentId: agent!.id }).returning();
    const scope = { companyId: company!.id, issueId: issue!.id };
    const [run] = await db.insert(heartbeatRuns).values({
      companyId: scope.companyId, issueId: scope.issueId, agentId: agent!.id, status: "succeeded",
    }).returning();
    const [document] = await db.insert(documents).values({ companyId: scope.companyId, latestBody: "Evidence" }).returning();
    await db.insert(issueDocuments).values({ ...scope, documentId: document!.id, key: "deliverable" });
    async function revision(revisionNumber: number) {
      const [saved] = await db.insert(documentRevisions).values({
        companyId: scope.companyId, documentId: document!.id, revisionNumber, body: `Evidence ${revisionNumber}`,
        createdByAgentId: agent!.id, createdByRunId: run!.id,
      }).returning();
      await db.update(documents).set({ latestRevisionId: saved!.id, latestRevisionNumber: revisionNumber })
        .where(eq(documents.id, document!.id));
      return saved!.id;
    }
    function input(revisionId: string): CreateQualityAssessment {
      return {
        submissionKey: randomUUID(), runId: run!.id,
        evidence: { kind: "document", revisionId }, rubricKey: "delivery", rubricVersion: "1",
        disposition: "rejected",
        criteria: [{ key: "coverage", basis: "requirement", requirement: "Cover the saved brief", verdict: "unmet", reason: "A requested case is missing" }],
      };
    }
    return { scope, agent, issue, run, revision, input };
  }

  it("stores independent grades on a successful attempt and audits concurrent retries once per reviewer", async () => {
    const f = await fixture();
    const input = f.input(await f.revision(1));
    const service = qualityAssessmentService(db);
    expect(await service.list(f.scope, grader)).toEqual([]);
    const [first, retry, second] = await Promise.all([
      service.record(f.scope, grader, input, authorized),
      service.record(f.scope, grader, input, authorized),
      service.record(f.scope, peer, { ...input, disposition: "inconclusive" }, authorized),
    ]);
    expect(qualityAssessmentSchema.parse(first.assessment)).toEqual(retry.assessment);
    expect(Number(first.created) + Number(retry.created)).toBe(1);
    expect(second.assessment.id).not.toBe(first.assessment.id);
    expect(await service.list(f.scope, outsider)).toEqual([]);
    expect((await service.list(f.scope, grader)).map(row => row.disposition).sort()).toEqual(["inconclusive", "rejected"]);
    await expect(service.record(f.scope, grader, { ...input, disposition: "inconclusive" }, authorized))
      .rejects.toThrow(/different assessment/);
    await expect(service.record(f.scope, outsider, {
      ...input, submissionKey: randomUUID(),
      criteria: input.criteria.map(criterion => ({ ...criterion, requirement: "Different requirement" })),
    }, authorized)).rejects.toThrow(/saved rubric version/);
    expect(await db.select({ status: heartbeatRuns.status }).from(heartbeatRuns).where(eq(heartbeatRuns.id, f.run!.id)))
      .toEqual([{ status: "succeeded" }]);
    expect(await db.select({ action: activityLog.action }).from(activityLog).where(eq(activityLog.entityId, f.scope.issueId)))
      .toEqual(Array.from({ length: 2 }, () => ({ action: "issue.quality_assessment_recorded" })));
  });

  it("keeps a historical revision traceable, rejects newly stale submissions, and appends only the owner's correction", async () => {
    const f = await fixture();
    const oldRevision = await f.revision(1);
    const service = qualityAssessmentService(db);
    const grade = await service.record(f.scope, grader, f.input(oldRevision), authorized);
    const newRevision = await f.revision(2);
    expect((await service.list(f.scope, grader)).map(row => row.evidenceKey)).toEqual([`document:${oldRevision}`]);
    await expect(service.record(f.scope, peer, f.input(oldRevision), authorized)).rejects.toThrow(/document changed/);
    await expect(service.record(f.scope, peer, { ...f.input(oldRevision), supersedesId: grade.assessment.id }, authorized))
      .rejects.toThrow(/correct not found/);
    const corrected = await service.record(f.scope, grader, {
      ...f.input(oldRevision), disposition: "inconclusive", supersedesId: grade.assessment.id,
    }, authorized);
    expect(corrected.assessment.supersedesId).toBe(grade.assessment.id);
    await expect(service.record(f.scope, grader, {
      ...f.input(oldRevision), supersedesId: grade.assessment.id,
    }, authorized)).rejects.toThrow(/already has a correction/);
    await expect(service.record(f.scope, peer, f.input(newRevision), authorized)).resolves.toMatchObject({ created: true });
    expect((await service.list(f.scope, grader)).map(row => row.evidenceKey)).toEqual([
      `document:${oldRevision}`, `document:${oldRevision}`,
    ]);
  });

  it("refuses cross-task evidence, revoked access, and self-grading", async () => {
    const f = await fixture();
    const other = await fixture();
    const service = qualityAssessmentService(db);
    const ownRevision = await f.revision(1);
    const otherRevision = await other.revision(1);
    await expect(service.record(f.scope, grader, f.input(otherRevision), authorized)).rejects.toThrow(/revision not found/);
    await expect(service.record(f.scope, grader, f.input(ownRevision), async () => false)).rejects.toThrow(/Issue not found/);
    await expect(service.record(f.scope, { actorType: "agent", actorId: f.agent!.id }, f.input(ownRevision), authorized))
      .rejects.toThrow(/own assignment/);
    expect(await service.list(f.scope, grader)).toEqual([]);
  });

  it("keeps preferences advisory", async () => {
    const f = await fixture();
    const input = f.input(await f.revision(1));
    const criteria = [...input.criteria.map(criterion => ({ ...criterion, verdict: "met" as const })), {
      key: "style", basis: "preference" as const, requirement: "Prefer shorter prose", verdict: "unmet" as const, reason: "Long",
    }];
    expect(createQualityAssessmentSchema.safeParse({ ...input, criteria }).success).toBe(false);
    expect(createQualityAssessmentSchema.safeParse({ ...input, criteria, disposition: "accepted" }).success).toBe(true);
  });
});
