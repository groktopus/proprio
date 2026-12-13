import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";

export const githubDeviceAuthorizations = pgTable("github_device_authorizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  initiatedByUserId: text("initiated_by_user_id").notNull(),
  appClientId: text("app_client_id").notNull(),
  appId: text("app_id").notNull(),
  /** Retained for legacy rows; new attempts authorize an installation before selecting any project repository. */
  repository: text("repository"),
  userCode: text("user_code"),
  credentialMaterial: jsonb("credential_material").$type<Record<string, unknown>>(),
  status: text("status", {
    enum: ["pending", "awaiting_installation", "awaiting_installation_selection", "completed", "denied", "expired", "cancelled"],
  }).notNull().default("pending"),
  pollIntervalSeconds: integer("poll_interval_seconds").notNull(),
  nextPollAt: timestamp("next_poll_at", { withTimezone: true }).notNull(),
  pollLeaseId: uuid("poll_lease_id"),
  pollLeaseExpiresAt: timestamp("poll_lease_expires_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (table) => [
  index("github_device_auth_company_user_idx").on(table.companyId, table.initiatedByUserId, table.createdAt),
  index("github_device_auth_expiry_idx").on(table.expiresAt).where(sql`${table.finishedAt} is null`),
  check("github_device_auth_positive_interval_ck", sql`${table.pollIntervalSeconds} > 0`),
  check("github_device_auth_lease_pair_ck", sql`(${table.pollLeaseId} is null) = (${table.pollLeaseExpiresAt} is null)`),
  check("github_device_auth_state_ck", sql`
    (${table.status} = 'pending'
      and ${table.userCode} is not null and ${table.credentialMaterial} is not null and ${table.finishedAt} is null)
    or (${table.status} = 'awaiting_installation'
      and ${table.userCode} is null and ${table.credentialMaterial} is not null and ${table.finishedAt} is null)
    or (${table.status} = 'awaiting_installation_selection'
      and ${table.userCode} is null and ${table.credentialMaterial} is not null and ${table.finishedAt} is null)
    or (${table.status} in ('completed', 'denied', 'expired', 'cancelled')
      and ${table.userCode} is null and ${table.credentialMaterial} is null
      and ${table.finishedAt} is not null and ${table.pollLeaseId} is null)
  `),
]);
