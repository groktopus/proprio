import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgPolicy, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";

export interface TaskCohortExportFile {
  content: string;
  rowCount: number;
  sha256: string;
}

/** Immutable, permission-revalidated task cohort exports. */
export const taskCohortExports = pgTable("task_cohort_exports", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  createdByUserId: text("created_by_user_id").notNull(),
  cutoff: timestamp("cutoff", { withTimezone: true }).notNull(),
  windowFrom: timestamp("window_from", { withTimezone: true }).notNull(),
  windowTo: timestamp("window_to", { withTimezone: true }).notNull(),
  selection: jsonb("selection").$type<Record<string, unknown>>().notNull(),
  manifest: jsonb("manifest").$type<Record<string, unknown>>().notNull(),
  files: jsonb("files").$type<Record<string, TaskCohortExportFile>>().notNull(),
  supersedesExportId: uuid("supersedes_export_id"),
  revision: integer("revision").notNull().default(1),
  issueIds: uuid("issue_ids").array().notNull(),
  runIds: uuid("run_ids").array().notNull(),
  invalidated: boolean("invalidated").notNull().default(false),
  membershipCleared: boolean("membership_cleared").notNull().default(false),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("task_cohort_exports_company_expiry_idx").on(table.companyId, table.expiresAt),
  index("task_cohort_exports_company_uncleared_expiry_idx").on(table.companyId, table.expiresAt, table.id)
    .where(sql`not ${table.membershipCleared}`),
  uniqueIndex("task_cohort_exports_supersedes_uq").on(table.supersedesExportId).where(sql`${table.supersedesExportId} is not null`),
]);

export const taskCohortExportPageAccess = pgTable("task_cohort_export_page_access", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  exportId: uuid("export_id").notNull(),
  userId: text("user_id").notNull(),
  fileName: text("file_name").notNull(),
  pageOffset: integer("page_offset").notNull(),
  itemCount: integer("item_count").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("task_cohort_export_page_access_company_export_idx").on(table.companyId, table.exportId, table.createdAt),
  pgPolicy("task_cohort_export_page_access_insert_only", {
    for: "insert",
    to: "public",
    withCheck: sql`true`,
  }),
]).enableRLS();
