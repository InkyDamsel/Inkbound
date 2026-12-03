import { getBackupRestoreRevision, isCurrentBackupRestoreRevision, isPendingBackupRestore } from './backupRestoreSync';
import React, { useEffect, useRef } from 'react';
import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  setDoc,
  Timestamp,
} from 'firebase/firestore';
import { useAccountSync } from '../../context/AccountSyncContext';
import { db } from '../../lib/firebase';
import { subscribeToRuntimeResume } from '../../platform/runtimeLifecycle';
import {
  getRuntimeStorage,
  notifyRuntimeStorageChanged,
} from '../../platform/runtimeStorage';
import {
  ACCOUNT_OWNER_UID_KEY,
  AUXILIARY_ACCOUNT_KEYS,
  CORE_ACCOUNT_RUNTIME_KEYS,
  type AuxiliaryAccountKeyName,
  getAccountOwnedKeysToClearForOwnerChange,
  getAuxiliaryBaselineKey,
  getAuxiliaryPendingKey,
  getLegacyAuxiliaryBaselineKey,
  getLegacyAuxiliaryPendingKey,
} from './auxiliaryAccountSyncConfig';
import {
  INKBOUND_BEFORE_SIGN_OUT_EVENT,
  INKBOUND_LOCAL_DATA_CHANGED_EVENT,
  notifyCloudDataUpdated,
  type BeforeSignOutDetail,
  type LocalDataChangedDetail,
} from './cloudSyncEvents';
import { shouldRemoteChangeReplacePending } from './syncConflictPolicy';
import { SYNC_STORAGE_KEYS, referenceCatalogStorageKey } from './storageKeys';
import { assertReferenceCatalogFits, mergeReferenceCatalogs } from '../collections/referenceCatalog';

interface CloudAuxiliaryRecord {
  data: unknown;
  updatedAt?: Timestamp;
  clientUpdatedAt?: string;
}

interface PendingAuxiliaryMutation {
  data: unknown;
  clientUpdatedAt: string;
  backupRestoreId?: string;
}

type PendingState = Partial<Record<AuxiliaryAccountKeyName, PendingAuxiliaryMutation>>;
type BaselineState = Partial<Record<AuxiliaryAccountKeyName, string>>;

const FALLBACK_POLL_MS = 30000;
const storage = () => getRuntimeStorage();
const stable = (value: unknown) => JSON.stringify(value);
const auxiliaryRuntimeKeys = new Set<string>(Object.values(AUXILIARY_ACCOUNT_KEYS));
const legacyCloudDocNameById = new Map<string, AuxiliaryAccountKeyName>(
  (Object.entries(AUXILIARY_ACCOUNT_KEYS) as Array<[AuxiliaryAccountKeyName, string]>)
    .map(([name, runtimeKey]) => [runtimeKey, name]),
);

function auxiliaryNameForCloudDocId(id: string): AuxiliaryAccountKeyName | undefined {
  if (id in AUXILIARY_ACCOUNT_KEYS) return id as AuxiliaryAccountKeyName;
  return legacyCloudDocNameById.get(id);
}

function safeParse<T>(key: string, fallback: T): T {
  try {
    const value = storage().getItem(key);
    return value === null ? fallback : JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function readLocalValue(key: string): unknown {
  try {
    const value = storage().getItem(key);
    return value === null ? undefined : JSON.parse(value);
  } catch {
    return undefined;
  }
}

function readScopedReferenceValue(key: string): unknown {
  const raw = storage().getItem(key);
  return raw === null ? undefined : mergeReferenceCatalogs(JSON.parse(raw));
}

function writeLocalValue(key: string, value: unknown, notify = false) {
  storage().setItem(key, stable(value));
  if (notify) notifyRuntimeStorageChanged(key);
}

function removeLocalValue(key: string) {
  storage().removeItem(key);
  notifyRuntimeStorageChanged(key);
}

function readPending(uid: string): PendingState {
  return safeParse<PendingState>(getAuxiliaryPendingKey(uid), {});
}

function writePending(uid: string, pending: PendingState) {
  if (Object.keys(pending).length === 0) storage().removeItem(getAuxiliaryPendingKey(uid));
  else storage().setItem(getAuxiliaryPendingKey(uid), stable(pending));
}

function readBaseline(uid: string): BaselineState {
  return safeParse<BaselineState>(getAuxiliaryBaselineKey(uid), {});
}

function writeBaseline(uid: string, baseline: BaselineState) {
  storage().setItem(getAuxiliaryBaselineKey(uid), stable(baseline));
}

function migrateLegacySyncMetadata(uid: string) {
  const newPendingKey = getAuxiliaryPendingKey(uid);
  const legacyPendingKey = getLegacyAuxiliaryPendingKey(uid);
  if (storage().getItem(newPendingKey) === null) {
    const legacyPending = safeParse<PendingState>(legacyPendingKey, {});
    if (Object.keys(legacyPending).length > 0) writePending(uid, legacyPending);
  }
  storage().removeItem(legacyPendingKey);
  // Never carry the old baseline forward. The whole point of v2 is to rebuild
  // it from the current cloud truth so years of stale bookkeeping cannot make a
  // real edit look already-synced.
  storage().removeItem(getLegacyAuxiliaryBaselineKey(uid));
}

function isMeaningful(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length > 0;
  return true;
}

function remoteWinsConflict(remote: CloudAuxiliaryRecord, pending: PendingAuxiliaryMutation): boolean {
  if (isPendingBackupRestore(pending)) return false;
  return shouldRemoteChangeReplacePending({
    remoteServerMillis: remote.updatedAt?.toMillis() ?? 0,
    remoteClientUpdatedAt: remote.clientUpdatedAt,
    pendingClientUpdatedAt: pending.clientUpdatedAt,
  });
}

export const AuxiliaryAccountSyncBridge: React.FC = () => {
  const sync = useAccountSync();
  const hydrated = useRef(false);
  const fingerprints = useRef<Partial<Record<AuxiliaryAccountKeyName, string>>>({});
  const flushRunning = useRef(false);

  useEffect(() => {
    hydrated.current = false;
    fingerprints.current = {};
    flushRunning.current = false;

    if (!sync.user || !db) return undefined;
    const uid = sync.user.uid;
    const referenceKey = referenceCatalogStorageKey(uid);
    const runtimeKey = (name: AuxiliaryAccountKeyName, key: string) => name === 'referenceCatalog' ? referenceKey : key;
    let disposed = false;
    const restoreRevision = getBackupRestoreRevision();
    const isCurrent = () => !disposed && isCurrentBackupRestoreRevision(restoreRevision);
    // Older Inkbound builds used the runtime storage key itself as the Firestore
    // auxiliary document id (for example inkbound_collection_definitions).
    // Track current-format docs so legacy records are used only as a migration
    // fallback and can never overwrite an already-migrated canonical document.
    const canonicalCloudNames = new Set<AuxiliaryAccountKeyName>();

    const captureLocalChanges = () => {
      if (!hydrated.current || !isCurrent()) return;
      const pending = readPending(uid);
      const now = new Date().toISOString();

      (Object.entries(AUXILIARY_ACCOUNT_KEYS) as Array<[AuxiliaryAccountKeyName, string]>).forEach(([name, logicalKey]) => {
        const key = runtimeKey(name, logicalKey);
        let value: unknown;
        try { value = name === 'referenceCatalog' ? readScopedReferenceValue(key) : readLocalValue(key); }
        catch (error) { console.warn('Unreadable reference catalog was preserved.', error); return; }
        if (value === undefined) return;
        const fingerprint = stable(value);
        if (fingerprints.current[name] === fingerprint) return;
        if (isPendingBackupRestore(pending[name]) && stable(pending[name]?.data) === fingerprint) {
          fingerprints.current[name] = fingerprint;
          return;
        }
        pending[name] = { data: value, clientUpdatedAt: now };
        fingerprints.current[name] = fingerprint;
      });

      writePending(uid, pending);
    };

    const flushPending = async () => {
      if (flushRunning.current || !isCurrent() || !navigator.onLine) return;
      const pending = readPending(uid);
      const entries = Object.entries(pending) as Array<[AuxiliaryAccountKeyName, PendingAuxiliaryMutation]>;
      if (entries.length === 0) return;

      flushRunning.current = true;
      try {
        const baseline = readBaseline(uid);
        await Promise.all(entries.map(async ([name, mutation]) => {
          if (!isCurrent()) return;
          if (!isPendingBackupRestore(mutation) && baseline[name] === stable(mutation.data)) return;
          if (name === 'referenceCatalog') {
            const catalog = mergeReferenceCatalogs(mutation.data);
            // An empty nested map can replace all Firestore map fields. Never
            // upload one. Nonempty maps use merge:true for additive entry writes.
            if (!Object.keys(catalog).length) return;
            assertReferenceCatalogFits(catalog);
          }
          await setDoc(
            doc(db!, 'users', uid, 'auxiliary', name),
            {
              data: mutation.data,
              updatedAt: serverTimestamp(),
              clientUpdatedAt: mutation.clientUpdatedAt,
            },
            { merge: true },
          );
        }));

        if (!isCurrent()) return;

        const latestPending = readPending(uid);
        entries.forEach(([name, mutation]) => {
          if (stable(latestPending[name]) !== stable(mutation)) return;
          const fingerprint = stable(mutation.data);
          baseline[name] = fingerprint;
          fingerprints.current[name] = fingerprint;
          delete latestPending[name];
        });
        writeBaseline(uid, baseline);
        writePending(uid, latestPending);
      } finally {
        flushRunning.current = false;
      }
    };

    const captureAndFlush = () => {
      captureLocalChanges();
      void flushPending().catch(() => undefined);
    };

    const initialize = async () => {
      if (!isCurrent()) return;
      const previousOwnerUid = storage().getItem(ACCOUNT_OWNER_UID_KEY);
      const ownerChanged = Boolean(previousOwnerUid && previousOwnerUid !== uid);
      const sameAccountLocalData = !previousOwnerUid || previousOwnerUid === uid;

      const keysToClear = getAccountOwnedKeysToClearForOwnerChange(previousOwnerUid, uid);
      const auxiliaryKeys = new Set(Object.values(AUXILIARY_ACCOUNT_KEYS));
      keysToClear.forEach((key) => {
        storage().removeItem(key);
        if (auxiliaryKeys.has(key as (typeof AUXILIARY_ACCOUNT_KEYS)[keyof typeof AUXILIARY_ACCOUNT_KEYS])) {
          notifyRuntimeStorageChanged(key);
        }
      });

      if (ownerChanged) {
        storage().setItem(ACCOUNT_OWNER_UID_KEY, uid);
        storage().setItem(SYNC_STORAGE_KEYS.hydrationRequiredOwnerUid, uid);
      }
      if (keysToClear.length > 0) notifyCloudDataUpdated([...CORE_ACCOUNT_RUNTIME_KEYS]);

      migrateLegacySyncMetadata(uid);
      const baseline = readBaseline(uid);
      const pending = readPending(uid);
      const now = new Date().toISOString();

      let cloudDocs: Awaited<ReturnType<typeof getDocs>> | undefined;
      try {
        cloudDocs = await getDocs(collection(db!, 'users', uid, 'auxiliary'));
      } catch {
        // Offline startup remains usable. Existing durable pending mutations stay authoritative.
      }
      if (!isCurrent()) return;

      const cloudByName = new Map<AuxiliaryAccountKeyName, CloudAuxiliaryRecord>();
      const legacyOnlyCloudNames = new Set<AuxiliaryAccountKeyName>();

      // Canonical document ids always win when both generations exist.
      cloudDocs?.docs.forEach((item) => {
        if (!(item.id in AUXILIARY_ACCOUNT_KEYS)) return;
        const name = item.id as AuxiliaryAccountKeyName;
        if (name === 'referenceCatalog' && item.metadata.hasPendingWrites) return;
        canonicalCloudNames.add(name);
        cloudByName.set(name, item.data() as CloudAuxiliaryRecord);
      });

      // If a reader still has only the legacy document id, hydrate from it rather
      // than treating the account as empty and uploading a local fallback.
      cloudDocs?.docs.forEach((item) => {
        const name = legacyCloudDocNameById.get(item.id);
        if (!name || canonicalCloudNames.has(name) || cloudByName.has(name)) return;
        cloudByName.set(name, item.data() as CloudAuxiliaryRecord);
        legacyOnlyCloudNames.add(name);
      });

      // Migrate legacy-only cloud records forward without deleting the legacy
      // source. This is a copy-forward repair, not a recreation of user data.
      if (legacyOnlyCloudNames.size > 0) {
        await Promise.allSettled([...legacyOnlyCloudNames].map(async (name) => {
          if (!isCurrent() || isPendingBackupRestore(pending[name])) return;
          const record = cloudByName.get(name);
          if (!record) return;
          await setDoc(
            doc(db!, 'users', uid, 'auxiliary', name),
            {
              data: record.data,
              updatedAt: serverTimestamp(),
              clientUpdatedAt: record.clientUpdatedAt ?? now,
            },
            { merge: true },
          );
          if (!isCurrent()) return;
          canonicalCloudNames.add(name);
        }));
        if (!isCurrent()) return;
      }

      const nextBaseline: BaselineState = { ...baseline };
      (Object.entries(AUXILIARY_ACCOUNT_KEYS) as Array<[AuxiliaryAccountKeyName, string]>).forEach(([name, logicalKey]) => {
        const key = runtimeKey(name, logicalKey);
        const cloudRecord = cloudByName.get(name);
        const localValue = sameAccountLocalData ? readLocalValue(key) : undefined;
        const localFingerprint = localValue === undefined ? undefined : stable(localValue);
        const previousBaseline = baseline[name];
        const localPending = pending[name];

        if (name === 'referenceCatalog') {
          // This domain is an append-only content map, not a last-write-wins
          // preference. Local, pending and remote evidence all survive.
          try {
            const scopedLocal = readScopedReferenceValue(key);
            const remote = mergeReferenceCatalogs(cloudRecord?.data);
            const merged = mergeReferenceCatalogs(scopedLocal, localPending?.data, remote);
            const remoteFingerprint = stable(remote);
            const fingerprint = stable(merged);
            if (stable(scopedLocal) !== fingerprint && (Object.keys(merged).length || scopedLocal !== undefined)) writeLocalValue(key, merged, true);
            if (cloudRecord) nextBaseline[name] = remoteFingerprint;
            else delete nextBaseline[name];
            fingerprints.current[name] = fingerprint;
            if (fingerprint !== remoteFingerprint) pending[name] = { data: merged, clientUpdatedAt: now };
            else if (cloudRecord) delete pending[name];
          } catch (error) { console.warn('Reference catalog hydration preserved existing data.', error); }
          return;
        }

        if (cloudRecord) nextBaseline[name] = stable(cloudRecord.data);

        if (localPending && cloudRecord && remoteWinsConflict(cloudRecord, localPending)) {
          delete pending[name];
          writeLocalValue(key, cloudRecord.data, true);
          fingerprints.current[name] = stable(cloudRecord.data);
          return;
        }

        if (localPending) {
          writeLocalValue(key, localPending.data);
          fingerprints.current[name] = stable(localPending.data);
          return;
        }

        if (cloudRecord) {
          const cloudFingerprint = stable(cloudRecord.data);
          const localChangedAgainstKnownCloud = sameAccountLocalData
            && localFingerprint !== undefined
            && previousBaseline !== undefined
            && previousBaseline === cloudFingerprint
            && localFingerprint !== previousBaseline;

          if (localChangedAgainstKnownCloud) {
            pending[name] = { data: localValue, clientUpdatedAt: now };
            fingerprints.current[name] = localFingerprint;
            return;
          }

          writeLocalValue(key, cloudRecord.data, true);
          fingerprints.current[name] = cloudFingerprint;
          return;
        }

        if (previousBaseline !== undefined) {
          delete nextBaseline[name];
          if (localValue !== undefined) removeLocalValue(key);
          fingerprints.current[name] = undefined;
          return;
        }

        if (sameAccountLocalData && isMeaningful(localValue)) {
          pending[name] = { data: localValue, clientUpdatedAt: now };
          fingerprints.current[name] = localFingerprint;
          return;
        }

        fingerprints.current[name] = localFingerprint;
      });

      writeBaseline(uid, nextBaseline);
      writePending(uid, pending);
      hydrated.current = true;

      try {
        await flushPending();
      } catch {
        // Keep pending data queued for a later online retry.
      }
    };

    void initialize().catch(() => {
      if (!isCurrent()) return;
      hydrated.current = true;
      (Object.entries(AUXILIARY_ACCOUNT_KEYS) as Array<[AuxiliaryAccountKeyName, string]>).forEach(([name, logicalKey]) => {
        const key = runtimeKey(name, logicalKey);
        try {
          const value = name === 'referenceCatalog' ? readScopedReferenceValue(key) : readLocalValue(key);
          fingerprints.current[name] = value === undefined ? undefined : stable(value);
        } catch (error) { console.warn('Unreadable reference catalog was preserved.', error); }
      });
    });

    const unsubscribeCloud = onSnapshot(
      collection(db, 'users', uid, 'auxiliary'),
      (snapshot) => {
        if (!hydrated.current || !isCurrent()) return;
        const pending = readPending(uid);
        const baseline = readBaseline(uid);
        let baselineChanged = false;
        let pendingChanged = false;

        snapshot.docChanges().forEach((change) => {
          const isCanonicalDoc = change.doc.id in AUXILIARY_ACCOUNT_KEYS;
          const name = auxiliaryNameForCloudDocId(change.doc.id);
          if (!name) return;

          // Once the canonical document exists, a stale legacy writer cannot
          // roll this client backward. Legacy ids are read only as migration
          // fallback for accounts that have not been copied forward yet.
          if (!isCanonicalDoc && canonicalCloudNames.has(name)) return;
          if (isCanonicalDoc && change.type !== 'removed') canonicalCloudNames.add(name);
          if (isCanonicalDoc && change.type === 'removed') canonicalCloudNames.delete(name);

          const key = runtimeKey(name, AUXILIARY_ACCOUNT_KEYS[name]);
          const localPending = pending[name];

          if (name === 'referenceCatalog') {
            // Do not acknowledge optimistic local Firestore snapshots as a
            // durable server save. Missing documents never authorize removal.
            if (change.doc.metadata.hasPendingWrites) return;
            try {
              const remote = mergeReferenceCatalogs(change.type === 'removed' ? undefined : (change.doc.data() as CloudAuxiliaryRecord).data);
              const local = readScopedReferenceValue(key);
              const merged = mergeReferenceCatalogs(local, localPending?.data, remote);
              const fingerprint = stable(merged);
              const remoteFingerprint = stable(remote);
              if (stable(local) !== fingerprint && (Object.keys(merged).length || local !== undefined)) writeLocalValue(key, merged, true);
              baseline[name] = remoteFingerprint;
              baselineChanged = true;
              fingerprints.current[name] = fingerprint;
              if (fingerprint !== remoteFingerprint) {
                pending[name] = { data: merged, clientUpdatedAt: new Date().toISOString() };
                pendingChanged = true;
              } else if (localPending) {
                delete pending[name];
                pendingChanged = true;
              }
            } catch (error) { console.warn('Reference catalog reconciliation preserved existing data.', error); }
            return;
          }

          if (change.type === 'removed') {
            if (localPending) return;
            if (baseline[name] !== undefined) {
              delete baseline[name];
              baselineChanged = true;
            }
            if (readLocalValue(key) !== undefined) removeLocalValue(key);
            fingerprints.current[name] = undefined;
            return;
          }

          const record = change.doc.data() as CloudAuxiliaryRecord;
          if (localPending && !remoteWinsConflict(record, localPending)) return;
          if (localPending) {
            delete pending[name];
            pendingChanged = true;
          }
          const fingerprint = stable(record.data);
          if (baseline[name] !== fingerprint) {
            baseline[name] = fingerprint;
            baselineChanged = true;
          }
          if (fingerprints.current[name] === fingerprint) return;
          writeLocalValue(key, record.data, true);
          fingerprints.current[name] = fingerprint;
        });

        if (baselineChanged) writeBaseline(uid, baseline);
        if (pendingChanged) writePending(uid, pending);
      },
      () => {
        // Local state remains available while Firestore reconnects.
      },
    );

    const handleLocalDataChanged = (event: Event) => {
      const detail = (event as CustomEvent<LocalDataChangedDetail>).detail;
      if (!detail?.keys?.some((key) => key === referenceKey || auxiliaryRuntimeKeys.has(key))) return;
      captureAndFlush();
    };

    const fallbackPoll = window.setInterval(captureAndFlush, FALLBACK_POLL_MS);
    const preserveBeforeBackgrounding = () => captureLocalChanges();
    const flushBeforeSignOut = (event: Event) => {
      const detail = (event as CustomEvent<BeforeSignOutDetail>).detail;
      if (detail?.uid !== uid) return;
      captureLocalChanges();
      detail.waitUntil(flushPending());
    };

    window.addEventListener(INKBOUND_LOCAL_DATA_CHANGED_EVENT, handleLocalDataChanged);
    window.addEventListener('pagehide', preserveBeforeBackgrounding);
    window.addEventListener(INKBOUND_BEFORE_SIGN_OUT_EVENT, flushBeforeSignOut);
    const unsubscribeRuntimeResume = subscribeToRuntimeResume(captureAndFlush);

    return () => {
      preserveBeforeBackgrounding();
      disposed = true;
      window.clearInterval(fallbackPoll);
      window.removeEventListener(INKBOUND_LOCAL_DATA_CHANGED_EVENT, handleLocalDataChanged);
      window.removeEventListener('pagehide', preserveBeforeBackgrounding);
      window.removeEventListener(INKBOUND_BEFORE_SIGN_OUT_EVENT, flushBeforeSignOut);
      unsubscribeRuntimeResume();
      unsubscribeCloud();
    };
  }, [sync.user?.uid]);

  return null;
};
