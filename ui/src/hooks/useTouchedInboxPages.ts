import { useMemo, useSyncExternalStore } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { INBOX_MINE_ISSUE_STATUS_FILTER, type Issue } from "@groktopus/shared";
import { issuesApi } from "../api/issues";
import { ApiError } from "../api/client";
import { queryKeys } from "../lib/queryKeys";
import { denyTouchedInboxPages, TOUCHED_INBOX_PAGES, type TouchedInboxData, type TouchedInboxPage } from "../lib/touched-inbox-pages";
import { getTouchedInboxInvalidator, startTouchedInboxAppend } from "../lib/touched-inbox-refresh";

const PAGE_SIZE = 100;
const NO_ISSUES: Issue[] = [];
let nextGeneration = 0;

export function useTouchedInboxPages({
  companyId, userId, tab, excludeArchived, enabled, staleTime,
}: {
  companyId: string | null;
  userId: string | null;
  tab: string;
  excludeArchived: boolean;
  enabled: boolean;
  staleTime: number;
}) {
  const filters = {
    status: INBOX_MINE_ISSUE_STATUS_FILTER,
    inboxArchivedByUserId: excludeArchived ? "me" : undefined,
    includeRoutineExecutions: true,
    includeLiveDescendantSummary: true,
    limit: PAGE_SIZE,
  };
  const client = useQueryClient();
  const continuation = getTouchedInboxInvalidator(client);
  const queryKey = [
      ...(excludeArchived ? queryKeys.issues.listUnreadTouchedByMe(companyId!) : queryKeys.issues.listTouchedByMe(companyId!)),
      TOUCHED_INBOX_PAGES, userId, tab, filters,
  ] as const;
  const query = useInfiniteQuery<TouchedInboxPage, Error, TouchedInboxData, typeof queryKey, string>({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      try {
        const page = await issuesApi.listTouchedPage(companyId!, filters, pageParam, signal);
        return pageParam === "start" ? { ...page, generation: String(++nextGeneration) } : page;
      } catch (error) {
        if (!signal.aborted && isAccessDenial(error)) denyTouchedInboxPages(client, companyId!, userId!, queryKey);
        throw error;
      }
    },
    enabled: enabled && !!companyId && !!userId,
    initialPageParam: "start",
    getNextPageParam: (page) => page.nextAfterUpdated ?? undefined,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime,
    structuralSharing: (previous, incoming) => continuation.sharePageData(queryKey, previous, incoming),
  });
  const accessLost = enabled && (query.data?.authorizationPending === true || isAccessDenial(query.error));
  const loadFailed = useSyncExternalStore(
    continuation.subscribeToAppendFailure,
    () => continuation.appendFailed(queryKey),
    () => false,
  );
  const pages = !enabled || accessLost ? undefined : query.data?.pages;
  const rows = useMemo(() => {
    if (!pages) return NO_ISSUES;
    // Prefer the copy from the earlier page (the newer position) when a task
    // moves across the boundary. A refresh rebuilds the loaded range from page one.
    const byId = new Map<string, Issue>();
    for (const page of pages) {
      for (const issue of page.items) if (!byId.has(issue.id)) byId.set(issue.id, issue as Issue);
    }
    return [...byId.values()];
  }, [pages]);
  return {
    query, rows, accessLost, loadFailed,
    loadOlder: () => {
      if (enabled && query.hasNextPage && !accessLost) startTouchedInboxAppend(client, queryKey);
    },
  };
}

function isAccessDenial(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}
