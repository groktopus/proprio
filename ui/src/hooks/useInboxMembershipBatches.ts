import { useState } from "react";
import { useQueries, type QueryKey } from "@tanstack/react-query";

export function useInboxMembershipBatches<T>({ scope, ids, enabled, size, queryKey, read, staleTime }: {
  scope: string;
  ids: readonly string[];
  enabled: boolean;
  size: number;
  queryKey: (ids: string[]) => QueryKey;
  read: (ids: string[], signal: AbortSignal) => Promise<T>;
  staleTime?: number;
}) {
  const [membership, setMembership] = useState({ scope, seen: new Set<string>(), batches: [] as string[][] });
  const previous = membership.scope === scope ? membership : { scope, seen: new Set<string>(), batches: [] };
  const activeIds = new Set(enabled ? ids : []);
  const added = [...activeIds].filter(id => !previous.seen.has(id));
  let current = previous;
  if (added.length > 0 || previous !== membership) {
    current = { scope, seen: new Set([...previous.seen, ...added]), batches: [...previous.batches] };
    for (let i = 0; i < added.length; i += size) current.batches.push(added.slice(i, i + size));
    setMembership(current);
  }

  // Keep a settled batch's identity when an append adds members or rows reorder.
  const activeBatches = current.batches.filter(batch => batch.some(id => activeIds.has(id)));
  const queries = useQueries({ queries: activeBatches.map(batch => ({
    queryKey: queryKey(batch), queryFn: ({ signal }: { signal: AbortSignal }) => read(batch, signal), staleTime, retry: false,
  })) });
  const settled = queries.flatMap((query, index) => query.data === undefined ? [] : [{
    data: query.data, ids: activeBatches[index]!.filter(id => activeIds.has(id)),
  }]);
  const failures = queries.filter(query => query.isError);
  return {
    settled,
    isLoading: settled.length === 0 && queries.some(query => query.isLoading),
    error: failures[0]?.error ?? null,
    retry: () => { failures.forEach(query => { void query.refetch({ cancelRefetch: false }); }); },
  };
}
