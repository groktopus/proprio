import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { agentWakeupRequests, agents, aiProviderDefaults, companies, companyOnboardingSeeds, companySecrets, connectionGrants, environments, goals, heartbeatRuns, issueComments, issues, toolConnections, withDedicatedDbConnection, type Db } from "@groktopus/db";
import { ONBOARDING_CHAT_ORIGIN_KIND } from "@groktopus/shared";
import { conflict } from "../errors.js";
import { evaluateAgentInvokabilityFromDb } from "./agent-invokability.js";
import { issueService } from "./issues.js";
import { logActivity } from "./activity-log.js";
import { harnessRunnerRevisionHash, hasCurrentHarnessVerificationProof } from "./agent-harness-verification.js";
import { lockAgentOnboardingReadiness } from "../lib/agent-onboarding-readiness-lock.js";
import type { heartbeatService } from "./heartbeat.js";
import { ONBOARDING_CHAT_GREETING_REASON } from "./onboarding-chat-prompt.js";

const ONBOARDING_READINESS_ERROR = "The agent is not ready for onboarding chat. Retry after setup or verification completes.";

function onboardingReadinessConflict(reason: string, retryable = true): never {
  throw conflict(ONBOARDING_READINESS_ERROR, {
    code: "onboarding_agent_not_ready",
    reason,
    retryable,
    recovery: "retry_agent_lifecycle",
  });
}

/** The onboarding boundary admits only agents whose saved harness proof still applies. */
export async function assertOnboardingAgentReady(db: Db, input: { companyId: string; agentId: string }) {
  const [agent] = await db.select().from(agents).where(and(
    eq(agents.id, input.agentId),
    eq(agents.companyId, input.companyId),
  )).limit(1);
  if (!agent) onboardingReadinessConflict("agent_unavailable", false);

  if (agent.lifecycleState !== "ready") {
    const failed = Boolean(agent.lifecycleError) || agent.lifecycleOperation?.retryRequired === true;
    onboardingReadinessConflict(failed ? "lifecycle_failed" : "lifecycle_in_progress");
  }
  if (agent.lifecycleHolds.length > 0) onboardingReadinessConflict("lifecycle_held");

  const invokability = await evaluateAgentInvokabilityFromDb(db, agent);
  if (!invokability.invokable) onboardingReadinessConflict("agent_not_invokable");
  if (!agent.harnessVerifiedAt) onboardingReadinessConflict("harness_unverified");
  const rawBinding = agent.runtimeConfig?.aiConnection;
  const binding = rawBinding && typeof rawBinding === "object" && !Array.isArray(rawBinding)
    ? rawBinding as Record<string, unknown> : null;
  // Admission-only receipts cannot identify an ambient CLI account or detect
  // its rotation. They never authorize a host-only onboarding conversation.
  if (!binding && agent.harnessVerifiedDigest?.startsWith("v3-admission-only:")) {
    onboardingReadinessConflict("harness_unverified");
  }
  const [grantRows, connectionRows] = await Promise.all([
    db.select({ id: connectionGrants.id, updatedAt: connectionGrants.updatedAt, refs: connectionGrants.credentialSecretRefs })
      .from(connectionGrants).where(binding?.grantId ? and(eq(connectionGrants.companyId, agent.companyId), eq(connectionGrants.id, String(binding.grantId))) : eq(connectionGrants.companyId, agent.companyId)).for("share"),
    db.select({ id: toolConnections.id, updatedAt: toolConnections.updatedAt, refs: toolConnections.credentialSecretRefs })
      .from(toolConnections).where(binding?.connectionId ? and(eq(toolConnections.companyId, agent.companyId), eq(toolConnections.id, String(binding.connectionId))) : eq(toolConnections.companyId, agent.companyId)).for("share"),
  ]);
  const secretIds = [...new Set([...grantRows, ...connectionRows].flatMap(row => row.refs.map(ref => ref.secretId)))];
  const [secret, defaultAccount, environment] = await Promise.all([
    secretIds.length
      ? db.select({ updatedAt: companySecrets.updatedAt }).from(companySecrets).where(and(eq(companySecrets.companyId, agent.companyId), inArray(companySecrets.id, secretIds))).for("share")
      : Promise.resolve([] as Array<{ updatedAt: Date }>),
    binding?.grantId
      ? Promise.resolve([] as Array<{ updatedAt: Date }>)
      : db.select({ updatedAt: aiProviderDefaults.updatedAt }).from(aiProviderDefaults).where(eq(aiProviderDefaults.companyId, agent.companyId)).for("share"),
    agent.defaultEnvironmentId
      ? db.select({ driver: environments.driver, updatedAt: environments.updatedAt }).from(environments).where(eq(environments.id, agent.defaultEnvironmentId)).limit(1).for("share")
      : Promise.resolve([] as Array<{ driver: string; updatedAt: Date }>),
  ]);
  const grant = grantRows.map(({ updatedAt }) => ({ updatedAt }));
  const connection = connectionRows.map(({ updatedAt }) => ({ updatedAt }));
  // Saved harness proofs bind immutable remote runner revisions. Local runner
  // rows have no such identity; their mutable inputs are covered by the
  // dependency timestamp check below instead.
  const runnerRevision = environment[0]?.driver === "local" ? null : environment[0]?.updatedAt?.toISOString() ?? null;
  const currentRunnerRevisionHash = harnessRunnerRevisionHash(runnerRevision);
  if (!hasCurrentHarnessVerificationProof(agent, currentRunnerRevisionHash)) onboardingReadinessConflict("harness_unverified");
  const latestDependencyChange = [...secret, ...grant, ...connection, ...defaultAccount, ...environment].map(row => row.updatedAt)
    .filter((value): value is Date => value instanceof Date)
    .reduce((latest, value) => value > latest ? value : latest, new Date(0));
  if (latestDependencyChange > agent.harnessVerifiedAt) onboardingReadinessConflict("harness_unverified");
  return agent;
}

/** Called by Finish, before navigation. Opening a conversation never starts work. */
export async function ensureOnboardingChat(db: Db, input: {
  companyId: string; agentId: string; agentName: string; userId: string;
}) {
  return withDedicatedDbConnection(db, lockDb => lockDb.transaction(async lock => {
    // Match the accounting/lifecycle order: company row, then readiness
    // advisory lock. This keeps issue creation from deadlocking a company
    // transition that must fence the same agent before it commits.
    await lock.select({ id: companies.id }).from(companies).where(eq(companies.id, input.companyId)).for("no key update");
    // Hold the same admission lock through the check and conversation create;
    // lifecycle invalidation cannot commit between those two operations.
    await lockAgentOnboardingReadiness(lock, input.agentId);
    await assertOnboardingAgentReady(lock as unknown as Db, input);
    const svc = issueService(db);
    const existing = await lock.select().from(issues).where(and(
      eq(issues.companyId, input.companyId), eq(issues.conversationAgentId, input.agentId),
      eq(issues.conversationUserId, input.userId),
    )).then((rows) => rows[0] ?? null);
    if (existing) return existing;
    const [company] = await lock.select({ name: companies.name }).from(companies).where(eq(companies.id, input.companyId));
    const [seed] = await lock.select().from(companyOnboardingSeeds).where(eq(companyOnboardingSeeds.companyId, input.companyId));
    const companyGoals = await lock.select({ title: goals.title, description: goals.description }).from(goals)
      .where(and(eq(goals.companyId, input.companyId), eq(goals.level, "company")));
    const issue = await svc.create(input.companyId, {
      title: `Chat with ${input.agentName}`,
      description: JSON.stringify({ organization: company?.name, goals: companyGoals,
        initialIdea: seed?.firstTaskTitle, initialDetails: seed?.firstTaskDetails }),
      originKind: ONBOARDING_CHAT_ORIGIN_KIND,
      conversationAgentId: input.agentId, conversationUserId: input.userId,
      assigneeAgentId: input.agentId, createdByUserId: input.userId,
      conversationState: "waiting", status: "in_review",
    }, lock);
    await logActivity(lock as unknown as Db, { companyId: input.companyId, actorType: "user", actorId: input.userId,
      action: "issue.conversation_opened", entityType: "issue", entityId: issue.id,
      details: { agentId: input.agentId, onboarding: true } });
    return issue;
  }));
}

/** A typed reply or /new supersedes a welcome that has not started yet. */
export async function onboardingGreetingNeeded(db: Db, issue: {
  id: string; companyId: string; originKind?: string; conversationSessionGeneration: number;
}) {
  if (issue.originKind !== ONBOARDING_CHAT_ORIGIN_KIND || issue.conversationSessionGeneration !== 0) return false;
  const [comment] = await db.select({ id: issueComments.id }).from(issueComments).where(and(
    eq(issueComments.companyId, issue.companyId), eq(issueComments.issueId, issue.id), isNull(issueComments.deletedAt),
  )).limit(1);
  return !comment;
}

export async function startOnboardingGreeting(db: Db, issue: Parameters<typeof onboardingGreetingNeeded>[1] & {
  conversationAgentId: string | null;
}, userId: string, wakeup: ReturnType<typeof heartbeatService>["wakeup"]) {
  return withDedicatedDbConnection(db, lockDb => lockDb.transaction(async lock => {
    // Wakeup and lifecycle accounting both take the company row before the
    // readiness lock; preserve that order at the admission boundary.
    await lock.select({ id: companies.id }).from(companies).where(eq(companies.id, issue.companyId)).for("no key update");
    await lock.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`onboarding-greeting:${issue.id}`}, 0))`);
    if (!issue.conversationAgentId || !(await onboardingGreetingNeeded(lock as unknown as Db, issue))) return false;
    await lockAgentOnboardingReadiness(lock, issue.conversationAgentId);
    // Re-read the authoritative agent state under the greeting lock immediately
    // before wake admission. The opening check is only an early UX guard.
    await assertOnboardingAgentReady(lock as unknown as Db, { companyId: issue.companyId, agentId: issue.conversationAgentId });
    const key = `onboarding-chat-greeting:${issue.id}`;
    const [receipt] = await lock.select({ id: agentWakeupRequests.id }).from(agentWakeupRequests)
      .leftJoin(heartbeatRuns, eq(heartbeatRuns.id, agentWakeupRequests.runId))
      .where(and(eq(agentWakeupRequests.companyId, issue.companyId), eq(agentWakeupRequests.agentId, issue.conversationAgentId),
        eq(agentWakeupRequests.idempotencyKey, key), ne(agentWakeupRequests.status, "skipped"), ne(agentWakeupRequests.status, "failed"),
        ne(agentWakeupRequests.status, "timed_out"),
        sql`(${heartbeatRuns.status} is null or ${heartbeatRuns.status} not in ('failed', 'cancelled', 'timed_out'))`)).limit(1);
    if (receipt) return true;
    const run = await wakeup(issue.conversationAgentId, {
      source: "on_demand", triggerDetail: "manual", reason: ONBOARDING_CHAT_GREETING_REASON,
      idempotencyKey: key, requestedByActorType: "user", requestedByActorId: userId, manualUserWake: true,
      allowRunCoalescing: false, payload: { issueId: issue.id },
      contextSnapshot: { issueId: issue.id, taskId: issue.id, wakeReason: ONBOARDING_CHAT_GREETING_REASON },
    });
    if (!run) throw new Error("The welcome could not start. Please try again.");
    await logActivity(lock as unknown as Db, { companyId: issue.companyId, actorType: "user", actorId: userId,
      action: "issue.onboarding_welcome_started", entityType: "issue", entityId: issue.id,
      details: { agentId: issue.conversationAgentId, runId: run.id } });
    return true;
  }));
}
