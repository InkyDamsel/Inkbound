import assert from 'node:assert/strict';
import type { ReadingSession, UserBookRecord } from '../src/types';
import {
  beginBackupRestore,
  chooseBackupRestoreRecord,
  createBackupRestoreReplayMutation,
  getBackupRestoreRevision,
  isBackupRestoreInProgress,
  isCurrentBackupRestoreRevision,
  shouldRemoveSyncUpsertAsNoOp,
} from '../src/features/sync/backupRestoreSync';
import {
  mergeBooksFromServer,
  mergeServerCollectionById,
  preserveExistingBookMetadata,
  reconcileEditionRemovals,
} from '../src/features/sync/cloudServerMergePolicy';
import { shouldApplyRemoteTombstone, shouldRemoteReplacePendingMutation } from '../src/features/sync/syncConflictPolicy';

const restoreTime = '2026-12-01T20:00:00.000Z';
const nextRestoreTime = '2026-12-01T21:00:00.000Z';
const book = (backupRestoredAt?: string): UserBookRecord => ({
  id: 'book-1',
  ...(backupRestoredAt ? { backupRestoredAt } : {}),
  work: { id: 'work-1', title: 'Backup', author: 'Reader', summary: '', genres: [], publicationYear: 2026 },
  activeEditionId: 'edition-1',
  editions: [{ id: 'edition-1', format: 'ebook', coverGradient: '', pageCount: 300 }],
  status: 'tbr', ownership: 'owned', progressPages: 0, progressMinutes: 0,
  progressPercentage: 0, privateTags: [], priority: 'medium', moods: [], collections: [], dateAdded: '2026-01-01',
});

const restored = book(restoreTime);
const stale: UserBookRecord = {
  ...book(),
  work: { ...book().work, summary: 'Cloud synopsis that the backup cleared.', author: 'Cloud author' },
  status: 'finished', progressPages: 300, progressPercentage: 100,
  personalNotes: 'Newer cloud note absent from the selected backup', rating: 5,
  favoriteQuotes: [{ id: 'old-quote', quote: 'Cloud quote' }],
  libraryLoan: { dueDate: '2026-12-31' },
  editions: [
    { ...book().editions[0], coverUrl: 'https://example.com/cloud.jpg', externalSource: 'manual', manualCoverUpdatedAt: nextRestoreTime },
    { id: 'cloud-extra-edition', format: 'hardcover', coverGradient: '' },
  ],
};

// The entire selected snapshot wins across a restore boundary, including fields
// deliberately cleared and editions/quotes intentionally omitted from the file.
assert.equal(chooseBackupRestoreRecord(restored, stale), restored);
assert.deepEqual(mergeBooksFromServer([restored], [stale], {}), [restored]);
assert.deepEqual(preserveExistingBookMetadata(restored, stale), restored);
assert.deepEqual(reconcileEditionRemovals(restored, stale), restored);
assert.deepEqual(mergeBooksFromServer([stale], [restored], {}), [restored]);

const laterRestore = { ...book(nextRestoreTime), progressPages: 3 };
assert.equal(chooseBackupRestoreRecord(restored, laterRestore), laterRestore);
assert.deepEqual(mergeBooksFromServer([restored], [laterRestore], {}), [laterRestore]);
assert.equal(chooseBackupRestoreRecord(undefined, restored), undefined);
assert.equal(chooseBackupRestoreRecord(book(), stale), undefined);

// An explicit restore may restore an edition previously explicitly removed.
const afterEditionRemoval = { ...stale, removedEditionIds: ['edition-1'], activeEditionId: 'cloud-extra-edition' };
assert.deepEqual(reconcileEditionRemovals(afterEditionRemoval, restored), restored);
assert.equal(reconcileEditionRemovals(afterEditionRemoval, restored).activeEditionId, 'edition-1');

// Once records share a restore generation, ordinary edits continue to sync.
const newEdit = { ...restored, progressPages: 42, progressPercentage: 14, status: 'currently-reading' as const };
assert.equal(chooseBackupRestoreRecord(restored, newEdit), undefined);
assert.equal(mergeBooksFromServer([restored], [newEdit], {})[0].progressPages, 42);

const restorePending = {
  operation: 'upsert' as const, data: restored,
  capturedAfterCloudReconcile: true as const,
  clientUpdatedAt: restoreTime, backupRestoreId: 'restore-1',
};
assert.deepEqual(mergeBooksFromServer([stale], [stale], { 'book-1': restorePending }), [restored]);
assert.deepEqual(mergeBooksFromServer([], [stale], { 'book-1': restorePending }), [restored]);
const equalFingerprint = JSON.stringify(restored);
assert.equal(shouldRemoveSyncUpsertAsNoOp(restorePending, equalFingerprint, equalFingerprint), false,
  'A restore still uploads when an old baseline already equals its content.');
assert.equal(shouldRemoveSyncUpsertAsNoOp({ clientUpdatedAt: restoreTime }, equalFingerprint, equalFingerprint), true);

// Sessions carry exactly the same restore and tombstone protection as books.
const session: ReadingSession = {
  id: 'session-1', bookId: 'book-1', date: '2026-01-01', startTime: '10:00', endTime: '10:10',
  durationMinutes: 10, pagesRead: 5, backupRestoredAt: restoreTime,
};
const staleSession = { ...session, backupRestoredAt: undefined, durationMinutes: 90, pagesRead: 100 };
assert.deepEqual(mergeServerCollectionById([session], [staleSession], {}), [session]);
assert.deepEqual(mergeServerCollectionById([staleSession], [session], {}), [session]);
assert.equal(mergeServerCollectionById([session], [{ ...session, durationMinutes: 15 }], {})[0].durationMinutes, 15);
assert.deepEqual(mergeServerCollectionById([staleSession], [staleSession], {
  'session-1': { ...restorePending, data: session },
}), [session]);

for (const pendingOperation of ['upsert', 'delete']) {
  assert.equal(shouldRemoteReplacePendingMutation({
    remoteServerMillis: Date.parse(nextRestoreTime),
    remoteClientUpdatedAt: nextRestoreTime,
    pendingClientUpdatedAt: restoreTime,
    pendingCapturedAfterCloudReconcile: true,
    pendingBackupRestoreId: `restore-${pendingOperation}`,
  }), false, `A newer server record/tombstone cannot acknowledge or cancel a pending restore ${pendingOperation}.`);
}
assert.equal(shouldRemoteReplacePendingMutation({
  remoteServerMillis: Date.parse(nextRestoreTime), pendingClientUpdatedAt: restoreTime,
  pendingCapturedAfterCloudReconcile: true,
}), true, 'Ordinary conflict handling remains active without restore intent.');
assert.equal(shouldApplyRemoteTombstone({
  tombstoneServerMillis: Date.parse('2026-11-30T20:00:00.000Z'),
  latestRecordBackupRestoredAt: restoreTime,
}), false, 'A delayed historical session tombstone cannot erase a restored session after ack.');
assert.equal(shouldApplyRemoteTombstone({
  tombstoneServerMillis: Date.parse(nextRestoreTime), latestRecordBackupRestoredAt: restoreTime,
}), true, 'A new explicit deletion after restoration still applies.');
assert.equal(shouldApplyRemoteTombstone({
  tombstoneServerMillis: Date.parse(restoreTime), tombstoneBackupRestoredAt: restoreTime,
  latestRecordServerMillis: Date.parse(nextRestoreTime),
}), true, 'A replace-removed ID cannot resurrect when an obsolete unstamped writer gets a later server timestamp.');
assert.equal(shouldApplyRemoteTombstone({
  tombstoneServerMillis: Date.parse(nextRestoreTime), tombstoneBackupRestoredAt: restoreTime,
  latestRecordServerMillis: Date.parse(restoreTime), latestRecordBackupRestoredAt: nextRestoreTime,
}), false, 'A later restore may explicitly bring back an ID deleted by an earlier restore.');
assert.equal(shouldApplyRemoteTombstone({
  tombstoneServerMillis: Date.parse(restoreTime), tombstoneBackupRestoredAt: restoreTime,
  latestRecordServerMillis: Date.parse(nextRestoreTime), latestRecordBackupRestoredAt: restoreTime,
}), false, 'Within the same restore generation the newer record acknowledgement still defeats its tombstone.');

const replay = createBackupRestoreReplayMutation(session);
assert.equal(replay.data, session);
assert.equal(replay.capturedAfterCloudReconcile, true);
assert.ok(replay.backupRestoreId);
assert.equal(shouldRemoveSyncUpsertAsNoOp(replay, 'same', 'same'), false,
  'A late obsolete cloud writer is repaired through the durable outbox.');

// Awaited cloud reads and upload-loop continuations capture a revision. Releasing
// the restore must never make a pre-restore revision current again.
const beforeRestore = getBackupRestoreRevision();
assert.equal(isCurrentBackupRestoreRevision(beforeRestore), true);
const release = beginBackupRestore();
assert.equal(isBackupRestoreInProgress(), true);
assert.equal(isCurrentBackupRestoreRevision(beforeRestore), false);
assert.equal(isCurrentBackupRestoreRevision(getBackupRestoreRevision()), false);
assert.throws(() => beginBackupRestore(), /already in progress/);
release();
assert.equal(isBackupRestoreInProgress(), false);
assert.equal(isCurrentBackupRestoreRevision(beforeRestore), false);
assert.equal(isCurrentBackupRestoreRevision(getBackupRestoreRevision()), true);
const releasedRevision = getBackupRestoreRevision();
release();
assert.equal(getBackupRestoreRevision(), releasedRevision, 'Releasing twice cannot invalidate newly mounted sync bridges.');

// Observe the real event layer: partial storage writes cannot schedule a local
// sync signal, and a queued pre-restore callback cannot fire after the commit.
class TestStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}
const previousWindow = globalThis.window;
const timers = new Map<number, () => void>();
let timerId = 0;
const eventWindow = Object.assign(new EventTarget(), {
  localStorage: new TestStorage(),
  setTimeout: (callback: () => void) => { const id = ++timerId; timers.set(id, callback); return id; },
  clearTimeout: (id: number) => { timers.delete(id); },
});
globalThis.window = eventWindow as unknown as Window & typeof globalThis;
try {
  const events = await import('../src/features/sync/cloudSyncEvents');
  const { SYNC_STORAGE_KEYS } = await import('../src/features/sync/storageKeys');
  const localEvents: Event[] = [];
  let cloudEventSource: string | undefined;
  eventWindow.addEventListener(events.INKBOUND_LOCAL_DATA_CHANGED_EVENT, (event) => localEvents.push(event));
  eventWindow.addEventListener(events.INKBOUND_CLOUD_DATA_EVENT, (event) => {
    cloudEventSource = (event as CustomEvent<{ source?: string }>).detail.source;
  });
  events.notifyLocalDataChanged([SYNC_STORAGE_KEYS.books]);
  assert.equal(timers.size, 1);
  const obsoleteCallback = [...timers.values()][0];
  const finishRestore = beginBackupRestore();
  assert.equal(timers.size, 0, 'Starting restore cancels already scheduled local signals.');
  events.notifyLocalDataChanged([SYNC_STORAGE_KEYS.sessions]);
  assert.equal(timers.size, 0, 'Partial restored storage must not schedule a sync timer.');
  events.notifyCloudDataUpdated([SYNC_STORAGE_KEYS.books, SYNC_STORAGE_KEYS.sessions], { source: 'backup-restore' });
  assert.equal(cloudEventSource, 'backup-restore', 'App receives one distinguishable restore publication.');
  finishRestore();
  obsoleteCallback();
  assert.equal(localEvents.length, 0, 'A queued old callback stays invalid after restore ends.');
  events.notifyLocalDataChanged([SYNC_STORAGE_KEYS.books], { trustedReaderIntent: true });
  [...timers.values()][0]();
  assert.equal(localEvents.length, 1, 'Normal reader events resume after restoration.');
} finally {
  if (previousWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
  else globalThis.window = previousWindow;
}

const { normalizeLibraryRecord } = await import('../src/features/library/libraryNormalization');
const { reconcileBookAfterSessionMutation, reconcileBooksAfterSessionCollectionChange, reconcileBooksFromExistingSessionEvidence } = await import('../src/features/reading/sessionBookReconciliation');
// Passive startup/cloud repair must leave the deliberately selected snapshot
// intact even when its historical session endpoints suggest greater progress.
const historicalSession = { ...session, startPage: 0, endPage: 120, pagesRead: 120 };
assert.equal(reconcileBooksFromExistingSessionEvidence([restored], [historicalSession])[0], restored);
assert.equal(reconcileBooksAfterSessionCollectionChange([restored], [], [historicalSession])[0], restored);
assert.equal(reconcileBooksFromExistingSessionEvidence([book()], [historicalSession])[0].progressPages, 120,
  'Existing evidence repair still works for records without explicit restore provenance.');
assert.equal(reconcileBooksAfterSessionCollectionChange([book()], [], [historicalSession])[0].progressPages, 120,
  'Ordinary cross-device session reconciliation remains active.');
const explicitlyAdvanced = reconcileBookAfterSessionMutation(restored, [historicalSession]);
assert.equal(explicitlyAdvanced.progressPages, 120, 'An explicit reader session mutation still advances a restored book.');
assert.equal(explicitlyAdvanced.backupRestoredAt, restoreTime, 'Explicit edits retain the restore generation for cloud conflicts.');
const selectedFinishedSnapshot = { ...restored, status: 'finished' as const, progressPercentage: 35, dateFinished: '2026-01-01' };
assert.equal(normalizeLibraryRecord(selectedFinishedSnapshot), selectedFinishedSnapshot,
  'Passive compatibility normalization cannot rewrite an exact restored snapshot.');
assert.equal(normalizeLibraryRecord({ ...selectedFinishedSnapshot, backupRestoredAt: undefined }).progressPercentage, 100,
  'Normalization still repairs equivalent ordinary records.');

// First-run legacy cleanup must not strip imported metadata that was explicitly
// selected from a backup, while its normal legacy cleanup remains operational.
const { purgeUnverifiedLegacyImportMetadata } = await import('../src/features/import/purgeLegacyImportMetadata');
const { SYNC_STORAGE_KEYS } = await import('../src/features/sync/storageKeys');
const previousLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const migrationValues = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => migrationValues.get(key) ?? null,
  setItem: (key: string, value: string) => migrationValues.set(key, value),
  removeItem: (key: string) => migrationValues.delete(key),
} });
try {
  const selectedMetadata: UserBookRecord = {
    ...restored, sourceOfImport: 'Library import', importMetadataVerified: false,
    work: { ...restored.work, summary: 'Selected backup summary.', publisherSummary: 'Selected publisher summary.', genres: ['Fantasy'] },
    editions: [{ ...restored.editions[0], externalSource: 'google-books', coverUrl: 'https://example.com/selected-cover.jpg' }],
  };
  const ordinaryLegacy = { ...selectedMetadata, id: 'ordinary-legacy-book', backupRestoredAt: undefined };
  migrationValues.set(SYNC_STORAGE_KEYS.books, JSON.stringify([selectedMetadata, ordinaryLegacy]));
  assert.equal(purgeUnverifiedLegacyImportMetadata(), 1,
    'Only the unstamped legacy record should be cleaned on first launch.');
  const saved = JSON.parse(migrationValues.get(SYNC_STORAGE_KEYS.books)!) as UserBookRecord[];
  assert.deepEqual(saved[0], selectedMetadata, 'First-run import cleanup preserves restored synopsis, genres, edition, and cover exactly.');
  assert.equal(saved[1].work.summary, 'Summary unavailable.');
  assert.equal(saved[1].editions[0].coverUrl, undefined);
} finally {
  if (previousLocalStorage) Object.defineProperty(globalThis, 'localStorage', previousLocalStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
}

console.info('Backup restore sync regressions passed: exact records, editions, pending acknowledgements, sessions, tombstones, and async fences.');
