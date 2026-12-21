import { pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";

/** Legacy per-repository records retained for existing draft deployments; new approvals live at installation scope. */
export const githubDeviceRepositoryBindings = pgTable("github_device_repository_bindings", {
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  appId: text("app_id").notNull(),
  repository: text("repository").notNull(),
  repositoryId: text("repository_id").notNull(),
  installationId: text("installation_id").notNull(),
  ownerId: text("owner_id").notNull(),
  authorizedByUserId: text("authorized_by_user_id").notNull(),
  authorizedAt: timestamp("authorized_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.companyId, table.appId, table.repositoryId] }),
]);
