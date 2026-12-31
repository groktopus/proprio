import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  agents, applyPendingMigrations, authUsers, checkpointDb, closeCheckpointDb, closeFileStorageDb, closeLivenessDb,
  companies, companyMemberships, createDb,
  databaseConnectionBudget, dedicatedDbConnectionStats, ensurePostgresDatabase, inspectMigrations, livenessDb,
  startEmbeddedPostgresTestDatabase, withDedicatedDbConnection, type Db,
} from "@groktopus/db";
import { expect, it, vi } from "vitest";
import { readDatabaseSessionReport } from "../services/database-session-waits.js";
import { heartbeatService } from "../services/heartbeat.js";
import { drainHeartbeatRunsToQuiescence } from "./helpers/drain-heartbeat-runs.js";

const migrationTag = "0522_aromatic_firestar";
const migrationFile = `${migrationTag}.sql`;

async function applyPredecessorMigrations(home: string, connectionString: string) {
  const source = fileURLToPath(new URL("../../../packages/db", import.meta.url));
  const staged = join(home, "predecessor-db-package");
  await mkdir(staged);
  await cp(join(source, "package.json"), join(staged, "package.json"));
  await cp(join(source, "src"), join(staged, "src"), { recursive: true });
  await symlink(join(source, "node_modules"), join(staged, "node_modules"), "dir");
  const journalPath = join(staged, "src", "migrations", "meta", "_journal.json");
  const journal: { entries: { tag: string }[] } = JSON.parse(await readFile(journalPath, "utf8"));
  expect(journal.entries.at(-1)?.tag).toBe(migrationTag);
  expect(journal.entries.at(-2)?.tag).toBe("0521_jazzy_natasha_romanoff");
  journal.entries.pop();
  await writeFile(journalPath, JSON.stringify(journal));
  await rm(join(staged, "src", "migrations", migrationFile));
  const loader = join(source, "node_modules", "tsx", "dist", "loader.mjs");
  const client = pathToFileURL(join(staged, "src", "client.ts"));
  // Run the normal migrator in a private copy with only the predecessor journal.
  await promisify(execFile)(process.execPath, [
    "--import", loader, "--input-type=module", "-e",
    "const db = await import(process.argv[1]); await db.applyPendingMigrations(process.env.DATABASE_URL);",
    client.href,
  ], {
    cwd: staged, env: { PATH: process.env.PATH, HOME: home, DATABASE_URL: connectionString }, timeout: 30_000,
  });
}
const pool = { maxConnections: 2, dedicatedConnectionMax: 1, dedicatedConnectionWaitMs: 200, idleTimeoutSeconds: 0 };
const agentProgram = `
const fs = require("node:fs");
const [started, release] = process.argv.slice(1);
fs.writeFileSync(started, "started");
const timer = setInterval(() => {
  if (!fs.existsSync(release)) return;
  clearInterval(timer);
  console.log("completed overlap fixture");
}, 20);
setTimeout(() => process.exit(1), 20000).unref();
`;

async function snapshot(observer: Db) {
  const [row] = await observer.$client<{
    version: string; maxConnections: number; reservedConnections: number; superuserReservedConnections: number;
    backends: number; longTransactions: number; databaseBytes: string;
  }[]>`
    SELECT
      current_setting('server_version') AS version,
      current_setting('max_connections')::int AS "maxConnections",
      current_setting('reserved_connections')::int AS "reservedConnections",
      current_setting('superuser_reserved_connections')::int AS "superuserReservedConnections",
      (SELECT count(*)::int FROM pg_stat_activity WHERE backend_type = 'client backend') AS backends,
      (SELECT count(*)::int FROM pg_stat_activity WHERE backend_type = 'client backend'
        AND xact_start < clock_timestamp() - interval '30 seconds') AS "longTransactions",
      pg_database_size(current_database())::text AS "databaseBytes"`;
  const headroom = row.maxConnections - row.reservedConnections - row.superuserReservedConnections - row.backends;
  return { ...row, headroom };
}

async function closeOwner(db: Db) {
  await Promise.all([
    db.$client.end({ timeout: 1 }), closeLivenessDb(db, 1),
    closeCheckpointDb(db, 1), closeFileStorageDb(db, 1),
  ]);
}

async function measureOverlap(home: string, connectionString: string) {
  const owningDb = (applicationName: string) => createDb(connectionString, { ...pool, applicationName });
  const observer = createDb(connectionString, { maxConnections: 1, applicationName: "fixture-observer" });
  const outgoing = owningDb("fixture-outgoing");
  const incoming = owningDb("fixture-incoming");
  const outgoingRelease = join(home, "release-old");
  const incomingRelease = join(home, "release-new");
  const unlock = Promise.withResolvers<void>();
  const releaseDedicated = Promise.withResolvers<void>();
  const work: Promise<unknown>[] = [];
  const tracked = <T>(operation: Promise<T>) => {
    work.push(operation);
    void operation.catch(() => {});
    return operation;
  };
  let previousHeartbeat: ReturnType<typeof heartbeatService> | undefined;
  let replacementHeartbeat: ReturnType<typeof heartbeatService> | undefined;
  vi.stubEnv("PROPRIO_HOME", home);
  vi.stubEnv("PROPRIO_INSTANCE_ID", "default");
  vi.stubEnv("PROPRIO_AGENT_JWT_SECRET", "rolling-overlap-fixture");
  vi.stubEnv("RUN_LOG_BASE_PATH", join(home, "run-logs"));
  try {
    execFileSync("git", ["init", "-q", home], { env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" } });
    const userId = randomUUID();
    await observer.insert(authUsers).values({
      id: userId, name: "Fixture owner", email: "overlap@example.test", createdAt: new Date(), updatedAt: new Date(),
    });
    const [company] = await observer.insert(companies).values({
      name: "Overlap fixture", issuePrefix: "OVL", defaultResponsibleUserId: userId,
    }).returning();
    await observer.insert(companyMemberships).values({
      companyId: company.id, principalType: "user", principalId: userId, status: "active", membershipRole: "owner",
    });
    const addAgent = async (name: string, started: string, released: string) => {
      const [agent] = await observer.insert(agents).values({
        companyId: company.id, name, status: "idle", adapterType: "process",
        adapterConfig: { command: process.execPath, cwd: home, args: ["-e", agentProgram, started, released] },
      }).returning();
      return agent.id;
    };
    const oldStarted = join(home, "started-old");
    const newStarted = join(home, "started-new");
    const oldAgent = await addAgent("Outgoing fixture", oldStarted, outgoingRelease);
    const newAgent = await addAgent("Incoming fixture", newStarted, incomingRelease);

    previousHeartbeat = heartbeatService(outgoing);
    const oldRun = await previousHeartbeat.invoke(oldAgent, "on_demand", {}, "manual");
    if (!oldRun) throw new Error("Outgoing agent run was not queued");
    await expect.poll(() => existsSync(oldStarted), { timeout: 8000 }).toBe(true);

    const pinOld = Promise.withResolvers<void>();
    const oldTransaction = tracked(outgoing.$client.begin(async tx => {
      await tx`LOCK TABLE agents IN ROW EXCLUSIVE MODE`;
      pinOld.resolve();
      await unlock.promise;
    }));
    void oldTransaction.catch(pinOld.reject);
    await pinOld.promise;
    const oldDedicated = Promise.withResolvers<void>();
    const pinDedicated = (db: Db, ready: PromiseWithResolvers<void>) => {
      const pin = tracked(withDedicatedDbConnection(db, async leased => {
        await leased.$client`SELECT 1`;
        ready.resolve();
        await releaseDedicated.promise;
      }));
      void pin.catch(ready.reject);
    };
    pinDedicated(outgoing, oldDedicated);
    await oldDedicated.promise;
    await checkpointDb(outgoing).$client`SELECT 1`;
    await readDatabaseSessionReport(observer);
    const steady = await snapshot(observer);
    const floor = steady.headroom - 3;
    const belowHeadroomFloor = (reading: Awaited<ReturnType<typeof snapshot>>) => reading.headroom < floor;
    expect(belowHeadroomFloor(steady)).toBe(false);

    await Promise.all([
      incoming.$client`SELECT 1`,
      livenessDb(incoming).$client`SELECT 1`,
      checkpointDb(incoming).$client`SELECT 1`,
    ]);
    const newDedicated = Promise.withResolvers<void>();
    pinDedicated(incoming, newDedicated);
    await newDedicated.promise;
    const timed = performance.now();
    let dedicatedQueueMs = 0;
    const overLimitReady = Promise.withResolvers<void>();
    const overLimit = tracked(withDedicatedDbConnection(incoming, async leased => {
      dedicatedQueueMs = Math.round(performance.now() - timed);
      await leased.$client`SELECT 1`;
      overLimitReady.resolve();
      await releaseDedicated.promise;
    }));
    void overLimit.catch(overLimitReady.reject);
    await overLimitReady.promise;
    expect(dedicatedDbConnectionStats(incoming)).toMatchObject({
      limit: 1, queued: 1, peakInUse: 2, overLimit: 1, nestedOverLimit: 0,
    });

    const migrationUrl = new URL(connectionString);
    migrationUrl.searchParams.set("application_name", "fixture-migration");
    const migration = tracked(applyPendingMigrations(migrationUrl.toString()));
    let report = await readDatabaseSessionReport(observer);
    await expect.poll(async () => {
      report = await readDatabaseSessionReport(observer);
      return report.waits.some(wait => wait.applicationName === "fixture-migration" && wait.blockedBy.length > 0);
    }).toBe(true);
    const overlap = await snapshot(observer);
    expect(overlap.backends).toBeGreaterThan(steady.backends);
    expect(belowHeadroomFloor(overlap)).toBe(true);
    expect(await previousHeartbeat.getRun(oldRun.id)).toMatchObject({ status: "running" });

    unlock.resolve();
    await oldTransaction;
    await migration;
    expect(await inspectMigrations(connectionString)).toMatchObject({ status: "upToDate" });

    replacementHeartbeat = heartbeatService(incoming);
    const newRun = await replacementHeartbeat.invoke(newAgent, "on_demand", {}, "manual");
    if (!newRun) throw new Error("Incoming agent run was not queued");
    await expect.poll(() => existsSync(newStarted), { timeout: 8000 }).toBe(true);
    const bothRunning = await snapshot(observer);
    await Promise.all([writeFile(outgoingRelease, ""), writeFile(incomingRelease, "")]);
    await drainHeartbeatRunsToQuiescence(incoming, replacementHeartbeat);
    expect(await previousHeartbeat.getRun(oldRun.id)).toMatchObject({
      status: "succeeded", stdoutExcerpt: expect.stringContaining("completed overlap fixture"),
    });
    releaseDedicated.resolve();
    await Promise.all(work);
    const beforeOutgoingClose = await snapshot(observer);
    expect(belowHeadroomFloor(beforeOutgoingClose)).toBe(true);
    await closeOwner(outgoing);
    const cleared = await snapshot(observer);
    expect(belowHeadroomFloor(cleared)).toBe(false);
    expect(await replacementHeartbeat.getRun(newRun.id)).toMatchObject({
      status: "succeeded", stdoutExcerpt: expect.stringContaining("completed overlap fixture"),
    });
    console.info(JSON.stringify({
      pool, ownerBudget: databaseConnectionBudget(pool), headroomFloor: floor,
      steady, overlap, bothRunning, beforeOutgoingClose, cleared, dedicatedQueueMs, dedicated: dedicatedDbConnectionStats(incoming),
      migrationWaits: report.waits.filter(wait => wait.applicationName === "fixture-migration").map(wait => ({
        waitEventType: wait.waitEventType, waitEvent: wait.waitEvent, blockers: wait.blockedBy.length,
        transactionSeconds: wait.transactionSeconds,
      })),
      applicationSessions: report.sessions,
    }));
  } finally {
    unlock.resolve();
    releaseDedicated.resolve();
    try {
      await Promise.all([writeFile(outgoingRelease, ""), writeFile(incomingRelease, "")]);
      await Promise.allSettled(work);
      await Promise.allSettled([previousHeartbeat?.drainActiveRunExecutions(), replacementHeartbeat?.drainActiveRunExecutions()]);
    } finally {
      try {
        const pools = await Promise.allSettled([closeOwner(outgoing), closeOwner(incoming), closeOwner(observer)]);
        for (const pool of pools) if (pool.status === "rejected") throw pool.reason;
      } finally {
        vi.unstubAllEnvs();
      }
    }
  }
}

it.skipIf(process.env.PROPRIO_LINUX_ROLLING_OVERLAP !== "1")("measures database connections during controller-role overlap and a pending migration", async () => {
  expect(process.platform).toBe("linux");
  expect(process.env.PROPRIO_TEST_POSTGRES_ADMIN_URL).toBeUndefined();
  const home = await mkdtemp(join(tmpdir(), "proprio-rolling-overlap-"));
  try {
    const database = await startEmbeddedPostgresTestDatabase("proprio-rolling-overlap-db-");
    try {
      const target = new URL(database.connectionString);
      target.pathname = "/rolling_overlap";
      expect(await ensurePostgresDatabase(database.connectionString, "rolling_overlap")).toBe("created");
      const connectionString = target.toString();
      await applyPredecessorMigrations(home, connectionString);
      expect(await inspectMigrations(connectionString)).toMatchObject({
        status: "needsMigrations", pendingMigrations: [migrationFile],
      });
      await measureOverlap(home, connectionString);
    } finally {
      await database.cleanup();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 90_000);
