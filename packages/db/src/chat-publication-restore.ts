import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { activityLog } from "./schema/activity_log.js";
import { chatEndpoints, chatPublications } from "./schema/chat_channels.js";

const restoreAction = "chat.publication_restore_cutover";
const entityType = "chat_endpoint";
const holdReason = "Delivery could not be confirmed after a database restore. The connection operator must check the external conversation and resolve this publication in connection Activity before it can be sent again.";

export async function holdRestoredChatPublications(db: Db, input: {
  companyId: string;
  endpointId: string;
  restoreId: string;
}): Promise<{ outcome: "held" | "already_held"; heldCount: number }> {
  const { companyId, endpointId } = input;
  const restoreId = input.restoreId.toLowerCase();
  return db.transaction(async (tx) => {
    // The restore target must be offline. The endpoint lock serializes repeat
    // cutover commands; it is not a fence against a live provider call. Read
    // committed lets a waiter see the preceding transaction's receipt.
    const [endpoint] = await tx.select({ provider: chatEndpoints.provider }).from(chatEndpoints)
      .where(and(eq(chatEndpoints.companyId, companyId), eq(chatEndpoints.id, endpointId)))
      .for("update");
    if (!endpoint) throw new Error("Chat endpoint was not found in the selected company");
    if (endpoint.provider !== "slack") throw new Error("Publication restore cutover currently supports Slack endpoints only");

    const [receipt] = await tx.select({ details: activityLog.details }).from(activityLog)
      .where(and(eq(activityLog.companyId, companyId), eq(activityLog.entityType, entityType),
        eq(activityLog.entityId, endpointId), eq(activityLog.action, restoreAction),
        sql`${activityLog.details}->>'restoreId' = ${restoreId}`)).limit(1);
    if (receipt) {
      const count = receipt.details?.heldCount;
      if (typeof count !== "number") throw new Error("Publication restore cutover receipt is invalid");
      return { outcome: "already_held", heldCount: count };
    }

    const result = await tx.update(chatPublications).set({
      state: "delivery_unknown",
      nextAttemptAt: null,
      redactedError: holdReason,
      updatedAt: new Date(),
    }).where(and(eq(chatPublications.companyId, companyId), eq(chatPublications.endpointId, endpointId),
      inArray(chatPublications.state, ["pending", "retry", "streaming"])));
    const heldCount = result.count;
    await tx.insert(activityLog).values({
      companyId,
      actorType: "system",
      actorId: "database-restore",
      action: restoreAction,
      entityType,
      entityId: endpointId,
      details: { restoreId, heldCount, reason: "database_restore", owner: "connection_operator", nextAction: "check_provider_and_resolve_publication" },
    });
    return { outcome: "held", heldCount };
  }, { isolationLevel: "read committed" });
}
