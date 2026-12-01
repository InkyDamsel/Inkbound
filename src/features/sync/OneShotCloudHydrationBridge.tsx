import { chooseBackupRestoreRecord, getBackupRestoreRevision, isCurrentBackupRestoreRevision } from './backupRestoreSync';
import React, { useEffect } from 'react';
import { collection, doc, getDoc, getDocs } from 'firebase/firestore';
import type { ReadingSession, UserBookRecord } from '../../types';
import { mergeIncomingBookLoanState } from '../ownership/bookOwnership';
import { mergeIncomingBookQuoteState } from '../reading/bookQuotePersistence';
import { useAccountSync } from '../../context/AccountSyncContext';
import { db } from '../../lib/firebase';
import {
  flushLargeBrowserStorage,
  hydrateLargeBrowserStorage,
} from '../../platform/largeBrowserStorage';
import { subscribeToRuntimeResume } from '../../platform/runtimeLifecycle';
import { isNativeRuntime } from '../../platform/runtimePlatform';
import { getRuntimeStorage, notifyRuntimeStorageChanged } from '../../platform/runtimeStorage';
import { notifyCloudDataUpdated } from './cloudSyncEvents';
import { shouldApplyRemoteTombstone } from './syncConflictPolicy';
import {
  ACCOUNT_LIBRARY_MIGRATION_VERSION,
  accountLibraryMigrationVersionKey,
  crossDeviceCursorKey,
  FULL_RECONCILIATION_VERSION,
  fullReconciliationVersionKey,
  syncPendingStateKey,
  SYNC_STORAGE_KEYS,
} from './storageKeys';

const BOOKS_KEY = SYNC_STORAGE_KEYS.books;
const SESSIONS_KEY = SYNC_STORAGE_KEYS.sessions;
const PROFILE_KEY = SYNC_STORAGE_KEYS.profile;

interface RestoreTombstone {
  kind?: string;
  recordId?: string;
  deletedAt?: { toMillis(): number };
  backupRestoredAt?: string;
}
const OWNER_UID_KEY = SYNC_STORAGE_KEYS.localOwnerUid;
const HYDRATION_REQUIRED_UID_KEY = SYNC_STORAGE_KEYS.hydrationRequiredOwnerUid;
const LOCAL_HYDRATION_GRACE_MS = 1800;

interface CloudRecord<T> {
  data: T;
  updatedAt?: { toMillis(): number };
}
interface ReaderProfile {
  displayName?: string;
  email?: string;
  favoriteQuote?: string;
  bio?: string;
  avatarImage?: string;
  bannerImage?: string;
}

function readJson<T>(key: string, fallback: T): T {
  // An unreadable canonical value is not evidence of an empty library or
  // queue. Preserve its original bytes and refuse to reconcile over it.
  const raw = getRuntimeStorage().getItem(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    console.error('[Inkbound persistence] Refusing to replace unreadable stored data.', { key, error });
    throw new Error(`Inkbound cannot safely read ${key}; existing data was preserved.`);
  }
}

function writeJson(key: string, value: unknown) {
  getRuntimeStorage().setItem(key, JSON.stringify(value));
}

function hasEstablishedLocalWorkingCopy(uid: string): boolean {
  try {
    const storage = getRuntimeStorage();
    if (storage.getItem(HYDRATION_REQUIRED_UID_KEY) === uid) return false;
    // A sync-engine migration can invalidate an otherwise "established" local
    // cache. Until this device has completed the current full reconciliation,
    // cloud remains the authoritative repair source for existing account data.
    if (storage.getItem(fullReconciliationVersionKey(uid)) !== FULL_RECONCILIATION_VERSION) return false;

    const raw = storage.getItem(BOOKS_KEY);
    if (!raw) return false;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('[')) return false;

    const ownerUid = storage.getItem(OWNER_UID_KEY);
    if (ownerUid) return ownerUid === uid;
    return trimmed !== '[]';
  } catch {
    return false;
  }
}

function mergeById<T extends { id: string; backupRestoredAt?: string }>(localItems: T[], cloudItems: T[]): T[] {
  const merged = new Map(localItems.map((item) => [item.id, item]));
  cloudItems.forEach((item) => merged.set(item.id, chooseBackupRestoreRecord(merged.get(item.id), item) ?? item));
  return [...merged.values()];
}

function mergeBooksById(localItems: UserBookRecord[], cloudItems: UserBookRecord[]): UserBookRecord[] {
  const merged = new Map(localItems.map((item) => [item.id, item]));
  cloudItems.forEach((item) => {
    const local = merged.get(item.id);
    const restored = chooseBackupRestoreRecord(local, item);
    if (restored) { merged.set(item.id, restored); return; }
    const withQuotes = mergeIncomingBookQuoteState(local, item);
    merged.set(item.id, mergeIncomingBookLoanState(local, withQuotes));
  });
  return [...merged.values()];
}

function newestSnapshotUpdateMillis(
  documents: Array<{ data(): unknown }>,
  initial = 0,
): number {
  return documents.reduce((newest, item) => {
    const updatedAt = (item.data() as CloudRecord<unknown>).updatedAt?.toMillis() ?? 0;
    return Math.max(newest, updatedAt);
  }, initial);
}

/**
 * Restores a genuinely new device exactly once without installing collection
 * listeners. Established local working copies, including intentionally empty
 * libraries, stay local-first.
 *
 * Account ownership is checked before local records are merged. A switched
 * account is explicitly marked as requiring hydration so local edits made while
 * offline can be preserved and merged when connectivity returns instead of being
 * mistaken for a fully hydrated library.
 *
 * Android keeps the normal Build 27.6 startup/auth path. Only after a signed-in
 * account actually needs first-device hydration do we restore/install the same
 * canonical large-library storage bridge used by web. This avoids WebView
 * localStorage quota failures for very large libraries without adding a second
 * Android persistence owner or gating authentication on IndexedDB startup.
 */
export const OneShotCloudHydrationBridge: React.FC = () => {
  const { user } = useAccountSync();

  useEffect(() => {
    if (!user || !db) return undefined;
    const uid = user.uid;
    let disposed = false;
    const restoreRevision = getBackupRestoreRevision();
    const isCurrent = () => !disposed && isCurrentBackupRestoreRevision(restoreRevision);
    let timer: number | undefined;
    let hydrationRunning = false;
    let repairRunning = false;
    const repairKey = 'inkbound_native_cloud_inventory_repair_' + uid + '_v1';

    // An established native device can have a valid delta cursor while missing
    // an older cloud book. Repair only missing IDs, never replace local edits,
    // upload device records, or advance the incremental sync cursor.
    const repairMissingCloudBooks = async () => {
      if (!isCurrent() || repairRunning || !isNativeRuntime() || !navigator.onLine) return;
      const storage = getRuntimeStorage();
      if (!hasEstablishedLocalWorkingCopy(uid) || storage.getItem(repairKey) === 'complete') return;
      repairRunning = true;
      try {
        await hydrateLargeBrowserStorage();
        if (!isCurrent() || !hasEstablishedLocalWorkingCopy(uid)) return;
        // Read deletion evidence alongside the inventory. A cloud document can
        // temporarily coexist with a tombstone on older clients; never restore
        // a record that was explicitly merged away or deleted.
        const [snapshot, tombstoneSnapshot] = await Promise.all([
          getDocs(collection(db!, 'users', uid, 'books')),
          getDocs(collection(db!, 'users', uid, 'syncTombstones')),
        ]);
        if (!isCurrent()) return;
        const deletedBooks = new Map(tombstoneSnapshot.docs
          .map((item) => item.data() as RestoreTombstone)
          .filter((item) => item.kind === 'books' && item.recordId && item.deletedAt)
          .map((item) => [item.recordId!, item] as const));

        // Re-read local state after the network request to retain intervening edits.
        const current = readJson<UserBookRecord[]>(BOOKS_KEY, []);
        const pending = readJson<{ books?: Record<string, { operation?: string }> }>(
          syncPendingStateKey(uid), { books: {} },
        );
        const ids = new Set(current.map((book) => book.id));
        const recovered: UserBookRecord[] = [];
        for (const item of snapshot.docs) {
          const cloudRecord = item.data() as CloudRecord<UserBookRecord>;
          const book = cloudRecord.data;
          if (!book?.id || ids.has(book.id) || pending.books?.[book.id]?.operation === 'delete') continue;
          const tombstone = deletedBooks.get(book.id);
          if (tombstone && shouldApplyRemoteTombstone({
            tombstoneServerMillis: tombstone.deletedAt?.toMillis() ?? 0,
            tombstoneBackupRestoredAt: tombstone.backupRestoredAt,
            latestRecordServerMillis: cloudRecord.updatedAt?.toMillis() ?? 0,
            latestRecordBackupRestoredAt: book.backupRestoredAt,
          })) continue;
          recovered.push(book);
          ids.add(book.id);
        }
        if (recovered.length > 0) {
          writeJson(BOOKS_KEY, [...current, ...recovered]);
          await flushLargeBrowserStorage();
          if (!isCurrent()) return;
          notifyRuntimeStorageChanged(BOOKS_KEY);
          notifyCloudDataUpdated([BOOKS_KEY]);
        }
        storage.setItem(repairKey, 'complete');
        console.info('[Inkbound sync] Native cloud book inventory checked.', {
          cloudBooks: snapshot.size,
          localBooksBefore: current.length,
          recoveredBooks: recovered.length,
        });
      } catch (error) {
        console.warn('[Inkbound sync] Native book inventory repair will retry.', error);
      } finally {
        repairRunning = false;
      }
    };

    const openFromLocal = () => {
      getRuntimeStorage().setItem(OWNER_UID_KEY, uid);
      notifyCloudDataUpdated([BOOKS_KEY, SESSIONS_KEY, PROFILE_KEY]);
      void repairMissingCloudBooks();
    };

    const hydrate = async () => {
      if (!isCurrent() || hydrationRunning || !navigator.onLine) return;

      hydrationRunning = true;
      try {
        // A large Android library may have been moved out of raw localStorage on
        // a previous run. Restore that canonical IndexedDB-backed value before
        // deciding that this device needs another full cloud download.
        if (isNativeRuntime()) {
          await hydrateLargeBrowserStorage();
          if (!isCurrent()) return;
        }

        if (hasEstablishedLocalWorkingCopy(uid)) {
          openFromLocal();
          return;
        }

        const booksRef = collection(db!, 'users', uid, 'books');
        const sessionsRef = collection(db!, 'users', uid, 'sessions');
        const profileRef = doc(db!, 'users', uid, 'profile', 'current');

        const [bookSnapshot, sessionSnapshot, profileSnapshot, tombstoneSnapshot] = await Promise.all([
          getDocs(booksRef),
          getDocs(sessionsRef),
          getDoc(profileRef),
          getDocs(collection(db!, 'users', uid, 'syncTombstones')),
        ]);
        if (!isCurrent()) return;

        const tombstones = new Map(tombstoneSnapshot.docs.map((item) => {
          const tombstone = item.data() as RestoreTombstone;
          return [`${tombstone.kind}/${tombstone.recordId}`, tombstone] as const;
        }));
        const recordSurvives = <T extends { id: string; backupRestoredAt?: string }>(kind: string, record: CloudRecord<T>) => {
          if (!record.data?.id) return false;
          const tombstone = tombstones.get(`${kind}/${record.data.id}`);
          return !tombstone || !shouldApplyRemoteTombstone({
            tombstoneServerMillis: tombstone.deletedAt?.toMillis() ?? 0,
            tombstoneBackupRestoredAt: tombstone.backupRestoredAt,
            latestRecordServerMillis: record.updatedAt?.toMillis() ?? 0,
            latestRecordBackupRestoredAt: record.data.backupRestoredAt,
          });
        };
        const cloudBooks = bookSnapshot.docs.map((item) => item.data() as CloudRecord<UserBookRecord>)
          .filter((record) => recordSurvives('books', record)).map((record) => record.data);
        const cloudSessions = sessionSnapshot.docs.map((item) => item.data() as CloudRecord<ReadingSession>)
          .filter((record) => recordSurvives('sessions', record)).map((record) => record.data);
        const storage = getRuntimeStorage();
        const previousOwnerUid = storage.getItem(OWNER_UID_KEY);
        const sameAccountLocalData = !previousOwnerUid || previousOwnerUid === uid;

        const localBooks = sameAccountLocalData ? readJson<UserBookRecord[]>(BOOKS_KEY, []) : [];
        const localSessions = sameAccountLocalData ? readJson<ReadingSession[]>(SESSIONS_KEY, []) : [];
        const pending = readJson<{
          books: Record<string, { operation: string }>;
          sessions: Record<string, { operation: string }>;
        }>(syncPendingStateKey(uid), { books: {}, sessions: {} });
        // A full snapshot can predate this device's unsynced changes. Protect
        // local edits AND pending deletions from being resurrected by hydration.
        const protectedBooks = new Map(localBooks.map((book) => [book.id, book]));
        const protectedSessions = new Map(localSessions.map((session) => [session.id, session]));
        const mergedBooks = mergeBooksById(
          localBooks,
          cloudBooks.filter((book) => pending.books?.[book.id]?.operation !== 'delete'),
        ).map((book) => pending.books?.[book.id]?.operation === 'upsert'
          ? (protectedBooks.get(book.id) ?? book) : book);
        const mergedSessions = mergeById(
          localSessions,
          cloudSessions.filter((session) => pending.sessions?.[session.id]?.operation !== 'delete'),
        ).map((session) => pending.sessions?.[session.id]?.operation === 'upsert'
          ? (protectedSessions.get(session.id) ?? session) : session);
        writeJson(BOOKS_KEY, mergedBooks.filter((book) => pending.books?.[book.id]?.operation !== 'delete'));
        writeJson(SESSIONS_KEY, mergedSessions.filter((session) => pending.sessions?.[session.id]?.operation !== 'delete'));

        if (profileSnapshot.exists()) {
          const cloudProfile = (profileSnapshot.data() as CloudRecord<ReaderProfile>).data;
          if (cloudProfile) writeJson(PROFILE_KEY, cloudProfile);
          else if (!sameAccountLocalData) storage.removeItem(PROFILE_KEY);
        } else if (!sameAccountLocalData) {
          storage.removeItem(PROFILE_KEY);
        }

        // If the books payload crossed the large-storage threshold, wait until
        // the IndexedDB write is durable before publishing the owner marker. A
        // device must never claim hydration completed while its canonical library
        // is still only an in-memory/cache write.
        if (isNativeRuntime()) {
          await flushLargeBrowserStorage();
          if (!isCurrent()) return;
        }

        // Delta sync starts immediately after hydration. Seed its cursor from the
        // newest server timestamp actually present in this full snapshot so it
        // does not reread a very large library from the beginning. Reduce rather
        // than spreading tens of thousands of timestamps into Math.max; large
        // libraries can exceed JavaScript's function-argument limit.
        let hydrationCursorMillis = newestSnapshotUpdateMillis(bookSnapshot.docs);
        hydrationCursorMillis = newestSnapshotUpdateMillis(sessionSnapshot.docs, hydrationCursorMillis);
        if (profileSnapshot.exists()) {
          hydrationCursorMillis = Math.max(
            hydrationCursorMillis,
            (profileSnapshot.data() as CloudRecord<unknown>).updatedAt?.toMillis() ?? 0,
          );
        }
        if (hydrationCursorMillis > 0) {
          storage.setItem(crossDeviceCursorKey(uid), String(hydrationCursorMillis));
        }

        storage.setItem(OWNER_UID_KEY, uid);
        // A new/returning device that built its working copy directly from the
        // verified cloud snapshot does not need a local-to-cloud migration.
        storage.setItem(accountLibraryMigrationVersionKey(uid), ACCOUNT_LIBRARY_MIGRATION_VERSION);
        storage.setItem(fullReconciliationVersionKey(uid), FULL_RECONCILIATION_VERSION);
        if (storage.getItem(HYDRATION_REQUIRED_UID_KEY) === uid) {
          storage.removeItem(HYDRATION_REQUIRED_UID_KEY);
        }
        notifyCloudDataUpdated([BOOKS_KEY, SESSIONS_KEY, PROFILE_KEY]);
      } catch (error) {
        console.warn('Inkbound one-time cloud restore could not complete; it will retry when connectivity returns.', error);
        if (isCurrent() && hasEstablishedLocalWorkingCopy(uid)) openFromLocal();
      } finally {
        hydrationRunning = false;
      }
    };

    const retryHydration = () => {
      if (!isCurrent() || hasEstablishedLocalWorkingCopy(uid)) return;
      void hydrate();
    };

    if (hasEstablishedLocalWorkingCopy(uid)) {
      openFromLocal();
    } else {
      timer = window.setTimeout(() => {
        timer = undefined;
        retryHydration();
      }, LOCAL_HYDRATION_GRACE_MS);
    }

    const unsubscribeRuntimeResume = subscribeToRuntimeResume(() => {
      retryHydration();
      void repairMissingCloudBooks();
    });

    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      unsubscribeRuntimeResume();
    };
  }, [user?.uid]);

  return null;
};
