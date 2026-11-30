import { sql } from "drizzle-orm";
import type { Db } from "@groktopus/db";

const ONBOARDING_READINESS_LOCK_PREFIX = "onboarding-readiness:";

/** Serialize onboarding admission with changes that invalidate its saved proof. */
export async function lockAgentOnboardingReadiness(tx: Pick<Db, "execute">, agentId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${ONBOARDING_READINESS_LOCK_PREFIX}${agentId}`}, 0))`);
}
