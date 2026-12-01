/** One monotonic budget shared by ACP startup, handshake, turn, and settlement. */
export interface RunDeadline {
  readonly expiresAt: number | null;
  remainingMs(): number | undefined;
  expired(): boolean;
}

export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** Return a valid Node timer delay without losing fractional budget time. */
export function boundedTimerDelay(timeoutMs: number): number {
  return Math.min(MAX_TIMER_DELAY_MS, Math.max(1, Math.ceil(timeoutMs)));
}

export function createRunDeadline(timeoutMs: number | undefined, monotonicNow: () => number): RunDeadline {
  const expiresAt = timeoutMs !== undefined && timeoutMs > 0 ? monotonicNow() + timeoutMs : null;
  return {
    expiresAt,
    remainingMs: () => expiresAt === null ? undefined : Math.max(0, expiresAt - monotonicNow()),
    expired: () => expiresAt !== null && monotonicNow() >= expiresAt,
  };
}
