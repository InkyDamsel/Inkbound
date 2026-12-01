import assert from 'node:assert/strict';
import type { ReadingSession, UserBookRecord } from '../src/types';
import {
  backupRestoreSafetyKey,
  hasBackupRestoreSafetyCopy,
  restoreInkboundBackup,
  type BackupRestoreRequest,
} from '../src/features/export/backupRestore';
import { parseInkboundBackup, type ValidatedInkboundBackup } from '../src/features/export/backupRestoreValidation';
import { getAuxiliaryPendingKey } from '../src/features/sync/auxiliaryAccountSyncConfig';
import {
  BACKUP_RESTORE_STATE_EVENT,
  backupRestoreThemePendingKey,
  isBackupRestoreInProgress,
} from '../src/features/sync/backupRestoreSync';
import { INKBOUND_CLOUD_DATA_EVENT } from '../src/features/sync/cloudSyncEvents';
import {
  ACCOUNT_DATA_STORAGE_KEYS as AUX,
  LEGACY_SYNC_STORAGE_KEYS,
  SYNC_STORAGE_KEYS as CORE,
  syncPendingStateKey,
} from '../src/features/sync/storageKeys';
import {
  configureRuntimeStorage,
  getRuntimeStorage,
  INKBOUND_LOCAL_DATA_CHANGED_EVENT,
  INKBOUND_RUNTIME_STORAGE_REFRESH_EVENT,
  RUNTIME_STORAGE_JOURNAL_KEY,
  type RuntimeStorageAdapter,
} from '../src/platform/runtimeStorage';

const UID = 'restore-service-reader';
const DATE = '2026-08-01T00:00:00.000Z';
const PRIOR_RESTORE = '2030-12-01T00:00:00.000Z';
const SAFETY = backupRestoreSafetyKey(UID);

const book = (id: string): UserBookRecord => ({
  id,
  work: { id: `work-${id}`, title: `Saved ${id}`, author: 'Reader', summary: '', genres: [], publicationYear: 2026 },
  activeEditionId: 'print',
  editions: [{ id: 'print', format: 'paperback', pageCount: 300, coverGradient: '' }],
  status: 'currently-reading', ownership: 'owned', priority: 'medium',
  progressPages: 42, progressMinutes: 0, progressPercentage: 14,
  privateTags: [], moods: [], collections: [], dateAdded: '2026-08-01',
});
const session = (id: string, bookId: string): ReadingSession => ({
  id, bookId, editionId: 'print', date: '2026-08-17', startTime: '19:00', endTime: '19:30', durationMinutes: 30,
  startPage: 12, endPage: 42, pagesRead: 30, activitySource: 'timer', notes: 'Keep the historical activity.',
});
const definition = (id: string, name: string) => ({ id, name, createdAt: DATE });
const collection = (id: string, name: string) => ({ ...definition(id, name), description: '', accent: 'amber', kind: 'manual' as const });

function fixture() {
  const currentBooks: UserBookRecord[] = [
    { ...book('shared'), status: 'finished', dateFinished: '2026-11-30', progressPages: 300, progressPercentage: 100, backupRestoredAt: PRIOR_RESTORE },
    { ...book('local-only'), privateTags: ['Keep in merge'], dateFinished: '' },
  ];
  const currentSessions = [session('shared-session', 'shared'), session('local-session', 'local-only')];
  currentSessions[0].date = '2026-11-30';
  const restored = {
    ...book('shared'), status: 'paused' as const, ownership: 'custom' as const, customOwnershipCategoryId: 'shared-category',
    dateFinished: '2026-08-17', rereadCount: 2,
    readingCompletions: [{ id: 'first-read', date: '2025-09-03', source: 'manual' as const }, { id: 'reread', date: '2026-08-17', source: 'tracked' as const }],
    favoriteQuotes: [{ id: 'quote', quote: 'Saved quote.', note: 'Literal note.', isFavorite: true }],
    review: 'Original review.\nSecond line.', personalNotes: '<literal reader text>',
    removedEditionIds: ['old-edition'], collections: ['Shared shelf'],
    futureReaderField: { shouldSurvive: true },
  };
  const backup: ValidatedInkboundBackup = {
    schemaVersion: 3, app: 'Inkbound', exportDate: '2026-10-01T12:00:00.000Z',
    books: [restored, book('backup-only')],
    sessions: [session('shared-session', 'shared'), { ...session('backup-session', 'backup-only'), editionId: 'historically-removed-edition' }],
    preferences: { annualGoal: '0030', dailyGoalMins: '', dailyGoalPages: '0025', theme: 'light' },
    ownershipOrganization: { customCategories: [definition('shared-category', 'Backup name'), definition('backup-category', 'New category')] },
    readingOrganization: { customStatuses: [definition('shared-status', 'Backup status'), definition('backup-status', 'New status')] },
    collectionOrganization: {
      definitions: [collection('shared-collection', 'Backup shelf'), collection('backup-collection', 'New shelf')],
      customOrders: { all: ['shared', 'backup-only', 'historically-absent'], 'backup-shelf': ['backup-only'] },
    },
    seriesOrganization: { overrides: {
      sharedSeries: { id: 'sharedSeries', name: 'Backup series', author: 'Reader', createdAt: DATE, updatedAt: DATE,
        books: [{ bookId: 'shared', position: 0.5, label: 'Prequel' }, { bookId: 'backup-only', position: 2 }] },
    } },
  };
  const profile = { displayName: 'Current profile', photo: 'keep-this-photo' };
  const pendingProfile = { operation: 'upsert', data: profile, clientUpdatedAt: DATE };
  const pending = {
    books: {
      shared: { operation: 'upsert', data: currentBooks[0], clientUpdatedAt: DATE },
      'local-only': { operation: 'upsert', data: currentBooks[1], clientUpdatedAt: DATE },
      'previously-deleted': { operation: 'delete', clientUpdatedAt: DATE, explicitDeleteAuthorized: true },
    },
    sessions: { 'shared-session': { operation: 'upsert', data: currentSessions[0], clientUpdatedAt: DATE } },
    profile: pendingProfile,
    futurePendingField: 'keep metadata outside the restore scope',
  };
  const auxiliaryPending = { dragonProfile: { data: { name: 'Saved dragon' }, clientUpdatedAt: DATE } };
  const series = {
    sharedSeries: { id: 'sharedSeries', name: 'Current series', author: 'Reader', createdAt: DATE, updatedAt: DATE,
      books: [{ bookId: 'shared', position: 9, label: 'Current label' }, { bookId: 'local-only', position: 10 }] },
  };
  const initial = new Map<string, string>([
    [CORE.books, JSON.stringify(currentBooks)], [CORE.sessions, JSON.stringify(currentSessions)],
    [CORE.theme, 'dark'], [CORE.localOwnerUid, UID], [CORE.profile, JSON.stringify(profile)],
    [AUX.annualReadingGoal, '"57"'], [AUX.dailyReadingGoalMinutes, '"45"'], [AUX.dailyReadingGoalPages, '"31"'],
    [AUX.seriesOverrides, JSON.stringify(series)],
    [AUX.customOwnershipCategories, JSON.stringify([definition('shared-category', 'Current name'), definition('local-category', 'Local category')])],
    [AUX.customReadingStatuses, JSON.stringify([definition('shared-status', 'Current status'), definition('local-status', 'Local status')])],
    [AUX.collectionDefinitions, JSON.stringify([collection('shared-collection', 'Current shelf'), collection('local-collection', 'Local shelf')])],
    [AUX.customLibraryOrders, JSON.stringify({ all: ['local-only', 'shared'], 'local-shelf': ['local-only'] })],
    [AUX.readingMemories, JSON.stringify({ shared: [{ id: 'memory', text: 'Retain unexported data' }] })],
    [AUX.timelineMemories, '[{"id":"timeline","text":"Keep timeline"}]'],
    [AUX.dragonProfile, '{"name":"Saved dragon"}'],
    [CORE.importEnrichmentQueue, JSON.stringify([{ targetBookId: 'shared' }, { targetBookId: 'local-only' }, { targetBookId: 'backup-only' }])],
    [CORE.importEnrichmentRetryProgress, '{"oldProgress":true}'],
    [syncPendingStateKey(UID), JSON.stringify(pending)],
    [getAuxiliaryPendingKey(UID), JSON.stringify(auxiliaryPending)],
    ['inkbound_device_only_preference', 'keep me'],
  ]);
  return { backup, currentBooks, currentSessions, initial, pending, pendingProfile, auxiliaryPending, series };
}

interface Write { key: string; value: string | null }
class MemoryStorage implements RuntimeStorageAdapter {
  current: Map<string, string>;
  durable: Map<string, string>;
  writes: Write[] = [];
  flushCount = 0;
  beforeSet?: (key: string, value: string) => void;
  beforeFlush?: (number: number) => void | Promise<void>;
  afterFlush?: (number: number) => void;
  constructor(initial: Map<string, string>) {
    this.current = new Map(initial);
    this.durable = new Map(initial);
  }
  getItem(key: string) { return this.current.get(key) ?? null; }
  getAllKeys() { return [...this.current.keys()]; }
  setItem(key: string, value: string) {
    this.writes.push({ key, value });
    this.beforeSet?.(key, value);
    this.current.set(key, value);
  }
  removeItem(key: string) {
    this.writes.push({ key, value: null });
    this.current.delete(key);
  }
  async flush() {
    const number = ++this.flushCount;
    await this.beforeFlush?.(number);
    this.durable = new Map(this.current);
    this.afterFlush?.(number);
  }
}

const previousAdapter = getRuntimeStorage();
const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
const customEventDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'CustomEvent');
const eventTarget = new EventTarget();
Object.defineProperty(globalThis, 'window', { configurable: true, value: eventTarget });
if (typeof CustomEvent === 'undefined') {
  class TestCustomEvent<T> extends Event {
    readonly detail: T;
    constructor(type: string, init: CustomEventInit<T>) { super(type); this.detail = init.detail as T; }
  }
  Object.defineProperty(globalThis, 'CustomEvent', { configurable: true, value: TestCustomEvent });
}

let data: ReturnType<typeof fixture>;
let store: MemoryStorage;
let events: Array<{ type: string; detail: any; durable: Map<string, string> }> = [];
let lockStates: boolean[] = [];
for (const type of [INKBOUND_CLOUD_DATA_EVENT, INKBOUND_LOCAL_DATA_CHANGED_EVENT, INKBOUND_RUNTIME_STORAGE_REFRESH_EVENT]) {
  eventTarget.addEventListener(type, (event) => events.push({
    type: event.type, detail: (event as CustomEvent).detail, durable: new Map(store.durable),
  }));
}
eventTarget.addEventListener(BACKUP_RESTORE_STATE_EVENT, () => lockStates.push(isBackupRestoreInProgress()));

function request(overrides: Partial<BackupRestoreRequest> = {}): BackupRestoreRequest {
  return { backup: data.backup, mode: 'replace', currentBooks: data.currentBooks,
    currentSessions: data.currentSessions, ownerUid: UID, assertCurrent: () => {}, ...overrides };
}
const json = <T = any>(key: string): T => JSON.parse(store.getItem(key)!);
function withoutRestoreStamp<T extends { backupRestoredAt?: string }>(items: T[]) {
  return items.map(({ backupRestoredAt: _stamp, ...item }) => item);
}
function sameState(actual: Map<string, string>, expected: Map<string, string>) {
  assert.deepEqual([...actual].sort(([a], [b]) => a.localeCompare(b)), [...expected].sort(([a], [b]) => a.localeCompare(b)));
}
function withoutSafety(state: Map<string, string>) {
  const result = new Map(state);
  result.delete(SAFETY);
  return result;
}
function assertNoRestoreWrites() {
  assert.deepEqual(store.writes.filter(({ key }) => key !== SAFETY && key !== RUNTIME_STORAGE_JOURNAL_KEY), []);
  assert.deepEqual(events, []);
}
let passed = 0;
async function check(name: string, run: () => void | Promise<void>) {
  assert.equal(isBackupRestoreInProgress(), false, 'The previous restore must release its mutation fence.');
  data = fixture();
  store = new MemoryStorage(data.initial);
  events = [];
  lockStates = [];
  configureRuntimeStorage(store);
  await run();
  assert.equal(isBackupRestoreInProgress(), false);
  passed += 1;
  console.log(`PASS ${name}`);
}

try {
  await check('replace saves a durable safety copy before writes and preserves exact historical reader data', async () => {
    const originalBackup = JSON.stringify(data.backup);
    let observedCanonicalWrite = false;
    store.beforeSet = (key) => {
      assert.equal(isBackupRestoreInProgress(), true);
      if (key === SAFETY || key === RUNTIME_STORAGE_JOURNAL_KEY) return;
      observedCanonicalWrite = true;
      assert.ok(store.durable.has(SAFETY), 'The safety copy must be durable before a canonical write.');
      assert.deepEqual(JSON.parse(store.durable.get(SAFETY)!).books, data.currentBooks);
      assert.deepEqual(events, [], 'No state refresh may expose an uncommitted restore.');
    };
    const result = await restoreInkboundBackup(request());
    assert.equal(observedCanonicalWrite, true);
    assert.equal(hasBackupRestoreSafetyCopy(UID), true);
    const safety = parseInkboundBackup(store.getItem(SAFETY)!);
    assert.deepEqual(safety.books, data.currentBooks);
    assert.deepEqual(safety.sessions, data.currentSessions);
    assert.deepEqual(safety.seriesOrganization.overrides, data.series);
    assert.deepEqual(safety.ownershipOrganization.customCategories, JSON.parse(data.initial.get(AUX.customOwnershipCategories)!));
    assert.deepEqual(safety.readingOrganization!.customStatuses, JSON.parse(data.initial.get(AUX.customReadingStatuses)!));
    assert.deepEqual(safety.collectionOrganization!.definitions, JSON.parse(data.initial.get(AUX.collectionDefinitions)!));
    assert.deepEqual(safety.collectionOrganization!.customOrders, JSON.parse(data.initial.get(AUX.customLibraryOrders)!));
    assert.deepEqual(safety.preferences, { annualGoal: '57', dailyGoalMins: '45', dailyGoalPages: '31', theme: 'dark' });
    assert.deepEqual(withoutRestoreStamp(result.books), data.backup.books);
    assert.deepEqual(withoutRestoreStamp(result.sessions), data.backup.sessions);
    const stamp = result.books[0].backupRestoredAt!;
    assert.ok(Date.parse(stamp) > Date.parse(PRIOR_RESTORE));
    assert.ok([...result.books, ...result.sessions].every((record) => record.backupRestoredAt === stamp));
    assert.deepEqual(json(CORE.books), result.books);
    assert.deepEqual(json(CORE.sessions), result.sessions);
    assert.equal(result.theme, 'light');
    assert.equal(store.getItem(CORE.theme), 'light');
    assert.equal(JSON.stringify(data.backup), originalBackup, 'The selected backup must not be mutated.');
    assert.equal(store.getItem(RUNTIME_STORAGE_JOURNAL_KEY), null);
    assert.deepEqual(lockStates, [true, false]);
    assert.equal(events.filter((event) => event.type === INKBOUND_CLOUD_DATA_EVENT).length, 1);
    assert.equal(events.find((event) => event.type === INKBOUND_CLOUD_DATA_EVENT)!.detail.source, 'backup-restore');
    for (const event of events) {
      assert.equal(event.durable.get(CORE.books), store.getItem(CORE.books));
      assert.equal(event.durable.get(CORE.sessions), store.getItem(CORE.sessions));
      assert.equal(event.durable.get(RUNTIME_STORAGE_JOURNAL_KEY), undefined);
    }
    sameState(store.current, store.durable);
  });

  await check('replace creates explicit core deletions and durable auxiliary/theme intent while preserving profile and unexported data', async () => {
    const result = await restoreInkboundBackup(request());
    const pending = json(syncPendingStateKey(UID));
    const stamp = result.books[0].backupRestoredAt!;
    const restoreId = pending.books.shared.backupRestoreId;
    assert.equal(typeof restoreId, 'string');
    assert.ok(restoreId.length > 0);
    for (const [key, restoredRecords, removedIds] of [
      ['books', result.books, ['local-only']], ['sessions', result.sessions, ['local-session']],
    ] as const) {
      for (const record of restoredRecords) assert.deepEqual(pending[key][record.id], {
        operation: 'upsert', data: record, clientUpdatedAt: stamp, capturedAfterCloudReconcile: true, backupRestoreId: restoreId,
      });
      for (const id of removedIds) assert.deepEqual(pending[key][id], {
        operation: 'delete', clientUpdatedAt: stamp, capturedAfterCloudReconcile: true, explicitDeleteAuthorized: true, backupRestoreId: restoreId,
      });
    }
    assert.deepEqual(pending.books['previously-deleted'], data.pending.books['previously-deleted']);
    assert.deepEqual(pending.profile, data.pendingProfile);
    assert.equal(pending.futurePendingField, data.pending.futurePendingField);
    const expectedAuxiliary = {
      seriesOverrides: data.backup.seriesOrganization.overrides,
      customOwnershipCategories: data.backup.ownershipOrganization.customCategories,
      customReadingStatuses: data.backup.readingOrganization!.customStatuses,
      collectionDefinitions: data.backup.collectionOrganization!.definitions,
      customLibraryOrders: data.backup.collectionOrganization!.customOrders,
      annualReadingGoal: '0030', dailyReadingGoalMinutes: '', dailyReadingGoalPages: '0025',
    };
    const auxiliaryPending = json(getAuxiliaryPendingKey(UID));
    for (const [name, value] of Object.entries(expectedAuxiliary)) {
      assert.deepEqual(json(AUX[name as keyof typeof AUX]), value);
      assert.deepEqual(auxiliaryPending[name], { data: value, clientUpdatedAt: stamp, backupRestoreId: restoreId });
    }
    assert.deepEqual(auxiliaryPending.dragonProfile, data.auxiliaryPending.dragonProfile);
    assert.deepEqual(json(backupRestoreThemePendingKey(UID)), { theme: 'light', clientUpdatedAt: stamp, backupRestoreId: restoreId });
    for (const key of [CORE.profile, AUX.readingMemories, AUX.timelineMemories, AUX.dragonProfile, 'inkbound_device_only_preference']) {
      assert.equal(store.getItem(key), data.initial.get(key));
    }
    assert.deepEqual(json(CORE.importEnrichmentQueue), []);
    assert.equal(store.getItem(CORE.importEnrichmentRetryProgress), null);
    const journal = JSON.parse(store.writes.find((write) => write.key === RUNTIME_STORAGE_JOURNAL_KEY && write.value)!.value!);
    assert.deepEqual(journal.entries.find((entry: any) => entry.key === CORE.books).explicitDeleteIds, ['local-only']);
    assert.deepEqual(journal.entries.find((entry: any) => entry.key === CORE.sessions).explicitDeleteIds, ['local-session']);
  });

  await check('merge preserves existing IDs, preferences and pending edits while appending only missing backup records', async () => {
    const result = await restoreInkboundBackup(request({ mode: 'merge' }));
    assert.deepEqual(result.books.slice(0, 2), data.currentBooks);
    assert.deepEqual(withoutRestoreStamp(result.books.slice(2)), [data.backup.books[1]]);
    assert.deepEqual(result.sessions.slice(0, 2), data.currentSessions);
    assert.deepEqual(withoutRestoreStamp(result.sessions.slice(2)), [data.backup.sessions[1]]);
    assert.equal(result.theme, 'dark');
    for (const key of [CORE.theme, AUX.annualReadingGoal, AUX.dailyReadingGoalMinutes, AUX.dailyReadingGoalPages]) {
      assert.equal(store.getItem(key), data.initial.get(key));
    }
    for (const [key, incoming] of [
      [AUX.customOwnershipCategories, data.backup.ownershipOrganization.customCategories[1]],
      [AUX.customReadingStatuses, data.backup.readingOrganization!.customStatuses[1]],
      [AUX.collectionDefinitions, data.backup.collectionOrganization!.definitions[1]],
    ] as const) assert.deepEqual(json(key), [...JSON.parse(data.initial.get(key)!), incoming]);
    assert.deepEqual(json(AUX.seriesOverrides), {
      sharedSeries: { ...data.series.sharedSeries, books: [...data.series.sharedSeries.books, { bookId: 'backup-only', position: 2 }] },
    });
    assert.deepEqual(json(AUX.customLibraryOrders), {
      all: ['local-only', 'shared', 'backup-only', 'historically-absent'], 'local-shelf': ['local-only'], 'backup-shelf': ['backup-only'],
    });
    const pending = json(syncPendingStateKey(UID));
    for (const [id, mutation] of Object.entries(data.pending.books)) assert.deepEqual(pending.books[id], mutation);
    assert.deepEqual(pending.sessions['shared-session'], data.pending.sessions['shared-session']);
    assert.equal(pending.books['backup-only'].operation, 'upsert');
    assert.equal(pending.sessions['backup-session'].operation, 'upsert');
    assert.equal(pending.books['backup-only'].backupRestoreId, pending.sessions['backup-session'].backupRestoreId);
    assert.deepEqual(json(CORE.importEnrichmentQueue), [{ targetBookId: 'shared' }, { targetBookId: 'local-only' }]);
  });

  await check('older v3 backups preserve omitted organization sections and their pending account changes', async () => {
    delete data.backup.readingOrganization;
    delete data.backup.collectionOrganization;
    const pending = { ...data.auxiliaryPending, customReadingStatuses: { data: ['opaque existing intent'], clientUpdatedAt: DATE } };
    store.current.set(getAuxiliaryPendingKey(UID), JSON.stringify(pending));
    await restoreInkboundBackup(request());
    for (const key of [AUX.customReadingStatuses, AUX.collectionDefinitions, AUX.customLibraryOrders]) {
      assert.equal(store.getItem(key), data.initial.get(key));
    }
    assert.deepEqual(json(getAuxiliaryPendingKey(UID)).customReadingStatuses, pending.customReadingStatuses);
  });

  await check('empty replacement uses reviewed explicit deletions while empty merge keeps the whole library', async () => {
    data.backup.books = [];
    data.backup.sessions = [];
    const merged = await restoreInkboundBackup(request({ mode: 'merge' }));
    assert.deepEqual(merged.books, data.currentBooks);
    assert.deepEqual(merged.sessions, data.currentSessions);
    const replaced = await restoreInkboundBackup(request());
    assert.deepEqual(replaced.books, []);
    assert.deepEqual(replaced.sessions, []);
    const pending = json(syncPendingStateKey(UID));
    for (const record of data.currentBooks) assert.equal(pending.books[record.id].explicitDeleteAuthorized, true);
    for (const record of data.currentSessions) assert.equal(pending.sessions[record.id].explicitDeleteAuthorized, true);
  });

  await check('invalid backups are revalidated at the mutation boundary without safety writes or state events', async () => {
    data.backup.books[0].dateFinished = '2026-02-30';
    await assert.rejects(restoreInkboundBackup(request()), /Invalid backup.*dateFinished/);
    assert.deepEqual(store.writes, []);
    assert.deepEqual(events, []);
    assert.deepEqual(lockStates, []);
    sameState(store.current, data.initial);
  });

  await check('stale reviews, a different local account and incomplete hydration cannot start a restore', async () => {
    await assert.rejects(restoreInkboundBackup(request({ assertCurrent: () => { throw new Error('The account changed.'); } })), /account changed/);
    store.current.set(CORE.localOwnerUid, 'other-reader');
    await assert.rejects(restoreInkboundBackup(request()), /finish opening/);
    store.current.set(CORE.localOwnerUid, UID);
    store.current.set(CORE.hydrationRequiredOwnerUid, UID);
    await assert.rejects(restoreInkboundBackup(request()), /finish opening/);
    assert.deepEqual(store.writes, []);
    assert.deepEqual(events, []);
  });

  await check('the initial durable flush cannot silently change the reviewed canonical library', async () => {
    const changed = JSON.stringify([...data.currentBooks, book('concurrent-addition')]);
    store.afterFlush = (number) => { if (number === 1) store.current.set(CORE.books, changed); };
    await assert.rejects(restoreInkboundBackup(request()), /library changed|saved data changed/);
    assert.equal(store.getItem(CORE.books), changed);
    assertNoRestoreWrites();
    assert.equal(hasBackupRestoreSafetyCopy(UID), false);
  });

  await check('stale account confirmation after the safety flush leaves canonical data untouched', async () => {
    let stale = false;
    store.afterFlush = (number) => { if (number === 2) stale = true; };
    await assert.rejects(restoreInkboundBackup(request({ assertCurrent: () => { if (stale) throw new Error('The account changed.'); } })), /account changed/);
    assertNoRestoreWrites();
    sameState(withoutSafety(store.current), data.initial);
    assert.ok(store.durable.has(SAFETY));
  });

  for (const stage of [2, 3]) {
    await check(`concurrent canonical changes during ${stage === 2 ? 'safety save' : 'journal preparation'} survive the prewrite guard`, async () => {
      const changed = JSON.stringify([...data.currentSessions, session('concurrent-session', 'shared')]);
      store.afterFlush = (number) => { if (number === stage) store.current.set(CORE.sessions, changed); };
      await assert.rejects(restoreInkboundBackup(request()), /saved data changed/);
      assert.equal(store.getItem(CORE.sessions), changed);
      assertNoRestoreWrites();
      assert.equal(store.getItem(RUNTIME_STORAGE_JOURNAL_KEY), null);
    });
  }

  for (const stage of [1, 2]) {
    await check(`${stage === 1 ? 'initial' : 'safety-copy'} durable failure cannot write canonical records or outboxes`, async () => {
      store.beforeFlush = (number) => { if (number === stage) throw new Error('Injected durable storage failure.'); };
      await assert.rejects(restoreInkboundBackup(request()), /durable storage failure/);
      assertNoRestoreWrites();
      sameState(withoutSafety(store.current), data.initial);
      sameState(store.durable, data.initial);
    });
  }

  await check('a late durable failure rolls core records, auxiliary data, theme and all outboxes back together', async () => {
    store.afterFlush = (number) => { if (number === 4) throw new Error('Injected late durable failure.'); };
    await assert.rejects(restoreInkboundBackup(request()), /late durable failure/);
    sameState(withoutSafety(store.current), data.initial);
    sameState(withoutSafety(store.durable), data.initial);
    assert.ok(store.durable.has(SAFETY));
    assert.equal(store.getItem(RUNTIME_STORAGE_JOURNAL_KEY), null);
    assert.deepEqual(events, []);
    assert.deepEqual(lockStates, [true, false]);
  });

  for (const stage of [4, 5]) {
    await check(`an account change during ${stage === 4 ? 'canonical flush' : 'commit marker flush'} rolls back before publication`, async () => {
      let stale = false;
      store.afterFlush = (number) => { if (number === stage) stale = true; };
      await assert.rejects(restoreInkboundBackup(request({ assertCurrent: () => { if (stale) throw new Error('The account changed.'); } })), /account changed/);
      sameState(withoutSafety(store.current), data.initial);
      sameState(withoutSafety(store.durable), data.initial);
      assert.deepEqual(events, []);
      assert.equal(store.getItem(RUNTIME_STORAGE_JOURNAL_KEY), null);
    });
  }

  await check('replacement blocks unseen unsynced records instead of silently authorizing their loss', async () => {
    const pending = structuredClone(data.pending);
    Object.assign(pending.books, { unseen: { operation: 'upsert', data: book('unseen'), clientUpdatedAt: DATE } });
    store.current.set(syncPendingStateKey(UID), JSON.stringify(pending));
    await assert.rejects(restoreInkboundBackup(request()), /unsynced records outside/);
    assertNoRestoreWrites();
    assert.equal(hasBackupRestoreSafetyCopy(UID), false);
    assert.deepEqual(json(syncPendingStateKey(UID)), pending);
  });

  await check('valid canonical records do not depend on malformed retired fallback stores', async () => {
    store.current.set(LEGACY_SYNC_STORAGE_KEYS.books, '{invalid retired data');
    store.current.set(LEGACY_SYNC_STORAGE_KEYS.sessions, '{invalid retired data');
    const result = await restoreInkboundBackup(request());
    assert.deepEqual(withoutRestoreStamp(result.books), data.backup.books);
    assert.equal(store.getItem(LEGACY_SYNC_STORAGE_KEYS.books), '{invalid retired data');
  });

  await check('guest restore uses its own safety copy and creates no signed-in sync outbox', async () => {
    for (const key of [CORE.localOwnerUid, syncPendingStateKey(UID), getAuxiliaryPendingKey(UID)]) store.current.delete(key);
    const result = await restoreInkboundBackup(request({ ownerUid: null }));
    assert.deepEqual(withoutRestoreStamp(result.books), data.backup.books);
    assert.equal(hasBackupRestoreSafetyCopy(null), true);
    assert.equal(hasBackupRestoreSafetyCopy(UID), false);
    assert.equal(store.getItem(syncPendingStateKey(UID)), null);
    assert.equal(store.getItem(getAuxiliaryPendingKey(UID)), null);
    assert.equal(store.getItem(backupRestoreThemePendingKey(UID)), null);
    assert.equal(store.getItem(CORE.localOwnerUid), null);
  });

  console.log(`Passed ${passed} backup restore service regression checks.`);
} finally {
  configureRuntimeStorage(previousAdapter);
  if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
  else Reflect.deleteProperty(globalThis, 'window');
  if (customEventDescriptor) Object.defineProperty(globalThis, 'CustomEvent', customEventDescriptor);
  else Reflect.deleteProperty(globalThis, 'CustomEvent');
}
