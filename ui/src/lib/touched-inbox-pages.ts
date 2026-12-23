import type { InfiniteData, Query, QueryClient, QueryKey } from "@tanstack/react-query";
import type { CompactIssueUpdatedPage } from "@groktopus/shared";
import { queryKeys } from "./queryKeys";

export const TOUCHED_INBOX_PAGES = "updated-pages";
export type TouchedInboxPage = CompactIssueUpdatedPage & { generation?: string };
export type TouchedInboxData = InfiniteData<TouchedInboxPage, string> & { authorizationPending?: true };

export function isTouchedInboxPages({ queryKey }: Pick<Query, "queryKey">) {
  return queryKey[0] === "issues" && queryKey[3] === TOUCHED_INBOX_PAGES
    && (queryKey[2] === "touched-by-me" || queryKey[2] === "unread-touched-by-me");
}

export function denyTouchedInboxPages(client: QueryClient, companyId: string, userId: string, failingKey: QueryKey) {
  const cache = client.getQueryCache();
  const failing = cache.find({ queryKey: failingKey, exact: true });
  for (const query of cache.findAll({ queryKey: queryKeys.issues.list(companyId), predicate: query =>
    isTouchedInboxPages(query) && query.queryKey[4] === userId,
  })) {
    if (query !== failing) void client.cancelQueries({ queryKey: query.queryKey, exact: true });
    query.setState({ data: { pages: [], pageParams: [], authorizationPending: true } });
    if (query !== failing) query.invalidate();
  }
  // Retire the reads entirely: a response already resolving when access is
  // denied must not be able to write back into a reset query.
  client.removeQueries({ predicate: ({ queryKey: key }) =>
    (key[0] === "issues" && key[1] === companyId && (
      (key[2] === "inbox-source-search" && key[3] === userId) ||
      (key[2] === "search" && key[7] === "inbox-supplement" && key[8] === userId)
    )),
  });
  client.removeQueries({ queryKey: ["external-objects", "issue-summaries", companyId],
    predicate: ({ queryKey }) => queryKey[4] === "inbox" && queryKey[5] === userId,
  });
}

export function resetInboxLinkedStatuses(client: QueryClient, companyId: string) {
  void client.resetQueries({
    queryKey: ["external-objects", "issue-summaries", companyId],
    predicate: ({ queryKey }) => queryKey[4] === "inbox",
  });
}

export function reauthorizeTouchedInboxPages(
  client: QueryClient,
  companyId: string,
  { afterSubscription = false }: { afterSubscription?: boolean } = {},
) {
  const cache = client.getQueryCache();
  let shouldResetLinkedStatuses = false;
  for (const query of cache.findAll({ queryKey: queryKeys.issues.list(companyId), predicate: isTouchedInboxPages })) {
    const data = query.state.data as TouchedInboxData | undefined;
    if (!afterSubscription && data?.authorizationPending && query.state.fetchStatus !== "idle") continue;
    const filters = { queryKey: query.queryKey, exact: true };
    // The socket does not replay events, so a read that began before it opened
    // cannot authorize the cached pages after subscription.
    if (data || afterSubscription) void client.cancelQueries(filters);
    if (data) {
      shouldResetLinkedStatuses = true;
      query.setState({ data: { ...data, authorizationPending: true } });
    }
    void client.invalidateQueries(filters, { cancelRefetch: false });
  }
  if (shouldResetLinkedStatuses) resetInboxLinkedStatuses(client, companyId);
}
