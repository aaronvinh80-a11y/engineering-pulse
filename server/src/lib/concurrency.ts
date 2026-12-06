/**
 * Runs `task` for every item with at most `limit` tasks in flight. Workers share one
 * iterator, so each item is taken exactly once. The first failure stops new work and is
 * rethrown once in-flight tasks settle.
 */
export async function forEachWithConcurrency<T>(
  items: Iterable<T>,
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  const iterator = items[Symbol.iterator]();
  let failed = false;
  const worker = async (): Promise<void> => {
    for (let next = iterator.next(); !next.done && !failed; next = iterator.next()) {
      try {
        await task(next.value);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: limit }, worker));
  const rejection = results.find((result) => result.status === 'rejected');
  if (rejection) throw rejection.reason;
}
