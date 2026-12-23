import type { InvalidateQueryFilters, Query, QueryClient } from "@tanstack/react-query";
import { getPageVisibility } from "./page-visibility";
import { isTouchedInboxPages, type TouchedInboxData } from "./touched-inbox-pages";

export function createTouchedInboxLiveInvalidator(client: QueryClient): Pick<QueryClient, "invalidateQueries"> {
  const cache = client.getQueryCache();
  const pending = new WeakMap<Query, { refetch: boolean }>();

  return {
    invalidateQueries(filters: InvalidateQueryFilters = {}) {
      if (filters.queryKey?.length && filters.queryKey[0] !== "issues") return client.invalidateQueries(filters);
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
            void client.invalidateQueries({
              queryKey: query.queryKey, exact: true,
              refetchType: intent.refetch && getPageVisibility().visible ? "active" : "none",
            }, { cancelRefetch: false });
          });
        });
      }
      if (!deferred.size) return client.invalidateQueries(filters);
      return client.invalidateQueries({
        ...filters,
        predicate: (query) => !deferred.has(query) && (filters.predicate?.(query) ?? true),
      });
    },
  };
}
