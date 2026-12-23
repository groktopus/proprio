import { expect, it } from "vitest";
import { runInboxSearchRead } from "./inbox-search-requests";

it("reads nine search batches and a supplement below the task-list concurrency cap", async () => {
  const controllers = Array.from({ length: 11 }, () => new AbortController());
  const readIds: number[] = [];
  const finish: Array<() => void> = [];
  let active = 0;
  let peak = 0;
  const reads = controllers.map(({ signal }, index) => runInboxSearchRead(signal, async () => {
    active += 1;
    readIds.push(index);
    peak = Math.max(peak, active);
    await new Promise<void>(resolve => finish.push(resolve));
    active -= 1;
    return index;
  }).catch(() => "aborted"));
  await Promise.resolve();
  expect(readIds).toEqual([0, 1, 2, 3]);
  controllers[4]!.abort();
  for (const count of [8, 10, 10]) {
    finish.splice(0).forEach(release => release());
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    expect(readIds).toHaveLength(count);
  }
  expect(await Promise.all(reads)).toEqual([0, 1, 2, 3, "aborted", 5, 6, 7, 8, 9, 10]);
  expect(peak).toBe(4);
});
