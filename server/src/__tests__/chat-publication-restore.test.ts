import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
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
    const adminUrl = new URL(source.connectionString);
    adminUrl.pathname = "/postgres";
    const targetName = `chat_restore_${crypto.randomUUID().replaceAll("-", "")}`;
    const targetUrl = new URL(source.connectionString);
    targetUrl.pathname = `/${targetName}`;
    const admin = createDb(adminUrl.toString());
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

      expect(await ensurePostgresDatabase(adminUrl.toString(), targetName)).toBe("created");
      targetCreated = true;
      await runDatabaseRestore({ connectionString: targetUrl.toString(), backupFile: archive.backupFile });
      restored = createDb(targetUrl.toString());
      expect(await read(restored, pending.id)).toMatchObject({ state: "pending", attempts: 0, providerMessageId: null });
      await expect(restored.select().from(chatMessageLinks).where(eq(chatMessageLinks.publicationId, pending.id))).resolves.toEqual([]);
      const cutover = { companyId: scope.companyId, endpointId: scope.endpointId, restoreId: crypto.randomUUID() };
      await expect(holdRestoredChatPublications(restored, { ...cutover, companyId: otherCompany.companyId })).rejects.toThrow("not found in the selected company");
      const results = await Promise.all([holdRestoredChatPublications(restored, cutover), holdRestoredChatPublications(restored, cutover)]);
      expect(results).toEqual(expect.arrayContaining([{ outcome: "held", heldCount: 3 }, { outcome: "already_held", heldCount: 3 }]));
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
      await expect(holdRestoredChatPublications(restored, cutover)).resolves.toEqual({ outcome: "already_held", heldCount: 3 });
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
});
