import { auth, db } from '../../lib/firebase';
import { doc, getDocFromServer } from 'firebase/firestore';
import { flushRuntimeStorage, getRuntimeStorage, notifyRuntimeStorageChanged, writeRuntimeJson } from '../../platform/runtimeStorage';
import { ACCOUNT_DATA_STORAGE_KEYS, SYNC_STORAGE_KEYS, referenceCatalogStorageKey } from '../sync/storageKeys';
import { isBackupRestoreInProgress } from '../sync/backupRestoreSync';
import { assertReferenceCatalogFits, mergeReferenceCatalogs, type ReferenceCatalog } from './referenceCatalog';
import type { CollectionDefinition } from './collectionDefinitions';

export function referenceAccountReady(uid: string | undefined): boolean {
  const storage = getRuntimeStorage();
  return Boolean(uid && auth?.currentUser?.uid === uid
    && storage.getItem(SYNC_STORAGE_KEYS.localOwnerUid) === uid
    && storage.getItem(SYNC_STORAGE_KEYS.hydrationRequiredOwnerUid) !== uid
    && !isBackupRestoreInProgress());
}

export function readReferenceCatalog(uid: string): ReferenceCatalog {
  const raw = getRuntimeStorage().getItem(referenceCatalogStorageKey(uid));
  return raw === null ? {} : mergeReferenceCatalogs(JSON.parse(raw));
}

export async function saveReferenceImport(uid: string, collectionId: string, additions: ReferenceCatalog): Promise<number> {
  if (!referenceAccountReady(uid)) throw new Error('Wait for your signed-in library to finish opening.');
  const storage = getRuntimeStorage();
  const rawDefinitions = storage.getItem(ACCOUNT_DATA_STORAGE_KEYS.collectionDefinitions);
  const definitions = rawDefinitions === null ? [] : JSON.parse(rawDefinitions) as CollectionDefinition[];
  if (!definitions.some((definition) => definition.id === collectionId && (definition.kind ?? 'manual') === 'manual')) {
    throw new Error('The destination collection changed. Choose an existing manual collection again.');
  }
  if (Object.values(additions).some((entry) => entry.collectionId !== collectionId)) throw new Error('Reference destination mismatch.');
  const key = referenceCatalogStorageKey(uid);
  const current = readReferenceCatalog(uid);
  const next = mergeReferenceCatalogs(current, additions);
  assertReferenceCatalogFits(next);
  const added = Object.keys(next).length - Object.keys(current).length;
  if (added && !writeRuntimeJson(key, next, { trustedReaderIntent: true })) {
    throw new Error('Reference catalog save failed. No personal books were changed.');
  }
  await flushRuntimeStorage();
  if (!referenceAccountReady(uid)) throw new Error('Account changed before verification. Reopen your collection.');
  const saved = readReferenceCatalog(uid);
  if (Object.keys(next).some((id) => !saved[id])) {
    throw new Error('Reference save could not be verified. Reopen your collection and review before retrying.');
  }
  notifyRuntimeStorageChanged(key);
  return added;
}

/** Sign-out may clear the device cache only after the server has all entries.
 * Scoped storage also prevents an older client from mixing accounts. */
export async function confirmReferenceCatalogBeforeSignOut(uid: string): Promise<string | null> {
  const key = referenceCatalogStorageKey(uid);
  const storage = getRuntimeStorage();
  const current = readReferenceCatalog(uid);
  if (!Object.keys(current).length) return storage.getItem(key);
  if (!db || auth?.currentUser?.uid !== uid) throw new Error('Reference catalog sync could not be confirmed. Stay signed in to protect your catalog.');
  const snapshot = await getDocFromServer(doc(db, 'users', uid, 'auxiliary', 'referenceCatalog'));
  const remote = mergeReferenceCatalogs(snapshot.exists() ? snapshot.data().data : undefined);
  const latest = readReferenceCatalog(uid);
  const combined = mergeReferenceCatalogs(remote, latest);
  if (auth?.currentUser?.uid !== uid || Object.keys(combined).some((id) => !remote[id])) {
    throw new Error('Your reference catalog still has unsynced entries. Connect to the internet and retry sign-out after syncing.');
  }
  return storage.getItem(key);
}
