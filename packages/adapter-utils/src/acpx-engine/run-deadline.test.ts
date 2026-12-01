import { describe, expect, it } from "vitest";
import { boundedTimerDelay, createRunDeadline, MAX_TIMER_DELAY_MS } from "./run-deadline.js";

describe("shared ACP run deadline", () => {
  it("uses one monotonic expiry and reports remaining budget after startup work", () => {
    let clock = 120;
    const deadline = createRunDeadline(5_000, () => clock);
    expect(deadline.remainingMs()).toBe(5_000);
    clock += 1_700;
    expect(deadline.remainingMs()).toBe(3_300);
    expect(deadline.expired()).toBe(false);
    clock = 5_120;
    expect(deadline.remainingMs()).toBe(0);
    expect(deadline.expired()).toBe(true);
  });

  it("leaves an explicitly unlimited execution without an expiry", () => {
    const deadline = createRunDeadline(undefined, () => 10);
    expect(deadline.expiresAt).toBeNull();
    expect(deadline.remainingMs()).toBeUndefined();
    expect(deadline.expired()).toBe(false);
  });

  it("rounds fractional timers up and caps long timers at Node's maximum delay", () => {
    expect(boundedTimerDelay(1.2)).toBe(2);
    expect(boundedTimerDelay(3_000_000_000)).toBe(MAX_TIMER_DELAY_MS);
  });
});
