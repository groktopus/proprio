import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { applyPendingMigrations } from "./client.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./test-embedded-postgres.js";

const migrationFile = "0521_jazzy_natasha_romanoff.sql";
const migrationSql = await readFile(new URL(`./migrations/${migrationFile}`, import.meta.url), "utf8");
const migrationHash = createHash("sha256").update(migrationSql).digest("hex");
const managedGrantMigrationSql = await readFile(new URL("./migrations/0522_aromatic_firestar.sql", import.meta.url), "utf8");
const managedGrantMigrationHash = createHash("sha256").update(managedGrantMigrationSql).digest("hex");
const cleanups: Array<() => Promise<void>> = [];
const support = await getEmbeddedPostgresTestSupport();
const describePostgres = support.supported ? describe : describe.skip;

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

describePostgres("GitHub installation migration", () => {
  it("replays the installation and dependent agent-grant migrations with an active attempt", async () => {
    const database = await startEmbeddedPostgresTestDatabase("proprio-github-installation-migration-");
    cleanups.push(database.cleanup);
    const sql = postgres(database.connectionString, { max: 1, onnotice: () => {} });
    cleanups.push(async () => sql.end());

    const companyId = randomUUID();
    const attemptId = randomUUID();
    const userId = "installation-migration-user";
    await sql`INSERT INTO companies (id, name) VALUES (${companyId}, 'GitHub installation migration')`;
    await sql.begin(async tx => {
      await tx`DELETE FROM drizzle.__drizzle_migrations WHERE hash = ${migrationHash}`;
      await tx`DELETE FROM drizzle.__drizzle_migrations WHERE hash = ${managedGrantMigrationHash}`;
      await tx`DROP TABLE github_device_agent_grants`;
      await tx`DROP TABLE github_device_installations`;
      await tx`ALTER TABLE github_device_authorizations DROP CONSTRAINT github_device_auth_state_ck`;
      await tx`ALTER TABLE github_device_authorizations ALTER COLUMN repository SET NOT NULL`;
      await tx.unsafe(`ALTER TABLE github_device_authorizations ADD CONSTRAINT github_device_auth_state_ck CHECK (
        (status = 'pending' and user_code is not null and credential_material is not null and finished_at is null)
        or (status = 'awaiting_installation' and user_code is null and credential_material is not null and finished_at is null)
        or (status in ('completed', 'denied', 'expired', 'cancelled') and user_code is null and credential_material is null and finished_at is not null and poll_lease_id is null)
      )`);
      await tx`INSERT INTO github_device_authorizations (
        id, company_id, initiated_by_user_id, app_client_id, app_id, repository, user_code,
        credential_material, status, poll_interval_seconds, next_poll_at, expires_at
      ) VALUES (
        ${attemptId}, ${companyId}, ${userId}, 'legacy-client', '75', 'example-org/project', null,
        ${sql.json({ scheme: "migration-fixture" })}, 'awaiting_installation', 5, now(), now() + interval '10 minutes'
      )`;
    });

    await expect(applyPendingMigrations(database.connectionString)).resolves.toBeUndefined();
    const [row] = await sql`SELECT status, repository, credential_material FROM github_device_authorizations WHERE id = ${attemptId}`;
    expect(row).toMatchObject({ status: "awaiting_installation", repository: "example-org/project", credential_material: { scheme: "migration-fixture" } });
    const [installationTable] = await sql`SELECT to_regclass('github_device_installations') AS name`;
    expect(installationTable?.name).toBe("github_device_installations");
    const [agentGrantTable] = await sql`SELECT to_regclass('github_device_agent_grants') AS name`;
    expect(agentGrantTable?.name).toBe("github_device_agent_grants");

    const otherCompanyId = randomUUID();
    const otherAgentId = randomUUID();
    await sql`INSERT INTO companies (id, name, issue_prefix) VALUES (${otherCompanyId}, 'Unrelated company', 'OTH')`;
    await sql`INSERT INTO agents (id, company_id, name, lifecycle_state)
      VALUES (${otherAgentId}, ${otherCompanyId}, 'Unrelated agent', 'ready')`;
    await sql`INSERT INTO github_device_installations (
      company_id, app_id, installation_id, owner_id, owner_login, owner_type,
      repository_selection, authorized_by_user_id, authorized_at
    ) VALUES (
      ${companyId}, '75', '9001', 'owner-1', 'example-org', 'Organization',
      'selected', ${userId}, now()
    )`;
    await expect(sql`INSERT INTO github_device_agent_grants (
      company_id, agent_id, app_id, installation_id, installation_authorized_at, authorized_by_user_id
    ) VALUES (
      ${companyId}, ${otherAgentId}, '75', '9001', now(), ${userId}
    )`).rejects.toMatchObject({ code: "23503", constraint_name: "github_device_agent_grants_company_agent_fk" });
  }, 30_000);
});
