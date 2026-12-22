import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  activityLog, chatConversations, chatEndpoints, chatMessageLinks, chatPublications, createDb, ensurePostgresDatabase,
  getEmbeddedPostgresTestSupport, holdRestoredChatPublications, runDatabaseBackup, runDatabaseRestore,
  startEmbeddedPostgresTestDatabase, type Db,
} from "@groktopus/db";
import { CAPABILITIES } from "../services/chat-channels/provider-catalog.js";
import { createChatPublicationQueue } from "../services/chat-channels/publications/queue.js";
import { createChatPublicationWorker } from "../services/chat-channels/publications/worker.js";
import { createChatPublicationResolution } from "../services/chat-channels/publications/resolution.js";
import { createChatActivity } from "../services/chat-channels/activity.js";
import { chatCredentialMutationLease } from "../services/chat-credential-mutation-lease.js";
import { createChatMilestoneFixtures } from "./helpers/chat-milestone-fixtures.js";

type Publication = typeof chatPublications.$inferSelect;

function runCutoverCli(instanceHome: string, sourceUrl: string, args: string[], targetUrl?: string, inheritSourceUrl = false) {
  const repo = fileURLToPath(new URL("../../../", import.meta.url));
  return new Promise<{ exitCode: number | string | undefined; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, ["--import", join(repo, "cli/node_modules/tsx/dist/loader.mjs"), join(repo, "cli/src/index.ts"),
      "db:hold-restored-chat-publications", ...args], {
      cwd: instanceHome,
      env: { PATH: process.env.PATH, HOME: instanceHome, PROPRIO_HOME: instanceHome, PROPRIO_INSTANCE_ID: "default",
        PROPRIO_TELEMETRY_DISABLED: "1", PGDATABASE: new URL(sourceUrl).pathname.slice(1),
        ...(inheritSourceUrl ? { DATABASE_URL: sourceUrl } : {}),
        ...(targetUrl ? { RESTORE_DATABASE_URL: targetUrl } : {}) },
      timeout: 20_000,
    }, (error, stdout, stderr) => {
      const redact = (value: string) => [sourceUrl, targetUrl].reduce<string>((output, url) =>
        url ? output.replaceAll(url, "[database URL]") : output, value);
      resolve({ exitCode: error ? error.code ?? undefined : 0, stdout: redact(stdout), stderr: redact(stderr) });
    });
  });
}

async function startWorker(db: Db, scope: { endpointId: string; conversationId: string }, ledger: Array<{ id: string; text: string }>) {
  const [endpoint] = await db.select().from(chatEndpoints).where(eq(chatEndpoints.id, scope.endpointId));
  const [conversation] = await db.select().from(chatConversations).where(eq(chatConversations.id, scope.conversationId));
  const endpointRecord = async () => ({ endpoint, assignedAgentName: "Maya", connectionName: "Chat", applicationId: "test", credentialSecretRefs: [] });
  const withCredentialMutationLease = chatCredentialMutationLease(db);
  const teamsTransferProtocol = () => { throw new Error("Unexpected Teams file transfer"); };
  const worker = createChatPublicationWorker(db, {
    CAPABILITIES,
    endpointRecord,
    runtimeContextForRecord: () => ({ generation: 0, localEpoch: 0, credentialFingerprint: "test", version: "test" }),
    withCredentialMutationLease,
    ensureDurablePublicationTransport: async publication => publication,
    currentTaskControlPayload: async publication => publication.payload,
    claimPublicationTransportAuthorization: async () => ({ endpoint, conversation, authorizationActionId: null, preparedText: null }),
    authorizeRetainedChatSourcePublication: async () => true,
    postSafePublication: async ({ payload }) => {
      const message = { id: `provider-${ledger.length + 1}`, text: payload.text };
      ledger.push(message);
      return message;
    },
    tryProcessTeamsFilePublication: async () => false,
    settleGitHubAutomaticPublication: async () => false,
    hasCommittedTaskControlCompletion: async () => false,
    nonDirectDestinationAllowed: () => true,
    runOwnershipMilestoneSupersessionReason: async () => null,
    progressSupersededByFastResponse: async () => false,
    runProgressSupersededByPublishedInteraction: async () => false,
    closeProgressToReplace: async () => null,
    interactionResolutionPublicationToReplace: async () => null,
    interactionPromptPublicationToReplace: async () => null,
    runPublicationToReplace: async () => null,
    inboundWakePublicationToReplace: async () => null,
    taskStatusPublicationToReplace: async () => null,
    commitTaskControlCompletion: async () => {},
    receiptReactionCompletionRunId: async () => null,
    finalizePublicationFailure: async (_publication, error) => { throw error; },
    redactError: String,
    hasTelegramStopSubscription: async () => false,
    reserveTelegramPublicationDraft: async () => { throw new Error("Unexpected Telegram draft"); },
    processReceiptReaction: async () => {},
    recordSlackFileUploadReceipt: async () => { throw new Error("Unexpected file receipt"); },
    stageSlackFilePublicationSuccess: async () => { throw new Error("Unexpected file receipt"); },
    scheduleMessageProcessing: () => { throw new Error("Unexpected background work"); },
  });
  const queue = createChatPublicationQueue(db, {
    PUBLICATION_ENDPOINT_CONCURRENCY: 1,
    processSelectedPublication: worker.processSelectedPublication,
    publicationEndpointTasks: new Map(),
    teamsFileRetryAfter: new Map(),
    isShuttingDown: () => false,
    redactError: String,
    wakePublications: () => {},
    enqueueInboundWakeupPublications: async () => {},
    reconcileTerminalConfirmationActions: async () => 0,
    processPendingInteractionWakeups: async () => 0,
  });
  const resolution = createChatPublicationResolution(db, {
    endpointRecord, withCredentialMutationLease, teamsTransferProtocol,
    commitTaskControlCompletion: async () => {},
    processPendingPublications: () => queue.processPendingPublications(25, { scope: { ...scope, companyId: endpoint.companyId }, maintenance: false }),
    processProviderEffect: async () => { throw new Error("Unexpected provider effect"); },
  });
  const activity = createChatActivity(db, { endpointRecord, teamsTransferProtocol });
  return { ...queue, ...resolution, ...activity };
}

const support = await getEmbeddedPostgresTestSupport();
(support.supported ? describe : describe.skip)("outbound Slack publication after database restore", () => {
  it("does not resend a message already accepted after the backup", async () => {
    const source = await startEmbeddedPostgresTestDatabase("chat-restore-source-");
    const backupDir = await mkdtemp(join(tmpdir(), "chat-restore-backup-"));
    const db = createDb(source.connectionString);
    let restored: Db | undefined;
    const adminUrl = process.env.PROPRIO_TEST_POSTGRES_ADMIN_URL?.trim() || source.connectionString;
    const targetName = `chat_restore_${crypto.randomUUID().replaceAll("-", "")}`;
    const targetUrl = new URL(source.connectionString);
    targetUrl.pathname = `/${targetName}`;
    const admin = createDb(adminUrl);
    let targetCreated = false;
    try {
      const fixtures = createChatMilestoneFixtures(db);
      const scope = await fixtures.create();
      const otherEndpoint = await fixtures.create(scope.companyId);
      const otherCompany = await fixtures.create();
      const ledger: Array<{ id: string; text: string }> = [];
      const insertPublication = async (database: Db, text: string, patch: Partial<typeof chatPublications.$inferInsert> = {}) => {
        const [row] = await database.insert(chatPublications).values({
          companyId: scope.companyId, endpointId: scope.endpointId, conversationId: scope.conversationId,
          issueId: scope.issueId, idempotencyKey: `restore-test:${text}`, payload: { text }, ...patch,
        }).returning();
        return row;
      };
      const read = async (database: Db, id: Publication["id"]) =>
        (await database.select().from(chatPublications).where(eq(chatPublications.id, id)))[0];
      const pending = await insertPublication(db, "Before restore");
      const terminal = await insertPublication(db, "Already recorded", { state: "published", providerMessageId: "existing-receipt" });
      const unchangedEndpoint = await insertPublication(db, "Other endpoint", { ...otherEndpoint });
      const unchangedCompany = await insertPublication(db, "Other company", { ...otherCompany });
      const [heldConversation] = await db.insert(chatConversations).values({
        companyId: scope.companyId, endpointId: scope.endpointId, issueId: scope.issueId,
        externalConversationId: "held-conversation", externalThreadId: "held-thread", externalLabel: "Held thread",
      }).returning();
      const delayed = await insertPublication(db, "Unverified retry", {
        conversationId: heldConversation.id, state: "retry", attempts: 2, nextAttemptAt: new Date(Date.now() + 60_000),
      });
      const priorAttempt = await insertPublication(db, "Unverified streaming", {
        conversationId: heldConversation.id, state: "streaming", attempts: 1,
      });
      expect(pending).toMatchObject({ state: "pending", attempts: 0, providerMessageId: null });
      const archive = await runDatabaseBackup({
        connectionString: source.connectionString, backupDir, backupEngine: "javascript",
        retention: { dailyDays: 1, weeklyWeeks: 1, monthlyMonths: 1 },
      });
      const originalWorker = await startWorker(db, scope, ledger);
      await originalWorker.processPendingPublications(25, { scope, maintenance: false });
      expect(await read(db, pending.id)).toMatchObject({ state: "published", providerMessageId: "provider-1" });
      expect(ledger).toEqual([{ id: "provider-1", text: "Before restore" }]);

      expect(await ensurePostgresDatabase(adminUrl, targetName)).toBe("created");
      targetCreated = true;
      await runDatabaseRestore({ connectionString: targetUrl.toString(), backupFile: archive.backupFile });
      restored = createDb(targetUrl.toString());
      expect(await read(restored, pending.id)).toMatchObject({ state: "pending", attempts: 0, providerMessageId: null });
      await expect(restored.select().from(chatMessageLinks).where(eq(chatMessageLinks.publicationId, pending.id))).resolves.toEqual([]);
      const cutover = { companyId: scope.companyId, endpointId: scope.endpointId, restoreId: `a${crypto.randomUUID().slice(1)}` };
      await expect(holdRestoredChatPublications(restored, { ...cutover, companyId: otherCompany.companyId })).rejects.toThrow("not found in the selected company");
      const instancePath = join(backupDir, "instances", "default");
      await mkdir(instancePath, { recursive: true });
      await writeFile(join(instancePath, ".env"), `DATABASE_URL=${source.connectionString}\n`, { mode: 0o600 });
      const cli = (target?: string, inheritSourceUrl = false) => runCutoverCli(backupDir, source.connectionString, [
        "--company", cutover.companyId, "--endpoint", cutover.endpointId, "--restore-id", cutover.restoreId, "--confirm-offline",
      ], target, inheritSourceUrl);
      expect(await cli(undefined, true)).toEqual({ exitCode: 1, stderr: expect.stringContaining("Set RESTORE_DATABASE_URL explicitly"), stdout: "" });
      const denied = await cli();
      expect(denied).toEqual({ exitCode: 1, stderr: expect.stringContaining("Set RESTORE_DATABASE_URL explicitly"), stdout: "" });
      const unnamed = new URL(source.connectionString);
      unnamed.pathname = "/";
      expect(await cli(unnamed.toString())).toEqual({ exitCode: 1, stderr: expect.stringContaining("database name"), stdout: "" });
      const applied = await cli(targetUrl.toString(), true);
      expect(applied).toMatchObject({ exitCode: 0, stderr: "" });
      expect(JSON.parse(applied.stdout)).toEqual({ ...cutover, outcome: "held", heldCount: 3 });
      const repeats = await Promise.all([holdRestoredChatPublications(restored, cutover), holdRestoredChatPublications(restored, cutover)]);
      expect(repeats).toEqual([{ outcome: "already_held", heldCount: 3 }, { outcome: "already_held", heldCount: 3 }]);
      expect(await read(db, delayed.id)).toMatchObject({ state: "retry", attempts: 2 });
      expect(await read(db, priorAttempt.id)).toMatchObject({ state: "streaming", attempts: 1 });
      expect(await db.select().from(activityLog).where(eq(activityLog.action, "chat.publication_restore_cutover"))).toEqual([]);
      expect(await read(restored, terminal.id)).toMatchObject({ state: "published", providerMessageId: "existing-receipt" });
      expect(await read(restored, unchangedEndpoint.id)).toMatchObject({ state: "pending" });
      expect(await read(restored, unchangedCompany.id)).toMatchObject({ state: "pending" });
      expect(await read(restored, delayed.id)).toMatchObject({ state: "delivery_unknown", attempts: 2, nextAttemptAt: null });
      expect(await read(restored, priorAttempt.id)).toMatchObject({ state: "delivery_unknown", attempts: 1 });
      const restoredWorker = await startWorker(restored, scope, ledger);
      const drain = () => restoredWorker.processPendingPublications(25, { scope, maintenance: false });
      await expect(drain()).resolves.toBe(0);
      expect(await read(restored, pending.id)).toMatchObject({ state: "delivery_unknown", attempts: 0, providerMessageId: null });
      expect(await restoredWorker.listActivity(scope.endpointId)).toContainEqual(expect.objectContaining({
        id: pending.id, status: "delivery_unknown", replayable: false,
        detail: expect.stringMatching(/database restore.*connection operator.*connection Activity/),
        resolutionActions: ["mark_delivered", "retry_anyway", "cancel"],
      }));
      expect(await restored.select().from(activityLog).where(and(eq(activityLog.companyId, scope.companyId), eq(activityLog.action, "chat.publication_restore_cutover"))))
        .toEqual([expect.objectContaining({ entityId: scope.endpointId, details: expect.objectContaining({ restoreId: cutover.restoreId, heldCount: 3, owner: "connection_operator", nextAction: "check_provider_and_resolve_publication" }) })]);
      expect(ledger).toEqual([{ id: "provider-1", text: "Before restore" }]);

      const fresh = await insertPublication(restored, "After cutover");
      await expect(holdRestoredChatPublications(restored, { ...cutover, restoreId: cutover.restoreId.toUpperCase() })).resolves.toEqual({ outcome: "already_held", heldCount: 3 });
      expect(await read(restored, fresh.id)).toMatchObject({ state: "pending", attempts: 0 });
      await expect(drain()).resolves.toBe(0);
      // The connection operator confirms a match in the surviving provider
      // ledger, then uses existing resolution rather than asking for a resend.
      await restoredWorker.resolvePublication(scope.endpointId, pending.id, "mark_delivered", scope.userId);
      expect(await read(restored, pending.id)).toMatchObject({ state: "published", attempts: 0 });
      expect(await read(restored, fresh.id)).toMatchObject({ state: "published", providerMessageId: "provider-2" });
      expect(await read(restored, delayed.id)).toMatchObject({ state: "delivery_unknown" });
      expect(ledger).toEqual([{ id: "provider-1", text: "Before restore" }, { id: "provider-2", text: "After cutover" }]);
    } finally {
      await restored?.$client.end({ timeout: 1 });
      if (targetCreated) await admin.$client`DROP DATABASE ${admin.$client(targetName)}`;
      await admin.$client.end({ timeout: 1 });
      await db.$client.end({ timeout: 1 });
      await source.cleanup();
      await rm(backupDir, { recursive: true, force: true });
    }
  }, 90_000);

  it("serializes fresh cutovers with the same ID under a repeatable-read default", async () => {
    const database = await startEmbeddedPostgresTestDatabase("chat-restore-isolation-");
    const admin = createDb(database.connectionString, { maxConnections: 1 });
    const databaseName = new URL(database.connectionString).pathname.slice(1);
    const db = createDb(database.connectionString, { maxConnections: 4 });
    try {
      await admin.$client`ALTER DATABASE ${admin.$client(databaseName)} SET default_transaction_isolation TO 'repeatable read'`;
      const [isolation] = await db.$client`SHOW default_transaction_isolation`;
      expect(isolation.default_transaction_isolation).toBe("repeatable read");
      const scope = await createChatMilestoneFixtures(db).create();
      const [pending] = await db.insert(chatPublications).values({
        companyId: scope.companyId, endpointId: scope.endpointId, conversationId: scope.conversationId,
        issueId: scope.issueId, idempotencyKey: "competing-restore", payload: { text: "Restored publication" },
      }).returning();
      const acquired = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const locker = db.transaction(async tx => {
        await tx.select({ id: chatEndpoints.id }).from(chatEndpoints).where(eq(chatEndpoints.id, scope.endpointId)).for("update");
        acquired.resolve();
        await release.promise;
      });
      locker.catch(acquired.reject);
      const cutover = { companyId: scope.companyId, endpointId: scope.endpointId, restoreId: crypto.randomUUID() };
      let results: Promise<PromiseSettledResult<Awaited<ReturnType<typeof holdRestoredChatPublications>>>[]> | undefined;
      try {
        await acquired.promise;
        results = Promise.allSettled([holdRestoredChatPublications(db, cutover), holdRestoredChatPublications(db, cutover)]);
        // Both attempts must reach the locked endpoint before either can find
        // the restore receipt. A sequential replay does not test the snapshot.
        await vi.waitFor(async () => {
          const [row] = await admin.$client`select count(*)::int as blocked from pg_stat_activity
            where datname = ${databaseName} and wait_event_type = 'Lock' and query like 'select%chat_endpoints%for update'`;
          expect(row.blocked).toBe(2);
        }, { timeout: 5_000 });
      } finally {
        release.resolve();
        await locker;
        await results;
      }
      expect(await results).toEqual(expect.arrayContaining([
        { status: "fulfilled", value: { outcome: "held", heldCount: 1 } },
        { status: "fulfilled", value: { outcome: "already_held", heldCount: 1 } },
      ]));
      expect(await db.select({ state: chatPublications.state }).from(chatPublications).where(eq(chatPublications.id, pending.id)))
        .toEqual([{ state: "delivery_unknown" }]);
      expect(await db.select().from(activityLog).where(eq(activityLog.action, "chat.publication_restore_cutover"))).toHaveLength(1);
    } finally {
      await db.$client.end({ timeout: 1 });
      await admin.$client.end({ timeout: 1 });
      await database.cleanup();
    }
  }, 60_000);
});
