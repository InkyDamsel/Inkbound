import type { ReadingSession, UserBookRecord } from '../../types';
import {
  commitRuntimeStorageBatch,
  flushRuntimeStorage,
  getRuntimeStorage,
  notifyRuntimeStorageChanged,
  RuntimeStorageRecoveryRequiredError,
  type RuntimeStorageBatchEntry,
} from '../../platform/runtimeStorage';
import { exportRuntimeTextFile } from '../../platform/runtimeExport';
import { buildInkboundBackup, type InkboundExportPreferences } from './libraryExport';
import { parseInkboundBackup, planBackupRestore, type BackupRestoreMode, type ValidatedInkboundBackup } from './backupRestoreValidation';
import { AUXILIARY_ACCOUNT_KEYS, getAuxiliaryPendingKey, type AuxiliaryAccountKeyName } from '../sync/auxiliaryAccountSyncConfig';
import { backupRestoreThemePendingKey, beginBackupRestore } from '../sync/backupRestoreSync';
import { notifyCloudDataUpdated, type CloudSyncedStorageKey } from '../sync/cloudSyncEvents';
import { ACCOUNT_DATA_STORAGE_KEYS, LEGACY_SYNC_STORAGE_KEYS, SYNC_STORAGE_KEYS, referenceCatalogStorageKey, syncPendingStateKey } from '../sync/storageKeys';
import type { SeriesOverrides } from '../series/seriesOverrides';
import { assertReferenceCatalogFits, mergeReferenceCatalogs, type ReferenceCatalog } from '../collections/referenceCatalog';
import type { CollectionDefinition } from '../collections/collectionDefinitions';
import type { CustomLibraryOrders } from '../library/customLibraryOrder';
import { CUSTOM_OWNERSHIP_CATEGORIES_CHANGED_EVENT, type CustomOwnershipCategory } from '../ownership/customOwnershipCategories';
import { CUSTOM_READING_STATUSES_CHANGED_EVENT, type CustomReadingStatus } from '../reading/customReadingStatuses';

interface RestoreMutation<T> {
  operation: 'upsert' | 'delete';
  data?: T;
  clientUpdatedAt: string;
  capturedAfterCloudReconcile?: boolean;
  explicitDeleteAuthorized?: boolean;
  backupRestoreId?: string;
}

interface PendingRestoreState {
  books: Record<string, RestoreMutation<UserBookRecord>>;
  sessions: Record<string, RestoreMutation<ReadingSession>>;
  profile?: unknown;
}

export interface BackupRestoreRequest {
  backup: ValidatedInkboundBackup;
  mode: BackupRestoreMode;
  currentBooks: UserBookRecord[];
  currentSessions: ReadingSession[];
  ownerUid: string | null;
  /** Re-check the account and reviewed arrays after every asynchronous step. */
  assertCurrent: () => void;
}

export const backupRestoreSafetyKey = (ownerUid: string | null) =>
  `inkbound_backup_restore_safety_${encodeURIComponent(ownerUid ?? 'guest')}_v1`;

function readJson<T>(key: string, fallback: T): T {
  const raw = getRuntimeStorage().getItem(key);
  if (raw === null) return fallback;
  try { return JSON.parse(raw) as T; } catch {
    throw new Error('Inkbound could not read saved data. Restore was stopped to preserve the existing library.');
  }
}

export function hasBackupRestoreSafetyCopy(ownerUid: string | null): boolean {
  return getRuntimeStorage().getItem(backupRestoreSafetyKey(ownerUid)) !== null;
}

export async function downloadBackupRestoreSafetyCopy(ownerUid: string | null): Promise<void> {
  const contents = getRuntimeStorage().getItem(backupRestoreSafetyKey(ownerUid));
  if (contents === null) throw new Error('There is no saved restore safety backup for this account on this device.');
  await exportRuntimeTextFile({ filename: 'inkbound-before-restore.json', mimeType: 'application/json;charset=utf-8', contents });
}

const combineDefinitions = <T extends { id: string }>(current: T[], incoming: T[]): T[] => {
  const existing = new Set(current.map((item) => item.id));
  return [...current, ...incoming.filter((item) => !existing.has(item.id))];
};

function mergeSeries(current: SeriesOverrides, incoming: SeriesOverrides, addedIds: Set<string>): SeriesOverrides {
  const next = { ...current };
  for (const [id, override] of Object.entries(incoming)) {
    const books = override.books.filter((item) => addedIds.has(item.bookId));
    if (!books.length) continue;
    const previous = next[id];
    const existing = new Set(previous?.books.map((item) => item.bookId) ?? []);
    next[id] = previous
      ? { ...previous, books: [...previous.books, ...books.filter((item) => !existing.has(item.bookId))] }
      : { ...override, books };
  }
  return next;
}

/** Apply only the reviewed backup through the canonical storage and sync outbox. */
export async function restoreInkboundBackup(request: BackupRestoreRequest): Promise<{
  books: UserBookRecord[];
  sessions: ReadingSession[];
  theme: 'dark' | 'light';
}> {
  // Revalidate at the mutation boundary, independently of the file-picker UI.
  const backup = parseInkboundBackup(JSON.stringify(request.backup));
  const plan = planBackupRestore(backup, request.currentBooks, request.currentSessions, request.mode);
  if (backup.referenceCatalog && Object.keys(backup.referenceCatalog).length && !request.ownerUid) {
    throw new Error('Sign in before restoring a backup containing reference collections. No data was changed.');
  }
  request.assertCurrent();
  const storage = getRuntimeStorage();
  const storedOwner = storage.getItem(SYNC_STORAGE_KEYS.localOwnerUid);
  if ((storedOwner && storedOwner !== request.ownerUid)
    || (request.ownerUid && storage.getItem(SYNC_STORAGE_KEYS.hydrationRequiredOwnerUid) === request.ownerUid)) {
    throw new Error('Wait for this account library to finish opening, then review the backup again.');
  }
  const assertReviewedCollections = () => {
    const booksKey = storage.getItem(SYNC_STORAGE_KEYS.books) === null ? LEGACY_SYNC_STORAGE_KEYS.books : SYNC_STORAGE_KEYS.books;
    const sessionsKey = storage.getItem(SYNC_STORAGE_KEYS.sessions) === null ? LEGACY_SYNC_STORAGE_KEYS.sessions : SYNC_STORAGE_KEYS.sessions;
    if (JSON.stringify(readJson<UserBookRecord[]>(booksKey, [])) !== JSON.stringify(request.currentBooks)
      || JSON.stringify(readJson<ReadingSession[]>(sessionsKey, [])) !== JSON.stringify(request.currentSessions)) {
      throw new Error('Your library changed. Review the updated restore preview before continuing.');
    }
  };
  assertReviewedCollections();

  const finishRestore = beginBackupRestore();
  let recoveryRequired = false;
  try {
    await flushRuntimeStorage();
    request.assertCurrent();
    assertReviewedCollections();
    const readKeys = [
      SYNC_STORAGE_KEYS.books, SYNC_STORAGE_KEYS.sessions, SYNC_STORAGE_KEYS.theme,
      SYNC_STORAGE_KEYS.localOwnerUid, SYNC_STORAGE_KEYS.hydrationRequiredOwnerUid,
      SYNC_STORAGE_KEYS.importEnrichmentQueue, SYNC_STORAGE_KEYS.importEnrichmentRetryProgress,
      LEGACY_SYNC_STORAGE_KEYS.books, LEGACY_SYNC_STORAGE_KEYS.sessions,
      ...Object.values(ACCOUNT_DATA_STORAGE_KEYS),
      ...(request.ownerUid ? [referenceCatalogStorageKey(request.ownerUid)] : []),
      ...(request.ownerUid ? [syncPendingStateKey(request.ownerUid), getAuxiliaryPendingKey(request.ownerUid), backupRestoreThemePendingKey(request.ownerUid)] : []),
    ];
    const before = new Map(readKeys.map((key) => [key, storage.getItem(key)]));
    const assertUnchanged = () => {
      request.assertCurrent();
      if ([...before].some(([key, raw]) => storage.getItem(key) !== raw)) {
        throw new Error('Your saved data changed while preparing the restore. Review the backup again; no restore was applied.');
      }
    };
    // A finite stamp greater than every observed restore keeps an old imported
    // timestamp from making the reader's new explicit choice lose a sync merge.
    let newestRestore = Date.now();
    for (const item of [...request.currentBooks, ...request.currentSessions, ...backup.books, ...backup.sessions]) {
      const stamp = Date.parse(item.backupRestoredAt ?? '');
      if (Number.isFinite(stamp)) newestRestore = Math.max(newestRestore, stamp + 1);
    }
    const restoredAt = new Date(newestRestore).toISOString();
    const restoreId = globalThis.crypto?.randomUUID?.() ?? `restore-${restoredAt}`;
    const oldBookIds = new Set(request.currentBooks.map((book) => book.id));
    const oldSessionIds = new Set(request.currentSessions.map((session) => session.id));
    const restoredBooks = backup.books.filter((book) => request.mode === 'replace' || !oldBookIds.has(book.id));
    const restoredSessions = backup.sessions.filter((session) => request.mode === 'replace' || !oldSessionIds.has(session.id));
    const restoredBookIds = new Set(restoredBooks.map((book) => book.id));
    const restoredSessionIds = new Set(restoredSessions.map((session) => session.id));
    const books = plan.books.map((book) => restoredBookIds.has(book.id) ? { ...book, backupRestoredAt: restoredAt } : book);
    const sessions = plan.sessions.map((session) => restoredSessionIds.has(session.id) ? { ...session, backupRestoredAt: restoredAt } : session);
    const currentSeries = readJson<SeriesOverrides>(ACCOUNT_DATA_STORAGE_KEYS.seriesOverrides, {});
    const currentPreferences: InkboundExportPreferences = {
      annualGoal: readJson(ACCOUNT_DATA_STORAGE_KEYS.annualReadingGoal, '25'),
      dailyGoalMins: readJson(ACCOUNT_DATA_STORAGE_KEYS.dailyReadingGoalMinutes, '30'),
      dailyGoalPages: readJson(ACCOUNT_DATA_STORAGE_KEYS.dailyReadingGoalPages, '20'),
      theme: storage.getItem(SYNC_STORAGE_KEYS.theme) === 'light' ? 'light' : 'dark',
    };
    const entries: RuntimeStorageBatchEntry[] = [
      { key: SYNC_STORAGE_KEYS.books, value: JSON.stringify(books), explicitDeleteIds: plan.deletedBooks.map((book) => book.id) },
      { key: SYNC_STORAGE_KEYS.sessions, value: JSON.stringify(sessions), explicitDeleteIds: plan.deletedSessions.map((session) => session.id) },
    ];
    const auxiliaryValues: Partial<Record<AuxiliaryAccountKeyName, unknown>> = {
      seriesOverrides: request.mode === 'replace' ? backup.seriesOrganization.overrides : mergeSeries(currentSeries, backup.seriesOrganization.overrides, restoredBookIds),
      customOwnershipCategories: request.mode === 'replace' ? backup.ownershipOrganization.customCategories
        : combineDefinitions(readJson<CustomOwnershipCategory[]>(ACCOUNT_DATA_STORAGE_KEYS.customOwnershipCategories, []), backup.ownershipOrganization.customCategories),
    };
    if (backup.readingOrganization) {
      auxiliaryValues.customReadingStatuses = request.mode === 'replace' ? backup.readingOrganization.customStatuses
        : combineDefinitions(readJson<CustomReadingStatus[]>(ACCOUNT_DATA_STORAGE_KEYS.customReadingStatuses, []), backup.readingOrganization.customStatuses);
    }
    // Reference imports are additive even during personal-library Replace. No
    // reference removal is authorized by the personal backup preview.
    if (backup.referenceCatalog !== undefined && request.ownerUid) {
      const references = mergeReferenceCatalogs(readJson<ReferenceCatalog>(referenceCatalogStorageKey(request.ownerUid), {}), backup.referenceCatalog);
      assertReferenceCatalogFits(references);
      auxiliaryValues.referenceCatalog = references;
    }
    if (backup.collectionOrganization) {
      auxiliaryValues.collectionDefinitions = request.mode === 'replace' ? backup.collectionOrganization.definitions
        : combineDefinitions(readJson<CollectionDefinition[]>(ACCOUNT_DATA_STORAGE_KEYS.collectionDefinitions, []), backup.collectionOrganization.definitions);
      const currentOrders = readJson<CustomLibraryOrders>(ACCOUNT_DATA_STORAGE_KEYS.customLibraryOrders, {});
      auxiliaryValues.customLibraryOrders = request.mode === 'replace' ? backup.collectionOrganization.customOrders
        : Object.fromEntries([...new Set([...Object.keys(currentOrders), ...Object.keys(backup.collectionOrganization.customOrders)])].map((key) => [
          key, [...new Set([...(currentOrders[key] ?? []), ...(backup.collectionOrganization!.customOrders[key] ?? [])])],
        ]));
    }
    for (const [name, value] of [
      ['annualReadingGoal', backup.preferences.annualGoal],
      ['dailyReadingGoalMinutes', backup.preferences.dailyGoalMins],
      ['dailyReadingGoalPages', backup.preferences.dailyGoalPages],
    ] as const) {
      if (request.mode === 'replace' || storage.getItem(AUXILIARY_ACCOUNT_KEYS[name]) === null) auxiliaryValues[name] = value;
    }
    for (const [name, value] of Object.entries(auxiliaryValues)) {
      const key = name === 'referenceCatalog' && request.ownerUid ? referenceCatalogStorageKey(request.ownerUid) : AUXILIARY_ACCOUNT_KEYS[name as AuxiliaryAccountKeyName];
      entries.push({ key, value: JSON.stringify(value) });
    }
    const theme = request.mode === 'replace' || storage.getItem(SYNC_STORAGE_KEYS.theme) === null
      ? backup.preferences.theme : currentPreferences.theme;
    entries.push({ key: SYNC_STORAGE_KEYS.theme, value: theme });

    // Restored records retain their exact catalog/reader data. Queued provider
    // enrichment from the superseded library must not run against those IDs.
    const queue = readJson<Array<{ targetBookId: string }>>(SYNC_STORAGE_KEYS.importEnrichmentQueue, []);
    entries.push({ key: SYNC_STORAGE_KEYS.importEnrichmentQueue,
      value: JSON.stringify(request.mode === 'replace' ? [] : queue.filter((item) => !restoredBookIds.has(item.targetBookId))) });
    entries.push({ key: SYNC_STORAGE_KEYS.importEnrichmentRetryProgress, value: null });

    if (request.ownerUid) {
      const uid = request.ownerUid;
      const pending = readJson<PendingRestoreState>(syncPendingStateKey(uid), { books: {}, sessions: {} });
      // Never silently drop an unseen unsynced addition during replacement.
      // It must appear in the reader's reviewed working library first.
      if (request.mode === 'replace' && (
        Object.entries(pending.books).some(([id, mutation]) => mutation.operation === 'upsert' && !oldBookIds.has(id) && !restoredBookIds.has(id))
        || Object.entries(pending.sessions).some(([id, mutation]) => mutation.operation === 'upsert' && !oldSessionIds.has(id) && !restoredSessionIds.has(id))
      )) throw new Error('There are unsynced records outside the current library view. Let account synchronization finish, then review this restore again.');
      const nextPending: PendingRestoreState = { ...pending, books: { ...pending.books }, sessions: { ...pending.sessions } };
      for (const book of books) if (restoredBookIds.has(book.id)) nextPending.books[book.id] = {
        operation: 'upsert', data: book, clientUpdatedAt: restoredAt, capturedAfterCloudReconcile: true, backupRestoreId: restoreId,
      };
      for (const session of sessions) if (restoredSessionIds.has(session.id)) nextPending.sessions[session.id] = {
        operation: 'upsert', data: session, clientUpdatedAt: restoredAt, capturedAfterCloudReconcile: true, backupRestoreId: restoreId,
      };
      for (const book of plan.deletedBooks) nextPending.books[book.id] = {
        operation: 'delete', clientUpdatedAt: restoredAt, capturedAfterCloudReconcile: true, explicitDeleteAuthorized: true, backupRestoreId: restoreId,
      };
      for (const session of plan.deletedSessions) nextPending.sessions[session.id] = {
        operation: 'delete', clientUpdatedAt: restoredAt, capturedAfterCloudReconcile: true, explicitDeleteAuthorized: true, backupRestoreId: restoreId,
      };
      entries.push({ key: syncPendingStateKey(uid), value: JSON.stringify(nextPending) });
      const auxiliaryPending = readJson<Record<string, unknown>>(getAuxiliaryPendingKey(uid), {});
      for (const [name, data] of Object.entries(auxiliaryValues)) {
        auxiliaryPending[name] = { data, clientUpdatedAt: restoredAt, backupRestoreId: restoreId };
      }
      entries.push({ key: getAuxiliaryPendingKey(uid), value: JSON.stringify(auxiliaryPending) });
      entries.push({ key: backupRestoreThemePendingKey(uid), value: JSON.stringify({ theme, clientUpdatedAt: restoredAt, backupRestoreId: restoreId }) });
      entries.push({ key: SYNC_STORAGE_KEYS.localOwnerUid, value: uid });
    }

    const safetyContents = JSON.stringify(buildInkboundBackup(request.currentBooks, request.currentSessions, currentSeries, currentPreferences));
    const safetyKey = backupRestoreSafetyKey(request.ownerUid);
    storage.setItem(safetyKey, safetyContents);
    await flushRuntimeStorage();
    if (storage.getItem(safetyKey) !== safetyContents) throw new Error('The safety backup could not be saved. Restore was canceled before changing your library.');
    assertUnchanged();
    await commitRuntimeStorageBatch(entries, {
      notify: false,
      verifyBeforeWrite: assertUnchanged,
      verifyBeforeCommit: request.assertCurrent,
    });
    for (const entry of entries) notifyRuntimeStorageChanged(entry.key);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(CUSTOM_OWNERSHIP_CATEGORIES_CHANGED_EVENT));
      window.dispatchEvent(new Event(CUSTOM_READING_STATUSES_CHANGED_EVENT));
      notifyCloudDataUpdated([
        SYNC_STORAGE_KEYS.books, SYNC_STORAGE_KEYS.sessions,
        ...Object.keys(auxiliaryValues).map((key) => AUXILIARY_ACCOUNT_KEYS[key as AuxiliaryAccountKeyName]),
      ] as CloudSyncedStorageKey[], { source: 'backup-restore' });
    }
    return { books, sessions, theme };
  } catch (error) {
    recoveryRequired = error instanceof RuntimeStorageRecoveryRequiredError;
    throw error;
  } finally {
    // An incomplete rollback keeps all mutation/sync surfaces fenced until the
    // startup journal recovery succeeds. Never expose mixed records as success.
    if (!recoveryRequired) finishRestore();
  }
}
