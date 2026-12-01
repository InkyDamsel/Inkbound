import assert from 'node:assert/strict';
import type { ReadingSession, UserBookRecord } from '../src/types';
import { applyBatchBookChanges, applyBatchLibraryChanges } from '../src/features/library/batchLibraryEdit';
import { removeInactiveBookEdition } from '../src/features/library/bookEditionMutations';
import {
  countCompletedReadsInPeriod,
  getEffectiveRereadCount,
  getReadingCompletions,
  withFinishedDate,
  withReadingStatus,
} from '../src/features/reading/bookReadingState';
import { getEffectivePagesReadForPeriod } from '../src/features/reading/readingPageTotals';
import { reconcileEditionRemovals } from '../src/features/sync/cloudServerMergePolicy';
import { parseInkboundBackup } from '../src/features/export/backupRestoreValidation';

const today = '2026-12-01';
const historicalBook = (): UserBookRecord => ({
  id: 'book-history',
  work: { id: 'work-history', title: 'Saved history', author: 'Reader', summary: '', genres: [], publicationYear: 2020, seriesName: 'Original series', seriesOrder: 3 },
  activeEditionId: 'print',
  editions: [
    { id: 'print', format: 'paperback', pageCount: 300, coverGradient: '' },
    { id: 'audio', format: 'audiobook', audiobookDurationMins: 600, coverGradient: '' },
  ],
  status: 'finished', ownership: 'borrowed-library',
  libraryLoan: { borrowedDate: '2025-01-01', dueDate: '2025-02-01' },
  progressPages: 300, progressMinutes: 100, progressPercentage: 100,
  privateTags: ['Original tag'], priority: 'medium', moods: ['calm'], collections: ['Old collection'],
  dateAdded: '2020-01-01', dateStarted: '2025-01-05', dateFinished: '2025-01-20',
  lastSessionDate: '2025-01-20', lastProgressUpdatedAt: '2025-01-20T22:00:00.000Z',
  rereadCount: 4,
  readingCompletions: [
    { id: 'first-read', date: '2020-06-15', source: 'import' },
    { id: 'second-read', date: '2023-07-01', source: 'manual' },
    { id: 'current-read', date: '2025-01-20', source: 'tracked' },
  ],
  favoriteQuotes: [{ id: 'quote-1', quote: 'Keep my saved quote', isFavorite: true }],
});

const historicalSession = (): ReadingSession => ({
  id: 'past-audio-session', bookId: 'book-history', editionId: 'audio', date: '2023-07-01',
  startTime: '20:00', endTime: '21:00', durationMinutes: 60, minutesListened: 60,
  startTimestampSec: 0, endTimestampSec: 3600, listeningSpeed: 1, notes: 'Saved activity',
});

function freezeDeep<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

function readingHistory(book: UserBookRecord) {
  return {
    status: book.status, customReadingStatusId: book.customReadingStatusId,
    dateAdded: book.dateAdded, dateStarted: book.dateStarted, dateFinished: book.dateFinished,
    lastSessionDate: book.lastSessionDate, lastProgressUpdatedAt: book.lastProgressUpdatedAt,
    progressPages: book.progressPages, progressMinutes: book.progressMinutes, progressPercentage: book.progressPercentage,
    rereadCount: book.rereadCount, readingCompletions: book.readingCompletions,
  };
}

let passed = 0;
function check(name: string, run: () => void) {
  run();
  passed += 1;
  console.log(`PASS ${name}`);
}

check('batch metadata, ownership and format edits preserve exact historical reading state', () => {
  const original = freezeDeep(historicalBook());
  const snapshot = JSON.stringify(original);
  const updated = applyBatchBookChanges(original, {
    ownership: 'owned', format: 'hardcover', priority: 'top', rating: 4.5, spiceLevel: 2,
    addTag: 'New tag', removeTag: 'ORIGINAL TAG', addCollection: 'New collection', removeCollection: 'old COLLECTION',
  }, today);
  assert.deepEqual(readingHistory(updated), readingHistory(original));
  assert.equal(updated.editions[0].format, 'hardcover');
  assert.strictEqual(updated.editions[1], original.editions[1]);
  assert.deepEqual(updated.privateTags, ['New tag']);
  assert.deepEqual(updated.collections, ['New collection']);
  assert.equal(updated.libraryLoan, undefined, 'An explicit ownership change ends the loan');
  assert.strictEqual(updated.favoriteQuotes, original.favoriteQuotes);
  assert.equal(JSON.stringify(original), snapshot);
  assert.equal(countCompletedReadsInPeriod(updated, '2025-01-01', '2025-12-31'), 1);
  assert.equal(countCompletedReadsInPeriod(updated, '2026-01-01', '2026-12-31'), 0);
});

check('Keep and unchanged Finished status do not rewrite dates or append a reread', () => {
  const original = freezeDeep(historicalBook());
  assert.deepEqual(applyBatchBookChanges(original, {}, today), original);
  assert.deepEqual(readingHistory(applyBatchBookChanges(original, { status: 'finished', rating: 5 }, today)), readingHistory(original));
  assert.equal(getEffectiveRereadCount(original), 4);
});

check('metadata-only edits preserve active, paused and custom reading states', () => {
  for (const status of ['currently-reading', 'paused', 'custom'] as const) {
    const original = freezeDeep({ ...historicalBook(), status, progressPercentage: 43, dateFinished: undefined,
      customReadingStatusId: status === 'custom' ? 'buddy-read' : undefined });
    const updated = applyBatchBookChanges(original, { format: 'ebook', ownership: 'custom', customOwnershipCategoryId: 'gift' }, today);
    assert.deepEqual(readingHistory(updated), readingHistory(original));
    assert.equal(updated.customOwnershipCategoryId, 'gift');
  }
});

check('batch mutation affects only selected books and leaves the input graph immutable', () => {
  const selected = historicalBook();
  const untouched = { ...historicalBook(), id: 'unselected' };
  const books = freezeDeep([selected, untouched]);
  const next = applyBatchLibraryChanges(books, [selected.id, selected.id, 'missing'], { priority: 'low' }, today);
  assert.equal(next[0].priority, 'low');
  assert.strictEqual(next[1], untouched);
  assert.equal(selected.priority, 'medium');
});

check('explicit finished-date correction moves only its canonical completion without adding a reread', () => {
  const original = freezeDeep(historicalBook());
  const corrected = applyBatchBookChanges(original, { dateFinished: '2024-12-31' }, today);
  assert.equal(corrected.dateFinished, '2024-12-31');
  assert.equal(corrected.readingCompletions?.length, 3);
  assert.deepEqual(corrected.readingCompletions?.slice(0, 2), original.readingCompletions?.slice(0, 2));
  assert.deepEqual(corrected.readingCompletions?.[2], { ...original.readingCompletions![2], date: '2024-12-31' });
  assert.equal(corrected.rereadCount, original.rereadCount);
  assert.equal(corrected.dateStarted, original.dateStarted);
  assert.equal(countCompletedReadsInPeriod(corrected, '2024-01-01', '2024-12-31'), 1);
  assert.equal(countCompletedReadsInPeriod(corrected, '2025-01-01', '2025-12-31'), 0);
  assert.equal(countCompletedReadsInPeriod(corrected, '2026-01-01', '2026-12-31'), 0);
  assert.equal(getEffectivePagesReadForPeriod([corrected], [], '2024-12-01', '2024-12-31'), 300);
  assert.equal(getEffectivePagesReadForPeriod([corrected], [], '2025-01-01', '2025-01-31'), 0);
});

check('book details and batch date correction use the same history mutation', () => {
  const original = freezeDeep(historicalBook());
  assert.deepEqual(withFinishedDate(original, '2024-12-31'), applyBatchBookChanges(original, { dateFinished: '2024-12-31' }, today));
  assert.deepEqual(withFinishedDate(original, undefined), applyBatchBookChanges(original, { dateFinished: null }, today));
  assert.deepEqual(withReadingStatus(original, 'finished', '2024-12-31'), withFinishedDate(original, '2024-12-31'));
});

check('unique mirrored completion correction works even when a saved status is paused', () => {
  const original = freezeDeep({ ...historicalBook(), status: 'paused' as const });
  const corrected = withFinishedDate(original, '2024-12-31');
  assert.equal(corrected.status, 'finished');
  assert.equal(corrected.readingCompletions?.length, 3);
  assert.equal(corrected.readingCompletions?.[2].id, 'current-read');
  assert.equal(corrected.readingCompletions?.[2].date, '2024-12-31');
  assert.equal(corrected.rereadCount, 4);
});

check('explicit date clear removes only the unique mirrored event and preserves other rereads', () => {
  const original = freezeDeep(historicalBook());
  const cleared = applyBatchBookChanges(original, { dateFinished: null }, today);
  assert.equal(cleared.status, 'finished');
  assert.equal(cleared.progressPercentage, 100);
  assert.equal(cleared.dateFinished, undefined);
  assert.equal(cleared.dateStarted, original.dateStarted);
  assert.deepEqual(cleared.readingCompletions, original.readingCompletions!.slice(0, 2));
  assert.equal(getEffectiveRereadCount(cleared), 4, 'Removing one date does not erase known undated rereads');
  assert.equal(countCompletedReadsInPeriod(cleared, '2020-01-01', '2020-12-31'), 1);
  assert.equal(countCompletedReadsInPeriod(cleared, '2023-01-01', '2023-12-31'), 1);
  assert.equal(countCompletedReadsInPeriod(cleared, '2025-01-01', '2026-12-31'), 0);
  assert.equal(getEffectivePagesReadForPeriod([cleared], [], '2025-01-01', '2025-01-31'), 0);
});

check('clearing the date retains a reread count previously represented only by dated history', () => {
  const original = freezeDeep({ ...historicalBook(), rereadCount: undefined });
  const cleared = withFinishedDate(original, undefined);
  assert.equal(cleared.rereadCount, 2);
  assert.equal(getEffectiveRereadCount(cleared), getEffectiveRereadCount(original));
});

check('legacy completion dates can be corrected and cleared without inventing today', () => {
  const original = freezeDeep({ ...historicalBook(), readingCompletions: undefined, rereadCount: undefined });
  const corrected = withFinishedDate(original, '2024-12-31');
  assert.equal(corrected.readingCompletions?.length, 1);
  assert.equal(countCompletedReadsInPeriod(corrected, '2024-01-01', '2024-12-31'), 1);
  assert.equal(countCompletedReadsInPeriod(corrected, '2025-01-01', '2025-12-31'), 0);
  const cleared = withFinishedDate(original, undefined);
  assert.equal(cleared.dateFinished, undefined);
  assert.deepEqual(getReadingCompletions(cleared), []);
  assert.equal(countCompletedReadsInPeriod(cleared, '2020-01-01', '2026-12-31'), 0);
});

check('ambiguous matching dates preserve every recorded read instead of guessing an event', () => {
  const original = freezeDeep({ ...historicalBook(), readingCompletions: [
    ...historicalBook().readingCompletions!, { id: 'another-read-same-day', date: '2025-01-20', source: 'manual' as const },
  ] });
  for (const status of ['finished', 'paused'] as const) {
    const saved = { ...original, status };
    const cleared = withFinishedDate(saved, undefined);
    const corrected = withFinishedDate(saved, '2024-12-31');
    assert.deepEqual(cleared.readingCompletions, original.readingCompletions);
    assert.deepEqual(corrected.readingCompletions, original.readingCompletions);
    assert.equal(corrected.dateFinished, '2024-12-31');
    assert.equal(cleared.dateFinished, undefined);
  }
});

check('Finished plus explicit date clear creates no completion at the test clock date', () => {
  const original = freezeDeep({ ...historicalBook(), status: 'currently-reading' as const, dateFinished: undefined, progressPercentage: 80 });
  const updated = applyBatchBookChanges(original, { status: 'finished', dateFinished: null }, today);
  assert.equal(updated.status, 'finished');
  assert.equal(updated.progressPercentage, 100);
  assert.equal(updated.dateFinished, undefined);
  assert.deepEqual(updated.readingCompletions, original.readingCompletions);
  assert.equal(countCompletedReadsInPeriod(updated, today, today), 0);
});

check('a deliberate new Finished transition records one new completion and preserves old reads', () => {
  const original = freezeDeep({ ...historicalBook(), status: 'currently-reading' as const, dateFinished: undefined, progressPercentage: 80 });
  const updated = applyBatchBookChanges(original, { status: 'finished' }, today);
  assert.equal(updated.dateFinished, today);
  assert.equal(updated.readingCompletions?.length, 4);
  assert.deepEqual(updated.readingCompletions?.slice(0, 3), original.readingCompletions);
  assert.equal(countCompletedReadsInPeriod(updated, today, today), 1);
  assert.deepEqual(readingHistory(applyBatchBookChanges(updated, { status: 'finished' }, '2026-12-02')), readingHistory(updated));
});

check('loan, series and explicit start-date fields apply without changing completion history', () => {
  const original = freezeDeep(historicalBook());
  const updated = applyBatchBookChanges(original, { loanDueDate: '2027-01-01', seriesName: 'New series' }, today);
  assert.deepEqual(readingHistory(updated), readingHistory(original));
  assert.deepEqual(updated.libraryLoan, { borrowedDate: '2025-01-01', dueDate: '2027-01-01' });
  assert.equal(updated.work.seriesName, 'New series');
  assert.equal(updated.work.seriesOrder, undefined);
  assert.equal(applyBatchBookChanges(original, { seriesName: ' Original series ' }, today).work.seriesOrder, 3);
  const cleared = applyBatchBookChanges(original, { dateStarted: null, loanDueDate: null, seriesName: null }, today);
  assert.equal(cleared.dateStarted, undefined);
  assert.deepEqual(cleared.libraryLoan, { borrowedDate: '2025-01-01', dueDate: undefined });
  assert.equal(cleared.work.seriesName, undefined);
  assert.deepEqual(cleared.readingCompletions, original.readingCompletions);
  assert.equal(cleared.dateFinished, original.dateFinished);
});

check('inactive edition removal preserves the book, all history and historical session records', () => {
  const original = freezeDeep(historicalBook());
  const session = freezeDeep(historicalSession());
  const snapshot = JSON.stringify({ original, session });
  const updated = removeInactiveBookEdition(original, 'audio');
  assert.equal(updated.id, original.id);
  assert.equal(updated.activeEditionId, 'print');
  assert.deepEqual(updated.editions, [original.editions[0]]);
  assert.deepEqual(updated.removedEditionIds, ['audio']);
  assert.deepEqual(readingHistory(updated), readingHistory(original));
  assert.strictEqual(updated.favoriteQuotes, original.favoriteQuotes);
  assert.equal(session.editionId, 'audio');
  assert.equal(JSON.stringify({ original, session }), snapshot);
  assert.strictEqual(removeInactiveBookEdition(updated, 'audio'), updated, 'Repeated removal is an exact no-op');
});

check('active, sole and unknown editions cannot be removed', () => {
  const original = freezeDeep(historicalBook());
  assert.strictEqual(removeInactiveBookEdition(original, 'print'), original);
  assert.strictEqual(removeInactiveBookEdition(original, 'missing'), original);
  const sole = freezeDeep({ ...original, editions: [original.editions[0]] });
  assert.strictEqual(removeInactiveBookEdition(sole, 'print'), sole);
});

check('stale metadata cannot resurrect a deliberately removed inactive edition', () => {
  const original = freezeDeep(historicalBook());
  const removed = removeInactiveBookEdition(original, 'audio');
  const stale = { ...original, work: { ...original.work, publisherSummary: 'New metadata' } };
  const merged = reconcileEditionRemovals(removed, stale);
  assert.deepEqual(merged.editions, [original.editions[0]]);
  assert.deepEqual(merged.removedEditionIds, ['audio']);
  assert.deepEqual(readingHistory(merged), readingHistory(original));
});

check('backup round-trip preserves cleared dates, removed editions and their historical sessions', () => {
  const updated = removeInactiveBookEdition(applyBatchBookChanges(historicalBook(), { dateFinished: null }, today), 'audio');
  const backup = {
    schemaVersion: 3, app: 'Inkbound', exportDate: '2026-12-01T12:00:00.000Z', books: [updated], sessions: [historicalSession()],
    preferences: { annualGoal: '25', dailyGoalMins: '30', dailyGoalPages: '20', theme: 'dark' },
    seriesOrganization: { overrides: {} }, ownershipOrganization: { customCategories: [] },
  };
  const json = JSON.stringify(backup);
  assert.deepEqual(parseInkboundBackup(json), JSON.parse(json));
  assert.equal(parseInkboundBackup(json).books[0].dateFinished, undefined);
  assert.equal(parseInkboundBackup(json).sessions[0].editionId, 'audio');
});

console.log(`\n${passed} backup history and edition integrity regression groups passed.`);
