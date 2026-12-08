/** One-shot, in-memory handoff between seed lookup and roster discovery.
 * Never shares results across user investigations, different query text,
 * or a different selected book. Failed/partial results are reused as-is,
 * so a duplicate lookup cannot bypass provider cooldown or conceal failure.
 * This is not a catalog cache or a source of mutation authority. */
export function createDetectiveAuthorReuse<T>() {
  const entries = new WeakMap<AbortSignal, { author: string; series: string; bookId: string; result: T }>();
  return {
    forget(signal?: AbortSignal): void {
      if (signal) entries.delete(signal);
    },
    remember(signal: AbortSignal | undefined, author: string, series: string, bookId: string, result: T): void {
      if (!signal || signal.aborted || !author.trim() || !series.trim() || !bookId) return;
      entries.set(signal, { author: author.trim(), series: series.trim(), bookId, result });
    },
    take(signal: AbortSignal | undefined, author: string, series: string, bookIds: readonly string[]): T | undefined {
      if (!signal) return undefined;
      const entry = entries.get(signal);
      entries.delete(signal);
      if (!entry || signal.aborted || entry.author !== author.trim() || entry.series !== series.trim()
        || !bookIds.includes(entry.bookId)) return undefined;
      return entry.result;
    },
  };
}
