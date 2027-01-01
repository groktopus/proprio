import { foreignKey, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { QualityCriterion, QualityDisposition, QualityEvidence } from "@groktopus/shared";
import { companies } from "./companies.js";
import { issues } from "./issues.js";

export const qualityAssessments = pgTable("quality_assessments", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  issueId: uuid("issue_id").notNull(),
  runId: uuid("run_id"),
  evidenceKey: text("evidence_key").notNull(),
  evidence: jsonb("evidence").$type<QualityEvidence>().notNull(),
  rubricKey: text("rubric_key").notNull(),
  rubricVersion: text("rubric_version").notNull(),
  reviewerId: text("reviewer_id").notNull(),
  reviewerType: text("reviewer_type").$type<"user" | "agent">().notNull(),
  disposition: text("disposition").$type<QualityDisposition>().notNull(),
  criteria: jsonb("criteria").$type<QualityCriterion[]>().notNull(),
  supersedesId: uuid("supersedes_id"),
  submissionKey: uuid("submission_key").notNull(),
  submissionHash: text("submission_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => ({
  taskOwner: foreignKey({
    columns: [table.companyId, table.issueId],
    foreignColumns: [issues.companyId, issues.id],
    name: "quality_assessments_task_owner_fk",
  }).onDelete("cascade"),
  issueHistory: index("quality_assessments_issue_history_idx").on(table.companyId, table.issueId, table.createdAt, table.id),
  submission: uniqueIndex("quality_assessments_submission_uq")
    .on(table.companyId, table.issueId, table.reviewerType, table.reviewerId, table.submissionKey),
  correction: uniqueIndex("quality_assessments_supersedes_uq").on(table.supersedesId),
}));
