import { useState } from "react";
import { useQueries, useQueryClient, type QueryKey } from "@tanstack/react-query";

type SettledBatch<T> = { ids: string[]; data: T };
type Membership<T> = { scope: string; batches: string[][]; fallback: SettledBatch<T>[] };

function partition(ids: string[], size: number) {
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += size) batches.push(ids.slice(i, i + size));
  return batches;
}

export function useInboxMembershipBatches<T>({ scope, ids, enabled, size, queryKey, read, staleTime }: {
  scope: string;
  ids: readonly string[];
  enabled: boolean;
  size: number;
  queryKey: (ids: string[]) => QueryKey;
  read: (ids: string[], signal: AbortSignal) => Promise<T>;
  staleTime?: number;
}) {
  const client = useQueryClient();
  const [membership, setMembership] = useState<Membership<T>>({ scope, batches: [], fallback: [] });
  const previous = membership.scope === scope ? membership : { scope, batches: [], fallback: [] };
  const activeIds = new Set(enabled ? ids : []);
  const retained = previous.batches.filter(batch => batch.some(id => activeIds.has(id)));
  const assigned = new Set(retained.flat());
  const added = [...activeIds].filter(id => !assigned.has(id));
  let activeBatches = retained.length === previous.batches.length && added.length === 0
    ? previous.batches
    : [...retained, ...partition(added, size)];
  let fallback = previous.fallback;
  // Preserve settled batch identities on normal appends, but cap the number
  // reread by one invalidation when churn leaves the batches sparse.
  if (activeBatches.length > 2 * Math.ceil(activeIds.size / size)) {
    fallback = retained.flatMap<SettledBatch<T>>(batch => {
      const data = client.getQueryData<T>(queryKey(batch));
      return data === undefined ? [] : [{ data, ids: batch }];
    }).concat(fallback);
    activeBatches = partition([...activeIds], size);
  }
  const queries = useQueries({ queries: activeBatches.map(batch => ({
    queryKey: queryKey(batch), queryFn: ({ signal }: { signal: AbortSignal }) => read(batch, signal), staleTime, retry: false,
  })) });
  const settled = queries.flatMap<SettledBatch<T>>((query, index) => query.data === undefined ? [] : [{
    data: query.data, ids: activeBatches[index]!.filter(id => activeIds.has(id)),
  }]);
  if (fallback.length) {
    const uncovered = new Set(activeIds);
    for (const batch of settled) for (const id of batch.ids) uncovered.delete(id);
    const remaining = fallback.flatMap(batch => {
      const visible = batch.ids.filter(id => uncovered.delete(id));
      if (!visible.length) return [];
      return [visible.length === batch.ids.length ? batch : { ...batch, ids: visible }];
    });
    if (remaining.length !== fallback.length || remaining.some((batch, i) => batch !== fallback[i])) fallback = remaining;
  }
  if (scope !== membership.scope || activeBatches !== membership.batches || fallback !== membership.fallback) {
    setMembership({ scope, batches: activeBatches, fallback });
  }
  const visibleSettled = settled.concat(fallback);
  const failures = queries.filter(query => query.isError);
  return {
    settled: visibleSettled,
    isLoading: visibleSettled.length === 0 && queries.some(query => query.isLoading),
    error: failures[0]?.error ?? null,
    retry: () => { failures.forEach(query => { void query.refetch({ cancelRefetch: false }); }); },
  };
}
