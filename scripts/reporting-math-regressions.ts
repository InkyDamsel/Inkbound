import assert from 'node:assert/strict';
import type { ReadingSession, UserBookRecord } from '../src/types';
import { getEffectivePagesReadForPeriod, getEffectivePageBreakdownForPeriod } from '../src/features/reading/readingPageTotals';
import { getAnnualReadingGoalAudit } from '../src/features/reading/annualReadingGoalAudit';
import { isRecordedReadingActivity } from '../src/features/reading/sessionAnalytics';
import { hasTrustworthyFinishedHistory } from '../src/features/reading/inkboundActivity';
import { getAverageBookRating } from '../src/features/reading/readingReportStats';

import { withReadingStatus, countCompletedReadsInPeriod } from '../src/features/reading/bookReadingState';

const book = (overrides: Partial<UserBookRecord> = {}): UserBookRecord => ({
  id: 'book-1',
  work: {
    id: 'work-1',
    title: 'Reporting Regression Book',
    author: 'Inkbound',
    summary: '',
    genres: ['Fiction'],
    publicationYear: 2026,
  },
  activeEditionId: 'edition-1',
  editions: [{
    id: 'edition-1',
    format: 'paperback',
    pageCount: 500,
    coverGradient: '',
  }],
  status: 'finished',
  ownership: 'owned',
  progressPages: 0,
  progressMinutes: 0,
  progressPercentage: 100,
  privateTags: [],
  priority: 'medium',
  moods: [],
  collections: [],
  dateAdded: '2026-01-01',
  dateFinished: '2026-08-20',
  ...overrides,
});

const pageSession = (
  id: string,
  date: string,
  startPage: number,
  endPage: number,
): ReadingSession => ({
  id,
  bookId: 'book-1',
  date,
  startTime: '20:00',
  endTime: '20:30',
  durationMinutes: 30,
  startPage,
  endPage,
  pagesRead: Math.max(0, endPage - startPage),
});

// Imported/manual historical finishes with a real end date and known page count
// must contribute to historical page reports even when Inkbound never observed
// the original reading sessions.
{
  const imported = book({
    id: 'book-import-1',
    sourceOfImport: 'Library import',
    privateTags: ['imported'],
    importFinishedDateProvided: true,
    editions: [{
      id: 'edition-1',
      format: 'paperback',
      pageCount: 500,
      coverGradient: '',
      externalSource: 'import',
    }],
  });

  assert.equal(hasTrustworthyFinishedHistory(imported), true);
  assert.equal(
    getEffectivePagesReadForPeriod([imported], [], '2026-08-01', '2026-08-31'),
    500,
  );
  assert.equal(
    getEffectivePagesReadForPeriod([imported], [], '2026-07-01', '2026-07-31'),
    0,
  );
}

// A Finished flag without a valid historical end date is not enough to invent
// monthly/yearly reading history.
{
  const missingEndDate = book({ dateFinished: undefined });
  assert.equal(hasTrustworthyFinishedHistory(missingEndDate), false);
  assert.equal(
    getEffectivePagesReadForPeriod([missingEndDate], [], '2026-08-01', '2026-08-31'),
    0,
  );
}

// Tracked page sessions are authoritative period evidence. A 500-page book read
// 300 pages in July and 200 in August must be 300 + 200, not 300 + 500.
{
  const tracked = book({ progressPages: 500 });
  const sessions = [
    pageSession('july-pages', '2026-07-31', 0, 300),
    pageSession('august-pages', '2026-08-20', 300, 500),
  ];

  assert.equal(
    getEffectivePagesReadForPeriod([tracked], sessions, '2026-07-01', '2026-07-31'),
    300,
  );
  assert.equal(
    getEffectivePagesReadForPeriod([tracked], sessions, '2026-08-01', '2026-08-31'),
    200,
  );
  assert.equal(
    getEffectivePagesReadForPeriod([tracked], sessions, '2026-01-01', '2026-12-31'),
    500,
  );
}

// A later reread/session must not erase valid imported history from its original
// finish month. Only page evidence through the historical finish date suppresses
// the historical page-count fallback.
{
  const imported = book({
    id: 'book-1',
    sourceOfImport: 'Library import',
    privateTags: ['imported'],
    importFinishedDateProvided: true,
  });
  const reread = [pageSession('later-reread', '2026-09-05', 0, 40)];

  assert.equal(
    getEffectivePagesReadForPeriod([imported], reread, '2026-08-01', '2026-08-31'),
    500,
  );
  assert.equal(
    getEffectivePagesReadForPeriod([imported], reread, '2026-09-01', '2026-09-30'),
    40,
  );
}


// Monthly reports use the same canonical period total, including tracked pages
// from books that were active during the month as well as books finished then.
{
  const active = book({ status: 'currently-reading', dateFinished: undefined, progressPages: 45 });
  const finished = book({ id: 'book-2', dateFinished: '2026-10-31', progressPages: 0 });
  const sessions = [
    pageSession('active-october-pages', '2026-10-12', 10, 35),
    { ...pageSession('finished-october-pages', '2026-10-31', 0, 25), bookId: 'book-2' },
  ];

  assert.equal(
    getEffectivePagesReadForPeriod([active, finished], sessions, '2026-10-01', '2026-10-31'),
    50,
  );
}

// Shelf averages only explicit, finite, positive ratings. Half-stars remain
// fractional and unrated/zero/invalid values do not inflate the denominator.
{
  const rated = [
    book({ id: 'rated-5', rating: 5 }),
    book({ id: 'rated-45', rating: 4.5 }),
    book({ id: 'unrated', rating: undefined }),
    book({ id: 'zero-rating', rating: 0 }),
    book({ id: 'invalid-rating', rating: Number.POSITIVE_INFINITY }),
  ];

  assert.equal(getAverageBookRating(rated), 4.75);
  assert.equal(getAverageBookRating([book({ rating: undefined })]), null);
}

{
  const first = withReadingStatus(book({ status: 'currently-reading', dateFinished: undefined }), 'finished', '2026-08-20');
  const corrected = withReadingStatus(first, 'finished', '2025-12-31');
  assert.equal(countCompletedReadsInPeriod(corrected, '2026-01-01', '2026-12-31'), 0);
  assert.equal(countCompletedReadsInPeriod(corrected, '2025-01-01', '2025-12-31'), 1);
  const reread = withReadingStatus(withReadingStatus(corrected, 'currently-reading'), 'finished', '2026-09-01');
  assert.equal(countCompletedReadsInPeriod(reread, '2026-01-01', '2026-12-31'), 1);
  assert.equal(countCompletedReadsInPeriod(reread, '2025-01-01', '2025-12-31'), 1);
}


// Regression: a Finished shelf is all-time book status, not a year's completed
// reads. Never pretend that 209 all-time finished titles are 209 finishes in 2026.
{
  const records = Array.from({ length: 209 }, (_, index) => book({
    id: `all-time-${index}`,
    dateFinished: index < 203 ? '2026-12-10' : '2025-11-10',
  }));
  const previous = JSON.stringify(records);
  const audit = getAnnualReadingGoalAudit(records, 2026);
  assert.equal(audit.finishedTitlesAllYears, 209);
  assert.equal(audit.completedReads, 203);
  assert.equal(audit.finishedOutsideSelectedYear, 6);
  assert.equal(audit.missingFinishDates.length, 0);
  assert.equal(JSON.stringify(records), previous, 'auditing cannot mutate reader records');
}

// A Finished title without a dated completion is reviewable, never silently
// assigned to the current year. A mismatch between an explicit completion list
// and the mirrored finished date is ambiguous and must not add a phantom reread.
{
  const unknown = book({ id: 'missing-finish', dateFinished: undefined });
  const invalid = book({ id: 'invalid-finish', dateFinished: '2026-02-30' });
  const conflict = book({
    id: 'conflicted-history',
    dateFinished: '2026-11-03',
    readingCompletions: [{ id: 'original', date: '2025-11-03', source: 'manual' }],
  });
  const audit = getAnnualReadingGoalAudit([unknown, invalid, conflict], 2026);
  assert.equal(audit.completedReads, 0);
  assert.deepEqual(audit.missingFinishDates.map((item) => item.id), ['missing-finish', 'invalid-finish']);
  assert.deepEqual(audit.conflictingFinishHistory.map((item) => item.id), ['conflicted-history']);
  assert.equal(audit.finishedOutsideSelectedYear, 0, 'conflicting evidence must be shown separately');
}

// Dated rereads count once per recorded completion event; an undated reread
// count cannot be assigned to this year without evidence.
{
  const reread = book({
    id: 'multiple-reads',
    dateFinished: '2026-10-02',
    rereadCount: 3,
    readingCompletions: [
      { id: 'first', date: '2025-06-12', source: 'manual' },
      { id: 'second', date: '2026-10-02', source: 'manual' },
    ],
  });
  const audit = getAnnualReadingGoalAudit([reread], 2026);
  assert.equal(audit.completedReads, 1);
  assert.equal(audit.undatedRereads, 2);
  assert.equal(audit.conflictingFinishHistory.length, 0);
}

// A manual page-progress activity can have zero timed minutes. Home must count
// it as reading activity just as the monthly recap already does, without
// inventing time or changing the historical estimate.
{
  const pageOnly = { ...pageSession('manual-progress', '2026-12-11', 20, 55), durationMinutes: 0 };
  assert.equal(isRecordedReadingActivity(pageOnly), true);
  const noActivity = { ...pageOnly, id: 'inactive', startPage: 55, endPage: 55, pagesRead: 0 };
  assert.equal(isRecordedReadingActivity(noActivity), false);
  const tracked = getEffectivePageBreakdownForPeriod([book({ dateFinished: undefined, status: 'currently-reading' })],
    [pageOnly], '2026-12-01', '2026-12-31');
  assert.deepEqual(tracked, { total: 35, tracked: 35, estimated: 0 });
  const historical = getEffectivePageBreakdownForPeriod([book({ dateFinished: '2026-12-10' })],
    [], '2026-12-01', '2026-12-31');
  assert.deepEqual(historical, { total: 500, tracked: 0, estimated: 500 });
}

console.log('Inkbound reporting math regressions passed.');
