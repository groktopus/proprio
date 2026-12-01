import { agents, companies, heartbeatRuns, type Db } from "@groktopus/db";
import { and, asc, eq, gt, inArray, sql, type SQLWrapper } from "drizzle-orm";
import { conflict } from "../../../errors.js";
import type { LifecycleEffects } from "./effects.js";
import { applyAgentPolicyHoldsInTransaction } from "./postgres.js";
import { lockAgentOnboardingReadiness } from "../../../lib/agent-onboarding-readiness-lock.js";

const inheritedHoldStates = ["preparing", "verifying", "ready", "pausing", "paused", "resuming"] as const;
// A sweep may be interrupted by readiness contention. Keep its per-company
// keyset position across sweeps so a perpetually busy first page cannot starve
// later agents. The accounting transaction remains the durable authority; the
// cursor is only scheduling state and is safely rebuilt after a process restart.
const companyHoldProjectionCursors = new WeakMap<object, Map<string, string>>();

/** Durable mismatch, also recoverable after a lost notification or a restart. */
export function companyHoldMismatch(companyStatus: SQLWrapper = companies.status) {
  return and(
    inArray(agents.lifecycleState, inheritedHoldStates),
    sql`((coalesce(${agents.lifecycleHolds}, '[]'::jsonb) @> '["company_paused"]'::jsonb) <> (${companyStatus} = 'paused')
      or (coalesce(${agents.lifecycleHolds}, '[]'::jsonb) @> '["company_archived"]'::jsonb) <> (${companyStatus} = 'archived')
      or (${companyStatus} in ('paused', 'archived') and ${agents.lifecycleState} in ('preparing', 'verifying', 'ready', 'resuming')))`,
  );
}

export async function hasCompanyHoldMismatch(db: Db) {
  const rows = await db.select({ id: agents.id }).from(agents).innerJoin(companies, eq(companies.id, agents.companyId))
    .where(companyHoldMismatch()).limit(1);
  return rows.length > 0;
}

/** One accounting transaction per changed company page, never one per member. */
export async function projectCompanyHolds(db: Db, effects: LifecycleEffects, companyId?: string) {
  const [candidate] = await db.select({ companyId: agents.companyId }).from(agents)
    .innerJoin(companies, eq(companies.id, agents.companyId))
    .where(and(companyHoldMismatch(), companyId ? eq(agents.companyId, companyId) : undefined))
    .orderBy(asc(agents.companyId)).limit(1);
  if (!candidate) return 0;
  return effects.transaction(db, candidate.companyId, async tx => {
    const [company] = await tx.select({ status: companies.status }).from(companies).where(eq(companies.id, candidate.companyId));
    if (!company) return 0;
    // Company is locked by the accounting boundary; select only stale projections.
    const lockedIds: string[] = [];
    const maxCandidatesExamined = 1_000;
    let candidatesExamined = 0;
    const cursors = companyHoldProjectionCursors.get(db as object) ?? new Map<string, string>();
    companyHoldProjectionCursors.set(db as object, cursors);
    let startAfter = cursors.get(candidate.companyId);
    let exhausted = false;
    let afterId: string | undefined;
    while (lockedIds.length < 100 && candidatesExamined < maxCandidatesExamined) {
      const candidates = await tx.select({ id: agents.id }).from(agents).where(and(
        eq(agents.companyId, candidate.companyId),
        companyHoldMismatch(sql`${company.status}::text`),
        (afterId ?? startAfter) ? gt(agents.id, afterId ?? startAfter!) : undefined,
      )).orderBy(asc(agents.id)).limit(Math.min(100, maxCandidatesExamined - candidatesExamined));
      if (!candidates.length) {
        if (startAfter && !afterId) { startAfter = undefined; continue; }
        exhausted = true;
        break;
      }
      for (const row of candidates) {
        // Advance only over rows whose readiness lock was actually attempted.
        // The fetched page may be only partly consumed when the successful-lock
        // cap is reached; persisting its tail would skip that unexamined suffix.
        afterId = row.id;
        candidatesExamined += 1;
        if (await lockAgentOnboardingReadiness(tx, row.id, { skipLocked: true })) lockedIds.push(row.id);
        if (lockedIds.length === 100) break;
      }
    }
    if (exhausted || !afterId) cursors.delete(candidate.companyId);
    else cursors.set(candidate.companyId, afterId);
    const rows = lockedIds.length ? await tx.select().from(agents).where(and(
      eq(agents.companyId, candidate.companyId),
      inArray(agents.id, lockedIds),
      companyHoldMismatch(sql`${company.status}::text`),
    )).orderBy(asc(agents.id)).limit(100).for("update", { skipLocked: true }) : [];
    const stopping = company.status === "paused" || company.status === "archived";
    const running = stopping && rows.length ? await tx.selectDistinct({ agentId: heartbeatRuns.agentId }).from(heartbeatRuns).where(and(
      eq(heartbeatRuns.companyId, candidate.companyId), inArray(heartbeatRuns.agentId, rows.map(row => row.id)),
      inArray(heartbeatRuns.status, ["queued", "running", "scheduled_retry"]),
    )) : [];
    const activeAgents = new Set(running.map(row => row.agentId));
    for (const row of rows) {
      await applyAgentPolicyHoldsInTransaction(tx, effects, candidate.companyId, row.id,
        { companyStatus: company.status, restartPause: activeAgents.has(row.id) },
        { ...row, readinessLock: "held_before_row_lock" });
    }
    return rows.length;
  });
}

/** Persist stop ownership for involved agents before a company pause commits.
 * Later reactivation may remove the inherited hold, but cannot erase pausing. */
export async function fenceActiveCompanyAgentStopsInTransaction(tx: Db, effects: LifecycleEffects,
  companyId: string, status: "paused" | "archived") {
  // Lock every eligible agent before reading heartbeat rows. Wakeup admission
  // locks the same agent row before inserting a run, so a wake that races this
  // fence waits and is observed after the row lock is held; no pre-snapshot
  // active-run list can escape the company stop.
  const candidates = await tx.select({ id: agents.id }).from(agents).where(and(
    eq(agents.companyId, companyId), inArray(agents.lifecycleState, inheritedHoldStates),
  )).orderBy(asc(agents.id));
  let fenced = 0;
  for (let offset = 0; offset < candidates.length; offset += 100) {
    const batch = candidates.slice(offset, offset + 100);
    const lockedIds: string[] = [];
    for (const row of batch) {
      if (!await lockAgentOnboardingReadiness(tx, row.id, { skipLocked: true })) {
        throw conflict("Company lifecycle is busy. Retry the company transition.", {
          code: "company_lifecycle_busy", retryable: true,
        });
      }
      lockedIds.push(row.id);
    }
    const rows = lockedIds.length ? await tx.select().from(agents).where(and(eq(agents.companyId, companyId),
      inArray(agents.id, lockedIds),
      inArray(agents.lifecycleState, inheritedHoldStates),
    )).orderBy(asc(agents.id)).for("update") : [];
    const active = rows.length ? await tx.selectDistinct({ id: heartbeatRuns.agentId }).from(heartbeatRuns).where(and(
      eq(heartbeatRuns.companyId, companyId), inArray(heartbeatRuns.agentId, rows.map(row => row.id)),
      inArray(heartbeatRuns.status, ["queued", "running", "scheduled_retry"]),
    )).orderBy(asc(heartbeatRuns.agentId)) : [];
    const activeIds = new Set(active.map(row => row.id));
    for (const row of rows) {
      if (!activeIds.has(row.id)) continue;
      await applyAgentPolicyHoldsInTransaction(tx, effects, companyId, row.id,
        { companyStatus: status, restartPause: true }, { ...row, readinessLock: "held_before_row_lock" });
      fenced += 1;
    }
  }
  return fenced;
}
