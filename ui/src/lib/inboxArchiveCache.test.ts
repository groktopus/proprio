import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { CompactIssue, Issue } from "@groktopus/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  beginLocalInboxArchive,
  boundLocalInboxArchive,
  clearLocalInboxArchive,
  confirmLocalInboxArchive,
  filterLocalInboxArchivedIssues,
  getIssuePresenceInActiveInboxCaches,
  getLocalInboxArchiveIssueIds,
  removeIssueFromInboxCaches,
  restoreIssueToInboxCaches,
  snapshotInboxIssueCaches,
} from "./inboxArchiveCache";
import { queryKeys } from "./queryKeys";
import type { TouchedInboxData } from "./touched-inbox-pages";

function issue(id: string): Issue & CompactIssue {
  return { id } as Issue & CompactIssue;
}

describe("inboxArchiveCache", () => {
  afterEach(() => {
    vi.useRealTimers();
    for (const issueId of getLocalInboxArchiveIssueIds("company-1")) {
      clearLocalInboxArchive("company-1", issueId);
    }
  });

  it("restores only the failed archive during overlapping optimistic removals", () => {
    const companyId = "company-1";
    const queryClient = new QueryClient();
    const queryKey = [...queryKeys.issues.listMineByMe(companyId), "with-routine-executions"] as const;

    queryClient.setQueryData<Issue[]>(queryKey, [
      issue("issue-a"),
      issue("issue-b"),
      issue("issue-c"),
    ]);

    const archiveASnapshot = snapshotInboxIssueCaches(queryClient, companyId);
    removeIssueFromInboxCaches(queryClient, companyId, "issue-a");

    const archiveBSnapshot = snapshotInboxIssueCaches(queryClient, companyId);
    removeIssueFromInboxCaches(queryClient, companyId, "issue-b");

    restoreIssueToInboxCaches(queryClient, archiveASnapshot, "issue-a");

    expect(queryClient.getQueryData<Issue[]>(queryKey)?.map((cachedIssue) => cachedIssue.id)).toEqual([
      "issue-a",
      "issue-c",
    ]);

    restoreIssueToInboxCaches(queryClient, archiveBSnapshot, "issue-b");

    expect(queryClient.getQueryData<Issue[]>(queryKey)?.map((cachedIssue) => cachedIssue.id)).toEqual([
      "issue-a",
      "issue-b",
      "issue-c",
    ]);
  });

  it("restores a paged row without undoing another removal or repopulating a reset cache", async () => {
    const companyId = "company-1";
    const queryClient = new QueryClient();
    const queryKey = [...queryKeys.issues.listTouchedByMe(companyId), "updated-pages", "viewer", "recent"];
    const first = { items: [issue("newest")], nextAfterUpdated: "cursor", generation: "before-reset" };
    const second = { items: [issue("a"), issue("b"), issue("c")], nextAfterUpdated: "final-cursor" };
    const initial = { pages: [first, second], pageParams: ["start", "cursor"] };
    queryClient.setQueryData(queryKey, initial);

    const snapshot = snapshotInboxIssueCaches(queryClient, companyId);
    removeIssueFromInboxCaches(queryClient, companyId, "b");
    removeIssueFromInboxCaches(queryClient, companyId, "c");
    const appended = { items: [issue("oldest")], nextAfterUpdated: null };
    queryClient.setQueryData<TouchedInboxData>(queryKey, (current) => ({
      pages: [...current!.pages, appended], pageParams: [...current!.pageParams, "final-cursor"],
    }));
    restoreIssueToInboxCaches(queryClient, snapshot, "b");
    expect(queryClient.getQueryData(queryKey)).toEqual({
      pageParams: ["start", "cursor", "final-cursor"],
      pages: [first, { ...second, items: [issue("a"), issue("b")] }, appended],
    });

    await queryClient.resetQueries({ queryKey });
    const authorized = { pages: [{ ...first, generation: "after-reset" }, { ...second, items: [issue("a")] }], pageParams: ["start", "cursor"] };
    queryClient.setQueryData(queryKey, authorized);
    restoreIssueToInboxCaches(queryClient, snapshot, "b");
    expect(queryClient.getQueryData(queryKey)).toEqual(authorized);
  });

  it("filters locally archived issues until confirmed grace expires", () => {
    vi.useFakeTimers();
    const issues = [issue("issue-a"), issue("issue-b")];

    beginLocalInboxArchive("company-1", "issue-a");
    expect(filterLocalInboxArchivedIssues("company-1", issues)).toEqual([issue("issue-b")]);

    confirmLocalInboxArchive("company-1", "issue-a");
    vi.advanceTimersByTime(4_999);
    expect(filterLocalInboxArchivedIssues("company-1", issues)).toEqual([issue("issue-b")]);

    vi.advanceTimersByTime(1);
    expect(filterLocalInboxArchivedIssues("company-1", issues)).toEqual(issues);
  });

  it("does not let a completed archive release a newer operation's hide flag", () => {
    const releaseOld = beginLocalInboxArchive("company-1", "issue-a");
    const releaseNew = beginLocalInboxArchive("company-1", "issue-a");
    releaseOld();
    expect(getLocalInboxArchiveIssueIds("company-1").has("issue-a")).toBe(true);
    releaseNew();
    expect(getLocalInboxArchiveIssueIds("company-1").has("issue-a")).toBe(false);
    releaseOld();
    releaseNew();
    expect(getLocalInboxArchiveIssueIds("company-1").size).toBe(0);
  });

  it("does not expire an in-flight archive before post-settle bounding starts", () => {
    vi.useFakeTimers();
    beginLocalInboxArchive("company-1", "issue-a");

    vi.advanceTimersByTime(30_000);
    expect(getLocalInboxArchiveIssueIds("company-1").has("issue-a")).toBe(true);

    boundLocalInboxArchive("company-1", "issue-a");
    vi.advanceTimersByTime(29_999);
    expect(getLocalInboxArchiveIssueIds("company-1").has("issue-a")).toBe(true);

    vi.advanceTimersByTime(1);
    expect(getLocalInboxArchiveIssueIds("company-1").has("issue-a")).toBe(false);
  });

  it("distinguishes present, absent, and unavailable active inbox data", () => {
    const companyId = "company-1";
    const queryClient = new QueryClient();
    const queryKey = [...queryKeys.issues.listMineByMe(companyId), "with-routine-executions"] as const;

    expect(getIssuePresenceInActiveInboxCaches(queryClient, companyId, "issue-a")).toBe("unknown");

    queryClient.setQueryData<Issue[]>(queryKey, [issue("issue-a")]);
    const observer = new QueryObserver<Issue[]>(queryClient, {
      queryKey,
      queryFn: async () => [],
    });
    const unsubscribe = observer.subscribe(() => undefined);

    expect(getIssuePresenceInActiveInboxCaches(queryClient, companyId, "issue-a")).toBe("present");
    queryClient.setQueryData<Issue[]>(queryKey, [issue("issue-b")]);
    expect(getIssuePresenceInActiveInboxCaches(queryClient, companyId, "issue-a")).toBe("absent");

    unsubscribe();
  });
});
