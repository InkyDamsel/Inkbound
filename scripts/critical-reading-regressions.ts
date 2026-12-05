import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { ReadingSession, UserBookRecord } from '../src/types';
import {
  getActiveEdition,
  countCompletedReadsInPeriod,
  getAverageBookProgress,
  getBookReadingState,
  reconcileFinishedBookProgress,
  withReadingStatus,
} from '../src/features/reading/bookReadingState';
import { hasTrustworthyFinishedHistory } from '../src/features/reading/inkboundActivity';
import {
  applySessionProgressToBook,
  reconcileBookAfterSessionMutation,
  reconcileBooksAfterSessionCollectionChange,
  reconcileBooksFromExistingSessionEvidence,
} from '../src/features/reading/sessionBookReconciliation';
import { analyzeLibraryIntegrity } from '../src/features/recovery/libraryIntegrity';
import {
  getCurrentPace,
  getReadingDates,
  getReadingStreak,
  getSessionListeningMinutes,
  getSessionPagesRead,
  getSevenDayAveragePace,
} from '../src/features/reading/sessionAnalytics';
import {
  AUXILIARY_ACCOUNT_KEYS,
  CORE_ACCOUNT_RUNTIME_KEYS,
  READING_MEMORIES_ACCOUNT_KEY,
  getAccountOwnedKeysToClearForOwnerChange,
  getAuxiliaryKeysToClearForOwnerChange,
} from '../src/features/sync/auxiliaryAccountSyncConfig';
import { applyBatchLibraryChanges } from '../src/features/library/batchLibraryEdit';
import { normalizeLibraryRecord } from '../src/features/library/libraryNormalization';
import { bookMatchesLibrarySearch, normalizeLibrarySearchText } from '../src/features/library/librarySearch';
import { normalizeBookRating, normalizeSpiceLevel } from '../src/features/reading/bookRating';
import { addSavedQuote, createSavedQuote, deleteSavedQuote, getPreferredSavedQuote, setFavoriteSavedQuote, updateSavedQuote } from '../src/features/reading/bookQuotes';
import { mergeIncomingBookQuoteState } from '../src/features/reading/bookQuotePersistence';
import { mergeIncomingBookLoanState, withBookOwnership } from '../src/features/ownership/bookOwnership';
import {
  shouldApplyRemoteTombstone,
  shouldPromoteLocalRecordMissingFromCloud,
  shouldRemoteChangeReplacePending,
} from '../src/features/sync/syncConflictPolicy';


// Home is a five-book preview, not a second collection catalog or a separate reading-status filter.
const homeNavigationSource = fs.readFileSync(new URL('../src/components/HomeDashboard.tsx', import.meta.url), 'utf8');
const libraryNavigationAppSource = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const libraryEntrySource = fs.readFileSync(new URL('../src/components/LibraryScreen.tsx', import.meta.url), 'utf8');
const librarySectionNavigationSource = fs.readFileSync(new URL('../src/features/library/libraryNavigation.ts', import.meta.url), 'utf8');
assert.doesNotMatch(homeNavigationSource, /eyebrow="Your shelves"|book\.collections\.forEach/);
assert.match(homeNavigationSource, /books\.slice\(0, 5\)/);
assert.match(homeNavigationSource, /title="Currently Reading"[^\n]*onAction=\{onViewCurrentlyReading\}/);
assert.match(homeNavigationSource, /onNavigateToLibrary=\{\(\) => onNavigateToTab\('library'\)\}/);
assert.match(libraryNavigationAppSource, /onViewCurrentlyReading=\{\(\) => \{ openLibraryBooksSection\(\); setLibraryEntryStatus\('currently-reading'\); setActiveTab\('library'\); \}\}/);
assert.match(libraryNavigationAppSource, /<LibraryScreen books=\{books\} initialReadingStatus=\{libraryEntryStatus\}/);
assert.match(libraryNavigationAppSource, /if \(activeTab !== 'library'\) setLibraryEntryStatus\(undefined\);/);
assert.match(librarySectionNavigationSource, /export function openLibraryBooksSection\(\) \{\s*writeRuntimeJson\(LIBRARY_SECTION_STORAGE_KEY, DEFAULT_LIBRARY_SECTION\);\s*notifyRuntimeStorageChanged\(LIBRARY_SECTION_STORAGE_KEY\);/);
assert.match(librarySectionNavigationSource, /DEFAULT_LIBRARY_SECTION: LibrarySection = 'books'/);
assert.match(libraryEntrySource, /useState<string>\(initialReadingStatus \?\? 'all'\)/);
assert.match(libraryEntrySource, /activeCategory !== 'all' && book\.status !== activeCategory as ReadingStatus/);

const canonicalInputSource = fs.readFileSync(new URL('../src/components/form/CanonicalInput.tsx', import.meta.url), 'utf8');
const webReadingSessionSource = fs.readFileSync(new URL('../src/components/ReadingSessionModal.tsx', import.meta.url), 'utf8');
const webSessionEditorSource = fs.readFileSync(new URL('../src/components/SessionEditorModal.tsx', import.meta.url), 'utf8');

assert.match(canonicalInputSource, /export const CanonicalNumberInput/);
assert.match(canonicalInputSource, /const \[draft, setDraft\]/);
assert.match(webReadingSessionSource, /CanonicalNumberInput/);
assert.match(webSessionEditorSource, /CanonicalNumberInput/);

const baseBook = (): UserBookRecord => ({
  id: 'book-1',
  work: { id: 'work-1', title: 'Regression Book', author: 'Inkbound', summary: '', genres: ['Fiction'], publicationYear: 2026 },
  activeEditionId: 'paper-500',
  editions: [
    { id: 'paper-400', format: 'paperback', pageCount: 400, coverGradient: '' },
    { id: 'paper-500', format: 'hardcover', pageCount: 500, coverGradient: '' },
  ],
  status: 'currently-reading', ownership: 'owned', progressPages: 190, progressMinutes: 0,
  progressPercentage: 0, privateTags: [], priority: 'medium', moods: [], collections: [], dateAdded: '2026-08-01',
});

const session = (overrides: Partial<ReadingSession>): ReadingSession => ({
  id: crypto.randomUUID(), bookId: 'book-1', date: '2026-08-15', startTime: '20:00', endTime: '20:30', durationMinutes: 30, ...overrides,
});

// Library search must treat visually identical imported author metadata as the
// same searchable text (NBSP/repeated whitespace/typographic punctuation).
{
  const book = baseBook();
  book.work.author = 'Elle\u00a0Mitchell';
  assert.equal(normalizeLibrarySearchText('  ELLE   MITCHELL '), 'elle mitchell');
  assert.equal(bookMatchesLibrarySearch(book, 'elle mitchell'), true);
  assert.equal(bookMatchesLibrarySearch(book, 'Regression Book'), true);
}

// Saved quotes live on the canonical book record and support add/edit/favorite/delete.
{
  let book = baseBook();
  book = addSavedQuote(book, createSavedQuote('First quote', 'p. 12', 'Keep this', 'quote-1'));
  book = addSavedQuote(book, createSavedQuote('Second quote', 'Chapter 4', '', 'quote-2'));
  assert.equal(book.favoriteQuotes?.length, 2);
  book = updateSavedQuote(book, 'quote-1', { quote: 'First quote edited' });
  assert.equal(book.favoriteQuotes?.[0]?.quote, 'First quote edited');
  book = setFavoriteSavedQuote(book, 'quote-2');
  assert.equal(getPreferredSavedQuote(book)?.id, 'quote-2');
  book = deleteSavedQuote(book, 'quote-1');
  assert.deepEqual(book.favoriteQuotes?.map((quote) => quote.id), ['quote-2']);
}

// Legacy cloud records that predate favoriteQuotes must not erase locally
// persisted quote data. An explicit [] remains an intentional remote clear.
{
  const localWithQuote = addSavedQuote(
    baseBook(),
    createSavedQuote('Persistence is law.', 'Chapter 1', 'Regression guard', 'quote-persist'),
  );
  const legacyRemote = { ...baseBook() };
  delete legacyRemote.favoriteQuotes;
  const preserved = mergeIncomingBookQuoteState(localWithQuote, legacyRemote);
  assert.equal(preserved.favoriteQuotes?.length, 1);
  assert.equal(preserved.favoriteQuotes?.[0]?.quote, 'Persistence is law.');

  const explicitRemoteClear = { ...baseBook(), favoriteQuotes: [] };
  const cleared = mergeIncomingBookQuoteState(localWithQuote, explicitRemoteClear);
  assert.deepEqual(cleared.favoriteQuotes, []);
}

// Active-edition progress uses the selected edition total.
{
  const book = baseBook();
  assert.equal(getActiveEdition(book)?.id, 'paper-500');
  const state = getBookReadingState(book);
  assert.equal(state.totalUnits, 500);
  assert.equal(state.progressPercentage, 38);
}

// Finished and 100% are one reader-facing state. Imported history may not know
// the exact final page, so preserve the tracked endpoint while normalizing the
// completion percentage to 100.
{
  const finishedHistory = { ...baseBook(), status: 'finished' as const, progressPages: 190, progressPercentage: 38, dateFinished: '2026-08-15' };
  const reconciled = reconcileFinishedBookProgress(finishedHistory);
  assert.equal(reconciled.progressPages, 190);
  assert.equal(reconciled.progressPercentage, 100);
  const state = getBookReadingState(finishedHistory);
  assert.equal(state.completedUnits, 190);
  assert.equal(state.progressPercentage, 100);
  assert.equal(state.isFinished, true);
  assert.equal(state.progressNeedsCorrection, false);
  assert.equal(hasTrustworthyFinishedHistory(finishedHistory), true);
}

// Derived groupings must use the canonical reading-state resolver too. This is
// the exact regression that previously let a 16-book Finished collection show 0%.
{
  const importedFinishedBooks = Array.from({ length: 16 }, (_, index) => ({
    ...baseBook(),
    id: `finished-${index + 1}`,
    work: { ...baseBook().work, id: `work-${index + 1}`, title: `Finished ${index + 1}` },
    status: 'finished' as const,
    progressPages: 0,
    progressPercentage: 0,
    dateFinished: '2026-08-15',
  }));
  assert.equal(getAverageBookProgress(importedFinishedBooks), 100);
}

// Leaving Finished clears the finish date but does not invent or erase page progress.
{
  const book = { ...baseBook(), status: 'finished' as const, progressPercentage: 100, dateFinished: '2026-08-15' };
  const corrected = withReadingStatus(book, 'currently-reading');
  assert.equal(corrected.status, 'currently-reading');
  assert.equal(corrected.dateFinished, undefined);
  assert.equal(corrected.progressPages, 190);
}

// Custom reading status identity survives while the book remains custom, but
// switching to any built-in status clears the custom pointer.
{
  const custom = {
    ...baseBook(),
    status: 'custom' as const,
    customReadingStatusId: 'reading-status-buddy-read',
  };
  const stillCustom = withReadingStatus(custom, 'custom');
  assert.equal(stillCustom.customReadingStatusId, 'reading-status-buddy-read');

  const paused = withReadingStatus(custom, 'paused');
  assert.equal(paused.status, 'paused');
  assert.equal(paused.customReadingStatusId, undefined);

  const finished = withReadingStatus(custom, 'finished', '2026-08-15');
  assert.equal(finished.customReadingStatusId, undefined);
}

// Canonical normalization must preserve a modern custom reading status. Legacy
// status='custom' records without a customReadingStatusId still migrate away.
{
  const custom = {
    ...baseBook(),
    status: 'custom' as const,
    customReadingStatusId: 'reading-status-patiently-waiting',
  };
  const normalizedCustom = normalizeLibraryRecord(custom);
  assert.equal(normalizedCustom.status, 'custom');
  assert.equal(normalizedCustom.customReadingStatusId, 'reading-status-patiently-waiting');

  const legacyCustom = {
    ...baseBook(),
    status: 'custom' as const,
    customReadingStatusId: undefined,
  };
  const normalizedLegacyCustom = normalizeLibraryRecord(legacyCustom);
  assert.equal(normalizedLegacyCustom.status, 'tbr');
  assert.equal(normalizedLegacyCustom.customReadingStatusId, undefined);
}

// Explicitly marking Finished records the date and canonical 100% without inventing
// an exact final page endpoint.
{
  const finished = withReadingStatus(baseBook(), 'finished', '2026-08-15');
  assert.equal(finished.status, 'finished');
  assert.equal(finished.progressPages, 190);
  assert.equal(finished.progressPercentage, 100);
  assert.equal(finished.dateFinished, '2026-08-15');
  assert.equal(hasTrustworthyFinishedHistory(finished), true);
}

{
  const missingDate = { ...baseBook(), status: 'finished' as const, progressPercentage: 100, dateFinished: undefined };
  assert.equal(hasTrustworthyFinishedHistory(missingDate), false);
}

// A new tracked session that actually reaches a known endpoint finishes the book.
{
  const book = { ...baseBook(), progressPages: 450, progressPercentage: 90 };
  const completed = applySessionProgressToBook(
    book,
    session({ id: 'finish-session', startPage: 450, endPage: 500, pagesRead: 50 }),
    500,
    0,
  );
  assert.equal(completed.status, 'finished');
  assert.equal(completed.progressPages, 500);
  assert.equal(completed.progressPercentage, 100);
  assert.equal(completed.dateFinished, '2026-08-15');
}

// Any canonical session source must move the book's Current Page / Progress %:
 // timer sessions, manual sessions, and sessions arriving from another device all
 // reconcile through the same session evidence.
{
  const book = { ...baseBook(), progressPages: 0, progressPercentage: 0 };
  const timerSession = session({
    id: 'timer-progress',
    activitySource: 'timer',
    startPage: 0,
    endPage: 16,
    pagesRead: 16,
  });
  const afterTimer = applySessionProgressToBook(book, timerSession, 16, 0);
  assert.equal(afterTimer.progressPages, 16);
  assert.equal(afterTimer.progressPercentage, 3);

  const manualSession = session({
    id: 'manual-progress',
    activitySource: 'manual-session',
    startPage: 16,
    endPage: 42,
    pagesRead: 26,
  });
  const afterManual = reconcileBookAfterSessionMutation(afterTimer, [timerSession, manualSession]);
  assert.equal(afterManual.progressPages, 42);
  assert.equal(afterManual.progressPercentage, 8);

  const remoteSession = session({
    id: 'remote-progress',
    activitySource: 'timer',
    date: '2026-08-16',
    startPage: 42,
    endPage: 75,
    pagesRead: 33,
  });
  const afterRemote = reconcileBooksAfterSessionCollectionChange(
    [afterManual],
    [timerSession, manualSession],
    [timerSession, manualSession, remoteSession],
  )[0];
  assert.equal(afterRemote.progressPages, 75);
  assert.equal(afterRemote.progressPercentage, 15);
}

// Upgrade/startup repair: an already-existing timer/manual session must still
// repair stale Current Page / Progress % even when the session collection itself
// did not change during this app launch.
{
  const staleBook = { ...baseBook(), progressPages: 0, progressPercentage: 0, dateStarted: undefined };
  const existingTimer = session({
    id: 'existing-timer-session',
    activitySource: 'timer',
    startPage: 0,
    endPage: 16,
    pagesRead: 16,
    date: '2026-10-07',
  });
  const repaired = reconcileBooksFromExistingSessionEvidence([staleBook], [existingTimer]);
  assert.equal(repaired[0].progressPages, 16);
  assert.equal(repaired[0].progressPercentage, 3);
  assert.equal(repaired[0].dateStarted, '2026-10-07');
}

{
  const staleBook = { ...baseBook(), progressPages: 5, progressPercentage: 1 };
  const existingManual = session({
    id: 'existing-manual-session',
    activitySource: 'manual-session',
    startPage: 5,
    endPage: 55,
    pagesRead: 50,
    date: '2026-10-07',
  });
  const repaired = reconcileBooksFromExistingSessionEvidence([staleBook], [existingManual]);
  assert.equal(repaired[0].progressPages, 55);
  assert.equal(repaired[0].progressPercentage, 11);
}

{
  const manualAhead = { ...baseBook(), progressPages: 120, progressPercentage: 24 };
  const olderSession = session({
    id: 'existing-older-session',
    activitySource: 'timer',
    startPage: 0,
    endPage: 80,
    pagesRead: 80,
  });
  const repaired = reconcileBooksFromExistingSessionEvidence([manualAhead], [olderSession]);
  assert.equal(repaired[0].progressPages, 120, 'Startup repair must never roll back independent manual progress.');
}

// Cross-device session deletion/edit reconciliation may lower session-owned
// progress, but must preserve independent manual progress that was already ahead.
{
  const tracked = { ...baseBook(), progressPages: 80, progressPercentage: 16 };
  const oldSession = session({ id: 'edited-remote', startPage: 50, endPage: 80, pagesRead: 30 });
  const editedSession = { ...oldSession, endPage: 70, pagesRead: 20 };
  const afterEdit = reconcileBooksAfterSessionCollectionChange([tracked], [oldSession], [editedSession])[0];
  assert.equal(afterEdit.progressPages, 70);

  const manualAhead = { ...tracked, progressPages: 120, progressPercentage: 24 };
  const preserved = reconcileBooksAfterSessionCollectionChange([manualAhead], [oldSession], [editedSession])[0];
  assert.equal(preserved.progressPages, 120);
}

// Logging or reconciling partial session progress against an already-Finished book
// must never downgrade its canonical completion state.
{
  const finished = {
    ...baseBook(),
    status: 'finished' as const,
    progressPages: 500,
    progressPercentage: 100,
    dateFinished: '2026-08-15',
    lastSessionDate: '2026-08-15',
  };
  const remaining = [session({ id: 'older', date: '2026-08-14', startPage: 100, endPage: 200, pagesRead: 100 })];
  const reconciled = reconcileBookAfterSessionMutation(finished, remaining);
  assert.equal(reconciled.status, 'finished');
  assert.equal(reconciled.progressPercentage, 100);
  assert.equal(reconciled.dateFinished, '2026-08-15');

  const partialSession = applySessionProgressToBook(
    { ...finished, progressPages: 190 },
    session({ id: 'partial-after-finish', startPage: 190, endPage: 220, pagesRead: 30 }),
    220,
    0,
  );
  assert.equal(partialSession.status, 'finished');
  assert.equal(partialSession.progressPercentage, 100);
  assert.equal(partialSession.dateFinished, '2026-08-15');
}

// Reading analytics use real session values and deterministic date anchors.
{
  const sessions = [
    session({ id: 's1', date: '2026-08-10', startPage: 10, endPage: 40, pagesRead: 30, durationMinutes: 30 }),
    session({ id: 's2', date: '2026-08-11', startPage: 40, endPage: 90, pagesRead: 50, durationMinutes: 60 }),
  ];
  assert.equal(getSessionPagesRead(sessions[0]), 30);
  assert.equal(getSessionListeningMinutes(sessions[0]), 0);
  assert.deepEqual(getReadingDates(sessions), ['2026-08-10', '2026-08-11']);
  assert.equal(getReadingStreak(sessions, '2026-08-11'), 2);

  const currentPace = getCurrentPace(sessions[1], baseBook());
  assert.equal(currentPace.pagesPerHour, 50);
  assert.equal(currentPace.remainingPages, 310);
  assert.equal(currentPace.sampleMinutes, 60);
  assert.equal(currentPace.sampleSessions, 1);

  const sevenDayPace = getSevenDayAveragePace(sessions, baseBook(), '2026-08-11');
  assert.equal(sevenDayPace.sampleSessions, 2);
  assert.equal(sevenDayPace.sampleMinutes, 90);
  assert.ok(Math.abs((sevenDayPace.pagesPerHour ?? 0) - (80 / 1.5)) < 0.0001);
}

// Malformed/reversed page endpoints never become negative reading-session totals.
{
  assert.equal(getSessionPagesRead(session({ startPage: 357, endPage: 52, pagesRead: -305 })), 0);
}

// Structural integrity should consider legitimate Finished history healthy even when
// its exact final page was never recorded.
{
  const historical = { ...baseBook(), status: 'finished' as const, progressPages: 190, progressPercentage: 100, dateFinished: '2026-08-15' };
  const report = analyzeLibraryIntegrity([historical], []);
  assert.equal(report.bookCount, 1);
  assert.equal(report.sessionCount, 0);
  assert.equal(report.missingActiveEditionCount, 0);
  assert.equal(report.duplicateBookIdCount, 0);
  assert.equal(report.duplicateSessionIdCount, 0);
  assert.equal(report.orphanSessionCount, 0);
  assert.equal(report.healthy, true);
}

// Ratings support half-star precision and spice stays within the canonical 0-5 scale.
{
  assert.equal(normalizeBookRating(4.49), 4.5);
  assert.equal(normalizeBookRating(4.5), 4.5);
  assert.equal(normalizeBookRating(5.8), 5);
  assert.equal(normalizeBookRating(0.1), 0.5);
  assert.equal(normalizeSpiceLevel(3.4), 3.5);
  assert.equal(normalizeSpiceLevel(8), 5);
  assert.equal(normalizeSpiceLevel(-2), 0);

  const normalizedRatings = normalizeLibraryRecord({
    ...baseBook(),
    rating: 4.5,
    spiceLevel: 4,
  });
  assert.equal(normalizedRatings.rating, 4.5);
  assert.equal(normalizedRatings.spiceLevel, 4);
}

// Passive normalization must never erase library-loan metadata. A stale device
// can temporarily carry older ownership while sync reconciles; that mismatch
// must not become permanent cross-device data loss.
{
  const loan = {
    ...baseBook(),
    ownership: 'owned' as const,
    libraryLoan: { borrowedDate: '2026-09-01', dueDate: '2026-09-22' },
  };
  const normalized = normalizeLibraryRecord(loan);
  assert.deepEqual(normalized.libraryLoan, loan.libraryLoan);

  const activeLoan = {
    ...baseBook(),
    ownership: 'borrowed-library' as const,
    libraryLoan: { borrowedDate: '2026-09-01', dueDate: '2026-09-22' },
  };
  assert.deepEqual(withBookOwnership(activeLoan, 'borrowed-library').libraryLoan, activeLoan.libraryLoan);
  assert.equal(withBookOwnership(activeLoan, 'owned').libraryLoan, undefined);

  const partialRemoteLoan = { ...activeLoan };
  delete partialRemoteLoan.libraryLoan;
  assert.deepEqual(mergeIncomingBookLoanState(activeLoan, partialRemoteLoan).libraryLoan, activeLoan.libraryLoan);

  const explicitRemoteClear = { ...activeLoan, libraryLoan: {} };
  assert.deepEqual(mergeIncomingBookLoanState(activeLoan, explicitRemoteClear).libraryLoan, {});

  const explicitOwnershipChange = { ...activeLoan, ownership: 'owned' as const };
  delete explicitOwnershipChange.libraryLoan;
  assert.equal(mergeIncomingBookLoanState(activeLoan, explicitOwnershipChange).libraryLoan, undefined);
}

// Sync conflict rules protect newer/pending local work from stale cloud data.
{
  assert.equal(shouldRemoteChangeReplacePending({ remoteClientUpdatedAt: '2026-09-09T11:59:00.000Z', pendingClientUpdatedAt: '2026-09-09T12:00:00.000Z' }), false);
  assert.equal(shouldRemoteChangeReplacePending({ remoteClientUpdatedAt: '2026-09-09T12:01:00.000Z', pendingClientUpdatedAt: '2026-09-09T12:00:00.000Z' }), true);
  assert.equal(shouldRemoteChangeReplacePending({ remoteServerMillis: Date.parse('2026-09-09T12:02:00.000Z'), remoteClientUpdatedAt: '2026-09-09T11:00:00.000Z', pendingClientUpdatedAt: '2026-09-09T12:00:00.000Z' }), true);

  // Bookly-style stale-device scenario: the device with old 52/617 data must
  // yield when the cloud has a newer server-confirmed 357/617 update.
  assert.equal(shouldRemoteChangeReplacePending({
    remoteServerMillis: Date.parse('2026-09-11T11:05:00.000Z'),
    remoteClientUpdatedAt: '2026-09-11T11:04:59.000Z',
    pendingClientUpdatedAt: '2026-09-11T11:00:00.000Z',
  }), true);

  assert.equal(shouldApplyRemoteTombstone({ tombstoneServerMillis: 1000, latestRecordServerMillis: 2000 }), false);
  assert.equal(shouldApplyRemoteTombstone({ tombstoneServerMillis: 2000, latestRecordServerMillis: 1000 }), true);

  assert.equal(shouldPromoteLocalRecordMissingFromCloud({ hasCloudRecord: false, baselineFingerprint: undefined, hasPendingMutation: false }), true);
  assert.equal(shouldPromoteLocalRecordMissingFromCloud({ hasCloudRecord: true, baselineFingerprint: undefined, hasPendingMutation: false }), false);
  assert.equal(shouldPromoteLocalRecordMissingFromCloud({ hasCloudRecord: false, baselineFingerprint: 'previous-cloud-version', hasPendingMutation: false }), false);
  assert.equal(shouldPromoteLocalRecordMissingFromCloud({ hasCloudRecord: false, baselineFingerprint: undefined, hasPendingMutation: true }), false);
}

// Account ownership cleanup only runs when switching between different authenticated
// readers, and it must include every canonical core/auxiliary account-owned key.
{
  const previousUid = 'reader-a';
  const nextUid = 'reader-b';
  const coreAndAuxiliary = getAccountOwnedKeysToClearForOwnerChange(previousUid, nextUid);
  const auxiliaryOnly = getAuxiliaryKeysToClearForOwnerChange(previousUid, nextUid);

  CORE_ACCOUNT_RUNTIME_KEYS.forEach((key) => assert.equal(coreAndAuxiliary.includes(key), true));
  Object.values(AUXILIARY_ACCOUNT_KEYS).forEach((key) => {
    assert.equal(coreAndAuxiliary.includes(key), true);
    assert.equal(auxiliaryOnly.includes(key), true);
  });
  assert.equal(coreAndAuxiliary.includes(READING_MEMORIES_ACCOUNT_KEY), true);
  assert.equal(auxiliaryOnly.includes(READING_MEMORIES_ACCOUNT_KEY), true);

  assert.deepEqual(getAccountOwnedKeysToClearForOwnerChange(previousUid, previousUid), []);
  assert.deepEqual(getAuxiliaryKeysToClearForOwnerChange(null, nextUid), []);
}

// Persistence-law guardrails: stale core pending writes must wait for a successful
// cloud reconciliation, and Collection icons must not be truncated before saving.
{
  const fullHydrationSource = fs.readFileSync(new URL('../src/features/sync/OneShotCloudHydrationBridge.tsx', import.meta.url), 'utf8');
  const auxiliarySyncSource = fs.readFileSync(new URL('../src/features/sync/AuxiliaryAccountSyncBridge.tsx', import.meta.url), 'utf8');
  const costSafeSource = fs.readFileSync(new URL('../src/features/sync/CostSafeCloudPersistenceBridge.tsx', import.meta.url), 'utf8');
  const deltaSource = fs.readFileSync(new URL('../src/features/sync/CrossDeviceDeltaSyncBridge.tsx', import.meta.url), 'utf8');
  const auxiliarySource = fs.readFileSync(new URL('../src/features/sync/AuxiliaryAccountSyncBridge.tsx', import.meta.url), 'utf8');
  const collectionsSource = fs.readFileSync(new URL('../src/components/CollectionsScreen.tsx', import.meta.url), 'utf8');

  assert.match(fullHydrationSource, /fullReconciliationVersionKey\(uid\).*FULL_RECONCILIATION_VERSION/s);
  assert.match(auxiliarySyncSource, /legacyCloudDocNameById/);
  assert.match(auxiliarySyncSource, /legacyOnlyCloudNames/);
  assert.match(costSafeSource, /INKBOUND_CORE_RECONCILED_EVENT/);
  assert.match(costSafeSource, /let coreReconciled = false/);
  assert.match(costSafeSource, /const isCurrent = \(\) => !disposed && isCurrentBackupRestoreRevision\(restoreRevision\)/);
  assert.match(costSafeSource, /if \(!isCurrent\(\) \|\| !coreReconciled\) return Promise\.resolve\(\)/);
  assert.match(deltaSource, /notifyCoreCloudReconciled\(uid\)/);
  assert.match(auxiliarySource, /remoteServerMillis: remote\.updatedAt\?\.toMillis\(\) \?\? 0/);
  assert.doesNotMatch(collectionsSource, /setEmoji\([^\n]*slice\(0,\s*4\)/);
  assert.match(collectionsSource, /updatedAt: now/);
}

// Progress edits must never infer completion or rewrite a manually chosen status.
// Guard the actual App handler so partial pages, 100%, and custom statuses
// all preserve the canonical status and historical finish date.
{
  const appSource = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const handlerStart = appSource.indexOf('const handleCorrectBookProgress =');
  const handlerEnd = appSource.indexOf('const handle', handlerStart + 10);
  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart, 'Progress correction handler must exist');
  const handler = appSource.slice(handlerStart, handlerEnd);
  assert.match(handler, /progressPages: nextPages/);
  assert.match(handler, /progressMinutes: nextMinutes/);
  assert.match(handler, /progressPercentage,/);
  assert.doesNotMatch(handler, /status\s*[:,]/, 'Progress edits must preserve all reading statuses, including custom');
  assert.doesNotMatch(handler, /dateFinished\s*:/, 'Progress edits must preserve historical finish dates');
  assert.doesNotMatch(handler, /reachedEnd|withReadingStatus\(/, 'Reaching 100% must not automatically finish a book');
  assert.ok(appSource.includes('const handleUpdateStatus ='), 'Explicit status changes must remain available');
}

// Annual reporting counts dated completion events, not unique titles or undated rereads.
{
  const book: UserBookRecord = {
    ...baseBook(), status: 'finished', dateFinished: '2026-12-31',
    rereadCount: 5,
    readingCompletions: [
      { id: 'old', date: '2025-12-31', source: 'manual' },
      { id: 'first', date: '2026-01-01', source: 'manual' },
      { id: 'last', date: '2026-12-31T23:00:00Z', source: 'manual' },
      { id: 'invalid', date: '2026-02-30', source: 'manual' },
    ],
  };
  const before = JSON.stringify(book);
  assert.equal(countCompletedReadsInPeriod(book, '2026-01-01', '2026-12-31'), 2);
  assert.equal(countCompletedReadsInPeriod(book, '2025-01-01', '2025-12-31'), 1);
  assert.equal(countCompletedReadsInPeriod(book, '2026-12-01', '2026-12-31'), 1);
  assert.equal(JSON.stringify(book), before, 'Reporting must not mutate history');
  assert.equal(countCompletedReadsInPeriod({ ...book, readingCompletions: undefined }, '2026-01-01', '2026-12-31'), 1);
  assert.equal(countCompletedReadsInPeriod({ ...book, readingCompletions: undefined, dateFinished: undefined }, '2026-01-01', '2026-12-31'), 0);
}

// Metadata-only operations must preserve reading history and edition identity.
{
  const book: UserBookRecord = {
    ...baseBook(), status: 'finished', dateFinished: '2026-10-30',
    readingCompletions: [{ id: 'historical', date: '2026-10-30', source: 'manual' }],
  };
  const updated = withBookOwnership(book, 'owned');
  assert.deepEqual(updated.readingCompletions, book.readingCompletions);
  assert.equal(updated.dateFinished, book.dateFinished);
  assert.deepEqual(updated.editions, book.editions);
  const app = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const batch = app.slice(app.indexOf('const handleApplyBatchChanges'), app.indexOf('const handleDeleteSelected'));
  assert.match(batch, /applyBatchLibraryChanges\(previous, selectedBookIds, changes\)/);
  assert.match(batch, /commitCanonicalBooks\(next\)/);
  const metadataOnly = applyBatchLibraryChanges([book], [book.id], { ownership: 'owned' }, '2026-12-01')[0];
  const unchangedFinished = applyBatchLibraryChanges([book], [book.id], { status: 'finished' }, '2026-12-01')[0];
  for (const result of [metadataOnly, unchangedFinished]) {
    assert.equal(result.status, book.status);
    assert.equal(result.dateFinished, book.dateFinished);
    assert.deepEqual(result.readingCompletions, book.readingCompletions);
    assert.equal(result.rereadCount, book.rereadCount);
    assert.deepEqual(result.editions, book.editions);
  }
  const details = fs.readFileSync(new URL('../src/components/BookDetailsModalCore.tsx', import.meta.url), 'utf8');
  const editionUpdate = details.slice(details.indexOf('const deriveBookForActiveEdition'), details.indexOf('const updateBook ='));
  assert.doesNotMatch(editionUpdate, /withReadingStatus\(/);
  const removal = details.slice(details.indexOf('const removeInactiveEdition'), details.indexOf('const addEdition ='));
  assert.match(removal, /book.editions.length <= 1/);
  assert.match(removal, /edition.id === activeEdition.id/);
  assert.doesNotMatch(removal, /onDeleteBook|withReadingStatus/);
}

console.log('Inkbound critical reading regressions passed.');
