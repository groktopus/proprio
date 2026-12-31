import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { buffer } from "node:stream/consumers";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import {
  agents, assets, authUsers, companies, companyMemberships, createDb,
  issueAttachments, issueComments, issues,
  runDatabaseBackup, runDatabaseRestore, startEmbeddedPostgresTestDatabase, type Db,
} from "@groktopus/db";
import { readConfigFile } from "../config-file.js";
import { createLocalEncryptedCipher } from "../secrets/local-encrypted-provider.js";
import type { StoredSecretVersionMaterial } from "../secrets/types.js";
import { heartbeatService } from "../services/heartbeat.js";
import { verifyIdleDatabaseBackup } from "../services/idle-database-backup.js";
import { secretService } from "../services/secrets.js";
import { loadStorageConfig } from "../storage/config.js";
import { createLocalDiskStorageProvider } from "../storage/local-disk-provider.js";
import { drainHeartbeatRunsToQuiescence } from "./helpers/drain-heartbeat-runs.js";

function roleUrl(databaseUrl: URL, username: string, password: string) {
  const url = new URL(databaseUrl);
  url.username = username;
  url.password = password;
  return url.toString();
}

async function provisionRecoveryTarget(clusterUrl: string) {
  const provisioner = createDb(clusterUrl);
  try {
    await provisioner.$client`CREATE ROLE recovery_owner LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB PASSWORD 'recovery-fixture-owner'`;
    await provisioner.$client`CREATE ROLE recovery_runtime LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB PASSWORD 'recovery-fixture-runtime'`;
    await provisioner.$client`CREATE ROLE recovery_denied LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB PASSWORD 'recovery-fixture-denied'`;
    await provisioner.$client`CREATE DATABASE recovery_target OWNER recovery_owner ALLOW_CONNECTIONS false`;
    await provisioner.$client`REVOKE CONNECT ON DATABASE recovery_target FROM PUBLIC`;
    await provisioner.$client`ALTER DATABASE recovery_target ALLOW_CONNECTIONS true`;
  } finally {
    await provisioner.$client.end({ timeout: 1 });
  }
  const url = new URL(clusterUrl);
  url.pathname = "/recovery_target";
  return url;
}

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function fixtureDigests(custody: string) {
  const manifest: Record<string, string> = {};
  for (const directory of ["database", "instance"]) {
    for (const entry of await readdir(join(custody, directory), { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      const file = join(entry.parentPath, entry.name);
      if (!entry.isFile()) throw new Error(`Unsupported recovery fixture entry: ${relative(custody, file)}`);
      manifest[relative(custody, file)] = digest(await readFile(file));
    }
  }
  return manifest;
}

const keyProbe = "Proprio recovery fixture key check";

async function verifyFixtureKey(custody: string, keyCustody: string) {
  const material: StoredSecretVersionMaterial = JSON.parse(
    await readFile(join(custody, "instance", "key-verification.json"), "utf8"),
  );
  const previousKeyFile = process.env.PROPRIO_SECRETS_MASTER_KEY_FILE;
  vi.stubEnv("PROPRIO_SECRETS_MASTER_KEY_FILE", join(keyCustody, "master.key"));
  try {
    if (createLocalEncryptedCipher("read", { readOnly: true }).decrypt(material) === keyProbe) return;
  } catch {
    // Report the failed check without including provider errors or key data.
  } finally {
    vi.stubEnv("PROPRIO_SECRETS_MASTER_KEY_FILE", previousKeyFile);
  }
  throw new Error("Recovery fixture key verification failed");
}

async function restoreVerifiedFixture(custody: string, keyCustody: string, connectionString: string, archivePath: string) {
  const recorded: Record<string, string> = JSON.parse(await readFile(join(custody, "manifest.json"), "utf8"));
  const observed = await fixtureDigests(custody);
  for (const file of new Set([...Object.keys(recorded), ...Object.keys(observed)])) {
    if (recorded[file] !== observed[file]) throw new Error(`Recovery fixture manifest mismatch: ${file}`);
  }
  await verifyFixtureKey(custody, keyCustody);
  await runDatabaseRestore({ connectionString, backupFile: join(custody, archivePath) });
}

it.skipIf(process.env.PROPRIO_LINUX_RECOVERY_DRILL !== "1")("recovers an isolated Linux instance from its saved recovery set", async () => {
  expect(process.platform).toBe("linux");
  // The source and target must be separately owned clusters. Never accept a database URL.
  expect(process.env.PROPRIO_TEST_POSTGRES_ADMIN_URL).toBeUndefined();
  const root = await mkdtemp(join(tmpdir(), "proprio-linux-recovery-"));
  const primary = join(root, "primary");
  const custody = join(root, "custody");
  const keyCustody = join(root, "key-custody");
  const restoredHome = join(root, "target");
  const configure = (home: string) => {
    vi.stubEnv("PROPRIO_HOME", home);
    vi.stubEnv("PROPRIO_INSTANCE_ID", "default");
    vi.stubEnv("PROPRIO_CONFIG", join(home, "config.json"));
    vi.stubEnv("PROPRIO_SECRETS_MASTER_KEY", undefined);
    vi.stubEnv("PROPRIO_SECRETS_MASTER_KEY_FILE", join(home, "keys", "master.key"));
    vi.stubEnv("RUN_LOG_BASE_PATH", join(home, "run-logs"));
    vi.stubEnv("PROPRIO_AGENT_JWT_SECRET", "linux-recovery-fixture-jwt");
  };
  const storage = (home: string) => {
    const config = loadStorageConfig(readConfigFile(), { PROPRIO_STORAGE_LOCAL_DIR: join(home, "objects") });
    expect(config.storageProvider).toBe("local_disk");
    return createLocalDiskStorageProvider(config.storageLocalDiskBaseDir);
  };
  let source: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | undefined;
  let target: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | undefined;
  let sourceDb: Db | undefined;
  let restoreOwner: Db | undefined;
  let denied: Db | undefined;
  let recovered: Db | undefined;
  let heartbeat: ReturnType<typeof heartbeatService> | undefined;
  try {
    source = await startEmbeddedPostgresTestDatabase("proprio-recovery-primary-");
    sourceDb = createDb(source.connectionString);
    const db = sourceDb;
    configure(primary);
    await mkdir(join(primary, "workspace"), { recursive: true });
    execFileSync("git", ["init", "-q", join(primary, "workspace")], {
      env: { PATH: process.env.PATH, HOME: primary, GIT_CONFIG_NOSYSTEM: "1" },
    });
    await writeFile(join(primary, "config.json"), JSON.stringify({
      $meta: { version: 1, updatedAt: new Date().toISOString(), source: "configure" },
      database: { mode: "postgres" },
      logging: { mode: "file" },
      server: { serveUi: false },
      storage: { provider: "local_disk" },
      telemetry: { enabled: false },
    }), { mode: 0o600 });
    const workspaceMarker = "recovered workspace marker";
    await writeFile(join(primary, "workspace", "input.txt"), workspaceMarker);

    const userId = randomUUID();
    await db.insert(authUsers).values({
      id: userId, name: "Recovery owner", email: "recovery@example.test", createdAt: new Date(), updatedAt: new Date(),
    });
    const [company] = await db.insert(companies).values({
      name: "Recovery fixture", issuePrefix: "DRILL", requireBoardApprovalForNewAgents: false,
      defaultResponsibleUserId: userId,
    }).returning();
    await db.insert(companyMemberships).values({
      companyId: company.id, principalType: "user", principalId: userId, status: "active", membershipRole: "owner",
    });
    const adapterConfig = {
      command: process.execPath,
      cwd: join(primary, "workspace"),
      args: ["-e", "console.log(require('node:fs').readFileSync(process.argv[1], 'utf8'))", "input.txt"],
    };
    const [agent] = await db.insert(agents).values({
      companyId: company.id, name: "Recovery process agent", role: "engineer", status: "idle", adapterType: "process",
      adapterConfig,
    }).returning();
    const [issue] = await db.insert(issues).values({ companyId: company.id, title: "Recover task history" }).returning();
    const [comment] = await db.insert(issueComments).values({
      companyId: company.id, issueId: issue.id, authorType: "user", body: "Committed before capture",
    }).returning();
    const payload = Buffer.from([0x00, 0x11, 0xff, 0x7e]);
    const objectKey = `${company.id}/recovery/attachment.bin`;
    const contentType = "application/octet-stream";
    await storage(primary).putObject({ objectKey, body: payload, contentType, contentLength: payload.length });
    const [asset] = await db.insert(assets).values({
      companyId: company.id, provider: "local_disk", objectKey, contentType, byteSize: payload.length, sha256: digest(payload),
    }).returning();
    await db.insert(issueAttachments).values({ companyId: company.id, issueId: issue.id, issueCommentId: comment.id, assetId: asset.id });
    const secretValue = randomUUID();
    const secret = await secretService(db).create(company.id, {
      name: "Recovery secret", provider: "local_encrypted", value: secretValue,
    });
    const keyVerification = createLocalEncryptedCipher("read", { readOnly: true }).encrypt(keyProbe);
    // The dump omits ACLs. Model one explicit PUBLIC revocation that the
    // deployment's separate access manifest must put back.
    await db.$client.begin(async tx => {
      await tx`CREATE ROLE recovery_runtime NOLOGIN`;
      await tx`CREATE FUNCTION public.recovery_policy_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'`;
      await tx`REVOKE EXECUTE ON FUNCTION public.recovery_policy_probe() FROM PUBLIC`;
      await tx`GRANT EXECUTE ON FUNCTION public.recovery_policy_probe() TO recovery_runtime`;
    });
    const checkpoint = Date.now();
    const [sourcePolicy] = await db.$client`
      SELECT EXISTS (
        SELECT 1 FROM pg_proc routine
        CROSS JOIN LATERAL aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) permission
        WHERE routine.oid = 'public.recovery_policy_probe()'::regprocedure
          AND permission.grantee = 0 AND permission.privilege_type = 'EXECUTE'
      ) AS "publicExecute",
      has_function_privilege('recovery_runtime', 'public.recovery_policy_probe()', 'EXECUTE') AS "runtimeExecute"`;
    expect(sourcePolicy).toEqual({ publicExecute: false, runtimeExecute: true });

    // Writers remain quiescent until both the database and the filesystem copy are ready.
    const archive = await runDatabaseBackup({
      connectionString: source.connectionString, backupDir: join(custody, "database"),
      backupEngine: "pg_dump", verifyBeforePrune: verifyIdleDatabaseBackup,
      retention: { dailyDays: 1, weeklyWeeks: 1, monthlyMonths: 1 },
    });
    expect(archive).toMatchObject({ engine: "pg_dump", fallbackReason: null });
    const backupPublished = Date.now();
    await cp(primary, join(custody, "instance"), {
      recursive: true, preserveTimestamps: true, filter: source => source !== join(primary, "keys"),
    });
    await cp(join(primary, "keys"), keyCustody, { recursive: true, preserveTimestamps: true });
    await writeFile(join(custody, "instance", "routine-access-policy.json"), JSON.stringify(sourcePolicy), { mode: 0o600 });
    await writeFile(join(custody, "instance", "key-verification.json"), JSON.stringify(keyVerification), { mode: 0o600 });
    await writeFile(join(custody, "manifest.json"), JSON.stringify(await fixtureDigests(custody)), { mode: 0o600 });
    const [afterCapture] = await db.insert(issueComments).values({
      companyId: company.id, issueId: issue.id, authorType: "user", body: "Committed after capture",
    }).returning();
    const failedAt = Date.now();
    const recoveryStarted = performance.now();
    await db.$client.end({ timeout: 1 });
    sourceDb = undefined;
    await source.cleanup();
    source = undefined;
    await rm(primary, { recursive: true });

    target = await startEmbeddedPostgresTestDatabase("proprio-recovery-target-");
    const targetUrl = await provisionRecoveryTarget(target.connectionString);
    const ownerUrl = roleUrl(targetUrl, "recovery_owner", "recovery-fixture-owner");
    const deniedUrl = roleUrl(targetUrl, "recovery_denied", "recovery-fixture-denied");
    denied = createDb(deniedUrl);
    await expect(denied.$client`SELECT 1`).rejects.toMatchObject({
      code: "42501", message: expect.stringContaining('permission denied for database "recovery_target"'),
    });
    await denied.$client.end({ timeout: 1 });
    denied = undefined;

    restoreOwner = createDb(ownerUrl);
    expect(await restoreOwner.$client`
      SELECT roles.rolname, roles.rolsuper, roles.rolcreaterole, roles.rolcreatedb,
        pg_get_userbyid(databases.datdba) = current_user AS owns_database
      FROM pg_roles roles CROSS JOIN pg_database databases
      WHERE roles.rolname = current_user AND databases.datname = current_database()`).toEqual([
      { rolname: "recovery_owner", rolsuper: false, rolcreaterole: false, rolcreatedb: false, owns_database: true },
    ]);
    const archivePath = relative(custody, archive.backupFile);
    const damaged = join(root, "damaged-custody");
    await cp(custody, damaged, { recursive: true, preserveTimestamps: true });
    await rm(join(damaged, "instance", "workspace", "input.txt"));
    const assertEmptyTarget = async (db: Db) => {
      expect(await db.$client`
        SELECT to_regnamespace('drizzle') AS migration_schema, to_regclass('public.issues') AS restored_table`)
        .toEqual([{ migration_schema: null, restored_table: null }]);
    };
    await expect(restoreVerifiedFixture(damaged, keyCustody, ownerUrl, archivePath))
      .rejects.toThrow("Recovery fixture manifest mismatch: instance/workspace/input.txt");
    await assertEmptyTarget(restoreOwner);

    const rejectedKeyCustody = join(root, "rejected-key-custody");
    await mkdir(rejectedKeyCustody, { mode: 0o700 });
    const rejectedKeyFile = join(rejectedKeyCustody, "master.key");
    await expect(restoreVerifiedFixture(custody, rejectedKeyCustody, ownerUrl, archivePath))
      .rejects.toThrow("Recovery fixture key verification failed");
    await assertEmptyTarget(restoreOwner);
    await expect(stat(rejectedKeyFile)).rejects.toMatchObject({ code: "ENOENT" });

    const wrongKey = randomBytes(32).toString("base64");
    await writeFile(rejectedKeyFile, wrongKey, { mode: 0o600 });
    await expect(restoreVerifiedFixture(custody, rejectedKeyCustody, ownerUrl, archivePath))
      .rejects.toThrow("Recovery fixture key verification failed");
    await assertEmptyTarget(restoreOwner);
    expect(await readFile(rejectedKeyFile, "utf8") === wrongKey).toBe(true);

    await restoreVerifiedFixture(custody, keyCustody, ownerUrl, archivePath);
    await cp(join(custody, "instance"), restoredHome, { recursive: true, preserveTimestamps: true });
    await cp(keyCustody, join(restoredHome, "keys"), { recursive: true, preserveTimestamps: true });
    configure(restoredHome);
    const restoredPolicy: unknown = JSON.parse(await readFile(join(restoredHome, "routine-access-policy.json"), "utf8"));
    // This drill accepts one known routine policy and applies fixed statements.
    expect(restoredPolicy).toEqual({ publicExecute: false, runtimeExecute: true });
    await restoreOwner.$client.begin(async tx => {
      await tx`REVOKE EXECUTE ON FUNCTION public.recovery_policy_probe() FROM PUBLIC`;
      await tx`GRANT CONNECT ON DATABASE recovery_target TO recovery_runtime, recovery_denied`;
      await tx`GRANT USAGE ON SCHEMA public TO recovery_runtime, recovery_denied`;
      await tx`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO recovery_runtime`;
      await tx`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO recovery_runtime`;
      await tx`GRANT EXECUTE ON FUNCTION public.recovery_policy_probe() TO recovery_runtime`;
    });
    recovered = createDb(roleUrl(targetUrl, "recovery_runtime", "recovery-fixture-runtime"));
    denied = createDb(deniedUrl);
    expect(await recovered.$client`SELECT current_user AS role, current_database() AS database`).toEqual([
      { role: "recovery_runtime", database: "recovery_target" },
    ]);
    expect(await recovered.$client`SELECT public.recovery_policy_probe() AS result`).toEqual([{ result: 1 }]);
    expect(await denied.$client`SELECT current_user AS role`).toEqual([{ role: "recovery_denied" }]);
    await expect(denied.$client`SELECT public.recovery_policy_probe() AS result`).rejects.toMatchObject({
      code: "42501", message: expect.stringContaining("permission denied for function recovery_policy_probe"),
    });
    expect(readConfigFile()).toMatchObject({
      database: { mode: "postgres" }, server: { serveUi: false }, telemetry: { enabled: false },
    });
    expect(await recovered.select().from(issues).where(eq(issues.id, issue.id)))
      .toMatchObject([{ companyId: company.id, title: issue.title }]);
    expect(await recovered.select().from(issueComments).where(eq(issueComments.issueId, issue.id)))
      .toMatchObject([{ id: comment.id, body: comment.body }]);
    expect(await recovered.select().from(issueComments).where(eq(issueComments.id, afterCapture.id))).toEqual([]);
    const [attachment] = await recovered.select({ asset: assets }).from(issueAttachments)
      .innerJoin(assets, eq(assets.id, issueAttachments.assetId)).where(eq(issueAttachments.issueCommentId, comment.id));
    expect(attachment.asset).toMatchObject({ companyId: company.id, byteSize: payload.length, sha256: digest(payload) });
    const restoredObject = await storage(restoredHome).getObject({ objectKey: attachment.asset.objectKey });
    expect(await buffer(restoredObject.stream)).toEqual(payload);
    expect((await stat(join(restoredHome, "keys", "master.key"))).mode & 0o777).toBe(0o600);
    await expect(secretService(recovered).resolveSecretValue(company.id, secret.id, "latest")).resolves.toBe(secretValue);

    const workspaceInput = join(restoredHome, "workspace", "input.txt");
    expect(await readFile(workspaceInput, "utf8")).toBe(workspaceMarker);
    const [restoredAgent] = await recovered.select().from(agents).where(eq(agents.id, agent.id));
    expect(restoredAgent).toMatchObject({ companyId: company.id, adapterType: "process", adapterConfig });
    await recovered.update(agents).set({
      adapterConfig: { ...restoredAgent.adapterConfig, cwd: join(restoredHome, "workspace") },
    }).where(eq(agents.id, agent.id));
    heartbeat = heartbeatService(recovered);
    const run = await heartbeat.invoke(agent.id, "on_demand", {}, "manual");
    if (!run) throw new Error("Recovery agent run was not queued");
    await drainHeartbeatRunsToQuiescence(recovered, heartbeat);
    expect(await heartbeat.getRun(run.id)).toMatchObject({
      status: "succeeded", stdoutExcerpt: expect.stringContaining(workspaceMarker),
    });
    const log = await heartbeat.readLog(run.id);
    expect(log.content).toContain(workspaceMarker);
    const [version] = await recovered.$client`SHOW server_version`;
    console.info(JSON.stringify({
      engine: archive.engine,
      fallbackReason: archive.fallbackReason,
      postgresVersion: version.server_version,
      backupAgeMs: failedAt - backupPublished,
      recoveryPointMs: failedAt - checkpoint,
      recoveryTimeMs: Math.round(performance.now() - recoveryStarted),
    }));
  } finally {
    try {
      await heartbeat?.drainActiveRunExecutions();
    } finally {
      try {
        const clients = await Promise.allSettled([
          sourceDb?.$client.end({ timeout: 1 }), restoreOwner?.$client.end({ timeout: 1 }),
          recovered?.$client.end({ timeout: 1 }), denied?.$client.end({ timeout: 1 }),
        ]);
        for (const client of clients) if (client.status === "rejected") throw client.reason;
      } finally {
        try {
          const clusters = await Promise.allSettled([source?.cleanup(), target?.cleanup()]);
          for (const cluster of clusters) if (cluster.status === "rejected") throw cluster.reason;
        } finally {
          vi.unstubAllEnvs();
          await rm(root, { recursive: true, force: true });
        }
      }
    }
  }
}, 90_000);
