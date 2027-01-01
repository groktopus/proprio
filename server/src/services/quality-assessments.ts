import { createHash } from "node:crypto";
import { and, asc, eq, or, sql } from "drizzle-orm";
import { documentRevisions, documents, heartbeatRuns, issueDocuments, issues, qualityAssessments, type Db } from "@groktopus/db";
import { createQualityAssessmentSchema, type CreateQualityAssessment, type QualityAssessment } from "@groktopus/shared";
import { conflict, forbidden, notFound } from "../errors.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";

type Scope = { companyId: string; issueId: string };
type Reviewer = { actorType: "user" | "agent"; actorId: string; agentId?: string | null; runId?: string | null };
type Row = typeof qualityAssessments.$inferSelect;

function assessment(row: Row): QualityAssessment {
  const { submissionHash: _hash, submissionKey: _key, createdAt, ...fields } = row;
  return { ...fields, createdAt: createdAt.toISOString() };
}

function rubricDefinition(criteria: Row["criteria"]) {
  return JSON.stringify(criteria.map(({ key, basis, requirement }) => [key, basis, requirement])
    .sort(([left], [right]) => left!.localeCompare(right!)));
}

function rubricScope(row: Row) {
  return JSON.stringify([row.evidenceKey, row.rubricKey, row.rubricVersion]);
}

export function qualityAssessmentService(db: Db) {
  const forTask = (scope: Scope) => and(
    eq(qualityAssessments.companyId, scope.companyId),
    eq(qualityAssessments.issueId, scope.issueId),
  );

  return {
    async list(scope: Scope, viewer: Reviewer) {
      const rows = await db.select().from(qualityAssessments).where(forTask(scope))
        .orderBy(asc(qualityAssessments.createdAt), asc(qualityAssessments.id));
      const own = (row: Row) => row.reviewerType === viewer.actorType && row.reviewerId === viewer.actorId;
      const reviewed = new Set(rows.filter(own).map(rubricScope));
      return rows.filter(row => own(row) || reviewed.has(rubricScope(row))).map(assessment);
    },

    async record(scope: Scope, reviewer: Reviewer, payload: CreateQualityAssessment,
      canReview: (task: typeof issues.$inferSelect, database: Db) => Promise<boolean>) {
      const input = createQualityAssessmentSchema.parse(payload);
      const { submissionKey, ...content } = input;
      const hash = createHash("sha256").update(JSON.stringify(content)).digest("hex");
      const publications: ActivityPublication[] = [];

      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        // Serialize submissions with assignment changes and other writes to
        // this task. Unrelated tasks and other companies remain independent.
        const [task] = await tx.select().from(issues).where(and(
          eq(issues.id, scope.issueId), eq(issues.companyId, scope.companyId),
        )).for("update");
        if (!task || !await canReview(task, tx)) throw notFound("Issue not found");

        const ownedScope = and(forTask(scope), eq(qualityAssessments.reviewerType, reviewer.actorType),
          eq(qualityAssessments.reviewerId, reviewer.actorId));
        const [previous] = await tx.select().from(qualityAssessments).where(and(
          ownedScope, eq(qualityAssessments.submissionKey, submissionKey),
        ));
        if (previous) {
          if (previous.submissionHash !== hash) throw conflict("This submission key already belongs to a different assessment");
          return { created: false, assessment: assessment(previous) };
        }

        const isAuthor = (agentId: string | null, userId: string | null) =>
          reviewer.actorType === "agent" ? agentId === reviewer.actorId : userId === reviewer.actorId;
        if (isAuthor(task.assigneeAgentId, task.assigneeUserId)) throw forbidden("A reviewer cannot assess their own assignment");

        if (input.runId) {
          const [run] = await tx.select({ agentId: heartbeatRuns.agentId }).from(heartbeatRuns).where(and(
            eq(heartbeatRuns.id, input.runId), eq(heartbeatRuns.companyId, scope.companyId),
            or(eq(heartbeatRuns.issueId, scope.issueId), eq(heartbeatRuns.nativeIssueId, scope.issueId),
              sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${scope.issueId}`),
          ));
          if (!run) throw notFound("Task run not found");
          if (isAuthor(run.agentId, null)) throw forbidden("A reviewer cannot assess their own run");
        }

        let evidenceKey: string;
        if (input.evidence.kind === "document") {
          const [revision] = await tx.select({
            latestRevisionId: documents.latestRevisionId,
            createdByAgentId: documentRevisions.createdByAgentId,
            createdByUserId: documentRevisions.createdByUserId,
          }).from(documentRevisions)
            .innerJoin(documents, and(eq(documents.id, documentRevisions.documentId), eq(documents.companyId, scope.companyId)))
            .innerJoin(issueDocuments, and(eq(issueDocuments.documentId, documents.id), eq(issueDocuments.issueId, scope.issueId),
              eq(issueDocuments.companyId, scope.companyId)))
            .where(and(eq(documentRevisions.id, input.evidence.revisionId), eq(documentRevisions.companyId, scope.companyId)))
            .for("share");
          if (!revision) throw notFound("Task document revision not found");
          if (!input.supersedesId && revision.latestRevisionId !== input.evidence.revisionId) {
            throw conflict("The document changed. Review its current revision before submitting.");
          }
          if (isAuthor(revision.createdByAgentId, revision.createdByUserId)) throw forbidden("A reviewer cannot assess their own document revision");
          evidenceKey = `document:${input.evidence.revisionId}`;
        } else {
          evidenceKey = `${input.evidence.kind}:${input.evidence.digest}`;
        }

        const rubricVersion = and(eq(qualityAssessments.rubricKey, input.rubricKey),
          eq(qualityAssessments.rubricVersion, input.rubricVersion));
        const [definition] = await tx.select({ criteria: qualityAssessments.criteria }).from(qualityAssessments)
          .where(and(forTask(scope), rubricVersion)).limit(1);
        if (definition && rubricDefinition(definition.criteria) !== rubricDefinition(input.criteria)) {
          throw conflict("These criteria differ from the saved rubric version. Use the original criteria or a new version.");
        }
        const rubric = and(eq(qualityAssessments.evidenceKey, evidenceKey), rubricVersion);
        if (input.supersedesId) {
          const [superseded] = await tx.select().from(qualityAssessments).where(and(
            ownedScope, rubric, eq(qualityAssessments.id, input.supersedesId),
          ));
          if (!superseded || superseded.runId !== input.runId) throw notFound("Assessment to correct not found");
          const [correction] = await tx.select({ id: qualityAssessments.id }).from(qualityAssessments)
            .where(eq(qualityAssessments.supersedesId, superseded.id));
          if (correction) throw conflict("This assessment already has a correction");
        } else {
          const [existing] = await tx.select({ id: qualityAssessments.id }).from(qualityAssessments).where(and(ownedScope, rubric));
          if (existing) throw conflict("You already reviewed this evidence and rubric. Submit a correction instead.");
        }

        const [saved] = await tx.insert(qualityAssessments).values({
          ...scope, ...input, evidenceKey, reviewerType: reviewer.actorType, reviewerId: reviewer.actorId,
          submissionHash: hash, createdAt: new Date(),
        }).returning();
        await logActivity(tx, {
          companyId: scope.companyId,
          actorType: reviewer.actorType,
          actorId: reviewer.actorId,
          agentId: reviewer.agentId,
          runId: reviewer.runId,
          action: "issue.quality_assessment_recorded",
          entityType: "issue",
          entityId: scope.issueId,
          details: { assessmentId: saved!.id, evidenceKey, supersedesId: saved!.supersedesId },
        }, publications);
        return { created: true, assessment: assessment(saved!) };
      });
      publications.forEach(publishActivity);
      return result;
    },
  };
}
