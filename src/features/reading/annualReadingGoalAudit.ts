import type { UserBookRecord } from '../../types';
import { countCompletedReadsInPeriod, getReadingCompletions } from './bookReadingState';
import { canonicalReadingDateKey } from './inkboundActivity';

/**
 * Explain why a dated annual reading goal can differ from a "Finished" shelf.
 *
 * This is a read-only projection of the canonical reader records. In particular
 * it never assigns an undated finish/reread to the current year, synthesizes a
 * completion, deduplicates legitimate rereads, or modifies imported history.
 */
export interface AnnualReadingGoalAudit {
  year: number;
  completedReads: number;
  finishedTitlesAllYears: number;
  finishedOutsideSelectedYear: number;
  missingFinishDates: UserBookRecord[];
  conflictingFinishHistory: UserBookRecord[];
  undatedRereads: number;
}

export function getAnnualReadingGoalAudit(
  books: readonly UserBookRecord[],
  year: number,
): AnnualReadingGoalAudit {
  if (!Number.isInteger(year) || year < 1 || year > 9999) {
    throw new Error('Annual reading goal requires a valid calendar year.');
  }

  const start = `${year}-01-01`;
  const end = `${year}-12-31`;
  const audit: AnnualReadingGoalAudit = {
    year,
    completedReads: 0,
    finishedTitlesAllYears: 0,
    finishedOutsideSelectedYear: 0,
    missingFinishDates: [],
    conflictingFinishHistory: [],
    undatedRereads: 0,
  };

  for (const book of books) {
    const completions = getReadingCompletions(book);
    const knownDates = completions
      .map((event) => canonicalReadingDateKey(event.date))
      .filter((date): date is string => date !== null);
    const inYear = countCompletedReadsInPeriod(book, start, end);
    audit.completedReads += inYear;

    // An undated reread count is evidence of rereads, not of their year.
    // A completion list's first dated event is the original read; subsequent
    // events represent rereads only when recorded with dates.
    const datedRereads = Math.max(0, knownDates.length - 1);
    audit.undatedRereads += Math.max(0, (book.rereadCount ?? 0) - datedRereads);

    if (book.status !== 'finished') continue;
    audit.finishedTitlesAllYears += 1;

    if (!knownDates.length) {
      audit.missingFinishDates.push(book);
      continue;
    }

    const currentFinishDate = canonicalReadingDateKey(book.dateFinished);
    const hasExplicitHistory = (book.readingCompletions ?? []).some(
      (event) => canonicalReadingDateKey(event.date) !== null,
    );
    // If an explicitly saved completion list and the displayed finish date
    // disagree, no reader action proves whether this was a corrected date,
    // an additional reread, or a stale mirror. Flag it rather than double count.
    if (currentFinishDate && hasExplicitHistory && !knownDates.includes(currentFinishDate)) {
      audit.conflictingFinishHistory.push(book);
    } else if (inYear === 0) {
      audit.finishedOutsideSelectedYear += 1;
    }
  }

  return audit;
}
