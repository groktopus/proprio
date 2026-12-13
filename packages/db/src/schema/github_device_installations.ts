import { pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";

/** A company-approved GitHub App installation, reusable across all of its repositories. */
export const githubDeviceInstallations = pgTable("github_device_installations", {
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  appId: text("app_id").notNull(),
  installationId: text("installation_id").notNull(),
  ownerId: text("owner_id").notNull(),
  ownerLogin: text("owner_login").notNull(),
  ownerType: text("owner_type", { enum: ["User", "Organization"] }).notNull(),
  repositorySelection: text("repository_selection", { enum: ["all", "selected"] }).notNull(),
  authorizedByUserId: text("authorized_by_user_id").notNull(),
  authorizedAt: timestamp("authorized_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.companyId, table.appId, table.installationId] }),
]);
