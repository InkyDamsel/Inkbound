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

/** A read-only chooser handoff. Retire on account change, cancellation,
 * wrong scope or second selection. A consumed/retired signal must never
 * silently fall back to the normal writable investigation path. */
export function createDetectiveChoiceHandoff<T>() {
  let generation = 0;
  let entries = new WeakMap<AbortSignal, { author: string; bookId: string; names: Set<string>; result: T }>();
  const choiceSignals = new WeakSet<AbortSignal>();
  return {
    begin() {
      const started = generation;
      return (signal: AbortSignal | undefined, author: string, bookId: string, names: readonly string[], result: T): boolean => {
        if (!signal) return false;
        choiceSignals.add(signal);
        if (started !== generation || signal.aborted || !author.trim() || !bookId || names.length < 2 || entries.has(signal)) return false;
        entries.set(signal, { author: author.trim(), bookId, names: new Set(names), result });
        return true;
      };
    },
    take(signal: AbortSignal | undefined, author: string, series: string, bookIds: readonly string[]):
      { kind: 'ordinary' } | { kind: 'invalid' } | { kind: 'selected'; result: T } {
      if (!signal || !choiceSignals.has(signal)) return { kind: 'ordinary' };
      const entry = entries.get(signal);
      entries.delete(signal);
      if (!entry || signal.aborted || !entry.names.has(series) || !bookIds.includes(entry.bookId)) return { kind: 'invalid' };
      // A multi-author roster may intentionally have a blank author query.
      // Retain seed records but never reuse a different author query.
      if (author.trim() !== entry.author && author.trim()) return { kind: 'invalid' };
      return { kind: 'selected', result: entry.result };
    },
    clear() {
      generation++;
      entries = new WeakMap();
    },
  };
}
