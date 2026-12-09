import type { SeriesDetectiveCandidate } from './seriesDetective';
import type { DetectiveSeriesUpdateRequest } from './seriesDetectiveMutations';
import { canPersistDetectiveMembership } from './seriesDetectiveClaims';

interface RegistryOptions {
  now?: () => number;
  maxEntries?: number;
  maxAgeMs?: number;
}

interface RetainedCandidate {
  candidate: SeriesDetectiveCandidate;
  createdAt: number;
  signal?: AbortSignal;
  targetBookId?: string;
}

const freezeSnapshot = (value: unknown, visited = new WeakSet<object>()): void => {
  if (!value || typeof value !== 'object' || visited.has(value)) return;
  visited.add(value);
  for (const child of Object.values(value)) freezeSnapshot(child, visited);
  Object.freeze(value);
};

/** Project roster results without granting new references in an explicitly
 * read-only investigation. The engine alone supplies its retain capability.
 * Strip any incoming reference without modifying the original record. */
export function projectDetectiveRosterCandidates(
  candidates: readonly SeriesDetectiveCandidate[],
  retain: (candidate: SeriesDetectiveCandidate) => SeriesDetectiveCandidate,
  readOnly: boolean,
): SeriesDetectiveCandidate[] {
  return candidates.map((candidate) => {
    if (!readOnly) return retain(candidate);
    const clean = { ...candidate };
    delete clean.candidateRef;
    return clean;
  });
}

/**
 * Each factory creates an isolated registry. The engine keeps its production
 * instance private: UI code receives references, never its retain capability.
 * This protects event evidence provenance, not against arbitrary same-origin JS.
 */
export const createDetectiveCandidateRegistry = (options: RegistryOptions = {}) => {
  const now = options.now ?? Date.now;
  const maxEntries = options.maxEntries ?? 1000;
  const maxAgeMs = options.maxAgeMs ?? 30 * 60 * 1000;
  if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0
    || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
    throw new RangeError('Detective candidate registry limits must be positive and finite.');
  }

  const retained = new Map<string, RetainedCandidate>();
  const signalGenerations = new WeakMap<AbortSignal, number>();
  let generation = 0;

  const prune = (time: number): void => {
    for (const [reference, entry] of retained) {
      if (!Number.isFinite(time) || time < entry.createdAt || time - entry.createdAt >= maxAgeMs
        || entry.signal?.aborted) retained.delete(reference);
    }
  };

  const newReference = (): string | null => {
    // Web Crypto is required. Never substitute predictable IDs when unavailable.
    if (typeof globalThis.crypto?.getRandomValues !== 'function') return null;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
        const reference = 'detective-' + [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
        if (!retained.has(reference)) return reference;
      }
    } catch {
      // An unavailable entropy source must not make a candidate writable.
    }
    return null;
  };

  const begin = (signal?: AbortSignal) => {
    // Capture before asynchronous discovery. clear() also rejects late results
    // from requests that started in a previous account or library context.
    // Seed detection and roster discovery may start sequentially with the same
    // signal. It remains in its original context even if clear() runs between
    // those calls; only a fresh UI controller can enter the next generation.
    if (signal && !signalGenerations.has(signal)) signalGenerations.set(signal, generation);
    const requestGeneration = signal ? signalGenerations.get(signal)! : generation;
    return {
      retain(candidate: SeriesDetectiveCandidate, targetBookId?: string): SeriesDetectiveCandidate {
        const clean = { ...candidate };
        delete clean.candidateRef;
        if (requestGeneration !== generation || signal?.aborted || !canPersistDetectiveMembership(clean)
          || (targetBookId !== undefined && (typeof targetBookId !== 'string' || !targetBookId.trim()))) return clean;
        const time = now();
        prune(time);
        if (!Number.isFinite(time)) return clean;

        let snapshot: SeriesDetectiveCandidate;
        try {
          // The display object and provider responses must not share mutable
          // claims, work identities, or edition fields with retained evidence.
          snapshot = structuredClone(clean);
          freezeSnapshot(snapshot);
        } catch {
          return clean;
        }
        const reference = newReference();
        if (!reference) return clean;
        while (retained.size >= maxEntries) retained.delete(retained.keys().next().value!);
        retained.set(reference, { candidate: snapshot, createdAt: time, signal, targetBookId });
        return { ...clean, candidateRef: reference };
      },
    };
  };

  const resolveAdds = (references: unknown): SeriesDetectiveCandidate[] | null => {
    if (!Array.isArray(references) || references.length > maxEntries) return null;
    prune(now());
    const entries: RetainedCandidate[] = [];
    for (const reference of references) {
      const entry = typeof reference === 'string' ? retained.get(reference) : undefined;
      if (!entry || entry.targetBookId !== undefined) return null;
      entries.push(entry);
    }
    // Do not expose the stored object even to internal mutation callers.
    return entries.map((entry) => structuredClone(entry.candidate));
  };

  const resolveUpdates = (requests: unknown): DetectiveSeriesUpdateRequest[] | null => {
    if (!Array.isArray(requests) || requests.length > maxEntries) return null;
    prune(now());
    const entries: Array<{ bookId: string; entry: RetainedCandidate }> = [];
    for (const request of requests) {
      if (!request || typeof request !== 'object' || Array.isArray(request)
        || typeof request.bookId !== 'string' || !request.bookId.trim()) return null;
      const entry = typeof request.candidateRef === 'string' ? retained.get(request.candidateRef) : undefined;
      if (!entry || (entry.targetBookId !== undefined && entry.targetBookId !== request.bookId)) return null;
      entries.push({ bookId: request.bookId, entry });
    }
    // Preserve duplicate targets so the existing planner can reject ambiguity.
    return entries.map(({ bookId, entry }) => ({ bookId, candidate: structuredClone(entry.candidate) }));
  };

  return {
    begin,
    resolveAdds,
    resolveUpdates,
    clear(): void {
      generation++;
      retained.clear();
    },
  };
};
