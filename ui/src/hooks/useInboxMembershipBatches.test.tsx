// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useInboxMembershipBatches } from "./useInboxMembershipBatches";

const size = 100;
const taskIds = (count: number, start = 0) => Array.from({ length: count }, (_, i) => `task-${i + start}`);

function fixture(read: (ids: string[], signal: AbortSignal) => Promise<string[]> = async ids => ids) {
  const client = new QueryClient();
  const root = createRoot(document.createElement("div"));
  const requests = vi.fn(read);
  const prefix = ["issues", "inbox-source-search"];
  let result: ReturnType<typeof useInboxMembershipBatches<string[]>>;
  function Harness({ ids, scope, enabled }: { ids: string[]; scope: string; enabled: boolean }) {
    result = useInboxMembershipBatches({
      scope, ids, enabled, size, read: requests,
      queryKey: batch => [...prefix, scope, batch],
    });
    return null;
  }
  return {
    requests,
    render: (ids: string[], scope = "company-viewer-search", enabled = true) => act(() => root.render(
      <QueryClientProvider client={client}><Harness ids={ids} scope={scope} enabled={enabled} /></QueryClientProvider>,
    )),
    active: () => client.getQueryCache().findAll({ queryKey: prefix, type: "active" }),
    refresh: () => act(async () => { await client.invalidateQueries({ queryKey: prefix }); }),
    settledIds: () => result.settled.flatMap(batch => batch.data.filter(id => batch.ids.includes(id))),
    close: async () => {
      await act(() => root.unmount());
      client.clear();
    },
  };
}

it.each([1, 99, 100, 101, 200, 201])("bounds query count and refresh reads as a %i-task window rolls", async count => {
  const f = fixture();
  const limit = 2 * Math.ceil(count / size);
  try {
    await f.render(taskIds(count));
    expect(f.active()).toHaveLength(Math.ceil(count / size));
    let peak = 0;
    for (let start = 1; start <= 100; start++) {
      await f.render(taskIds(count, start));
      peak = Math.max(peak, f.active().length);
    }
    expect(peak).toBeLessThanOrEqual(limit);
    expect(f.requests.mock.calls.length).toBeLessThanOrEqual(Math.ceil(count / size) + 2 * 100);
    f.requests.mockClear();
    await f.refresh();
    expect(f.requests.mock.calls.length).toBeLessThanOrEqual(limit);
    expect(f.requests.mock.calls.every(([ids]) => ids.length <= size)).toBe(true);
    await vi.waitFor(() => expect(new Set(f.settledIds())).toEqual(new Set(taskIds(count, 100))));
    await f.render([]);
    expect(f.active()).toHaveLength(0);
  } finally { await f.close(); }
});

it("drops carried matches when the compacted batch confirms they no longer match", async () => {
  let latest: string[] | undefined;
  const f = fixture(async ids => latest ?? ids);
  try {
    await f.render(taskIds(100));
    await vi.waitFor(() => expect(f.settledIds()).toHaveLength(100));
    latest = [];
    await f.render(taskIds(100, 1));
    await f.render(taskIds(100, 2));
    await vi.waitFor(() => expect(f.settledIds()).toEqual([]));
  } finally { await f.close(); }
});

it("keeps the settled queries on append and reorder at exact page boundaries", async () => {
  const f = fixture();
  try {
    await f.render(taskIds(100));
    await vi.waitFor(() => expect(f.settledIds()).toHaveLength(100));
    const first = f.active()[0];
    await f.render(taskIds(200));
    await f.render(taskIds(201).reverse());
    await vi.waitFor(() => expect(f.settledIds()).toHaveLength(201));
    expect(f.active()).toContain(first);
    expect(f.requests.mock.calls.map(([ids]) => ids.length)).toEqual([100, 100, 1]);
  } finally { await f.close(); }
});

it("keeps still-active settled matches during compaction, but not after access or scope changes", async () => {
  let hold = false;
  let sawAbort = false;
  const f = fixture(async (ids, signal) => {
    if (hold) await new Promise<void>(resolve => {
      signal.addEventListener("abort", () => { sawAbort = true; resolve(); }, { once: true });
    });
    return ids;
  });
  try {
    await f.render(taskIds(100));
    await vi.waitFor(() => expect(f.settledIds()).toHaveLength(100));
    hold = true;
    await f.render(taskIds(100, 1));
    await f.render(taskIds(100, 2));
    expect(f.active()).toHaveLength(1);
    expect(f.settledIds()).toEqual(taskIds(98, 2));
    await f.render(taskIds(100, 2), "access-denied", false);
    expect(f.settledIds()).toEqual([]);
    expect(f.active()).toHaveLength(0);
    expect(sawAbort).toBe(true);
    await f.render(taskIds(100, 2), "other-company-viewer-search");
    expect(f.settledIds()).toEqual([]);
  } finally { await f.close(); }
});
