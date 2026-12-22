type HotRestartShutdownPreparation = {
  skipDrain: boolean;
};

type ShutdownLogger = {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
};

export const PRE_DRAIN_SHUTDOWN_BUDGET_MS = 20_000;
export const POST_DRAIN_SHUTDOWN_BUDGET_MS = 20_000;
// Leave five seconds for process exit inside the shipped Docker 90s grace period.
export const SERVER_SHUTDOWN_BUDGET_MS = 85_000;
export const POST_DRAIN_SHUTDOWN_RESERVE_MS = 15_000;
export const FINAL_TEARDOWN_RESERVE_MS = 11_000;

export type ShutdownStepResult<T> =
  | { outcome: "completed"; value: T; durationMs: number }
  | { outcome: "timed_out"; durationMs: number }
  | { outcome: "failed"; error: unknown; durationMs: number };

export async function afterStalledShutdownStep<T>(result: ShutdownStepResult<T>, onStalled: () => Promise<void>) {
  if (result.outcome !== "completed") await onStalled();
  return result;
}

export async function runBoundedShutdownStep<T>(input: {
  step: string;
  signal: "SIGINT" | "SIGTERM";
  timeoutMs: number;
  run: (abort: AbortSignal) => Promise<T>;
  log: ShutdownLogger;
  now?: () => number;
  skipIfExpired?: boolean;
}): Promise<ShutdownStepResult<T>> {
  const now = input.now ?? (() => performance.now());
  const startedAt = now();
  const timeoutMs = Math.max(0, input.timeoutMs);
  if (timeoutMs === 0 && input.skipIfExpired) {
    input.log.info({ signal: input.signal, step: input.step, durationMs: 0, timeoutMs, started: false },
      "shutdown step timed out; shared deadline already expired");
    return { outcome: "timed_out", durationMs: 0 };
  }
  const abort = new AbortController();
  let timer: NodeJS.Timeout | null = null;
  try {
    const result = await Promise.race([
      Promise.resolve()
        .then(() => input.run(abort.signal))
        .then(
          (value) => ({ outcome: "completed" as const, value }),
          (error: unknown) => ({ outcome: "failed" as const, error }),
        ),
      new Promise<{ outcome: "timed_out" }>((resolve) => {
        timer = setTimeout(() => resolve({ outcome: "timed_out" }), timeoutMs);
      }),
    ]);
    const durationMs = now() - startedAt;
    const fields = { signal: input.signal, step: input.step, durationMs, timeoutMs };
    if (result.outcome === "completed") {
      input.log.info(fields, "shutdown step completed");
      return { outcome: "completed", value: result.value, durationMs };
    }
    if (result.outcome === "failed") {
      input.log.error({ ...fields, err: result.error }, "shutdown step failed; continuing shutdown");
      return { outcome: "failed", error: result.error, durationMs };
    }
    abort.abort(new Error(`shutdown step ${input.step} timed out`));
    input.log.info(fields, "shutdown step timed out; continuing shutdown without it");
    return { outcome: "timed_out", durationMs };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type ShutdownBudgetInput = {
  signal: "SIGINT" | "SIGTERM";
  budgetMs?: number;
  deadline?: number;
  log: ShutdownLogger;
  now?: () => number;
};

function createShutdownBudget(input: ShutdownBudgetInput, budgetMs: number, skipIfExpired = false) {
  const now = input.now ?? (() => performance.now());
  const deadline = Math.min(input.deadline ?? Infinity, now() + (input.budgetMs ?? budgetMs));
  let unresolved = false;
  return {
    get hasUnresolvedSteps() { return unresolved; },
    async run<T>(step: string, run: (abort: AbortSignal) => Promise<T>, stepLimitMs = Infinity,
      options: { startIfExpired?: boolean; reserveMs?: number } = {}) {
      const result = await runBoundedShutdownStep({
        step,
        signal: input.signal,
        timeoutMs: Math.min(stepLimitMs, deadline - now() - (options.reserveMs ?? 0)),
        run,
        log: input.log,
        now,
        skipIfExpired: skipIfExpired && !options.startIfExpired,
      });
      if (result.outcome !== "completed") unresolved = true;
      return result;
    },
  };
}

export function createPreDrainShutdownBudget(input: ShutdownBudgetInput) {
  // Even after expiry, pre-drain stops must close their admission before the run snapshot.
  return createShutdownBudget(input, PRE_DRAIN_SHUTDOWN_BUDGET_MS);
}

export function createPostDrainShutdownBudget(input: ShutdownBudgetInput) {
  return createShutdownBudget(input, POST_DRAIN_SHUTDOWN_BUDGET_MS, true);
}

export function createRunDrainShutdownBudget(input: ShutdownBudgetInput & { deadline: number }) {
  return createShutdownBudget(input, Infinity, true);
}

type ShutdownHttpListener = {
  listening: boolean;
  close(callback?: (err?: Error) => void): unknown;
  closeIdleConnections?: () => void;
  closeAllConnections?: () => void;
};

/**
 * Stops the HTTP listener from accepting new requests and waits, for at most
 * `timeoutMs`, for the open connections to finish. Idle keep-alive sockets
 * close at once; whatever is still open when the grace period ends is closed
 * forcibly, so the teardown never hangs on a long-lived client. Call this
 * before the database pool ends, so no request can reach a route after
 * `sql.end()` and fail with a connection-ended error.
 */
export async function closeHttpListenerForShutdown(input: {
  server: ShutdownHttpListener;
  signal: "SIGINT" | "SIGTERM";
  timeoutMs?: number;
  drainRequests?: (signal: AbortSignal) => Promise<void>;
  closeRunAdmission?: () => void;
  log: ShutdownLogger;
}): Promise<"closed" | "timed_out" | "not_listening"> {
  input.closeRunAdmission?.();
  if (!input.server.listening) return "not_listening";
  const timeoutMs = input.timeoutMs ?? 5_000;
  let timer: NodeJS.Timeout | null = null;
  const controller = new AbortController();
  try {
    const closed = new Promise<"closed">((resolve) => {
      input.server.close((err) => {
        if (err && (err as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") {
          input.log.error({ err, signal: input.signal }, "HTTP listener close failed");
        }
        resolve("closed");
      });
      input.server.closeIdleConnections?.();
    });
    return await Promise.race([
      input.drainRequests ? input.drainRequests(controller.signal).then(() => {
        input.server.closeIdleConnections?.();
        return "closed" as const;
      }) : closed,
      new Promise<"timed_out">((resolve) => {
        timer = setTimeout(() => {
          input.log.info(
            { signal: input.signal, timeoutMs },
            "HTTP listener drain timed out; closing the remaining connections",
          );
          input.server.closeAllConnections?.();
          resolve("timed_out");
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}

/**
 * Runs the final, ordered teardown of the server. It awaits the application
 * service cleanup first, so a live setup-token login session stops and releases
 * its sandbox lease before the database and the provider stop on a normal
 * shutdown. On failure or timeout, the durable lease stays for the reaper.
 *
 * A step that rejects does not stop the teardown. The helper logs the error and
 * continues to the next step. A failed setup-token lease release stays a
 * durable record for the startup reaper; the helper surfaces it in the log
 * instead of blocking the exit path.
 */
export async function finalizeServerShutdown(input: {
  signal: "SIGINT" | "SIGTERM";
  shutdownAppServices: ((abort: AbortSignal) => Promise<void>) | undefined;
  shutdownSetupTokenSessions?: () => Promise<void>;
  shutdownServerServices?: (abort: AbortSignal) => Promise<void>;
  postDrain?: ReturnType<typeof createPostDrainShutdownBudget>;
  prepareControllerLeaseStop?: () => () => Promise<void>;
  earlierCleanupUnresolved?: boolean;
  /**
   * Stops the HTTP listener and drains its connections (see
   * `closeHttpListenerForShutdown`). Runs first, while every application
   * service is still available to the requests being drained, so no request
   * runs against a half-dismantled service or an ended pool.
   */
  closeHttpListener?: (() => Promise<unknown>) | null;
  /**
   * Waits for every run-failure Sentry report still in flight. Runs after the
   * application services and before the database pool ends, so a report that
   * started just before shutdown still gets its database read and reaches
   * Sentry before `shutdownSentry` flushes and closes the client.
   */
  drainPendingRunFailureReports?: (() => Promise<void>) | null;
  /**
   * Ends the server's PostgreSQL client pools. Runs after the application
   * services (which still need the database) and before the embedded
   * provider stops, so the backends close in order and none outlive the
   * process.
   */
  closeDatabase?: (() => Promise<void>) | null;
  stopEmbeddedPostgres: (() => Promise<void>) | null;
  shutdownInstrumentation: () => Promise<void>;
  shutdownSentry: () => Promise<void>;
  log: ShutdownLogger;
}): Promise<void> {
  const budget = input.postDrain ?? createPostDrainShutdownBudget(input);
  const { closeHttpListener, shutdownAppServices, shutdownSetupTokenSessions, shutdownServerServices, prepareControllerLeaseStop, drainPendingRunFailureReports,
    closeDatabase, stopEmbeddedPostgres, shutdownInstrumentation, shutdownSentry } = input;
  const dataServicesReserve = shutdownSetupTokenSessions ? 4_000 : 0;
  if (closeHttpListener) await budget.run("http_listener_close", closeHttpListener, 2_000,
    { reserveMs: shutdownSetupTokenSessions ? FINAL_TEARDOWN_RESERVE_MS : 0 });
  if (shutdownAppServices) await budget.run("app_services_shutdown", shutdownAppServices, 5_000,
    { reserveMs: dataServicesReserve + (shutdownSetupTokenSessions ? 2_000 : 0) });
  if (shutdownSetupTokenSessions) await budget.run("setup_token_session_shutdown", shutdownSetupTokenSessions, 2_000,
    { reserveMs: dataServicesReserve });
  if (shutdownServerServices) await budget.run("server_services_shutdown", shutdownServerServices, 2_000,
    { reserveMs: dataServicesReserve });
  if (prepareControllerLeaseStop) {
    const recordStopped = prepareControllerLeaseStop();
    if (input.earlierCleanupUnresolved || budget.hasUnresolvedSteps) {
      input.log.info({ signal: input.signal, step: "controller_instance_lease_stop" },
        "shutdown cleanup unresolved; leaving controller lease for expiry and recovery");
    } else {
      await budget.run("controller_instance_lease_stop", recordStopped, 2_000, { reserveMs: dataServicesReserve });
    }
  }
  if (drainPendingRunFailureReports) await budget.run("run_failure_report_drain", drainPendingRunFailureReports, 2_000,
    { reserveMs: dataServicesReserve });
  if (closeDatabase) await budget.run("database_client_close", closeDatabase, 5_000,
    { reserveMs: stopEmbeddedPostgres ? dataServicesReserve / 2 : 0 });
  if (stopEmbeddedPostgres) await budget.run("embedded_postgres_stop", stopEmbeddedPostgres, 3_000);
  await budget.run("instrumentation_shutdown", shutdownInstrumentation, 2_000);
  await budget.run("sentry_shutdown", shutdownSentry, 2_000);
}

const COORDINATED_SHUTDOWN_SIGNALS = ["SIGINT", "SIGTERM"] as const;

type ShutdownSignalTarget = {
  rawListeners(eventName: string): Function[];
  removeListener(eventName: string, listener: (...args: any[]) => void): unknown;
};

/**
 * Some dependencies eagerly install process signal handlers as an import side
 * effect. Proprio must remain the sole owner of SIGINT/SIGTERM ordering: its
 * handler first snapshots live heartbeat runs and only then stops embedded
 * infrastructure. Remove only listeners added by the supplied import, while
 * preserving every listener that was already registered.
 */
export async function loadWithoutCoordinatedShutdownSignalHooks<T>(
  load: () => Promise<T>,
  signalTarget: ShutdownSignalTarget = process,
) {
  const listenersBeforeLoad = new Map(
    COORDINATED_SHUTDOWN_SIGNALS.map((signal) => [
      signal,
      signalTarget.rawListeners(signal),
    ]),
  );

  let loaded: T;
  try {
    loaded = await load();
  } finally {
    for (const signal of COORDINATED_SHUTDOWN_SIGNALS) {
      const remainingBeforeLoad = [...(listenersBeforeLoad.get(signal) ?? [])];
      for (const listener of signalTarget.rawListeners(signal)) {
        const existingIndex = remainingBeforeLoad.indexOf(listener);
        if (existingIndex >= 0) {
          remainingBeforeLoad.splice(existingIndex, 1);
          continue;
        }
        signalTarget.removeListener(signal, listener as (...args: any[]) => void);
      }
    }
  }

  return loaded;
}

export async function coordinateHeartbeatSchedulerShutdown<
  TPreparation extends HotRestartShutdownPreparation,
>(input: {
  signal: "SIGINT" | "SIGTERM";
  prepareHotRestartShutdown: ((signal: "SIGINT" | "SIGTERM") => Promise<TPreparation>) | null;
  waitForHeartbeatSchedulerIdle: () => Promise<void>;
}): Promise<{
  hotRestart: TPreparation | null;
  preparationError: unknown;
  waitedForSchedulerIdle: boolean;
}> {
  let hotRestart: TPreparation | null = null;
  let preparationError: unknown = null;

  // The signal handler stops the scheduler before entering this coordinator.
  // Quiesce any callback that was already in flight before querying running
  // rows for the shutdown snapshot, otherwise a late queue claim can create a
  // run that is absent from both the snapshot and the selective drain set.
  await input.waitForHeartbeatSchedulerIdle();

  if (input.prepareHotRestartShutdown) {
    try {
      hotRestart = await input.prepareHotRestartShutdown(input.signal);
    } catch (err) {
      preparationError = err;
    }
  }

  return {
    hotRestart,
    preparationError,
    waitedForSchedulerIdle: true,
  };
}

export async function finishServiceShutdown(
  stop: () => Promise<void>,
  cleanup: () => Promise<void>,
  abort?: AbortSignal,
): Promise<void> {
  const failures: unknown[] = [];
  let retryStop = false;
  try { await stop(); } catch { retryStop = true; }
  abort?.throwIfAborted();
  try { await cleanup(); } catch (error) { failures.push(error); }
  abort?.throwIfAborted();
  if (retryStop) {
    try { await stop(); } catch (error) { failures.unshift(error); }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Service shutdown failed");
}
