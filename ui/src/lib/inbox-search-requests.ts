// Leave room under the task list's eight-request actor/client limit for the
// page and other board reads, even when searching many already-loaded pages.
const SEARCH_CONCURRENCY = 4;
let active = 0;
const queued: Array<() => void> = [];

export function runInboxSearchRead<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = () => {
      signal.removeEventListener("abort", abort);
      active += 1;
      void Promise.resolve().then(() => {
        signal.throwIfAborted();
        return read();
      }).then(resolve, reject).finally(() => {
        active -= 1;
        queued.shift()?.();
      });
    };
    const abort = () => {
      const index = queued.indexOf(start);
      if (index >= 0) queued.splice(index, 1);
      reject(signal.reason);
    };
    if (signal.aborted) return reject(signal.reason);
    if (active < SEARCH_CONCURRENCY) start();
    else {
      queued.push(start);
      signal.addEventListener("abort", abort, { once: true });
    }
  });
}
