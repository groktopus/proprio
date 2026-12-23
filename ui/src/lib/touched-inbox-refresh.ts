import { replaceEqualDeep, type InvalidateOptions, type InvalidateQueryFilters, type Query, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { getPageVisibility } from "./page-visibility";
import { queryKeys } from "./queryKeys";
import { isTouchedInboxPages, resetInboxLinkedStatuses, type TouchedInboxData } from "./touched-inbox-pages";

type Work = {
  resumeAppend?: true;
  appendFailed?: true;
  refresh?: true;
  drainScheduled?: true;
  removedDuringFetch?: Set<string>;
  authorizedArchiveRollback?: Map<string, TouchedInboxData>;
};

const coordinators = new WeakMap<QueryClient, ReturnType<typeof createCoordinator>>();

function omitArchivedRows(data: TouchedInboxData, removed: ReadonlySet<string>) {
  const pages = data.pages.map(page => page.items.some(issue => removed.has(issue.id))
    ? { ...page, items: page.items.filter(issue => !removed.has(issue.id)) }
    : page);
  return pages.some((page, index) => page !== data.pages[index]) ? { ...data, pages } : data;
}

export function isTouchedInboxAppendInFlight(query: Query) {
  return isTouchedInboxPages(query) && query.state.fetchStatus !== "idle"
    && query.state.fetchMeta?.fetchMore?.direction === "forward";
}

export function isTouchedInboxProtectedRead(query: Query) {
  return isTouchedInboxPages(query) && query.state.fetchStatus !== "idle"
    && (isTouchedInboxAppendInFlight(query) || (query.state.data as TouchedInboxData | undefined)?.authorizationPending === true);
}

export function startTouchedInboxAppend(client: QueryClient, queryKey: QueryKey) {
  getTouchedInboxInvalidator(client).append(queryKey);
}

export function reauthorizeTouchedInboxPages(client: QueryClient, companyId: string, options?: { afterSubscription?: boolean }) {
  getTouchedInboxInvalidator(client).reauthorize(companyId, options?.afterSubscription === true);
}

export function getTouchedInboxInvalidator(client: QueryClient, invalidate?: QueryClient["invalidateQueries"]) {
  const existing = coordinators.get(client);
  if (existing) return existing;
  const coordinator = createCoordinator(client, invalidate);
  coordinators.set(client, coordinator);
  return coordinator;
}

function createCoordinator(
  client: QueryClient,
  invalidate: QueryClient["invalidateQueries"] = (filters, options) => options === undefined
    ? client.invalidateQueries(filters)
    : client.invalidateQueries(filters, options),
) {
  const cache = client.getQueryCache();
  const work = new WeakMap<Query, Work>();
  const retryListeners = new Set<() => void>();
  const lookup = (queryKey: QueryKey) => cache.find({ queryKey, exact: true });
  const dataOf = (query: Query) => query.state.data as TouchedInboxData | undefined;
  const canAppend = (query: Query) => !!dataOf(query)?.pages.at(-1)?.nextAfterUpdated;
  const notifyRetry = () => retryListeners.forEach(listener => listener());

  const workFor = (query: Query) => {
    let state = work.get(query);
    if (!state) work.set(query, state = {});
    return state;
  };
  const startAppend = (query: Query, state: Work) => {
    if (!query.isActive() || dataOf(query)?.authorizationPending || !canAppend(query) || isTouchedInboxAppendInFlight(query)) return;
    const interruptRefresh = query.state.fetchStatus !== "idle";
    if (interruptRefresh) state.refresh = true;
    // Bind the continuation to this cache entry, not to a mounted observer
    // that can change its query key while authorization is in flight.
    void query.fetch(undefined, { cancelRefetch: interruptRefresh, meta: { fetchMore: { direction: "forward" } } })
      .catch(() => undefined);
  };

  const drain = (query: Query, state: Work) => {
    if (state.drainScheduled || (!state.resumeAppend && !state.refresh)) return;
    state.drainScheduled = true;
    queueMicrotask(() => {
      delete state.drainScheduled;
      if (work.get(query) !== state || !query.isActive() || query.state.fetchStatus !== "idle") return;
      if (state.resumeAppend && !dataOf(query)?.authorizationPending && getPageVisibility().visible) {
        delete state.resumeAppend;
        if (canAppend(query)) {
          startAppend(query, state);
          return;
        }
      }
      if (state.refresh) {
        delete state.refresh;
        query.invalidate();
        if (getPageVisibility().visible) {
          void client.refetchQueries({ queryKey: query.queryKey, exact: true, type: "active" }, { cancelRefetch: false });
        }
      }
    });
  };

  cache.subscribe(event => {
    const { query } = event;
    if (!isTouchedInboxPages(query)) return;
    if (event.type === "removed" || (event.type === "observerRemoved" && !query.isActive())) {
      const refresh = work.get(query)?.refresh;
      if (work.delete(query)) notifyRetry();
      if (event.type === "observerRemoved" && refresh) query.invalidate();
      return;
    }
    if (event.type !== "updated") return;
    const { action } = event;
    if (action.type === "setState" && !dataOf(query)?.pages.length) {
      if (work.delete(query)) notifyRetry();
      return;
    }
    if (query.state.fetchStatus !== "idle") return;
    const forward = query.state.fetchMeta?.fetchMore?.direction === "forward";
    const state = work.get(query);
    if (!state) return;
    if (action.type === "success" && !action.manual) {
      if (!forward && state.authorizedArchiveRollback) {
        const generation = dataOf(query)?.pages[0]?.generation;
        for (const [issueId, data] of state.authorizedArchiveRollback) {
          if (data.pages[0]?.generation !== generation) state.authorizedArchiveRollback.delete(issueId);
        }
      }
      if (forward || !canAppend(query)) {
        delete state.appendFailed;
        notifyRetry();
      }
    }
    if (action.type === "error" && forward && canAppend(query)) {
      state.appendFailed = true;
      notifyRetry();
    }
    if (action.type === "error" || action.type === "setState" || (action.type === "success" && !action.manual)) {
      const removed = state.removedDuringFetch;
      delete state.removedDuringFetch;
      const data = dataOf(query);
      if (removed && data && action.type === "setState" && action.state.fetchStatus === "idle") {
        const cleaned = omitArchivedRows(data, removed);
        if (cleaned !== data) query.setState({ data: cleaned });
      }
      // Cancellation restores the previous state, including its stale bit.
      // The mutation that cancelled it will invalidate again when it settles.
      if (action.type === "setState" && action.state.fetchStatus === "idle" && state.refresh) {
        delete state.refresh;
        query.invalidate();
      }
      drain(query, state);
    }
  });

  return {
    append(queryKey: QueryKey) {
      const query = lookup(queryKey);
      if (query) startAppend(query, workFor(query));
    },
    appendFailed(queryKey: QueryKey) {
      const query = lookup(queryKey);
      return !!query && canAppend(query) && work.get(query)?.appendFailed === true;
    },
    subscribeToAppendFailure(listener: () => void) {
      retryListeners.add(listener);
      return () => { retryListeners.delete(listener); };
    },
    sharePageData(queryKey: QueryKey, previous: unknown, incoming: unknown) {
      const query = lookup(queryKey);
      if (!query || !isTouchedInboxProtectedRead(query)) return replaceEqualDeep(previous, incoming);
      const state = work.get(query);
      const removed = state?.removedDuringFetch;
      const prior = previous as TouchedInboxData | undefined;
      let data = incoming as TouchedInboxData;
      const forward = isTouchedInboxAppendInFlight(query);
      if (forward && prior && data.pages.length > prior.pages.length
        && prior.pages[0]?.generation === data.pages[0]?.generation
        && prior.pageParams.every((cursor, i) => cursor === data.pageParams[i])) {
        // TanStack appends to the pages captured at fetch start, not to the
        // cache after an optimistic archive or rollback.
        data = { ...data, pages: [...prior.pages, ...data.pages.slice(prior.pages.length)] };
      }
      const generation = data.pages[0]?.generation;
      if (state && removed && !forward && prior?.authorizationPending && !data.authorizationPending
        && generation && generation !== prior.pages[0]?.generation) {
        // Only a row returned by this completed access check can be restored
        // in its new generation. A missing row is not evidence of access.
        const rollback = new Map<string, TouchedInboxData>();
        for (const page of data.pages) {
          for (const { id } of page.items) if (removed.has(id)) rollback.set(id, data);
        }
        state.authorizedArchiveRollback = rollback;
      }
      if (removed) data = omitArchivedRows(data, removed);
      return replaceEqualDeep(previous, data);
    },
    preserveArchiveRemoval(query: Query, issueId: string) {
      if (isTouchedInboxProtectedRead(query)) (workFor(query).removedDuringFetch ??= new Set()).add(issueId);
    },
    allowArchiveRollback(query: Query, issueId: string) {
      const state = work.get(query);
      state?.removedDuringFetch?.delete(issueId);
      const fresh = state?.authorizedArchiveRollback?.get(issueId);
      state?.authorizedArchiveRollback?.delete(issueId);
      return fresh;
    },
    reauthorize(companyId: string, afterSubscription: boolean) {
      let hasCachedPages = false;
      for (const query of cache.findAll({ queryKey: queryKeys.issues.list(companyId), predicate: isTouchedInboxPages })) {
        const data = dataOf(query);
        if (!afterSubscription && data?.authorizationPending && query.state.fetchStatus !== "idle") continue;
        const state = workFor(query);
        const removed = state.removedDuringFetch;
        if (isTouchedInboxAppendInFlight(query)) state.resumeAppend = true;
        delete state.refresh;
        const filters = { queryKey: query.queryKey, exact: true };
        // No pre-subscription read can authorize the cached range.
        if (data || afterSubscription) void client.cancelQueries(filters);
        if (data) {
          hasCachedPages = true;
          query.setState({ data: { ...data, authorizationPending: true } });
        }
        if (removed) state.removedDuringFetch = removed;
        query.invalidate();
        void client.refetchQueries({ ...filters, type: "active" }, { cancelRefetch: false });
      }
      if (hasCachedPages) resetInboxLinkedStatuses(client, companyId);
    },
    invalidateQueries(filters: InvalidateQueryFilters = {}, options?: InvalidateOptions) {
      if (filters.queryKey?.length && filters.queryKey[0] !== "issues") return invalidate(filters, options);
      const deferred = new Set<Query>();
      const refetchType = filters.refetchType ?? filters.type ?? "active";
      const refetchActive = refetchType === "active" || refetchType === "all";
      for (const query of cache.findAll(filters)) {
        if (!isTouchedInboxPages(query)) continue;
        if (query.state.fetchStatus === "idle") {
          const state = work.get(query);
          if (state && refetchActive && query.isActive()) delete state.refresh;
          continue;
        }
        deferred.add(query);
        query.invalidate();
        if (refetchActive && query.isActive()) workFor(query).refresh = true;
      }
      if (!deferred.size) return invalidate(filters, options);
      return invalidate({
        ...filters,
        predicate: (query) => !deferred.has(query) && (filters.predicate?.(query) ?? true),
      }, options);
    },
  };
}
