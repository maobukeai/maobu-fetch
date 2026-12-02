/** Bound simultaneous share-link resolutions and task writes, keeping results in selection order. */
export async function createSelectedTasks<T, R>(
  selected: readonly T[],
  create: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(selected.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < selected.length) {
      const index = nextIndex++;
      try {
        results[index] = { status: "fulfilled", value: await create(selected[index], index) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, selected.length) }, worker));
  return results;
}
