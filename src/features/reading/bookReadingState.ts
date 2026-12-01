import type { Edition, ReadingCompletion, ReadingStatus, UserBookRecord } from '../../types';
import { localDateKey } from './sessionAnalytics';
import { canonicalReadingDateKey } from './inkboundActivity';

export interface BookReadingState {
  status: ReadingStatus;
  isFinished: boolean;
  activeEdition?: Edition;
  completedUnits: number;
  totalUnits?: number;
  progressPercentage: number;
  progressNeedsCorrection: boolean;
}

export function getActiveEdition(book: UserBookRecord): Edition | undefined {
  return book.editions.find((edition) => edition.id === book.activeEditionId) ?? book.editions[0];
}

/**
 * Finished and 100% are one canonical reading state in Inkbound.
 *
 * Imported trackers often carry an explicit Read/Finished shelf without an exact
 * page/minute endpoint. We should not invent historical page numbers, but a title
 * explicitly marked Finished is complete and must present as 100% everywhere.
 * This helper normalizes the stored percentage while leaving page/minute endpoints
 * untouched when the source did not provide them.
 */
export function reconcileFinishedBookProgress(book: UserBookRecord): UserBookRecord {
  if (book.status !== 'finished' || book.progressPercentage === 100) return book;
  return { ...book, progressPercentage: 100 };
}

export function getBookReadingState(book: UserBookRecord): BookReadingState {
  const activeEdition = getActiveEdition(book);
  const isAudiobook = activeEdition?.format === 'audiobook';
  const completedUnits = Math.max(0, isAudiobook ? book.progressMinutes : book.progressPages);
  const totalUnits = isAudiobook ? activeEdition?.audiobookDurationMins : activeEdition?.pageCount;
  const hasKnownTotal = typeof totalUnits === 'number' && Number.isFinite(totalUnits) && totalUnits > 0;
  const isFinished = book.status === 'finished';

  const calculatedPercentage = hasKnownTotal
    ? Math.round((completedUnits / totalUnits!) * 100)
    : Math.max(0, Math.round(book.progressPercentage || 0));
  const progressPercentage = isFinished
    ? 100
    : Math.max(0, Math.min(100, calculatedPercentage));

  // A non-finished record at/above a known endpoint is contradictory and should
  // be corrected. Finished is already canonical 100% regardless of whether an
  // imported source supplied the exact final page/minute endpoint.
  const progressNeedsCorrection = hasKnownTotal
    ? !isFinished && calculatedPercentage >= 100
    : false;

  return {
    status: book.status,
    isFinished,
    activeEdition,
    completedUnits,
    totalUnits: hasKnownTotal ? totalUnits : undefined,
    progressPercentage,
    progressNeedsCorrection,
  };
}

/**
 * Canonical reader-facing percentage. Derived screens must use this instead of
 * reading UserBookRecord.progressPercentage directly, because Finished records
 * imported without a final page/minute endpoint still present as 100% complete.
 */
export function getCanonicalProgressPercentage(book: UserBookRecord): number {
  return getBookReadingState(book).progressPercentage;
}

/**
 * Canonical aggregate progress for any derived book grouping (collections,
 * series, dashboards, etc.). Keeping the average here prevents feature screens
 * from recreating completion rules independently.
 */
export function getAverageBookProgress(books: UserBookRecord[]): number {
  if (books.length === 0) return 0;
  return Math.round(
    books.reduce((sum, book) => sum + getCanonicalProgressPercentage(book), 0) / books.length,
  );
}

/**
 * Canonical reading-status transition. Any surface that changes status should use
 * this helper so status, completion percentage, and reading-history dates cannot
 * drift apart.
 *
 * Inkbound never fabricates a start date. Marking a title Finished records the
 * finish date only; the start date remains whatever the reader or source actually
 * supplied. Moving a title back to TBR or Wishlist clears reading dates because
 * those statuses mean the title is not part of the reader's active/read history.
 */
export function withReadingStatus(book: UserBookRecord, status: ReadingStatus, date = localDateKey()): UserBookRecord {
  if (status === 'finished') return withFinishedDate(book, date);

  if (status === 'tbr' || status === 'wishlist') {
    return {
      ...book,
      status,
      customReadingStatusId: undefined,
      progressPercentage: 0,
      dateStarted: undefined,
      dateFinished: undefined,
    };
  }

  return {
    ...book,
    status,
    customReadingStatusId: status === 'custom' ? book.customReadingStatusId : undefined,
    dateStarted: status === 'currently-reading' ? book.dateStarted ?? date : book.dateStarted,
    dateFinished: undefined,
  };
}

/**
 * Explicit correction of the current finish date. The mirrored date and its
 * unique completion are one recorded read, so editing it must not add a reread.
 * Clearing only removes that dated completion; other reads and the reader's
 * known reread count survive. Ambiguous histories are kept for manual review.
 */
export function withFinishedDate(book: UserBookRecord, date?: string): UserBookRecord {
  const history = getReadingCompletions(book);
  const storedHistory = book.readingCompletions?.length ? book.readingCompletions : history;
  const matching = book.dateFinished ? history.filter((entry) => entry.date === book.dateFinished) : [];

  if (!date) {
    if (matching.length !== 1) return { ...book, dateFinished: undefined };
    const rereadCount = Math.max(book.rereadCount ?? 0, Math.max(0, history.length - 1));
    return {
      ...book,
      dateFinished: undefined,
      readingCompletions: storedHistory.filter((entry) => entry.id !== matching[0].id),
      ...(rereadCount > 0 || book.rereadCount !== undefined ? { rereadCount } : {}),
    };
  }

  const finishedBook: UserBookRecord = {
    ...book,
    status: 'finished',
    customReadingStatusId: undefined,
    progressPercentage: 100,
    dateFinished: date,
  };
  if (book.dateFinished === date) return finishedBook;
  if (matching.length === 1) {
    return {
      ...finishedBook,
      readingCompletions: storedHistory.map((entry) => entry.id === matching[0].id ? { ...entry, date } : entry),
    };
  }
  // A mirrored date that cannot identify one event is not permission to add a
  // second read or rewrite several historical events.
  if (book.dateFinished && history.length) return finishedBook;
  if (book.status !== 'finished' || !history.length) {
    return appendReadingCompletion({ ...finishedBook, dateFinished: undefined }, date, 'manual');
  }
  return finishedBook;
}

export function getReadingCompletions(book: UserBookRecord): ReadingCompletion[] {
  const explicit = (book.readingCompletions ?? []).filter((completion) => Boolean(completion.date));
  if (explicit.length > 0) return [...explicit].sort((a, b) => a.date.localeCompare(b.date));
  if (book.dateFinished) return [{ id: `legacy-${book.id}-${book.dateFinished}`, date: book.dateFinished, source: 'legacy-finish' }];
  return [];
}

export function getRereadCompletions(book: UserBookRecord): ReadingCompletion[] {
  const explicit = (book.readingCompletions ?? []).filter((completion) => Boolean(completion.date));
  if (explicit.length === 0) return [];
  return [...explicit].sort((a, b) => a.date.localeCompare(b.date)).slice(1);
}

export function getEffectiveRereadCount(book: UserBookRecord): number {
  return Math.max(Math.max(0, book.rereadCount ?? 0), getRereadCompletions(book).length);
}

/** Completed reading events in a dated period, including recorded rereads.
 * Legacy undated reread counts cannot be assigned to a month or year.
 * Completion history supersedes the legacy dateFinished mirror to avoid duplicates.
 */
export function countCompletedReadsInPeriod(book: UserBookRecord, start: string, end: string): number {
  const completions = getReadingCompletions(book);
  if (completions.length > 0) {
    return completions.filter((entry) => {
      const date = canonicalReadingDateKey(entry.date);
      return date !== null && date >= start && date <= end;
    }).length;
  }
  return 0;
}

export function appendReadingCompletion(book: UserBookRecord, date = localDateKey(), source: ReadingCompletion['source'] = 'tracked'): UserBookRecord {
  const existing = getReadingCompletions(book);
  const latest = existing.at(-1);
  if (latest?.date === date) return { ...book, readingCompletions: existing, rereadCount: Math.max(book.rereadCount ?? 0, Math.max(0, existing.length - 1)), dateFinished: date };
  const next: ReadingCompletion = { id: `completion-${book.id}-${date}-${existing.length + 1}`, date, source };
  const readingCompletions = [...existing, next];
  return { ...book, readingCompletions, rereadCount: Math.max(book.rereadCount ?? 0, Math.max(0, readingCompletions.length - 1)), dateFinished: date };
}
