import assert from 'node:assert/strict';
import type { ReadingSession, UserBookRecord } from '../src/types';
import {
  mergeBooksFromServer,
  mergeServerCollectionById,
  preserveExistingBookMetadata,
  reconcileEditionRemovals,
} from '../src/features/sync/cloudServerMergePolicy';
import {
  parseInkboundBackup,
  planBackupRestore,
  type ValidatedInkboundBackup,
} from '../src/features/export/backupRestoreValidation';

const book = (id = 'book-1'): UserBookRecord => ({
  id,
  work: { id: `work-${id}`, title: 'Saved Book', author: 'Reader', summary: '', genres: [], publicationYear: 2026 },
  activeEditionId: 'print',
  editions: [{ id: 'print', format: 'paperback', pageCount: 300, coverGradient: '' }],
  status: 'currently-reading',
  ownership: 'owned',
  progressPages: 42,
  progressMinutes: 0,
  progressPercentage: 14,
  privateTags: [],
  priority: 'medium',
  moods: [],
  collections: [],
  dateAdded: '2026-08-01',
});

const session = (id = 'session-1', bookId = 'book-1'): ReadingSession => ({
  id, bookId, editionId: 'print', date: '2026-11-01', startTime: '19:00', endTime: '19:30', durationMinutes: 30,
  startPage: 0, endPage: 42, pagesRead: 42, activitySource: 'timer',
});

const backup = (): ValidatedInkboundBackup => ({
  schemaVersion: 3,
  app: 'Inkbound',
  exportDate: '2026-12-01T12:00:00.000Z',
  books: [book()],
  sessions: [session()],
  preferences: { annualGoal: '25', dailyGoalMins: '30', dailyGoalPages: '20', theme: 'dark' },
  seriesOrganization: { overrides: {} },
  ownershipOrganization: { customCategories: [] },
});

let passed = 0;
const check = (name: string, run: () => void) => {
  run();
  passed += 1;
  console.log(`PASS ${name}`);
};

function rejects(change: (value: any) => void, expected: RegExp) {
  const value = backup();
  change(value);
  assert.throws(() => parseInkboundBackup(JSON.stringify(value)), expected);
}

function freezeDeep<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

check('all saved book, edition, history, quote, loan and session fields round-trip exactly', () => {
  const value = backup();
  Object.assign(value.books[0], {
    status: 'paused',
    customReadingStatusId: 'reading-status-buddy',
    ownership: 'custom',
    customOwnershipCategoryId: 'ownership-gift',
    subscriptionService: 'libby',
    libraryLoan: { borrowedDate: '2026-11-03', dueDate: '2026-12-03' },
    finishByDate: '2026-12-02',
    rating: 4.5,
    spiceLevel: 2.5,
    review: 'Keep the exact review.\nSecond line.',
    personalNotes: '<literal text>',
    favoriteQuotes: [{ id: 'quote-1', quote: 'My saved quote.', pageOrChapter: 'Ch. 4', note: 'A note', isFavorite: true }],
    privateTags: ['VIP', 'gift'],
    priority: 'top',
    moods: ['cozy'],
    collections: ['December', 'Family'],
    whyIAddedThis: 'A recommendation',
    sourceOfImport: 'Goodreads',
    importMetadataVerified: false,
    importMetadataReviewNeeded: true,
    importFinishedDateProvided: true,
    dateAddedAt: '2026-08-01T01:23:45.678Z',
    dateStarted: '2026-11-01',
    dateFinished: '2026-11-09',
    lastSessionDate: '2026-11-01',
    lastProgressUpdatedAt: '2026-11-01T01:23:45.678Z',
    rereadCount: 2,
    readingCompletions: [
      { id: 'read-1', date: '2025-10-10', source: 'manual' },
      { id: 'read-2', date: '2026-11-09', source: 'tracked' },
    ],
    removedEditionIds: ['old-print'],
    futureReaderField: { memories: ['unknown optional data must survive'] },
  });
  Object.assign(value.books[0].work, {
    subtitle: 'Volume 1', publisherSummary: 'Publisher text', personalSummary: 'My summary', materialType: 'novella',
    seriesName: 'Saved Series', seriesOrder: 0.5, genres: ['Romance'], tropes: ['Found family'], contentWarnings: ['Violence'],
    originalLanguage: 'en', externalWorkId: 'external-1',
  });
  Object.assign(value.books[0].editions[0], {
    isbn: '9780000000000', isbn13: '9780000000000', isbn10: '0000000000', asin: 'B000000001',
    publisher: 'Publisher', publicationDate: '2026', coverIcon: 'book', coverUrl: 'https://example.test/cover.jpg',
    manualCoverUpdatedAt: '2026-11-03T12:00:00.000Z', language: 'en', editionName: 'Signed edition', binding: 'softcover',
    specialFeatures: ['Signed'], externalSource: 'manual', externalEditionId: 'external-edition-1',
  });
  value.books[0].editions.push({ id: 'audio', format: 'audiobook', audiobookDurationMins: 660, narrator: 'Narrator', coverGradient: '' });
  Object.assign(value.sessions[0], { notes: 'Past activity', mood: 'calm', location: 'home', activityKey: 'confirmed-1' });
  value.sessions.push({ ...session('audio-session'), editionId: 'audio', startTimestampSec: 120, endTimestampSec: 720, minutesListened: 10, listeningSpeed: 1.5 });
  value.ownershipOrganization.customCategories = [{ id: 'ownership-gift', name: 'Gift', createdAt: '2026-08-01T00:00:00.000Z' }];
  value.readingOrganization = { customStatuses: [{ id: 'reading-status-buddy', name: 'Buddy read', createdAt: '2026-08-01T00:00:00.000Z' }] };
  value.seriesOrganization.overrides = {
    saved: { id: 'saved', name: 'Saved Series', author: 'Reader', books: [{ bookId: 'book-1', position: 0.5, label: 'Prequel' }], createdAt: '2026-08-01', updatedAt: '2026-09-01' },
  };
  const serialized = JSON.stringify(value);
  assert.deepEqual(parseInkboundBackup(serialized), value);
  assert.equal(JSON.stringify(value), serialized);
});

check('accepts UTF-8 BOM and original goal drafts without coercion', () => {
  const value = backup();
  value.preferences.annualGoal = '';
  value.preferences.dailyGoalPages = '0020';
  value.books[0].dateAdded = '';
  value.books[0].dateFinished = '';
  value.books[0].readingCompletions = [{ id: 'legacy-time', date: '2025-12-31T23:15:00.000Z', source: 'legacy-finish' }];
  assert.deepEqual(parseInkboundBackup('\uFEFF' + JSON.stringify(value)), value);
});

check('older schema-v3 files may omit new optional organization sections', () => {
  const parsed = parseInkboundBackup(JSON.stringify(backup()));
  assert.equal(parsed.readingOrganization, undefined);
  assert.equal(parsed.collectionOrganization, undefined);
});

check('collection definitions, smart rules, banners and hidden order positions round-trip exactly', () => {
  const value = backup();
  value.collectionOrganization = {
    definitions: [{
      id: 'december', name: 'December', description: 'Seasonal reads', accent: 'from-blue-900 to-black',
      emoji: 'Book', bannerUrl: 'https://example.test/banner.jpg', createdAt: '2026-11-01T12:00:00Z', updatedAt: '2026-12-01T12:00:00Z',
      kind: 'smart', matchMode: 'any', sortOrder: 2, coverBookId: 'previously-removed',
      rule: { field: 'tag', value: 'Christmas' },
      rules: [
        { id: 'rule-1', field: 'title', operator: 'contains', value: 'Christmas' },
        { id: 'rule-2', field: 'rating', operator: 'at-least', value: '4.5' },
      ],
    }],
    customOrders: { '["library",""]': ['previously-removed', 'book-1', 'hidden-book'] },
  };
  assert.deepEqual(parseInkboundBackup(JSON.stringify(value)), value);
});

check('rejects malformed collection definition, rule and custom-order shapes', () => {
  const collection = { id: 'c', name: 'Collection', description: '', accent: '', createdAt: '2026-11-01' };
  rejects((value) => { value.collectionOrganization = { definitions: [collection], customOrders: { main: 'book-1' } }; }, /customOrders/);
  rejects((value) => { value.collectionOrganization = { definitions: [collection], customOrders: { main: [null] } }; }, /customOrders/);
  rejects((value) => { value.collectionOrganization = { definitions: [collection, collection], customOrders: {} }; }, /duplicate ID/);
  rejects((value) => { value.collectionOrganization = { definitions: [{ ...collection, kind: 'unsafe' }], customOrders: {} }; }, /kind/);
  rejects((value) => { value.collectionOrganization = { definitions: [{ ...collection, rules: [{ id: 'r', field: 'script', operator: 'equals', value: '' }] }], customOrders: {} }; }, /field/);
  rejects((value) => { value.collectionOrganization = { definitions: [{ ...collection, rule: { field: 'tag', value: {} } }], customOrders: {} }; }, /value/);
});

check('rejects malformed JSON, other applications and unsupported versions', () => {
  assert.throws(() => parseInkboundBackup('{broken'), /valid JSON/);
  rejects((value) => { value.app = 'Unrelated'; }, /Unsupported/);
  rejects((value) => { value.schemaVersion = 4; }, /schema version 3/);
  rejects((value) => { value.sessions = undefined; }, /sessions/);
});

check('rejects duplicate book, edition, session, quote and completion identities', () => {
  rejects((value) => value.books.push(value.books[0]), /duplicate ID/);
  rejects((value) => value.books[0].editions.push(value.books[0].editions[0]), /duplicate ID/);
  rejects((value) => value.sessions.push(value.sessions[0]), /duplicate ID/);
  rejects((value) => { value.books[0].favoriteQuotes = [{ id: 'q', quote: 'One' }, { id: 'q', quote: 'Two' }]; }, /duplicate ID/);
  rejects((value) => { value.books[0].readingCompletions = [{ id: 'r', date: '2026-11-01' }, { id: 'r', date: '2026-11-02' }]; }, /duplicate ID/);
});

check('rejects incomplete or mistyped records before any restore can start', () => {
  rejects((value) => { value.books[0].work.title = ''; }, /work.title/);
  rejects((value) => { value.books[0].work.genres = 'Fantasy'; }, /genres/);
  rejects((value) => { value.books[0].collections = [{}]; }, /collections/);
  rejects((value) => { value.books[0].privateTags = [1]; }, /privateTags/);
  rejects((value) => { value.books[0].progressPages = '42'; }, /progressPages/);
  rejects((value) => { value.books[0].status = 'read-ish'; }, /status/);
  rejects((value) => { value.books[0].favoriteQuotes = 'quote'; }, /favoriteQuotes/);
  rejects((value) => { value.books[0].importFinishedDateProvided = 'yes'; }, /importFinishedDateProvided/);
  rejects((value) => { value.books[0].editions[0].specialFeatures = 'Signed'; }, /specialFeatures/);
  rejects((value) => { value.sessions[0].notes = {}; }, /notes/);
});

check('rejects unsafe numeric values and invalid calendar dates without correcting them', () => {
  rejects((value) => { value.books[0].progressPages = -1; }, /progressPages/);
  rejects((value) => { value.books[0].progressPercentage = 101; }, /progressPercentage/);
  rejects((value) => { value.books[0].rereadCount = 1.5; }, /rereadCount/);
  rejects((value) => { value.sessions[0].durationMinutes = -5; }, /durationMinutes/);
  rejects((value) => { value.sessions[0].date = '2026-02-30'; }, /date/);
  rejects((value) => { value.sessions[0].startTime = '25:00'; }, /startTime/);
  rejects((value) => { value.exportDate = '2026-02-30T00:00:00Z'; }, /exportDate/);
  assert.throws(() => parseInkboundBackup(JSON.stringify(backup()).replace('"progressPages":42', '"progressPages":1e400')), /finite/);
});

check('rejects missing book references but preserves historical removed-edition references', () => {
  rejects((value) => { value.sessions[0].bookId = 'absent'; }, /missing book/);
  rejects((value) => { value.books[0].activeEditionId = 'absent'; }, /activeEditionId/);
  const value = backup();
  value.sessions[0].editionId = 'removed-long-ago';
  const parsed = parseInkboundBackup(JSON.stringify(value));
  assert.equal(parsed.sessions[0].editionId, 'removed-long-ago');
});

check('validates ownership, series and reading-status organization metadata', () => {
  rejects((value) => { value.ownershipOrganization.customCategories = [{ id: 'x', name: {}, createdAt: '2026-11-01' }]; }, /name/);
  rejects((value) => { value.seriesOrganization.overrides = { broken: {} }; }, /id/);
  rejects((value) => { value.seriesOrganization.overrides = []; }, /overrides/);
  rejects((value) => { value.readingOrganization = { customStatuses: [{ id: 'x', name: 'Custom', createdAt: 'invalid' }] }; }, /createdAt/);
  const value = backup();
  value.seriesOrganization.overrides = {
    remembered: { id: 'remembered', name: 'Remembered series', author: '', books: [{ bookId: 'previously-removed', position: null }], createdAt: '2026-11-01', updatedAt: '2026-11-01' },
  };
  assert.deepEqual(parseInkboundBackup(JSON.stringify(value)), value);
});

check('rejects prototype keys without polluting object prototypes', () => {
  const text = JSON.stringify(backup()).replace('"preferences":{', '"preferences":{"__proto__":{"polluted":true},');
  assert.throws(() => parseInkboundBackup(text), /supported object key/);
  assert.equal(({} as any).polluted, undefined);
});

check('merge preserves current records and adds missing records with exact identities', () => {
  const incoming = backup();
  incoming.books.push(book('book-2'));
  incoming.sessions.push(session('session-2', 'book-2'));
  const currentBooks = [{ ...book(), progressPages: 100, status: 'paused' as const }, book('local-only')];
  const currentSessions = [{ ...session(), durationMinutes: 45 }];
  const before = JSON.stringify({ incoming, currentBooks, currentSessions });
  freezeDeep(incoming); freezeDeep(currentBooks); freezeDeep(currentSessions);
  const plan = planBackupRestore(incoming, currentBooks, currentSessions, 'merge');
  assert.equal(plan.books[0], currentBooks[0]);
  assert.equal(plan.books[1], currentBooks[1]);
  assert.equal(plan.books[2], incoming.books[1]);
  assert.equal(plan.sessions[0], currentSessions[0]);
  assert.equal(plan.sessions[1], incoming.sessions[1]);
  assert.deepEqual(plan.deletedBooks, []);
  assert.deepEqual(plan.deletedSessions, []);
  assert.deepEqual(plan.summary, { addedBooks: 1, replacedBooks: 0, keptBooks: 2, removedBooks: 0, addedSessions: 1, replacedSessions: 0, keptSessions: 1, removedSessions: 0 });
  assert.equal(plan.warnings.length, 1);
  assert.equal(JSON.stringify({ incoming, currentBooks, currentSessions }), before);
});

check('repeating a merge is idempotent and never invents new IDs or duplicate sessions', () => {
  const value = backup();
  const first = planBackupRestore(value, [], [], 'merge');
  const second = planBackupRestore(value, first.books, first.sessions, 'merge');
  assert.deepEqual(second.books, first.books);
  assert.deepEqual(second.sessions, first.sessions);
  assert.equal(second.summary.addedBooks, 0);
  assert.equal(second.summary.addedSessions, 0);
});

check('replacement preserves historical lower progress, status and rereads without replaying sessions', () => {
  const value = backup();
  value.books[0].status = 'tbr';
  value.books[0].progressPages = 0;
  value.books[0].progressPercentage = 0;
  value.books[0].rereadCount = 2;
  value.books[0].readingCompletions = [{ id: 'r1', date: '2026-10-01', source: 'manual' }];
  const oldBooks = [{ ...book(), status: 'finished' as const, progressPages: 300, dateFinished: '2026-12-01' }, book('extra')];
  const oldSessions = [{ ...session(), endPage: 300 }, session('extra-session', 'extra')];
  const plan = planBackupRestore(freezeDeep(value), freezeDeep(oldBooks), freezeDeep(oldSessions), 'replace');
  assert.equal(plan.books, value.books);
  assert.equal(plan.sessions, value.sessions);
  assert.equal(plan.books[0].dateFinished, undefined);
  assert.equal(plan.books[0].status, 'tbr');
  assert.deepEqual(plan.deletedBooks.map((item) => item.id), ['extra']);
  assert.deepEqual(plan.deletedSessions.map((item) => item.id), ['extra-session']);
  assert.equal(plan.summary.replacedBooks, 1);
  assert.equal(plan.summary.replacedSessions, 1);
});

check('empty backup removes nothing in merge and enumerates every deletion only in replacement', () => {
  const value = { ...backup(), books: [], sessions: [] };
  assert.deepEqual(parseInkboundBackup(JSON.stringify(value)), value);
  const currentBooks = [book()];
  const currentSessions = [session()];
  const merge = planBackupRestore(value, currentBooks, currentSessions, 'merge');
  assert.deepEqual(merge.books, currentBooks);
  assert.deepEqual(merge.sessions, currentSessions);
  assert.equal(merge.summary.removedBooks, 0);
  const replace = planBackupRestore(value, currentBooks, currentSessions, 'replace');
  assert.deepEqual(replace.books, []);
  assert.deepEqual(replace.sessions, []);
  assert.deepEqual(replace.deletedBooks, currentBooks);
  assert.deepEqual(replace.deletedSessions, currentSessions);
});

check('planner rejects an invalid mode and an orphaned merge result', () => {
  assert.throws(() => planBackupRestore(backup(), [], [], 'invalid' as any), /merge or replace/);
  assert.throws(() => planBackupRestore(backup(), [], [session('orphan', 'absent')], 'merge'), /no book/);
  assert.equal(planBackupRestore(backup(), [], [session('orphan', 'absent')], 'replace').sessions.length, 1);
});

check('cloud metadata recovery cannot refill fields cleared by a selected backup', () => {
  const superseded: UserBookRecord = {
    ...book(),
    work: { ...book().work, author: 'Superseded author', summary: 'Superseded summary', publisherSummary: 'Superseded publisher summary' },
    favoriteQuotes: [{ id: 'discarded-quote', quote: 'Superseded quote' }],
    libraryLoan: { dueDate: '2026-12-30' },
    editions: [{ ...book().editions[0], coverUrl: 'https://example.test/superseded.jpg', externalSource: 'manual', manualCoverUpdatedAt: '2026-11-29T12:00:00Z' }],
  };
  const restored: UserBookRecord = {
    ...book(), backupRestoredAt: '2026-12-01T12:00:00Z',
    work: { ...book().work, author: '', summary: '' }, favoriteQuotes: [], libraryLoan: {},
  };
  assert.deepEqual(preserveExistingBookMetadata(superseded, restored), restored);
  assert.deepEqual(mergeBooksFromServer([superseded], [restored], {}), [restored]);
  assert.deepEqual(mergeBooksFromServer([restored], [superseded], {}), [restored]);
});

check('a restore generation supersedes both stale edition additions and stale edition removals', () => {
  const stale = { ...book(), removedEditionIds: ['print'], editions: [...book().editions, { id: 'later-audio', format: 'audiobook' as const, coverGradient: '' }] };
  const restored = { ...book(), removedEditionIds: [], backupRestoredAt: '2026-12-01T12:00:00Z' };
  assert.deepEqual(reconcileEditionRemovals(stale, restored), restored);
  assert.deepEqual(reconcileEditionRemovals(restored, stale), restored);
  const laterRestoration = { ...book(), backupRestoredAt: '2026-12-01T13:00:00Z', progressPages: 5 };
  assert.deepEqual(mergeBooksFromServer([restored], [laterRestoration], {}), [laterRestoration]);
});

check('pending restores retain exact books and sessions until their upload is confirmed', () => {
  const restored = { ...book(), backupRestoredAt: '2026-12-01T12:00:00Z', progressPages: 5 };
  const stale = { ...book(), progressPages: 300, work: { ...book().work, summary: 'Old cloud summary' } };
  const pending = { 'book-1': { operation: 'upsert' as const, data: restored, clientUpdatedAt: '2026-12-01T12:00:00Z', capturedAfterCloudReconcile: true, backupRestoreId: 'restore-1' } };
  assert.deepEqual(mergeBooksFromServer([restored], [stale], pending), [restored]);
  const restoredSession = { ...session(), backupRestoredAt: '2026-12-01T12:00:00Z', endPage: 5, pagesRead: 5 };
  assert.deepEqual(mergeServerCollectionById([restoredSession], [session()], {}), [restoredSession]);
  assert.deepEqual(mergeServerCollectionById([session()], [restoredSession], {}), [restoredSession]);
});

check('validates and plans 50,000 saved books without dropping records', () => {
  const large = { ...backup(), books: Array.from({ length: 50_000 }, (_, index) => book(`large-${index}`)), sessions: [] };
  const parsed = parseInkboundBackup(JSON.stringify(large));
  const plan = planBackupRestore(parsed, [], [], 'merge');
  assert.equal(plan.books.length, 50_000);
  assert.equal(new Set(plan.books.map((item) => item.id)).size, 50_000);
  assert.equal(plan.books.at(-1)?.id, 'large-49999');
});

console.log(`Backup restore validation and planning: ${passed} regression groups passed.`);
