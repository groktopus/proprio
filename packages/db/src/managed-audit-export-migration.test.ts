import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { applyPendingMigrations } from "./client.js";
import {
  EMBEDDED_POSTGRES_TEST_TIMEOUT_MS,
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./test-embedded-postgres.js";

const support = await getEmbeddedPostgresTestSupport();
const describePostgres = support.supported ? describe : describe.skip;
const migrationFile = "0519_fantastic_raza.sql";
const migrationHash = async () => createHash("sha256").update(
  await readFile(new URL(`./migrations/${migrationFile}`, import.meta.url), "utf8"),
).digest("hex");

describePostgres("managed audit export migration replay", () => {
  it("applies from 0518 and recovers when the schema is partially applied before replay", async () => {
    const database = await startEmbeddedPostgresTestDatabase("proprio-managed-audit-migration-");
    const sql = postgres(database.connectionString, { max: 1, onnotice: () => {} });
    const hash = await migrationHash();
    const indexName = "managed_audit_exports_company_uncleared_expiry_idx";

    try {
      // Return the fully bootstrapped fixture to the exact 0518 shape. This
      // keeps the test independent of a second migration runner while proving
      // the generated 0519 applies from its recorded predecessor.
      await sql`DELETE FROM drizzle.__drizzle_migrations WHERE hash = ${hash}`;
      await sql.unsafe(`DROP INDEX IF EXISTS public.${indexName}`);
      await sql.unsafe('ALTER TABLE "managed_audit_exports" DROP COLUMN IF EXISTS "membership_cleared"');
      expect(await sql`
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'managed_audit_exports' AND column_name = 'membership_cleared'
      `).toEqual([]);

      await applyPendingMigrations(database.connectionString);
      const [column] = await sql`
        SELECT column_default, is_nullable
        FROM information_schema.columns
        WHERE table_name = 'managed_audit_exports' AND column_name = 'membership_cleared'
      `;
      expect(column).toEqual({ column_default: "false", is_nullable: "NO" });
      const [index] = await sql`
        SELECT indexname, indexdef
        FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = ${indexName}
      `;
      expect(index?.indexname).toBe(indexName);
      expect(index?.indexdef).toContain("(company_id, expires_at, id)");
      expect(index?.indexdef).toContain('NOT membership_cleared');
      expect(await sql`SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations WHERE hash = ${hash}`)
        .toEqual([{ count: 1 }]);

      // Simulate a process stopping after the column statement but before the
      // index statement/history write. Idempotent SQL and the migration lock
      // must make concurrent retries converge on one valid schema/history row.
      await sql`DELETE FROM drizzle.__drizzle_migrations WHERE hash = ${hash}`;
      await sql.unsafe(`DROP INDEX IF EXISTS public.${indexName}`);
      await Promise.all([
        applyPendingMigrations(database.connectionString),
        applyPendingMigrations(database.connectionString),
      ]);
      const [replayedIndex] = await sql`
        SELECT i.indisvalid, pg_get_indexdef(i.indexrelid) AS definition
        FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ${indexName}
      `;
      expect(replayedIndex?.indisvalid).toBe(true);
      expect(replayedIndex?.definition).toContain('membership_cleared');
      expect(await sql`SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations WHERE hash = ${hash}`)
        .toEqual([{ count: 1 }]);
    } finally {
      await sql.end();
      await database.cleanup();
    }
  }, EMBEDDED_POSTGRES_TEST_TIMEOUT_MS);
});
