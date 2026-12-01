import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { applyPendingMigrations } from "./client.js";
import { EMBEDDED_POSTGRES_TEST_TIMEOUT_MS, getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./test-embedded-postgres.js";

const migrationFile = "0517_mixed_liz_osborn.sql";
const migrationHash = createHash("sha256")
  .update(await readFile(new URL(`./migrations/${migrationFile}`, import.meta.url)))
  .digest("hex");
const support = await getEmbeddedPostgresTestSupport();
const describePostgres = support.supported ? describe : describe.skip;

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll("\"", "\"\"")}"`;
}

describePostgres("managed audit transition receipt migration", () => {
  it("revokes simulated default grants from a non-owner BYPASSRLS role", async () => {
    const database = await startEmbeddedPostgresTestDatabase("managed-audit-transition-receipts-");
    const sql = postgres(database.connectionString, { max: 1, onnotice: () => {} });
    const roleName = `managed_audit_receipt_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const role = quoteIdentifier(roleName);
    let ownerName = "";
    try {
      ownerName = (await sql`select current_user as name`)[0]!.name as string;
      const owner = quoteIdentifier(ownerName);
      await sql.unsafe(`create role ${role} nologin bypassrls`);
      await sql.unsafe(`grant usage on schema public to ${role}`);
      await sql.unsafe(`alter default privileges for role ${owner} in schema public grant all privileges on tables to ${role}`);

      await sql.unsafe(`drop table if exists ${quoteIdentifier("managed_audit_transition_receipts")}`);
      await sql`delete from drizzle.__drizzle_migrations where hash = ${migrationHash}`;
      await applyPendingMigrations(database.connectionString);

      const [privileges] = await sql<{ owner_select: boolean; role_select: boolean; role_insert: boolean; role_update: boolean; role_delete: boolean; role_truncate: boolean; role_references: boolean; role_trigger: boolean; role_select_grant: boolean; role_acl_entry: boolean }[]>`
        select
          has_table_privilege(current_user, relation.oid, 'select') as owner_select,
          has_table_privilege(${roleName}, relation.oid, 'select') as role_select,
          has_table_privilege(${roleName}, relation.oid, 'insert') as role_insert,
          has_table_privilege(${roleName}, relation.oid, 'update') as role_update,
          has_table_privilege(${roleName}, relation.oid, 'delete') as role_delete,
          has_table_privilege(${roleName}, relation.oid, 'truncate') as role_truncate,
          has_table_privilege(${roleName}, relation.oid, 'references') as role_references,
          has_table_privilege(${roleName}, relation.oid, 'trigger') as role_trigger,
          has_table_privilege(${roleName}, relation.oid, 'select with grant option') as role_select_grant,
          exists (
            select 1
            from aclexplode(coalesce(relation.relacl, acldefault('r', relation.relowner))) grant_entry
            where grant_entry.grantee = ${roleName}::regrole
          ) as role_acl_entry
        from pg_class relation
        where relation.oid = 'managed_audit_transition_receipts'::regclass`;
      expect(privileges).toEqual({
        owner_select: true,
        role_select: false,
        role_insert: false,
        role_update: false,
        role_delete: false,
        role_truncate: false,
        role_references: false,
        role_trigger: false,
        role_select_grant: false,
        role_acl_entry: false,
      });

      await sql.unsafe(`set role ${role}`);
      await expect(sql.unsafe(`select id from ${quoteIdentifier("managed_audit_transition_receipts")}`))
        .rejects.toMatchObject({ code: "42501" });
      await sql.unsafe("reset role");

      const [company] = await sql`insert into companies (name, issue_prefix) values ('Receipt privilege fixture', 'RPF') returning id`;
      await sql.unsafe(`alter role ${role} nobypassrls`);
      await sql.unsafe(`grant insert on table ${quoteIdentifier("managed_audit_transition_receipts")} to ${role}`);
      const [runtimePrivileges] = await sql<{ role_insert: boolean; role_insert_grant: boolean; role_select: boolean; role_update: boolean; role_delete: boolean; role_select_grant: boolean }[]>`
        select
          has_table_privilege(${roleName}, 'managed_audit_transition_receipts'::regclass, 'insert') as role_insert,
          has_table_privilege(${roleName}, 'managed_audit_transition_receipts'::regclass, 'insert with grant option') as role_insert_grant,
          has_table_privilege(${roleName}, 'managed_audit_transition_receipts'::regclass, 'select') as role_select,
          has_table_privilege(${roleName}, 'managed_audit_transition_receipts'::regclass, 'update') as role_update,
          has_table_privilege(${roleName}, 'managed_audit_transition_receipts'::regclass, 'delete') as role_delete,
          has_table_privilege(${roleName}, 'managed_audit_transition_receipts'::regclass, 'select with grant option') as role_select_grant`;
      expect(runtimePrivileges).toEqual({ role_insert: true, role_insert_grant: false, role_select: false, role_update: false, role_delete: false, role_select_grant: false });
      await sql.unsafe(`set role ${role}`);
      await sql`insert into managed_audit_transition_receipts (company_id, transition, actor_id, record_count, source)
        values (${company!.id}, 'company_exports_retired', 'runtime-fixture', 1, 'runtime-fixture')`;
      await expect(sql.unsafe(`select id from ${quoteIdentifier("managed_audit_transition_receipts")}`))
        .rejects.toMatchObject({ code: "42501" });
      await expect(sql.unsafe(`update ${quoteIdentifier("managed_audit_transition_receipts")} set source = 'forged'`))
        .rejects.toMatchObject({ code: "42501" });
      await expect(sql.unsafe(`delete from ${quoteIdentifier("managed_audit_transition_receipts")}`))
        .rejects.toMatchObject({ code: "42501" });
      await sql.unsafe("reset role");
    } finally {
      await sql.unsafe("reset role").catch(() => undefined);
      if (ownerName) {
        await sql.unsafe(`alter default privileges for role ${quoteIdentifier(ownerName)} in schema public revoke all privileges on tables from ${role}`).catch(() => undefined);
      }
      await sql.unsafe(`drop role if exists ${role}`).catch(() => undefined);
      await sql.end();
      await database.cleanup();
    }
  }, EMBEDDED_POSTGRES_TEST_TIMEOUT_MS);
});
