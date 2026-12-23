import { InfiniteQueryObserver, onlineManager, QueryObserver, MutationObserver, type QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/api/client";
import { ApiUnavailableError } from "@/api/response";
import { createConnectivityStore, type ConnectivityStore, type ProbeResult } from "./connectivity";
import { getTouchedInboxInvalidator, reauthorizeTouchedInboxPages, startTouchedInboxAppend } from "./touched-inbox-refresh";
import { cancelInboxIssueQueries, invalidateInboxIssueQueries, invalidateTaskArchiveQueries, removeIssueFromInboxCaches, restoreIssueToInboxCaches, snapshotInboxIssueCaches } from "./inboxArchiveCache";
import {
  bindConnectivity,
  createAppQueryClient,
  reconnectDelayFor,
  retryDelayFor,
  shouldReportQueryError,
  QueryNotReadyError,
  shouldRetryRequest,
  TRANSIENT_RETRY_DELAYS_MS,
  type MutationErrorToast,
} from "./query-client";

const gatewayDown = () => new ApiError("Proprio is restarting", 503, { error: "tenant_app_unavailable" });

describe("retry policy", () => {
  it("retries transient errors for about 30 seconds", () => {
    const error = new ApiUnavailableError(502);
    const retries = TRANSIENT_RETRY_DELAYS_MS.length;
    expect(shouldRetryRequest(retries - 1, error)).toBe(true);
    expect(shouldRetryRequest(retries, error)).toBe(false);
    const total = TRANSIENT_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);
    expect(total).toBeGreaterThanOrEqual(25_000);
    expect(total).toBeLessThanOrEqual(35_000);
  });

  it.each([400, 401, 403, 404, 409, 422])("never retries a %s", (status) => {
    expect(shouldRetryRequest(0, new ApiError("No", status, null))).toBe(false);
  });

  it("retries the gateway code even when it arrives with a 4xx", () => {
    expect(shouldRetryRequest(0, new ApiError("x", 404, { error: "tenant_app_unavailable" }))).toBe(true);
  });

  it("retries unexpected failures briefly and aborts never", () => {
    expect(shouldRetryRequest(0, new ApiError("boom", 500, null))).toBe(true);
    expect(shouldRetryRequest(2, new ApiError("boom", 500, null))).toBe(false);
    expect(shouldRetryRequest(0, new DOMException("Aborted", "AbortError"))).toBe(false);
  });

  it("backs off and honors Retry-After", () => {
    const error = new ApiUnavailableError(503);
    expect(retryDelayFor(0, error)).toBe(1_000);
    expect(retryDelayFor(4, error)).toBe(15_000);
    expect(retryDelayFor(9, error)).toBe(15_000);
    const throttled = new ApiError("Slow down", 429, null, { retryAfterMs: 6_000 });
    expect(retryDelayFor(0, throttled)).toBe(6_000);
    // A rate-limit window longer than the normal backoff is waited out in full.
    const minuteWindow = new ApiError("Slow down", 429, null, { retryAfterMs: 55_000 });
    expect(retryDelayFor(0, minuteWindow)).toBe(55_000);
    expect(retryDelayFor(0, new ApiUnavailableError(503, 20_000))).toBe(20_000);
    expect(reconnectDelayFor(0, throttled)).toBe(6_000);
    expect(reconnectDelayFor(3, new ApiUnavailableError(503))).toBe(10_000);
  });

  it("reports only unexpected query errors to Sentry", () => {
    expect(shouldReportQueryError(new ApiError("boom", 500, null))).toBe(true);
    expect(shouldReportQueryError(new Error("parse failure"))).toBe(true);
    expect(shouldReportQueryError(new QueryNotReadyError("Not ready"))).toBe(false);
    expect(shouldReportQueryError(gatewayDown())).toBe(false);
    expect(shouldReportQueryError(new TypeError("Failed to fetch"))).toBe(false);
    expect(shouldReportQueryError(new ApiError("Not found", 404, null))).toBe(false);
  });
});

describe("createAppQueryClient", () => {
  let store: ConnectivityStore;
  let probe: ReturnType<typeof vi.fn<() => Promise<ProbeResult>>>;
  let client: QueryClient;
  let unbind: () => void;
  let notifyMutationError: ReturnType<typeof vi.fn<(toast: MutationErrorToast) => void>>;
  let reportError: ReturnType<typeof vi.fn<(error: unknown, queryKey: readonly unknown[]) => void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    probe = vi.fn<() => Promise<ProbeResult>>().mockResolvedValue({ reachable: false, retryAfterMs: null });
    store = createConnectivityStore({ probe, browserOnline: true });
    notifyMutationError = vi.fn<(toast: MutationErrorToast) => void>();
    reportError = vi.fn<(error: unknown, queryKey: readonly unknown[]) => void>();
    client = createAppQueryClient({ connectivity: store, notifyMutationError, reportError });
    client.mount();
    unbind = bindConnectivity(client, store);
  });

  afterEach(() => {
    unbind();
    store.dispose();
    client.unmount();
    client.clear();
    onlineManager.setOnline(true);
    vi.useRealTimers();
  });

  it("coordinates broad issue invalidations with an active touched append", async () => {
    const key = ["issues", "company-1", "touched-by-me", "updated-pages", "viewer", "recent"];
    const reads: Array<{ cursor: string; signal: AbortSignal }> = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const observer = new InfiniteQueryObserver(client, {
      queryKey: key, initialPageParam: "start", retry: false,
      queryFn: async ({ pageParam, signal }) => {
        reads.push({ cursor: pageParam, signal });
        if (pageParam === "older") await held;
        return { items: [{ id: pageParam }], nextAfterUpdated: pageParam === "start" ? "older" : null };
      },
      getNextPageParam: page => page.nextAfterUpdated ?? undefined,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await vi.advanceTimersByTimeAsync(0);
      const append = observer.fetchNextPage();
      await client.invalidateQueries({ queryKey: ["issues", "company-1"] });
      expect(reads.map(read => read.cursor)).toEqual(["start", "older"]);
      expect(reads[1]?.signal.aborted).toBe(false);
      release();
      await append;
      await vi.advanceTimersByTimeAsync(0);
      expect(reads.map(read => read.cursor)).toEqual(["start", "older", "start", "older"]);
      expect(observer.getCurrentResult().data?.pages).toHaveLength(2);
    } finally {
      release();
      unsubscribe();
    }
  });

  function touchedFixture(read: (cursor: string, signal: AbortSignal) => Promise<{ items: { id: string; title?: string }[]; nextAfterUpdated: string | null; generation?: string }>) {
    const key = ["issues", "company-1", "touched-by-me", "updated-pages", "viewer", "recent"];
    const cursors: string[] = [];
    const observer = new InfiniteQueryObserver(client, {
      queryKey: key, initialPageParam: "start", retry: false,
      queryFn: ({ pageParam, signal }) => {
        cursors.push(pageParam);
        return read(pageParam, signal);
      },
      getNextPageParam: page => page.nextAfterUpdated ?? undefined,
      structuralSharing: (previous, incoming) => getTouchedInboxInvalidator(client).sharePageData(key, previous, incoming),
    });
    return { key, observer, cursors, close: observer.subscribe(() => undefined) };
  }

  it.each(["authorization", "read mutation"] as const)("rebuilds after a failed append when requested by %s", async reason => {
    let fresh = false;
    let failOlder!: (error: Error) => void;
    const older = new Promise<never>((_resolve, reject) => { failOlder = reject; });
    const { key, observer, cursors, close } = touchedFixture(async cursor => {
      if (cursor === "start") return { items: [{ id: fresh ? "authorized" : "original-unread" }], nextAfterUpdated: fresh ? "fresh-older" : "older" };
      if (cursor === "older") return older;
      return { items: [{ id: cursor }], nextAfterUpdated: null };
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      startTouchedInboxAppend(client, key);
      if (reason === "read mutation") await invalidateInboxIssueQueries(client, "company-1");
      fresh = true;
      failOlder(new Error("Continuation unavailable"));
      await vi.advanceTimersByTimeAsync(0);
      if (reason === "authorization") reauthorizeTouchedInboxPages(client, "company-1", { afterSubscription: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(cursors).toEqual(["start", "older", "start"]);
      expect(observer.getCurrentResult().data).toMatchObject({ pages: [{ items: [{ id: "authorized" }] }] });
      expect(getTouchedInboxInvalidator(client).appendFailed(key)).toBe(true);
      startTouchedInboxAppend(client, key);
      await vi.advanceTimersByTimeAsync(0);
      expect(cursors).toEqual(["start", "older", "start", "fresh-older"]);
      expect(getTouchedInboxInvalidator(client).appendFailed(key)).toBe(false);
    } finally { close(); }
  });

  it.each(["success", "temporary failure", "scope reset"] as const)("carries a held append across the socket checkpoint using the new cursor: %s", async outcome => {
    let fresh = false;
    let checkpointFailed = outcome === "temporary failure";
    let originalSignal: AbortSignal | undefined;
    const { key, observer, cursors, close } = touchedFixture(async (cursor, signal) => {
      if (cursor === "start") {
        if (fresh && checkpointFailed) throw new Error("Checkpoint unavailable");
        return { items: [{ id: "newest" }], nextAfterUpdated: fresh ? "fresh-older" : "older" };
      }
      if (cursor === "older") {
        originalSignal = signal;
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      }
      return { items: [{ id: cursor }], nextAfterUpdated: null };
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      startTouchedInboxAppend(client, key);
      fresh = true;
      reauthorizeTouchedInboxPages(client, "company-1", { afterSubscription: true });
      if (outcome === "scope reset") {
        await client.resetQueries({ queryKey: key, exact: true });
        await vi.advanceTimersByTimeAsync(0);
        expect(cursors).toEqual(["start", "older", "start", "start"]);
        expect(observer.getCurrentResult().data?.pageParams).toEqual(["start"]);
        return;
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(originalSignal?.aborted).toBe(true);
      if (outcome === "temporary failure") {
        expect(cursors).toEqual(["start", "older", "start"]);
        expect(observer.getCurrentResult().data).toMatchObject({ authorizationPending: true });
        checkpointFailed = false;
        reauthorizeTouchedInboxPages(client, "company-1", { afterSubscription: true });
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(cursors).toEqual(["start", "older", "start", ...(outcome === "temporary failure" ? ["start"] : []), "fresh-older"]);
      expect(observer.getCurrentResult().data?.pageParams).toEqual(["start", "fresh-older"]);
    } finally { close(); }
  });

  it("drains a queued refresh after optimistic mutation cancels the running read", async () => {
    let hold = false;
    const { observer, cursors, close } = touchedFixture(async (_cursor, signal) => {
      if (hold) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      return { items: [{ id: "current" }], nextAfterUpdated: null };
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      hold = true;
      void observer.refetch();
      await invalidateInboxIssueQueries(client, "company-1");
      hold = false;
      await cancelInboxIssueQueries(client, "company-1");
      await invalidateInboxIssueQueries(client, "company-1");
      await vi.advanceTimersByTimeAsync(0);
      expect(cursors).toEqual(["start", "start", "start"]);
      expect(observer.getCurrentResult().fetchStatus).toBe("idle");
    } finally { close(); }
  });

  it("does not let optimistic archive cancellation interrupt an access checkpoint", async () => {
    let authorizedRead: AbortSignal | undefined;
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    const { observer, close } = touchedFixture(async (_cursor, signal) => {
      if (++reads > 1) {
        authorizedRead = signal;
        await hold;
      }
      return { items: [{ id: "archived" }, { id: "keep" }], nextAfterUpdated: null };
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      reauthorizeTouchedInboxPages(client, "company-1", { afterSubscription: true });
      await cancelInboxIssueQueries(client, "company-1");
      removeIssueFromInboxCaches(client, "company-1", "archived");
      expect(authorizedRead?.aborted).toBe(false);
      expect(observer.getCurrentResult().data).toMatchObject({ authorizationPending: true });
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(observer.getCurrentResult().data).not.toHaveProperty("authorizationPending");
      expect(observer.getCurrentResult().data?.pages[0]?.items).toEqual([{ id: "keep" }]);
    } finally { release(); close(); }
  });

  it("does not restore an acknowledged archive from a held append if the rebuild fails", async () => {
    let archived = false;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let olderReads = 0;
    const { key, observer, cursors, close } = touchedFixture(async cursor => {
      if (cursor === "start") return { items: archived ? [] : [{ id: "archived" }, { id: "keep" }], nextAfterUpdated: "older" };
      if (olderReads++ > 0) throw new Error("Rebuild failed on page two");
      await pending;
      return { items: [{ id: "older-task" }], nextAfterUpdated: null };
    });
    const painted: string[][] = [];
    const stopRecording = observer.subscribe(result => {
      painted.push(result.data?.pages.flatMap(page => page.items.map(issue => issue.id)) ?? []);
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      startTouchedInboxAppend(client, key);
      await cancelInboxIssueQueries(client, "company-1");
      removeIssueFromInboxCaches(client, "company-1", "archived");
      archived = true;
      await invalidateTaskArchiveQueries(client, "company-1");
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(cursors).toEqual(["start", "older", "start", "older"]);
      expect(observer.getCurrentResult().data?.pages.flatMap(page => page.items.map(issue => issue.id))).toEqual(["keep", "older-task"]);
      expect(painted.filter(rows => rows.includes("older-task"))).not.toContainEqual(["archived", "keep", "older-task"]);
    } finally { release(); stopRecording(); close(); }
  });

  it.each(["authorized", "revoked", "authorized with resumed append pending"] as const)(
    "rolls back a failed archive using only the fresh authorized range: %s",
    async outcome => {
      let initial = true;
      let checkpoint = true;
      let release!: () => void;
      const resumed = new Promise<void>(resolve => { release = resolve; });
      const { key, observer, cursors, close } = touchedFixture(async (cursor, signal) => {
        if (cursor === "older") {
          await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
          return { items: [], nextAfterUpdated: null };
        }
        if (cursor === "fresh-older") {
          await resumed;
          return { items: [{ id: "old-task" }], nextAfterUpdated: null };
        }
        if (initial) {
          initial = false;
          return { items: [{ id: "task", title: "Before authorization" }, { id: "other" }], nextAfterUpdated: "older", generation: "1" };
        }
        if (checkpoint) {
          checkpoint = false;
          return {
            items: [...(outcome === "revoked" ? [] : [{ id: "task", title: "Fresh authorized title" }]), { id: "other" }],
            nextAfterUpdated: "fresh-older",
            generation: "2",
          };
        }
        throw new Error("Reconciliation unavailable");
      });
      try {
        await vi.advanceTimersByTimeAsync(0);
        startTouchedInboxAppend(client, key);
        await cancelInboxIssueQueries(client, "company-1");
        const snapshot = snapshotInboxIssueCaches(client, "company-1");
        removeIssueFromInboxCaches(client, "company-1", "task");
        reauthorizeTouchedInboxPages(client, "company-1", { afterSubscription: true });
        if (outcome !== "authorized with resumed append pending") release();
        await vi.advanceTimersByTimeAsync(0);
        expect(cursors).toEqual(["start", "older", "start", "fresh-older"]);
        expect(observer.getCurrentResult().data?.pages[0]?.items).toEqual([{ id: "other" }]);

        restoreIssueToInboxCaches(client, snapshot, "task");
        const reconciliation = invalidateInboxIssueQueries(client, "company-1");
        release();
        await reconciliation;
        await vi.advanceTimersByTimeAsync(0);
        expect(cursors).toEqual(["start", "older", "start", "fresh-older", "start"]);
        expect(observer.getCurrentResult().data?.pages.flatMap(page => page.items)).toEqual([
          ...(outcome === "revoked" ? [] : [{ id: "task", title: "Fresh authorized title" }]),
          { id: "other" }, { id: "old-task" },
        ]);
      } finally { release(); close(); }
    },
  );

  it("pauses a failing query during an outage and refreshes it on recovery", async () => {
    let down = true;
    const queryFn = vi.fn(async () => {
      if (down) throw gatewayDown();
      return "fresh";
    });
    const observer = new QueryObserver(client, { queryKey: ["issue", "1"], queryFn });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getSnapshot().status).toBe("reconnecting");
    expect(onlineManager.isOnline()).toBe(false);

    await vi.advanceTimersByTimeAsync(30_000);
    // Paused, not failed, and not hammering the server.
    expect(observer.getCurrentResult()).toMatchObject({ status: "pending", fetchStatus: "paused" });
    expect(queryFn).toHaveBeenCalledTimes(1);

    down = false;
    probe.mockResolvedValue({ reachable: true });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(store.getSnapshot().status).toBe("online");
    expect(observer.getCurrentResult()).toMatchObject({ status: "success", data: "fresh" });
    unsubscribe();
  });

  it("keeps cached data when a background refetch hits an outage", async () => {
    let down = false;
    const observer = new QueryObserver(client, {
      queryKey: ["issue", "2"],
      queryFn: async () => {
        if (down) throw gatewayDown();
        return "loaded";
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    down = true;
    void observer.refetch();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(observer.getCurrentResult()).toMatchObject({ data: "loaded", error: null });
    unsubscribe();
  });

  it("refreshes active queries once on recovery", async () => {
    const queryFn = vi.fn(async () => "ok");
    const observer = new QueryObserver(client, { queryKey: ["list"], queryFn, staleTime: Infinity });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);
    store.reportError(gatewayDown());
    await vi.advanceTimersByTimeAsync(0);
    probe.mockResolvedValue({ reachable: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(queryFn).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("does not treat setQueryData as proof the server is back", async () => {
    store.reportError(gatewayDown());
    await vi.advanceTimersByTimeAsync(0);
    client.setQueryData(["optimistic"], "local");
    expect(store.getSnapshot().status).toBe("reconnecting");
  });

  it("does not infer server recovery from an unrelated in-flight query", async () => {
    let finish!: (value: null) => void;
    const pending = new Promise<null>(resolve => { finish = resolve; });
    const observer = new QueryObserver(client, { queryKey: ["npm-registry"], queryFn: () => pending });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    store.reportError(gatewayDown());
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getSnapshot().status).toBe("reconnecting");
    finish(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getSnapshot().status).toBe("reconnecting");
    expect(onlineManager.isOnline()).toBe(false);
    probe.mockResolvedValue({ reachable: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.getSnapshot().status).toBe("online");
    unsubscribe();
  });

  it("does not infer server recovery from an unrelated mutation", async () => {
    store.reportError(gatewayDown());
    await vi.advanceTimersByTimeAsync(0);
    const observer = new MutationObserver(client, { mutationFn: async () => "external success" });
    await observer.mutate();
    expect(store.getSnapshot().status).toBe("reconnecting");
    expect(onlineManager.isOnline()).toBe(false);
  });

  it("fails an ordinary mutation fast during an outage", async () => {
    const mutationFn = vi.fn(async () => {
      throw gatewayDown();
    });
    const observer = new MutationObserver(client, { mutationFn });
    await expect(observer.mutate()).rejects.toBeInstanceOf(ApiError);
    expect(mutationFn).toHaveBeenCalledTimes(1);
  });

  it("pauses an idempotent mutation across an outage and resends it on reconnect", async () => {
    let down = true;
    const mutationFn = vi.fn(async (value: string) => {
      if (down) throw gatewayDown();
      return value;
    });
    const observer = new MutationObserver(client, { mutationFn, meta: { replay: "idempotent" } });
    const result = observer.mutate("title");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(observer.getCurrentResult()).toMatchObject({ status: "pending", isPaused: true });
    expect(mutationFn).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().pendingWrites).toBe(1);

    down = false;
    probe.mockResolvedValue({ reachable: true });
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(result).resolves.toBe("title");
    expect(mutationFn).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().pendingWrites).toBe(0);
  });

  it("toasts readable copy for a failed opted-in mutation without its own handler", async () => {
    const observer = new MutationObserver(client, {
      mutationFn: async () => {
        throw new ApiError("Title is required", 422, { error: "Title is required" });
      },
      meta: { errorToast: true },
    });
    await observer.mutate().catch(() => undefined);
    expect(notifyMutationError).toHaveBeenCalledWith({ title: "Check your input", body: "Title is required" });
  });

  it("toasts a transient failure the banner does not cover", async () => {
    const observer = new MutationObserver(client, {
      mutationFn: async () => {
        throw new ApiError("Slow down", 429, null);
      },
      meta: { errorToast: true },
    });
    await observer.mutate().catch(() => undefined);
    expect(notifyMutationError).toHaveBeenCalledWith({
      title: "Connection interrupted",
      body: "Proprio is temporarily unavailable. Please try again in a moment.",
    });
  });

  it("does not toast covered transient failures, handled mutations, or mutations that did not opt in", async () => {
    const fail = (error: unknown) => async () => {
      throw error;
    };
    store.reportError(gatewayDown());
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getSnapshot().status).toBe("reconnecting");
    await new MutationObserver(client, {
      mutationFn: fail(gatewayDown()),
      meta: { errorToast: true },
    }).mutate().catch(() => undefined);
    await new MutationObserver(client, {
      mutationFn: fail(new ApiError("No", 403, null)),
      onError: () => undefined,
      meta: { errorToast: true },
    }).mutate().catch(() => undefined);
    // Surfaces that render `mutation.error` inline must not get a second copy.
    await new MutationObserver(client, {
      mutationFn: fail(new ApiError("No", 403, null)),
    }).mutate().catch(() => undefined);
    expect(notifyMutationError).not.toHaveBeenCalled();
  });

  it("reports an unexpected query error to Sentry once per query", async () => {
    const queryFn = vi.fn(async () => {
      throw new ApiError("boom", 500, { error: "boom" });
    });
    const observer = new QueryObserver(client, { queryKey: ["broken"], queryFn, retry: false });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    await observer.refetch();
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(expect.any(ApiError), ["broken"]);
    unsubscribe();
  });

  it("does not report a query that was cancelled without reverting", async () => {
    const queryFn = vi.fn(() => new Promise<string>(() => {}));
    const observer = new QueryObserver(client, { queryKey: ["issues", "detail", "PAP-1"], queryFn });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    await client.cancelQueries({ queryKey: ["issues", "detail"] }, { revert: false });
    expect(observer.getCurrentResult().error?.message).toBe("CancelledError");
    expect(reportError).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("leaves a cache-only alias stale instead of refetching it without a queryFn", async () => {
    client.setQueryData(["issues", "detail", "issue-uuid"], { id: "issue-uuid", title: "Seeded" });
    const queryFn = vi.fn(async () => "fetched");
    client.setQueryData(["issues", "detail", "PAP-1"], "seeded");
    await client.prefetchQuery({ queryKey: ["issues", "detail", "PAP-1"], queryFn, staleTime: 0 });
    queryFn.mockClear();

    void client.invalidateQueries({ queryKey: ["issues", "detail"], refetchType: "inactive" });
    void client.refetchQueries({ queryKey: ["issues", "detail"], type: "all" });
    await vi.advanceTimersByTimeAsync(60_000);

    const alias = client.getQueryCache().find({ queryKey: ["issues", "detail", "issue-uuid"], exact: true });
    expect(alias?.state.status).toBe("success");
    expect(alias?.state.isInvalidated).toBe(true);
    expect(alias?.state.data).toEqual({ id: "issue-uuid", title: "Seeded" });
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(reportError).not.toHaveBeenCalled();

    const aliasQueryFn = vi.fn(async () => ({ id: "issue-uuid", title: "Fresh" }));
    const observer = new QueryObserver(client, { queryKey: ["issues", "detail", "issue-uuid"], queryFn: aliasQueryFn });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(aliasQueryFn).toHaveBeenCalledTimes(1);
    expect(observer.getCurrentResult().data).toEqual({ id: "issue-uuid", title: "Fresh" });
    unsubscribe();
  });

  it("keeps the caller's refetch predicate", async () => {
    const keep = vi.fn(async () => "keep");
    const skip = vi.fn(async () => "skip");
    await client.prefetchQuery({ queryKey: ["keep"], queryFn: keep });
    await client.prefetchQuery({ queryKey: ["skip"], queryFn: skip });

    await client.refetchQueries({ predicate: (query) => query.queryKey[0] === "keep" });

    expect(keep).toHaveBeenCalledTimes(2);
    expect(skip).toHaveBeenCalledTimes(1);
  });
});
