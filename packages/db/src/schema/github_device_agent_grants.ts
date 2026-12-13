import { foreignKey, pgTable, timestamp, uniqueIndex, uuid, boolean, text } from "drizzle-orm/pg-core";
import { agents } from "./agents.js";
import { companies } from "./companies.js";
import { githubDeviceInstallations } from "./github_device_installations.js";

/** Explicit agent permission to use one approved company installation. */
export const githubDeviceAgentGrants = pgTable("github_device_agent_grants", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  agentId: uuid("agent_id").notNull(),
  appId: text("app_id").notNull(),
  installationId: text("installation_id").notNull(),
  installationAuthorizedAt: timestamp("installation_authorized_at", { withTimezone: true }).notNull(),
  push: boolean("push").notNull().default(false),
  pullRequests: boolean("pull_requests").notNull().default(false),
  authorizedByUserId: text("authorized_by_user_id").notNull(),
  authorizedAt: timestamp("authorized_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("github_device_agent_grants_identity_uq").on(
    table.companyId, table.agentId, table.appId, table.installationId,
  ),
  foreignKey({
    columns: [table.companyId, table.appId, table.installationId],
    foreignColumns: [githubDeviceInstallations.companyId, githubDeviceInstallations.appId, githubDeviceInstallations.installationId],
    name: "github_device_agent_grants_installation_fk",
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.companyId, table.agentId],
    foreignColumns: [agents.companyId, agents.id],
    name: "github_device_agent_grants_company_agent_fk",
  }).onDelete("cascade"),
]);
