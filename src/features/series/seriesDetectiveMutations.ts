import type { UserBookRecord } from '../../types';
import type { SeriesDetectiveCandidate } from './seriesDetective';
import type { SeriesOverrides } from './seriesOverrides';
import { resolveEffectiveSeriesMetadata } from './seriesLibrary';
import { resolveDetectiveOwnership } from './seriesDetectiveDiscovery';
import { canPersistDetectiveMembership, verifiedDetectiveWritePosition } from './seriesDetectiveClaims';

export interface DetectiveSeriesUpdateRequest {
  bookId: string;
  candidate: SeriesDetectiveCandidate;
}

/** Both Detective apply/connect actions share this pure, fail-closed planner.
 * No mutation of input records, no manual override writes, no deletion.
 */
export function planDetectiveSeriesUpdates(
  books: UserBookRecord[], requests: unknown, overrides: SeriesOverrides = {},
): { books: UserBookRecord[]; updated: number } {
  if (!Array.isArray(requests) || !requests.length) return { books, updated: 0 };
  const byId = new Map<string, SeriesDetectiveCandidate>();
  const duplicates = new Set<string>();
  for (const request of requests) {
    if (!request || typeof request.bookId !== 'string' || !request.bookId.trim()) continue;
    if (byId.has(request.bookId)) duplicates.add(request.bookId);
    byId.set(request.bookId, request.candidate);
  }
  let updated = 0;
  const next = books.map((book) => {
    const candidate = byId.get(book.id);
    if (!candidate || duplicates.has(book.id) || !canPersistDetectiveMembership(candidate)) return book;
    if (typeof candidate.work?.title !== 'string' || !candidate.work.title.trim()
      || !Array.isArray(candidate.work.authors) || !candidate.work.authors.every((author) => typeof author === 'string')
      || !Array.isArray(candidate.work.editions) || !candidate.edition
      || ![candidate.edition, ...candidate.work.editions].every((edition) => edition && typeof edition === 'object')) return book;
    const match = resolveDetectiveOwnership(candidate, books, overrides);
    if (match.status !== 'owned' || match.book.id !== book.id) return book;
    const existing = resolveEffectiveSeriesMetadata(book, overrides);
    const name = candidate.seriesName.trim();
    const savedName = book.work.seriesName?.trim();
    if (existing?.source === 'manual' || (existing && existing.name.trim() !== name)
      || (savedName && savedName !== name)) return book;
    const position = verifiedDetectiveWritePosition(candidate);
    const savedPosition = book.work.seriesOrder;
    // An existing orphan position cannot be assigned to an unrelated series.
    if (!savedName && savedPosition != null && savedPosition !== position) return book;
    const fillName = !savedName;
    const fillPosition = savedPosition == null && position !== undefined;
    if (!fillName && !fillPosition) return book;
    updated++;
    return { ...book, work: { ...book.work,
      ...(fillName ? { seriesName: name } : {}),
      ...(fillPosition ? { seriesOrder: position } : {}),
    } };
  });
  return { books: updated ? next : books, updated };
}
