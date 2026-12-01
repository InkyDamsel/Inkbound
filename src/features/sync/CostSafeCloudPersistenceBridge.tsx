import { getBackupRestoreRevision, isCurrentBackupRestoreRevision, isPendingBackupRestore, shouldRemoveSyncUpsertAsNoOp } from './backupRestoreSync';
import React, { useEffect, useRef } from 'react';
import {
  doc,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import type { ReadingSession, UserBookRecord } from '../../types';
import { useAccountSync } from '../../context/AccountSyncContext';
import { db, storage } from '../../lib/firebase';
import { subscribeToRuntimeResume } from '../../platform/runtimeLifecycle';
import { getRuntimeStorage } from '../../platform/runtimeStorage';
import {
  INKBOUND_BEFORE_SIGN_OUT_EVENT,
  INKBOUND_CLOUD_DATA_EVENT,
  INKBOUND_CORE_RECONCILED_EVENT,
  INKBOUND_LOCAL_DATA_CHANGED_EVENT,
  type BeforeSignOutDetail,
  type CloudDataUpdatedDetail,
  type CloudSyncedStorageKey,
  type CoreCloudReconciledDetail,
  type LocalDataChangedDetail,
} from './cloudSyncEvents';
import {
  SYNC_STORAGE_KEYS,
  localClearIntentKey,
  syncBaselineStateKey,
  syncPendingStateKey,
} from './storageKeys';
import {
  createTrustedDeleteMutation,
  createTrustedUpsertMutation,
  shouldCaptureReaderMutation,
  shouldCreateDeleteMutation,
} from './syncMutationPolicy';

const BOOKS_KEY: CloudSyncedStorageKey = SYNC_STORAGE_KEYS.books;
const SESSIONS_KEY: CloudSyncedStorageKey = SYNC_STORAGE_KEYS.sessions;
const PROFILE_KEY: CloudSyncedStorageKey = SYNC_STORAGE_KEYS.profile;
const OWNER_UID_KEY = SYNC_STORAGE_KEYS.localOwnerUid;
const SYNC_FLUSH_DEBOUNCE_MS = 3000;
const UPLOAD_BATCH_SIZE = 100;
const SYNC_RETRY_DELAYS_MS = [15000, 60000, 120000] as const;

interface ReaderProfile {
  displayName?: string;
  email?: string;
  favoriteQuote?: string;
  bio?: string;
  avatarImage?: string;
  bannerImage?: string;
}

type MutationOperation = 'upsert' | 'delete';
type RecordKind = 'books' | 'sessions';
interface RecordMutation<T> {
  operation: MutationOperation;
  data?: T;
  clientUpdatedAt: string;
  capturedAfterCloudReconcile?: boolean;
  backupRestoreId?: string;
  explicitDeleteAuthorized?: boolean;
}
interface ProfileMutation {
  data: ReaderProfile;
  clientUpdatedAt: string;
  capturedAfterCloudReconcile?: boolean;
  backupRestoreId?: string;
}
interface PendingSyncState {
  books: Record<string, RecordMutation<UserBookRecord>>;
  sessions: Record<string, RecordMutation<ReadingSession>>;
  profile?: ProfileMutation;
}
interface SyncBaseline { books: Record<string, string>; sessions: Record<string, string>; profile?: string }

const runtimeStorage = () => getRuntimeStorage();
const stable = (value: unknown) => JSON.stringify(value);
const hashText = (value: string) => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
};
const fingerprint = (value: unknown) => hashText(stable(value));
const emptyPending = (): PendingSyncState => ({ books: {}, sessions: {} });
const emptyBaseline = (): SyncBaseline => ({ books: {}, sessions: {} });

function readJson<T>(key: string, fallback: T): T {
  // An unreadable canonical value is not evidence of an empty library or
  // queue. Preserve its original bytes and refuse to reconcile over it.
  const raw = runtimeStorage().getItem(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    console.error('[Inkbound persistence] Refusing to replace unreadable stored data.', { key, error });
    throw new Error(`Inkbound cannot safely read ${key}; existing data was preserved.`);
  }
}

const readPending = (uid: string) => readJson<PendingSyncState>(syncPendingStateKey(uid), emptyPending());
const readBaseline = (uid: string) => readJson<SyncBaseline>(syncBaselineStateKey(uid), emptyBaseline());
const writeBaseline = (uid: string, value: SyncBaseline) => runtimeStorage().setItem(syncBaselineStateKey(uid), stable(value));
const writePending = (uid: string, value: PendingSyncState) => {
  const key = syncPendingStateKey(uid);
  if (!Object.keys(value.books).length && !Object.keys(value.sessions).length && !value.profile) {
    runtimeStorage().removeItem(key);
  } else {
    runtimeStorage().setItem(key, stable(value));
  }
};

const toFingerprintMap = <T extends { id: string }>(items: T[]) =>
  new Map(items.map((item) => [item.id, fingerprint(item)]));

function captureWorkingChanges<T extends { id: string }>(
  items: T[],
  fingerprints: React.MutableRefObject<Map<string, string>>,
  mutations: Record<string, RecordMutation<T>>,
  baseline: Record<string, string>,
  explicitDeleteIds: Set<string> = new Set(),
) {
  const next = new Map<string, string>();
  const now = new Date().toISOString();

  items.forEach((item) => {
    const itemFingerprint = fingerprint(item);
    next.set(item.id, itemFingerprint);
    if (fingerprints.current.get(item.id) !== itemFingerprint) {
      const pending = mutations[item.id];
      // A complete restore writes its outbox before notifying this bridge. Keep
      // that explicit intent, including its operation ID, when the data matches.
      if (isPendingBackupRestore(pending) && pending?.operation === 'upsert' && stable(pending.data) === stable(item)) return;
      if (baseline[item.id] === itemFingerprint) delete mutations[item.id];
      else mutations[item.id] = createTrustedUpsertMutation(item, now);
    }
  });

  // Never erase an unsynced upsert merely because a working array stopped
  // containing it. Hydration and stale-device refreshes can temporarily shrink
  // the array; absence is not evidence that the reader deleted the book.
  // An explicit reader deletion is handled below with its authorized IDs.

  explicitDeleteIds.forEach((id) => {
    if (next.has(id)) return;
    // A device's fingerprint baseline is not a complete cloud inventory.
    // Imported records may exist remotely without having been fingerprinted
    // locally. Explicit reader deletion remains authoritative in that case.
    // Never manufacture deletes from an unmarked array shrink.
    if (isPendingBackupRestore(mutations[id]) && mutations[id]?.operation === 'delete') return;
    mutations[id] = { ...createTrustedDeleteMutation(now), explicitDeleteAuthorized: true };
  });

  fingerprints.current = next;
}

function removeNoOpMutations<T>(mutations: Record<string, RecordMutation<T>>, baseline: Record<string, string>) {
  Object.entries(mutations).forEach(([id, mutation]) => {
    if (mutation.operation === 'delete') {
      // Keep explicitly authorized deletions until Firestore atomically writes
      // the deletion and tombstone, even if the local baseline lacks the ID.
      return;
    }
    if (mutation.data !== undefined && shouldRemoveSyncUpsertAsNoOp(mutation, baseline[id], fingerprint(mutation.data))) delete mutations[id];
  });
}

const isDataImage = (value?: string) => Boolean(value?.startsWith('data:image/'));

async function optimizeProfileImage(value: string, kind: 'avatar' | 'banner'): Promise<Blob> {
  const source = await fetch(value).then((response) => response.blob());
  const bitmap = await createImageBitmap(source);
  const maximumWidth = kind === 'avatar' ? 512 : 1600;
  const maximumHeight = kind === 'avatar' ? 512 : 700;
  const scale = Math.min(1, maximumWidth / bitmap.width, maximumHeight / bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (!context) { bitmap.close(); return source; }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise<Blob>((resolve) => canvas.toBlob(
    (blob) => resolve(blob ?? source), 'image/webp', kind === 'avatar' ? 0.84 : 0.8,
  ));
}

async function uploadProfileImage(uid: string, kind: 'avatar' | 'banner', value?: string) {
  if (!value || !isDataImage(value) || !storage) return value;
  const blob = await optimizeProfileImage(value, kind);
  const imageRef = ref(storage, `users/${uid}/profile/${kind}-${hashText(value)}.webp`);
  await uploadBytes(imageRef, blob, { contentType: 'image/webp', cacheControl: 'public,max-age=31536000,immutable' });
  return getDownloadURL(imageRef);
}

async function prepareCloudProfile(uid: string, profile: ReaderProfile): Promise<ReaderProfile> {
  const [avatarImage, bannerImage] = await Promise.all([
    uploadProfileImage(uid, 'avatar', profile.avatarImage),
    uploadProfileImage(uid, 'banner', profile.bannerImage),
  ]);
  return { ...profile, avatarImage, bannerImage };
}

/**
 * Local-first persistence for an already-hydrated device.
 *
 * This bridge deliberately performs no Firestore collection reads and creates no
 * collection listeners. The local library is the working copy; changed records
 * are uploaded from the durable pending queue. A full server comparison is only
 * done by CloudServerRefreshBridge when the reader explicitly asks for one.
 *
 * Existing pending writes are deliberately held until CrossDeviceDeltaSyncBridge
 * completes a successful cloud reconciliation for this foreground/open cycle.
 * That ordering prevents a stale device from publishing old page/session state
 * before it has first seen newer progress recorded on another device.
 *
 * Retry-on-foreground is driven by runtimeLifecycle so browser visibility and
 * Android Capacitor appStateChange use the exact same persistence path. Partial
 * failures also retry with a bounded backoff while the app remains open so one
 * transient Firestore failure cannot strand the rest of a large import forever.
 */
export const CostSafeCloudPersistenceBridge: React.FC = () => {
  const sync = useAccountSync();
  const bookFingerprints = useRef(new Map<string, string>());
  const sessionFingerprints = useRef(new Map<string, string>());
  const profileFingerprint = useRef('');

  useEffect(() => {
    if (!sync.user || !db) return undefined;

    const uid = sync.user.uid;
    let disposed = false;
    const restoreRevision = getBackupRestoreRevision();
    const isCurrent = () => !disposed && isCurrentBackupRestoreRevision(restoreRevision);
    let coreReconciled = false;
    let flushTimer: number | undefined;
    let retryTimer: number | undefined;
    let retryAttempt = 0;
    let flushInFlight: Promise<void> | undefined;
    let flushRequested = false;

    const resetWorkingFingerprints = (keys?: CloudSyncedStorageKey[]) => {
      const changedKeys = keys ? new Set(keys) : undefined;
      if (!changedKeys || changedKeys.has(BOOKS_KEY)) {
        bookFingerprints.current = toFingerprintMap(readJson<UserBookRecord[]>(BOOKS_KEY, []));
      }
      if (!changedKeys || changedKeys.has(SESSIONS_KEY)) {
        sessionFingerprints.current = toFingerprintMap(readJson<ReadingSession[]>(SESSIONS_KEY, []));
      }
      if (!changedKeys || changedKeys.has(PROFILE_KEY)) {
        profileFingerprint.current = stable(readJson<ReaderProfile>(PROFILE_KEY, {}));
      }
    };

    resetWorkingFingerprints();
    runtimeStorage().setItem(OWNER_UID_KEY, uid);

    const checkpointRecordBatch = <T,>(
      kind: RecordKind,
      entries: Array<[string, RecordMutation<T>]>,
    ) => {
      if (!isCurrent()) return;
      const latestPending = readPending(uid);
      const latestBaseline = readBaseline(uid);
      const pendingCollection = kind === 'books' ? latestPending.books : latestPending.sessions;
      const baselineCollection = kind === 'books' ? latestBaseline.books : latestBaseline.sessions;

      entries.forEach(([id, mutation]) => {
        if (stable(pendingCollection[id]) !== stable(mutation)) return;
        if (mutation.operation === 'delete') delete baselineCollection[id];
        else if (mutation.data !== undefined) baselineCollection[id] = fingerprint(mutation.data);
        delete pendingCollection[id];
      });

      writeBaseline(uid, latestBaseline);
      writePending(uid, latestPending);
    };

    const uploadRecordEntries = async <T,>(
      kind: RecordKind,
      entries: Array<[string, RecordMutation<T>]>,
    ): Promise<number> => {
      let failedWrites = 0;
      for (let index = 0; index < entries.length; index += UPLOAD_BATCH_SIZE) {
        if (!isCurrent()) return failedWrites;
        const batch = entries.slice(index, index + UPLOAD_BATCH_SIZE);
        const results = await Promise.allSettled(batch.map(async ([id, mutation]) => {
          const target = doc(db!, 'users', uid, kind, id);
          if (mutation.operation === 'delete') {
            // Final destructive-write gate. Even if a legacy queue bypasses the
            // earlier quarantine, it must never reach Firestore without proof
            // of an explicit user deletion.
            if (mutation.explicitDeleteAuthorized !== true) {
              throw new Error('Unverified cloud deletion blocked');
            }
            // A deletion without its tombstone can be resurrected by another
            // device. Commit both operations atomically, or commit neither.
            const deletionBatch = writeBatch(db!);
            deletionBatch.delete(target);
            deletionBatch.set(
              doc(db!, 'users', uid, 'syncTombstones', `${kind}_${id}`),
              {
                kind,
                recordId: id,
                clientUpdatedAt: mutation.clientUpdatedAt,
                deletedAt: serverTimestamp(),
                ...(isPendingBackupRestore(mutation) ? { backupRestoredAt: mutation.clientUpdatedAt } : {}),
              },
              { merge: true },
            );
            await deletionBatch.commit();
          } else if (mutation.data) {
            // Book/session mutations contain the complete canonical record.
            // Replace the document so deliberately removed optional fields
            // (rating, spice level, notes, dates, etc.) cannot survive from an
            // older cloud payload and reappear on the next reconciliation.
            await setDoc(target, {
              data: mutation.data,
              updatedAt: serverTimestamp(),
              clientUpdatedAt: mutation.clientUpdatedAt,
            });
          }
        }));

        if (!isCurrent()) return failedWrites;
        const successfulEntries: Array<[string, RecordMutation<T>]> = [];
        results.forEach((result, resultIndex) => {
          if (result.status === 'fulfilled') {
            successfulEntries.push(batch[resultIndex]);
          } else {
            failedWrites += 1;
            console.warn(`Inkbound cloud sync will retry a failed ${kind} write.`, result.reason);
          }
        });

        if (successfulEntries.length > 0) checkpointRecordBatch(kind, successfulEntries);
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
      return failedWrites;
    };

    const performFlushPending = async (): Promise<boolean> => {
      if (!navigator.onLine || !isCurrent() || !coreReconciled) return false;
      const pending = readPending(uid);
      const baseline = readBaseline(uid);
      // Legacy clients could infer destructive mutations from missing cache records.
      // A persisted delete has no provenance marker, so fail closed rather than
      // replaying an unverified destructive operation after an app update.
      // Preserve quarantined entries locally for forensic inspection.
      for (const kind of ['books', 'sessions'] as const) {
        const collection = pending[kind];
        const quarantined = Object.entries(collection).filter(([, mutation]) => mutation.operation === 'delete' && mutation.explicitDeleteAuthorized !== true);
        if (quarantined.length > 0) {
          const quarantineKey = `inkbound_quarantined_deletes_${uid}_v1`;
          const existing = readJson<Record<string, unknown>>(quarantineKey, {});
          const next = { ...existing };
          quarantined.forEach(([id, mutation]) => {
            next[`${kind}/${id}`] = mutation;
            delete collection[id];
          });
          runtimeStorage().setItem(quarantineKey, stable(next));
          writePending(uid, pending);
          console.warn(`Inkbound quarantined ${quarantined.length} unverified pending ${kind} deletions.`);
        }
      }
      removeNoOpMutations(pending.books, baseline.books);
      removeNoOpMutations(pending.sessions, baseline.sessions);
      if (pending.profile && baseline.profile === stable(pending.profile.data)) delete pending.profile;
      writePending(uid, pending);

      const failedBookWrites = await uploadRecordEntries<UserBookRecord>('books', Object.entries(pending.books));
      if (!isCurrent()) return false;
      const failedSessionWrites = await uploadRecordEntries<ReadingSession>('sessions', Object.entries(pending.sessions));
      if (!isCurrent()) return false;

      const latestBeforeProfile = readPending(uid);
      if (pending.profile && stable(latestBeforeProfile.profile) === stable(pending.profile)) {
        try {
          const preparedProfile = await prepareCloudProfile(uid, pending.profile.data);
          if (!isCurrent()) return false;
          await setDoc(doc(db!, 'users', uid, 'profile', 'current'), {
            data: preparedProfile,
            updatedAt: serverTimestamp(),
            clientUpdatedAt: pending.profile.clientUpdatedAt,
          }, { merge: true });

          if (!isCurrent()) return false;
          const latestPending = readPending(uid);
          if (stable(latestPending.profile) === stable(pending.profile)) {
            const latestBaseline = readBaseline(uid);
            const preparedValue = stable(preparedProfile);
            latestBaseline.profile = preparedValue;
            delete latestPending.profile;
            writeBaseline(uid, latestBaseline);
            writePending(uid, latestPending);
            runtimeStorage().setItem(PROFILE_KEY, preparedValue);
            profileFingerprint.current = preparedValue;
          }
        } catch (error) {
          console.warn('Inkbound cloud sync will retry the reader profile update.', error);
        }
      }

      const remaining = readPending(uid);
      return failedBookWrites > 0
        || failedSessionWrites > 0
        || Object.keys(remaining.books).length > 0
        || Object.keys(remaining.sessions).length > 0
        || Boolean(remaining.profile);
    };

    const clearRetryTimer = () => {
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
      }
    };

    let flushPending: () => Promise<void>;
    const scheduleRetry = () => {
      if (!isCurrent() || !navigator.onLine || retryTimer !== undefined || !coreReconciled) return;
      const retryIndex = Math.min(retryAttempt, SYNC_RETRY_DELAYS_MS.length - 1);
      const delay = SYNC_RETRY_DELAYS_MS[retryIndex];
      retryAttempt += 1;
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        void flushPending();
      }, delay);
    };

    flushPending = (): Promise<void> => {
      if (!isCurrent() || !coreReconciled) return Promise.resolve();
      flushRequested = true;
      if (flushInFlight) return flushInFlight;
      flushInFlight = (async () => {
        let retryNeeded = false;
        while (flushRequested && isCurrent() && coreReconciled) {
          flushRequested = false;
          try {
            retryNeeded = (await performFlushPending()) || retryNeeded;
          } catch (error) {
            retryNeeded = true;
            console.warn('Inkbound cloud sync paused after an unexpected error and will retry safely.', error);
          }
        }

        if (retryNeeded && isCurrent() && coreReconciled) {
          scheduleRetry();
        } else {
          retryAttempt = 0;
          clearRetryTimer();
        }
      })().finally(() => { flushInFlight = undefined; });
      return flushInFlight;
    };

    const captureCurrentChanges = (
      keys?: CloudSyncedStorageKey[],
      trustedReaderIntent = false,
      explicitDeleteIds: string[] = [],
    ) => {
      if (
        !isCurrent()
        || !shouldCaptureReaderMutation({
          coreReconciled,
          localClearIntent: runtimeStorage().getItem(localClearIntentKey(uid)) === '1',
          trustedReaderIntent,
        })
      ) return;
      const changedKeys = keys ? new Set(keys) : undefined;
      const pending = readPending(uid);
      const baseline = readBaseline(uid);
      const previousBookFingerprints = new Map(bookFingerprints.current);
      const previousSessionFingerprints = new Map(sessionFingerprints.current);
      const previousProfileFingerprint = profileFingerprint.current;

      try {
      if (!changedKeys || changedKeys.has(BOOKS_KEY)) {
        captureWorkingChanges(
          readJson<UserBookRecord[]>(BOOKS_KEY, []),
          bookFingerprints,
          pending.books,
          baseline.books,
          new Set(explicitDeleteIds),
        );
        removeNoOpMutations(pending.books, baseline.books);
      }
      if (!changedKeys || changedKeys.has(SESSIONS_KEY)) {
        captureWorkingChanges(
          readJson<ReadingSession[]>(SESSIONS_KEY, []),
          sessionFingerprints,
          pending.sessions,
          baseline.sessions,
          new Set(explicitDeleteIds),
        );
        removeNoOpMutations(pending.sessions, baseline.sessions);
      }
      if (!changedKeys || changedKeys.has(PROFILE_KEY)) {
        const profile = readJson<ReaderProfile>(PROFILE_KEY, {});
        const profileValue = stable(profile);
        if (Object.keys(profile).length && profileValue !== profileFingerprint.current) {
          if (baseline.profile === profileValue) delete pending.profile;
          else pending.profile = {
            data: profile,
            clientUpdatedAt: new Date().toISOString(),
            capturedAfterCloudReconcile: true,
          };
          profileFingerprint.current = profileValue;
        }
      }
      writePending(uid, pending);
      } catch (error) {
        // The pending queue is the only durable evidence of an unsynced edit.
        // Revert capture fingerprints so a retry can discover it again.
        bookFingerprints.current = previousBookFingerprints;
        sessionFingerprints.current = previousSessionFingerprints;
        profileFingerprint.current = previousProfileFingerprint;
        console.error('[Inkbound sync] Could not persist pending mutations; changes remain unacknowledged.', error);
        throw error;
      }
    };

    const scheduleFlush = () => {
      if (!isCurrent() || !coreReconciled) return;
      if (flushTimer !== undefined) window.clearTimeout(flushTimer);
      flushTimer = window.setTimeout(() => {
        flushTimer = undefined;
        void flushPending();
      }, SYNC_FLUSH_DEBOUNCE_MS);
    };

    const handleLocalChange = (event: Event) => {
      if (!isCurrent()) return;
      const detail = (event as CustomEvent<LocalDataChangedDetail>).detail;
      const trustedReaderIntent = detail?.trustedReaderIntent === true;

      // Cloud reconciliation is the startup/foreground authority gate for generic
      // cache churn. Explicit canonical reader actions are different: a reader
      // may legitimately add/edit a book or session while the device is offline
      // before this open cycle can contact Firestore. Those writes are marked by
      // libraryMutations and must enter the durable pending queue immediately.
      // Unmarked startup/cache rewrites still cannot manufacture fresh intent.
      if (!coreReconciled && !trustedReaderIntent) return;

      captureCurrentChanges(detail?.keys, trustedReaderIntent, detail?.explicitDeleteIds ?? []);
      clearRetryTimer();
      scheduleFlush();
    };

    const handleCloudUpdate = (event: Event) => {
      if (!isCurrent()) return;
      const detail = (event as CustomEvent<CloudDataUpdatedDetail>).detail;
      resetWorkingFingerprints(detail?.keys);
    };

    const handleCoreReconciled = (event: Event) => {
      const detail = (event as CustomEvent<CoreCloudReconciledDetail>).detail;
      if (detail?.uid !== uid || !isCurrent()) return;

      // Whatever is in runtime storage now is the reconciled working copy.
      // Reset fingerprints before accepting new local edits so the reconciliation
      // itself can never be mistaken for reader intent and queued back to cloud.
      resetWorkingFingerprints();
      coreReconciled = true;
      clearRetryTimer();
      void flushPending();
    };

    const resumePendingSync = () => {
      if (!isCurrent() || !navigator.onLine) return;
      // Every foreground/reconnect cycle must reconcile cloud first. A stale
      // device may have durable pending state from before another device advanced
      // the same book; CrossDeviceDeltaSyncBridge decides which intent is newer.
      coreReconciled = false;
      clearRetryTimer();
    };

    const flushBeforeSignOut = (event: Event) => {
      if (!isCurrent()) return;
      const detail = (event as CustomEvent<BeforeSignOutDetail>).detail;
      if (detail?.uid !== uid) return;
      if (flushTimer !== undefined) {
        window.clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      clearRetryTimer();
      captureCurrentChanges();
      if (coreReconciled) detail.waitUntil(flushPending());
    };

    window.addEventListener(INKBOUND_LOCAL_DATA_CHANGED_EVENT, handleLocalChange);
    window.addEventListener(INKBOUND_CLOUD_DATA_EVENT, handleCloudUpdate);
    window.addEventListener(INKBOUND_CORE_RECONCILED_EVENT, handleCoreReconciled);
    window.addEventListener(INKBOUND_BEFORE_SIGN_OUT_EVENT, flushBeforeSignOut);
    const unsubscribeRuntimeResume = subscribeToRuntimeResume(resumePendingSync);

    return () => {
      disposed = true;
      if (flushTimer !== undefined) window.clearTimeout(flushTimer);
      clearRetryTimer();
      window.removeEventListener(INKBOUND_LOCAL_DATA_CHANGED_EVENT, handleLocalChange);
      window.removeEventListener(INKBOUND_CLOUD_DATA_EVENT, handleCloudUpdate);
      window.removeEventListener(INKBOUND_CORE_RECONCILED_EVENT, handleCoreReconciled);
      window.removeEventListener(INKBOUND_BEFORE_SIGN_OUT_EVENT, flushBeforeSignOut);
      unsubscribeRuntimeResume();
    };
  }, [sync.user?.uid]);

  return null;
};
