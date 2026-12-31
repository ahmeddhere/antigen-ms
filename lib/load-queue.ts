/**
 * Runs loads one after another, never two at once, so an older answer cannot overwrite a newer one.
 * Requests that arrive while a load runs are merged into a single next load. The returned promise settles when a load
 * that started after the request is done. Parts of a failed load stay marked and are asked for again next time.
 */
export function loadQueue<T>(run: (parts: Set<T>) => Promise<void>) {
  let current: Promise<void> = Promise.resolve();
  let next: Promise<void> | null = null;
  let wanted = new Set<T>();
  return (parts: Iterable<T>): Promise<void> => {
    for (const p of parts) wanted.add(p);
    if (!next) {
      next = current
        .catch(() => {})
        .then(async () => {
          const now = wanted;
          wanted = new Set();
          next = null;
          try {
            await run(now);
          } catch (e) {
            for (const p of now) wanted.add(p);
            throw e;
          }
        });
      current = next;
    }
    return next;
  };
}
