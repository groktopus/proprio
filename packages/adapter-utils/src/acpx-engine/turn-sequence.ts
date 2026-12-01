// The turn sequence.
//
// `runTurn(steps)` is a plain sequence. It runs five steps in a fixed order:
// promptBuild, preTurnUsage, turnStart, eventRelay, turnFinalize. It never
// rejects: every step error becomes a typed `TurnCompletion` through the
// `turnFinalize` step. The sequence owns the wall-clock timer and the abort
// controller. It borrows the run resources; it finalizes no resource. The
// coordinator (Phase 20) settles the resources after the turn.
//
// The sequence is data, not a graph and not a state machine. The engine supplies
// each step; the sequence owns only the order, the timer, and the abort signal.
// This keeps the sequence free of the engine's private run state.

import type { TurnCompletion } from "./run-contracts.js";
import { boundedTimerDelay } from "./run-deadline.js";

/**
 * A turn the site started. The sequence borrows it to cancel it on a timeout; it
 * releases nothing. The engine's `eventRelay` step reads the events and the
 * terminal result.
 */
export interface StartedTurn {
  cancel(reason: string): Promise<void>;
  /** End the local event stream after cooperative cancellation has had its chance. */
  closeStream(reason: string): Promise<void>;
}

/**
 * The input the sequence hands to the one `turnFinalize` step. A `terminal`
 * input carries the turn's terminal result; an `error` input carries the step
 * error and the phase it failed in. Both carry the wall-clock timeout flag.
 */
export type TurnFinalizeInput<TTerminal> =
  | { readonly kind: "terminal"; readonly terminal: TTerminal; readonly timedOut: boolean }
  | {
      readonly kind: "error";
      readonly error: unknown;
      readonly phase: "prepare_turn" | "turn";
      readonly timedOut: boolean;
    };

/**
 * The five steps the sequence runs, plus the timer inputs. The engine implements
 * each step over its own run state. `turnFinalize` maps a terminal result or a
 * step error to a `TurnCompletion`; it must not reject, so the sequence never
 * rejects.
 */
export interface TurnSteps<TTerminal> {
  readonly signal?: AbortSignal;
  /** The wall-clock timeout, in milliseconds, or undefined for no timeout. */
  readonly timeoutMs: number | (() => number | undefined) | undefined;
  /** True only when the shared deadline timer caused the signal abort. */
  readonly deadlineTriggered?: () => boolean;
  /** Record a shared deadline reached by this sequence's own timer. */
  readonly onDeadlineTriggered?: () => void;
  /** The message the timeout cancel carries. */
  readonly timeoutMessage: string;
  /** The local bound after cancellation is requested but the provider stays silent. */
  readonly cancelDeadlineMs?: number;
  /** Build the prompt and emit the run metadata. A failure here is `prepare_turn`. */
  promptBuild(signal: AbortSignal): Promise<void>;
  /** Snapshot the pre-turn usage, so this run's cost excludes earlier runs. */
  preTurnUsage(): Promise<void>;
  /** Start the turn with the run's six inputs. The sequence adds the signal and the timeout. */
  turnStart(signal: AbortSignal, timeoutMs: number | undefined): StartedTurn;
  /** Relay the turn events and return the terminal result. */
  eventRelay(turn: StartedTurn, cancelDeadline: Promise<void>): Promise<TTerminal>;
  /** Map a terminal result or a step error to a `TurnCompletion`. Must not reject. */
  turnFinalize(input: TurnFinalizeInput<TTerminal>): Promise<TurnCompletion>;
}

/**
 * Run the turn sequence. It returns a `TurnCompletion` on every path and never
 * rejects. A failure before `turnStart` returns is a `prepare_turn` failure; a
 * failure after it is a `turn` failure. Only the reported phase differs.
 */
export async function runTurn<TTerminal>(steps: TurnSteps<TTerminal>): Promise<TurnCompletion> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  let started: StartedTurn | null = null;
  // `turnStarted` separates a pre-turn preparation failure from a running-turn
  // failure, so `turnFinalize` reports the right phase.
  let turnStarted = false;
  let cancellation: Promise<void> | null = null;
  let cancelDeadlineTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveCancelDeadline: (() => void) | undefined;
  const cancelDeadline = new Promise<void>((resolve) => {
    resolveCancelDeadline = resolve;
  });
  const armCancelDeadline = () => {
    if (cancelDeadlineTimer || steps.cancelDeadlineMs === undefined || !started) return;
    cancelDeadlineTimer = setTimeout(() => resolveCancelDeadline?.(), steps.cancelDeadlineMs);
  };
  const cancel = () => {
    const deadlineTriggered = steps.deadlineTriggered?.() === true;
    if (deadlineTriggered) timedOut = true;
    controller.abort(steps.signal?.reason);
    if (started && !cancellation) {
      cancellation = started.cancel(deadlineTriggered ? steps.timeoutMessage : "Proprio operator stop");
      // The result is observed below; do not create an unhandled rejection
      // while the runtime drains its event stream.
      void cancellation.catch(() => {});
    }
    armCancelDeadline();
  };
  steps.signal?.addEventListener("abort", cancel, { once: true });
  try {
    steps.signal?.throwIfAborted();
    // Build the prompt and snapshot the pre-turn usage inside the failure
    // boundary. A failure here is a `prepare_turn` failure.
    await steps.promptBuild(controller.signal);
    await steps.preTurnUsage();
    steps.signal?.throwIfAborted();
    // The sequence owns the wall-clock timer. On a timeout it marks the run timed
    // out, aborts the shared signal, and cancels the started turn. The cancel
    // no-ops before `turnStart` returns, because `started` is still null.
    const readTimeoutMs = () => typeof steps.timeoutMs === "function" ? steps.timeoutMs() : steps.timeoutMs;
    const armTimeout = (): void => {
      const timeoutMs = readTimeoutMs();
      if (timeoutMs === undefined) return;
      timeout = setTimeout(() => {
        // Node can truncate fractional timer delays. Recheck the monotonic
        // remaining budget so an early wake cannot turn an operator stop into
        // a timeout or cancel the provider before the shared expiry.
        const remainingMs = typeof steps.timeoutMs === "function" ? steps.timeoutMs() : undefined;
        if (remainingMs !== undefined && remainingMs > 0) {
          armTimeout();
          return;
        }
        if (steps.signal?.aborted && steps.deadlineTriggered?.() !== true) {
          // An operator abort won the race with the deadline timer. Preserve
          // that source even if the monotonic clock crossed the expiry first.
          return;
        }
        timedOut = true;
        steps.onDeadlineTriggered?.();
        controller.abort();
        if (started && !cancellation) {
          cancellation = started.cancel(steps.timeoutMessage);
          void cancellation.catch(() => {});
        }
        armCancelDeadline();
      }, boundedTimerDelay(timeoutMs));
    };
    let startTimeoutMs = readTimeoutMs();
    if (startTimeoutMs !== undefined && startTimeoutMs <= 0) {
      if (steps.signal?.aborted) steps.signal.throwIfAborted();
      timedOut = true;
      return await steps.turnFinalize({
        kind: "error",
        error: new Error(steps.timeoutMessage),
        phase: "prepare_turn",
        timedOut,
      });
    }
    armTimeout();
    // Prompt preparation and timer arming are synchronous up to this point,
    // but re-read the absolute budget immediately before starting provider work.
    startTimeoutMs = readTimeoutMs();
    if (startTimeoutMs !== undefined && startTimeoutMs <= 0) {
      if (steps.signal?.aborted) steps.signal.throwIfAborted();
      timedOut = true;
      return await steps.turnFinalize({
        kind: "error",
        error: new Error(steps.timeoutMessage),
        phase: "prepare_turn",
        timedOut,
      });
    }
    started = steps.turnStart(controller.signal, startTimeoutMs);
    if (steps.signal?.aborted) cancel();
    turnStarted = true;
    const terminal = await steps.eventRelay(started, cancelDeadline);
    // A provider may acknowledge operator stop only by returning a promise that
    // never settles while its event/result relay is already locally bounded.
    // Do not let that late acknowledgement bypass the same cancellation bound.
    if (cancellation) await Promise.race([cancellation, cancelDeadline]);
    if (timeout) clearTimeout(timeout);
    if (cancelDeadlineTimer) clearTimeout(cancelDeadlineTimer);
    return await steps.turnFinalize({ kind: "terminal", terminal, timedOut });
  } catch (error) {
    if (timeout) clearTimeout(timeout);
    if (cancelDeadlineTimer) clearTimeout(cancelDeadlineTimer);
    const phase: "prepare_turn" | "turn" = turnStarted ? "turn" : "prepare_turn";
    return await steps.turnFinalize({ kind: "error", error, phase, timedOut });
  } finally {
    steps.signal?.removeEventListener("abort", cancel);
  }
}
