import { randomUUID } from "node:crypto";
import { Router } from "express";
import { and, asc, eq, gte, inArray, isNull, lte, lt, or, sql } from "drizzle-orm";
import {
  approvals,
  costEvents,
  heartbeatRuns,
  issueApprovals,
  issues,
  nativeProviderArtifactReferences,
  nativeProviderArtifacts,
  qualityAssessments,
  statusDecisions,
  taskCohortExportPageAccess,
  taskCohortExports,
  type Db,
} from "@groktopus/db";
import { TASK_COHORT_EXPORT_FILES, taskCohortExportRequestSchema, type TaskCohortExportFileName, type TaskCohortExportManifest } from "@groktopus/shared";
import { badRequest, conflict, forbidden, notFound } from "../errors.js";
import { issueEvidenceReadSqlCondition } from "../services/authorization.js";
import { heartbeatRunReadSqlCondition } from "../services/heartbeat-run-privacy.js";
import { accessService, logActivity, publishActivity, type ActivityPublication } from "../services/index.js";
import { assertBoard, assertCompanyAccess, getActorInfo } from "./authz.js";
import { buildTaskCohortManifest, projectTaskCohortCostAttribution, serializeTaskCohortRows, taskCohortPage } from "../services/task-cohort-export-format.js";

const EXPORT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PAGE_SIZE = 500;
const FILE_NAMES = new Set<string>(TASK_COHORT_EXPORT_FILES);

async function assertTaskCohortAnalysisAccess(db: Db, req: import("express").Request, companyId: string) {
  assertCompanyAccess(req, companyId);
  assertBoard(req);
  if (req.actor.source === "local_implicit" || req.actor.isInstanceAdmin) return;
  if (!req.actor.userId || !await accessService(db).canUser(companyId, req.actor.userId, "audit:view_agent_actions")) {
    throw forbidden("Missing permission: audit:view_agent_actions");
  }
}

function sameSelection(previous: unknown, next: { rule: string; statuses: string[] | null; projectId: string | null; order: string }) {
  if (!previous || typeof previous !== "object" || Array.isArray(previous)) return false;
  const selection = previous as Record<string, unknown>;
  const statuses = Array.isArray(selection.statuses) && selection.statuses.every(value => typeof value === "string")
    ? [...selection.statuses].sort() : null;
  return selection.rule === next.rule && selection.projectId === next.projectId && selection.order === next.order
    && JSON.stringify(statuses) === JSON.stringify(next.statuses);
}

function sourceCost(
  row: typeof costEvents.$inferSelect,
  accountedCostCents: string,
  accountingPending: boolean | null,
  issueId: string | null,
  heartbeatRunId: string | null,
  attributionStatus: "task_and_run" | "task_only" | "run_only" | "unmapped" | "conflict",
  hideRunUsage: boolean,
) {
  return {
    companyId: row.companyId,
    costEventId: row.id,
    issueId,
    heartbeatRunId,
    attributionStatus,
    usageKind: hideRunUsage ? null : row.usageKind,
    provider: hideRunUsage ? null : row.provider,
    biller: hideRunUsage ? null : row.biller,
    billingType: hideRunUsage ? null : row.billingType,
    costStatus: row.costStatus,
    costCents: row.costStatus === "unpriced" ? null : accountedCostCents,
    reportedCostCents: row.reportedCostCents,
    model: hideRunUsage ? null : row.model,
    inputTokens: hideRunUsage ? null : row.inputTokens,
    cachedInputTokens: hideRunUsage ? null : row.cachedInputTokens,
    outputTokens: hideRunUsage ? null : row.outputTokens,
    occurredAt: row.occurredAt.toISOString(),
    accountingPending: hideRunUsage ? null : accountingPending,
    usageRedacted: hideRunUsage,
  };
}

export function taskCohortExportRoutes(db: Db) {
  const router = Router();

  router.post("/:companyId/task-exports", async (req, res) => {
    const companyId = req.params.companyId as string;
    await assertTaskCohortAnalysisAccess(db, req, companyId);
    const body = taskCohortExportRequestSchema.parse(req.body);
    const from = new Date(body.from);
    const to = new Date(body.to);
    const actor = req.actor;
    const actorInfo = getActorInfo(req);
    const createdByUserId = actor.userId;
    if (!createdByUserId || actor.type !== "board") throw forbidden("Task cohort exports require authenticated board access");
    const exportId = randomUUID();
    const normalizedStatuses = body.statuses?.length ? [...new Set(body.statuses)].sort() : null;
    const selection = { rule: "issue-created-in-window", statuses: normalizedStatuses, projectId: body.projectId ?? null, order: "issueId-ascending" };
    const publications: ActivityPublication[] = [];

    const created = await db.transaction(async tx => {
      const [clock] = await tx.execute(sql`select statement_timestamp() as cutoff`);
      const cutoff = new Date(String(clock?.cutoff));
      const expiresAt = new Date(cutoff.getTime() + EXPORT_TTL_MS);
      const expired = await tx.select({ id: taskCohortExports.id }).from(taskCohortExports).where(and(
        eq(taskCohortExports.companyId, companyId), lt(taskCohortExports.expiresAt, cutoff),
        eq(taskCohortExports.membershipCleared, false),
      )).orderBy(asc(taskCohortExports.expiresAt), asc(taskCohortExports.id)).limit(128);
      if (expired.length) await tx.update(taskCohortExports).set({
        membershipCleared: true, issueIds: [], runIds: [], files: {},
      }).where(inArray(taskCohortExports.id, expired.map(row => row.id)));
      let supersedesExportId: string | null = null;
      let revision = 1;
      if (body.supersedesExportId) {
        const previous = await tx.select().from(taskCohortExports).where(and(
          eq(taskCohortExports.id, body.supersedesExportId), eq(taskCohortExports.companyId, companyId),
        )).limit(1).then(rows => rows[0]);
        if (!previous || previous.createdByUserId !== createdByUserId
          || previous.windowFrom.getTime() !== from.getTime() || previous.windowTo.getTime() !== to.getTime()
          || !sameSelection(previous.selection, selection)) throw notFound("Task export not found");
        const [alreadySuperseded] = await tx.select().from(taskCohortExports)
          .where(eq(taskCohortExports.supersedesExportId, previous.id)).limit(1);
        if (alreadySuperseded) {
          if (alreadySuperseded.createdByUserId !== createdByUserId
            || alreadySuperseded.windowFrom.getTime() !== from.getTime()
            || alreadySuperseded.windowTo.getTime() !== to.getTime()
            || !sameSelection(alreadySuperseded.selection, selection)) {
            throw conflict("This export already has a linked correction");
          }
          if (alreadySuperseded.invalidated || alreadySuperseded.membershipCleared || alreadySuperseded.expiresAt <= cutoff) {
            throw conflict("This correction is no longer available; create a correction from the latest export");
          }
          const visibleIssues = alreadySuperseded.issueIds.length ? await tx.select({ id: issues.id }).from(issues).where(and(
            eq(issues.companyId, companyId), inArray(issues.id, alreadySuperseded.issueIds), issueEvidenceReadSqlCondition(actor),
          )) : [];
          const visibleRuns = alreadySuperseded.runIds.length ? await tx.select({ id: heartbeatRuns.id }).from(heartbeatRuns).where(and(
            eq(heartbeatRuns.companyId, companyId), inArray(heartbeatRuns.id, alreadySuperseded.runIds),
            heartbeatRunReadSqlCondition(tx, actor, companyId, heartbeatRuns.id),
          )) : [];
          if (visibleIssues.length !== alreadySuperseded.issueIds.length || visibleRuns.length !== alreadySuperseded.runIds.length) {
            await tx.update(taskCohortExports).set({ invalidated: true, membershipCleared: true, issueIds: [], runIds: [], files: {} })
              .where(eq(taskCohortExports.id, alreadySuperseded.id));
            throw notFound("Task export not found");
          }
          return alreadySuperseded.manifest as TaskCohortExportManifest;
        }
        revision = previous.revision + 1;
        if (!previous.invalidated && !previous.membershipCleared && previous.expiresAt > cutoff) {
          const previousIssues = previous.issueIds.length ? await tx.select({ id: issues.id }).from(issues).where(and(
            eq(issues.companyId, companyId), inArray(issues.id, previous.issueIds), issueEvidenceReadSqlCondition(actor),
          )) : [];
          const previousRuns = previous.runIds.length ? await tx.select({ id: heartbeatRuns.id }).from(heartbeatRuns).where(and(
            eq(heartbeatRuns.companyId, companyId), inArray(heartbeatRuns.id, previous.runIds),
            heartbeatRunReadSqlCondition(tx, actor, companyId, heartbeatRuns.id),
          )) : [];
          if (previousIssues.length !== previous.issueIds.length || previousRuns.length !== previous.runIds.length) throw notFound("Task export not found");
        }
        supersedesExportId = previous.id;
      }
      const candidates = await tx.select({
        id: issues.id, companyId: issues.companyId, projectId: issues.projectId, parentId: issues.parentId,
        status: issues.status, createdAt: issues.createdAt, startedAt: issues.startedAt, completedAt: issues.completedAt,
        assigneeAgentId: issues.assigneeAgentId, assigneeUserId: issues.assigneeUserId,
      }).from(issues).where(and(
        eq(issues.companyId, companyId), gte(issues.createdAt, from), lt(issues.createdAt, to), lte(issues.createdAt, cutoff),
        issueEvidenceReadSqlCondition(actor),
        body.projectId ? eq(issues.projectId, body.projectId) : undefined,
        normalizedStatuses?.length ? inArray(issues.status, normalizedStatuses) : undefined,
      )).orderBy(asc(issues.id));
      const issueIds = candidates.map(row => row.id);
      const runRows = issueIds.length ? await tx.select({
        id: heartbeatRuns.id, companyId: heartbeatRuns.companyId, issueId: heartbeatRuns.issueId,
        retryOfRunId: heartbeatRuns.retryOfRunId, taskLineageJson: heartbeatRuns.taskLineageJson,
        status: heartbeatRuns.status, startedAt: heartbeatRuns.startedAt, finishedAt: heartbeatRuns.finishedAt,
        createdAt: heartbeatRuns.createdAt, exitCode: heartbeatRuns.exitCode, costAccountingPending: heartbeatRuns.costAccountingPending,
      }).from(heartbeatRuns).where(and(
        eq(heartbeatRuns.companyId, companyId), inArray(heartbeatRuns.issueId, issueIds), lte(heartbeatRuns.createdAt, cutoff),
        heartbeatRunReadSqlCondition(tx, actor, companyId, heartbeatRuns.id),
      )).orderBy(asc(heartbeatRuns.id)) : [];
      const runIds = runRows.map(row => row.id);
      const visibleRunIds = new Set(runIds);
      const runIssueId = new Map(runRows.map(run => [run.id, run.issueId]));
      const visibleIssueIds = new Set(issueIds);

      const costs = await tx.select({
        row: costEvents,
        accountedCostCents: sql<string>`${costEvents.costCents}::text`,
      }).from(costEvents).where(and(
        eq(costEvents.companyId, companyId),
        lte(costEvents.createdAt, cutoff),
        or(
          issueIds.length ? inArray(costEvents.issueId, issueIds) : undefined,
          runIds.length ? inArray(costEvents.heartbeatRunId, runIds) : undefined,
          and(isNull(costEvents.issueId), isNull(costEvents.heartbeatRunId), gte(costEvents.occurredAt, from), lt(costEvents.occurredAt, to)),
        ),
      )).orderBy(asc(costEvents.id));
      const runPending = new Map(runRows.map(run => [run.id, run.costAccountingPending]));

      const approvalRows = issueIds.length ? await tx.select({
        issueId: issueApprovals.issueId,
        id: approvals.id, companyId: approvals.companyId, type: approvals.type, status: approvals.status,
        requestedByAgentId: approvals.requestedByAgentId, requestedByUserId: approvals.requestedByUserId,
        decidedByUserId: approvals.decidedByUserId, decidedAt: approvals.decidedAt,
        createdAt: approvals.createdAt, updatedAt: approvals.updatedAt,
      }).from(issueApprovals).innerJoin(approvals, and(
        eq(issueApprovals.approvalId, approvals.id), eq(issueApprovals.companyId, approvals.companyId),
      )).where(and(eq(issueApprovals.companyId, companyId), inArray(issueApprovals.issueId, issueIds), lte(approvals.createdAt, cutoff)))
        .orderBy(asc(issueApprovals.issueId), asc(approvals.id)) : [];
      const assessments = issueIds.length ? await tx.select({
        id: qualityAssessments.id, companyId: qualityAssessments.companyId, issueId: qualityAssessments.issueId,
        runId: qualityAssessments.runId, evidenceKey: qualityAssessments.evidenceKey,
        rubricKey: qualityAssessments.rubricKey, rubricVersion: qualityAssessments.rubricVersion,
        reviewerId: qualityAssessments.reviewerId, reviewerType: qualityAssessments.reviewerType,
        disposition: qualityAssessments.disposition, supersedesId: qualityAssessments.supersedesId,
        createdAt: qualityAssessments.createdAt,
      }).from(qualityAssessments).where(and(
        eq(qualityAssessments.companyId, companyId), inArray(qualityAssessments.issueId, issueIds),
        lte(qualityAssessments.createdAt, cutoff),
        runIds.length ? or(sql`${qualityAssessments.runId} is null`, inArray(qualityAssessments.runId, runIds)) : sql`${qualityAssessments.runId} is null`,
      )).orderBy(asc(qualityAssessments.issueId), asc(qualityAssessments.createdAt), asc(qualityAssessments.id)) : [];
      const dispositions = runIds.length ? await tx.select({
        id: statusDecisions.id, companyId: statusDecisions.companyId, issueId: statusDecisions.issueId,
        runId: statusDecisions.runId, assessmentId: statusDecisions.assessmentId,
        decisionVersion: statusDecisions.decisionVersion, policyVersion: statusDecisions.policyVersion,
        fromStatus: statusDecisions.fromStatus, toStatus: statusDecisions.toStatus,
        reasonCode: statusDecisions.reasonCode, applicationState: statusDecisions.applicationState,
        supersedesDecisionId: statusDecisions.supersedesDecisionId, appliedAt: statusDecisions.appliedAt,
        createdAt: statusDecisions.createdAt,
      }).from(statusDecisions).where(and(
        eq(statusDecisions.companyId, companyId), inArray(statusDecisions.issueId, issueIds),
        inArray(statusDecisions.runId, runIds), lte(statusDecisions.createdAt, cutoff),
      )).orderBy(asc(statusDecisions.issueId), asc(statusDecisions.decisionVersion), asc(statusDecisions.id)) : [];
      const artifacts = runIds.length ? await tx.select({
        companyId: nativeProviderArtifactReferences.companyId, artifactId: nativeProviderArtifactReferences.artifactId,
        runId: nativeProviderArtifactReferences.runId, backupId: nativeProviderArtifactReferences.backupId,
        closureDigest: nativeProviderArtifacts.closureDigest, status: nativeProviderArtifacts.status,
        createdAt: nativeProviderArtifactReferences.createdAt,
      }).from(nativeProviderArtifactReferences).innerJoin(nativeProviderArtifacts, and(
        eq(nativeProviderArtifacts.id, nativeProviderArtifactReferences.artifactId),
        eq(nativeProviderArtifacts.companyId, nativeProviderArtifactReferences.companyId),
      )).where(and(
        eq(nativeProviderArtifactReferences.companyId, companyId), inArray(nativeProviderArtifactReferences.runId, runIds),
        lte(nativeProviderArtifactReferences.createdAt, cutoff),
      )).orderBy(asc(nativeProviderArtifactReferences.runId), asc(nativeProviderArtifactReferences.artifactId)) : [];

      const files = {
        "tasks.ndjson": serializeTaskCohortRows(candidates.map(row => ({
          companyId: row.companyId, issueId: row.id, projectId: row.projectId,
          parentId: row.parentId && visibleIssueIds.has(row.parentId) ? row.parentId : null,
          status: row.status, createdAt: row.createdAt.toISOString(), startedAt: row.startedAt?.toISOString() ?? null,
          completedAt: row.completedAt?.toISOString() ?? null,
          assigneeAgentId: row.assigneeAgentId, assigneeUserId: row.assigneeUserId,
        }))),
        "attempts.ndjson": serializeTaskCohortRows(runRows.map(row => ({
          companyId: row.companyId, heartbeatRunId: row.id, issueId: row.issueId,
          retryOfRunId: row.retryOfRunId && visibleRunIds.has(row.retryOfRunId) ? row.retryOfRunId : null,
          taskLineage: row.taskLineageJson ? { version: row.taskLineageJson.version,
            pathIssueIds: row.taskLineageJson.pathIssueIds.filter(id => visibleIssueIds.has(id)) } : null,
          status: row.status, startedAt: row.startedAt?.toISOString() ?? null,
          finishedAt: row.finishedAt?.toISOString() ?? null, exitCode: row.exitCode,
          costAccountingPending: row.costAccountingPending,
        }))),
        "costs.ndjson": serializeTaskCohortRows(costs.map(({ row, accountedCostCents }) => {
          const attribution = projectTaskCohortCostAttribution({
            issueId: row.issueId,
            heartbeatRunId: row.heartbeatRunId,
            visibleIssueIds,
            visibleRunIssueIds: runIssueId,
          });
          const hideRunUsage = attribution.usageRedacted;
          return sourceCost(row, accountedCostCents, attribution.heartbeatRunId ? runPending.get(attribution.heartbeatRunId) ?? null : null,
            attribution.issueId, attribution.heartbeatRunId, attribution.attributionStatus, hideRunUsage);
        })),
        "dispositions.ndjson": serializeTaskCohortRows(dispositions.map(row => ({
          id: row.id, companyId: row.companyId, issueId: row.issueId, runId: row.runId,
          assessmentId: row.assessmentId, decisionVersion: row.decisionVersion, policyVersion: row.policyVersion,
          fromStatus: row.fromStatus, toStatus: row.toStatus, reasonCode: row.reasonCode,
          applicationState: row.applicationState, supersedesDecisionId: row.supersedesDecisionId,
          appliedAt: row.appliedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString(),
        }))),
        "approvals.ndjson": serializeTaskCohortRows(approvalRows.map(row => ({
          companyId: row.companyId, issueId: row.issueId, approvalId: row.id, type: row.type, status: row.status,
          requestedByAgentId: row.requestedByAgentId, requestedByUserId: row.requestedByUserId,
          decidedByUserId: row.decidedByUserId, decidedAt: row.decidedAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
        }))),
        "artifacts.ndjson": serializeTaskCohortRows(artifacts.map(row => ({
          companyId: row.companyId, artifactId: row.artifactId, runId: row.runId, backupId: row.backupId,
          closureDigest: row.closureDigest, status: row.status, createdAt: row.createdAt.toISOString(),
        }))),
        "assessments.ndjson": serializeTaskCohortRows(assessments.map(row => ({
          id: row.id, companyId: row.companyId, issueId: row.issueId, runId: row.runId,
          evidenceKey: row.evidenceKey, rubricKey: row.rubricKey, rubricVersion: row.rubricVersion,
          reviewerId: row.reviewerId, reviewerType: row.reviewerType, disposition: row.disposition,
          supersedesId: row.supersedesId, createdAt: row.createdAt.toISOString(),
        }))),
      };
      const manifest = buildTaskCohortManifest({ exportId, companyId, revision, from, to, cutoff, expiresAt, supersedesExportId, selection, files });
      await tx.insert(taskCohortExports).values({
        id: exportId, companyId, createdByUserId, cutoff, windowFrom: from, windowTo: to, selection,
        manifest, files, supersedesExportId, revision, issueIds, runIds, expiresAt,
      });
      await logActivity(tx as unknown as Db, {
        companyId, actorType: actorInfo.actorType, actorId: actorInfo.actorId, agentId: actorInfo.agentId, action: "company.task_export_created",
        entityType: "task_export", entityId: exportId,
        details: { schemaVersion: 1, taskCount: candidates.length, attemptCount: runRows.length },
      }, publications);
      return manifest;
    }, { isolationLevel: "repeatable read" });
    publications.forEach(publishActivity);
    res.status(201).json(created);
  });

  router.get("/:companyId/task-exports/:exportId", async (req, res) => {
    const companyId = req.params.companyId as string;
    await assertTaskCohortAnalysisAccess(db, req, companyId);
    const exportId = req.params.exportId as string;
    const snapshot = await db.select().from(taskCohortExports).where(and(
      eq(taskCohortExports.id, exportId), eq(taskCohortExports.companyId, companyId),
    )).limit(1).then(rows => rows[0]);
    if (!snapshot || snapshot.invalidated || snapshot.membershipCleared || snapshot.createdByUserId !== req.actor.userId) {
      throw notFound("Task export not found");
    }
    if (snapshot.expiresAt <= new Date()) {
      await db.update(taskCohortExports).set({ membershipCleared: true, issueIds: [], runIds: [], files: {} })
        .where(and(eq(taskCohortExports.id, exportId), eq(taskCohortExports.companyId, companyId)));
      throw notFound("Task export not found");
    }
    const actor = req.actor;
    const visibleIssues = snapshot.issueIds.length ? await db.select({ id: issues.id }).from(issues).where(and(
      eq(issues.companyId, companyId), inArray(issues.id, snapshot.issueIds), issueEvidenceReadSqlCondition(actor),
    )) : [];
    const visibleRuns = snapshot.runIds.length ? await db.select({ id: heartbeatRuns.id }).from(heartbeatRuns).where(and(
      eq(heartbeatRuns.companyId, companyId), inArray(heartbeatRuns.id, snapshot.runIds),
      heartbeatRunReadSqlCondition(db, actor, companyId, heartbeatRuns.id),
    )) : [];
    if (visibleIssues.length !== snapshot.issueIds.length || visibleRuns.length !== snapshot.runIds.length) {
      await db.update(taskCohortExports).set({ invalidated: true, membershipCleared: true, issueIds: [], runIds: [], files: {} })
        .where(and(eq(taskCohortExports.id, exportId), eq(taskCohortExports.companyId, companyId)));
      throw notFound("Task export not found");
    }
    res.json(snapshot.manifest);
  });

  router.get("/:companyId/task-exports/:exportId/files/:fileName", async (req, res) => {
    const companyId = req.params.companyId as string;
    await assertTaskCohortAnalysisAccess(db, req, companyId);
    const exportId = req.params.exportId as string;
    const fileName = req.params.fileName as TaskCohortExportFileName;
    if (!FILE_NAMES.has(fileName)) throw badRequest("Unknown task export file");
    const rawOffset = req.query.offset;
    const rawLimit = req.query.limit;
    const offset = rawOffset === undefined ? 0 : Number(rawOffset);
    const limit = rawLimit === undefined ? 100 : Number(rawLimit);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      throw badRequest("Task export pagination requires a nonnegative offset and a limit from 1 to 500");
    }
    const snapshot = await db.select().from(taskCohortExports).where(and(
      eq(taskCohortExports.id, exportId), eq(taskCohortExports.companyId, companyId),
    )).limit(1).then(rows => rows[0]);
    if (!snapshot || snapshot.invalidated || snapshot.membershipCleared) throw notFound("Task export not found");
    if (snapshot.createdByUserId !== req.actor.userId) throw notFound("Task export not found");
    if (snapshot.expiresAt <= new Date()) {
      await db.update(taskCohortExports).set({ membershipCleared: true, issueIds: [], runIds: [], files: {} })
        .where(and(eq(taskCohortExports.id, exportId), eq(taskCohortExports.companyId, companyId)));
      throw notFound("Task export not found");
    }
    const actor = req.actor;
    const visibleIssues = snapshot.issueIds.length ? await db.select({ id: issues.id }).from(issues).where(and(
      eq(issues.companyId, companyId), inArray(issues.id, snapshot.issueIds), issueEvidenceReadSqlCondition(actor),
    )) : [];
    const visibleRuns = snapshot.runIds.length ? await db.select({ id: heartbeatRuns.id }).from(heartbeatRuns).where(and(
      eq(heartbeatRuns.companyId, companyId), inArray(heartbeatRuns.id, snapshot.runIds),
      heartbeatRunReadSqlCondition(db, actor, companyId, heartbeatRuns.id),
    )) : [];
    if (visibleIssues.length !== snapshot.issueIds.length || visibleRuns.length !== snapshot.runIds.length) {
      await db.transaction(async tx => {
        await tx.update(taskCohortExports).set({ invalidated: true, membershipCleared: true, issueIds: [], runIds: [], files: {} })
          .where(and(eq(taskCohortExports.id, exportId), eq(taskCohortExports.companyId, companyId)));
      });
      throw notFound("Task export not found");
    }
    const file = snapshot.files[fileName];
    if (!file) throw notFound("Task export file not found");
    const page = taskCohortPage(file.content, offset, limit);
    const pageActor = getActorInfo(req);
    if (!pageActor.actorId) throw forbidden("Task cohort exports require authenticated board access");
    await db.insert(taskCohortExportPageAccess).values({
      companyId, exportId, userId: pageActor.actorId, fileName, pageOffset: offset, itemCount: page.rows.length,
    });
    res.json({ exportId, fileName, rows: page.rows, offset, nextOffset: page.nextOffset, rowCount: file.rowCount, sha256: file.sha256 });
  });

  return router;
}
