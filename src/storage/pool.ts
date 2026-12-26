// Run fn over the items, a few at a time. After a failure no new item is
// started, and the error is thrown once the running ones are done, so nothing
// is still writing when the caller tries again.
export async function pool<T>(items: Iterable<T>, size: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  let next = 0;
  let failed = false;
  let error: unknown;
  const worker = async () => {
    while (!failed && next < queue.length) {
      try {
        await fn(queue[next++]);
      } catch (e) {
        if (!failed) error = e;
        failed = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, worker));
  if (failed) throw error;
}
