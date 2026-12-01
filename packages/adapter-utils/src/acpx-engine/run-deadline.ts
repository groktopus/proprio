/** One monotonic budget shared by ACP startup, handshake, turn, and settlement. */
export interface RunDeadline {
  readonly expiresAt: number | null;
  remainingMs(): number | undefined;
  expired(): boolean;
}

export function createRunDeadline(timeoutMs: number | undefined, monotonicNow: () => number): RunDeadline {
  const expiresAt = timeoutMs !== undefined && timeoutMs > 0 ? monotonicNow() + timeoutMs : null;
  return {
    expiresAt,
    remainingMs: () => expiresAt === null ? undefined : Math.max(0, expiresAt - monotonicNow()),
    expired: () => expiresAt !== null && monotonicNow() >= expiresAt,
  };
}
