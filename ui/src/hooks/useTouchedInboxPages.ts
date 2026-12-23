import { useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { INBOX_MINE_ISSUE_STATUS_FILTER, type Issue } from "@groktopus/shared";
import { issuesApi } from "../api/issues";
import { ApiError } from "../api/client";
import { queryKeys } from "../lib/queryKeys";

const PAGE_SIZE = 100;
const NO_ISSUES: Issue[] = [];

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
  const query = useInfiniteQuery({
    queryKey: [
      ...(excludeArchived ? queryKeys.issues.listUnreadTouchedByMe(companyId!) : queryKeys.issues.listTouchedByMe(companyId!)),
      "updated-pages", userId, tab, filters,
    ],
    queryFn: ({ pageParam, signal }) => issuesApi.listTouchedPage(companyId!, filters, pageParam, signal),
    enabled: enabled && !!companyId && !!userId,
    initialPageParam: "start",
    getNextPageParam: (page) => page.nextAfterUpdated ?? undefined,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime,
  });
  const accessLost = query.error instanceof ApiError && [401, 403, 404].includes(query.error.status);
  const pages = accessLost ? undefined : query.data?.pages;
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
  return { query, rows, accessLost };
}
