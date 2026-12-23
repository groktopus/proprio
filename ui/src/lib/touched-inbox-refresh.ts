import type { InvalidateOptions, InvalidateQueryFilters, Query, QueryClient, QueryKey } from "@tanstack/react-query";
import { getPageVisibility } from "./page-visibility";
import { isTouchedInboxPages, type TouchedInboxData } from "./touched-inbox-pages";

const coordinators = new WeakMap<QueryClient, Pick<QueryClient, "invalidateQueries">>();

export function isTouchedInboxAppendInFlight(query: Query) {
  return isTouchedInboxPages(query) && query.state.fetchStatus !== "idle"
    && query.state.fetchMeta?.fetchMore?.direction === "forward";
}

export function startTouchedInboxAppend(
  client: QueryClient,
  queryKey: QueryKey,
  fetchOlder: (options: { cancelRefetch: boolean }) => Promise<unknown>,
) {
  const query = client.getQueryCache().find({ queryKey, exact: true });
  const data = query?.state.data as TouchedInboxData | undefined;
  if (!query || !data || data.authorizationPending || isTouchedInboxAppendInFlight(query)) return;

  // An explicit continuation gets a turn even during a stream of background
  // updates. Reconcile the interrupted refresh after the append, not before it.
  const interruptRefresh = query.state.fetchStatus !== "idle";
  void fetchOlder({ cancelRefetch: interruptRefresh });
  if (interruptRefresh) void getTouchedInboxInvalidator(client).invalidateQueries({ queryKey, exact: true });
}

export function getTouchedInboxInvalidator(
  client: QueryClient,
  invalidate: QueryClient["invalidateQueries"] = (filters, options) => options === undefined
    ? client.invalidateQueries(filters)
    : client.invalidateQueries(filters, options),
): Pick<QueryClient, "invalidateQueries"> {
  const existing = coordinators.get(client);
  if (existing) return existing;
  const cache = client.getQueryCache();
  const pending = new WeakMap<Query, { refetch: boolean }>();

  const coordinator: Pick<QueryClient, "invalidateQueries"> = {
    invalidateQueries(filters: InvalidateQueryFilters = {}, options?: InvalidateOptions) {
      if (filters.queryKey?.length && filters.queryKey[0] !== "issues") return invalidate(filters, options);
      const deferred = new Set<Query>();
      const refetch = (filters.refetchType ?? filters.type ?? "active") !== "none";
      for (const query of cache.findAll(filters)) {
        if (!isTouchedInboxPages(query)) continue;
        const queued = pending.get(query);
        const olderPageFailed = query.state.status === "error" && query.state.fetchMeta?.fetchMore?.direction === "forward";
        if (!queued && query.state.fetchStatus === "idle" && !olderPageFailed) continue;

        deferred.add(query);
        query.invalidate();
        if (queued) {
          queued.refetch ||= refetch;
          continue;
        }
        if (!query.isActive()) continue;

        const intent = { refetch };
        pending.set(query, intent);
        const unsubscribe = cache.subscribe(event => {
          if (event.query !== query) return;
          const stop = () => { pending.delete(query); unsubscribe(); };
          if (event.type === "removed") stop();
          if (event.type === "observerRemoved" && !query.isActive()) {
            stop();
            query.invalidate();
          }
          if (event.type !== "updated") return;
          if (event.action.type === "setState" && (!query.state.data
            || (query.state.data as TouchedInboxData).authorizationPending) && query.state.fetchStatus === "idle") stop();
          if (event.action.type === "error" && query.state.fetchMeta?.fetchMore?.direction !== "forward") stop();
          if (event.action.type !== "success" || event.action.manual) return;
          // Reconcile from the first page only after the append has committed.
          // A failed append keeps its cursor and retry button until it succeeds.
          queueMicrotask(() => {
            if (pending.get(query) !== intent) return;
            stop();
            void invalidate({
              queryKey: query.queryKey, exact: true,
              refetchType: intent.refetch && getPageVisibility().visible ? "active" : "none",
            }, { cancelRefetch: false });
          });
        });
      }
      if (!deferred.size) return invalidate(filters, options);
      return invalidate({
        ...filters,
        predicate: (query) => !deferred.has(query) && (filters.predicate?.(query) ?? true),
      }, options);
    },
  };
  coordinators.set(client, coordinator);
  return coordinator;
}
