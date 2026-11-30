import { sql } from "drizzle-orm";
import type { Db } from "@groktopus/db";

const ONBOARDING_READINESS_LOCK_PREFIX = "onboarding-readiness:";

/** Serialize onboarding admission with changes that invalidate its saved proof. */
export async function lockAgentOnboardingReadiness(
  tx: Pick<Db, "execute">,
  agentId: string,
  options?: { skipLocked?: boolean },
): Promise<boolean> {
  if (options?.skipLocked) {
    const [row] = await tx.execute<{ locked: boolean }>(sql`
      select pg_try_advisory_xact_lock(hashtextextended(${`${ONBOARDING_READINESS_LOCK_PREFIX}${agentId}`}, 0)) as locked
    `);
    return row?.locked === true;
  }
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${ONBOARDING_READINESS_LOCK_PREFIX}${agentId}`}, 0))`);
  return true;
}
