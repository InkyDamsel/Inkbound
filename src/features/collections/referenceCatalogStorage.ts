import { auth, db } from '../../lib/firebase';
import { doc, getDocFromServer } from 'firebase/firestore';
import { flushRuntimeStorage, getRuntimeStorage, notifyRuntimeStorageChanged, writeRuntimeJson } from '../../platform/runtimeStorage';
import { ACCOUNT_DATA_STORAGE_KEYS, DEVICE_STORAGE_KEYS, SYNC_STORAGE_KEYS, referenceCatalogStorageKey } from '../sync/storageKeys';
import { isBackupRestoreInProgress } from '../sync/backupRestoreSync';
import { assertReferenceCatalogFits, mergeReferenceCatalogs, referenceCollectionChoices, type ReferenceCatalog } from './referenceCatalog';
import { appendNewCollection, createCollectionDefinition, updateReferenceAppearance, type ReferenceAppearance, type CollectionDefinition } from './collectionDefinitions';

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

/** Quick-create uses the same account-owned definitions and sync boundary as
 * the full Collections builder. Read the latest value, not a UI snapshot. */
export async function createReferenceDestination(uid: string, name: string, description: string): Promise<CollectionDefinition> {
  if (!referenceAccountReady(uid)) throw new Error('Wait for your signed-in library to finish opening.');
  const key = ACCOUNT_DATA_STORAGE_KEYS.collectionDefinitions;
  const storage = getRuntimeStorage();
  const raw = storage.getItem(key);
  const definitions = raw === null ? [] : JSON.parse(raw) as CollectionDefinition[];
  const collection = createCollectionDefinition({ name, description });
  const next = appendNewCollection(definitions, collection);
  if (storage.getItem(DEVICE_STORAGE_KEYS.collectionSort)?.replace(/^"|"$/g, '') === 'custom') {
    collection.sortOrder = Math.max(-1, ...definitions.map((item) => typeof item.sortOrder === 'number' ? item.sortOrder : -1)) + 1;
  }
  if (!writeRuntimeJson(key, next, { trustedReaderIntent: true })) throw new Error('Collection could not be saved.');
  await flushRuntimeStorage();
  if (!referenceAccountReady(uid)) throw new Error('Account changed. Reopen Collections before retrying.');
  const saved = JSON.parse(storage.getItem(key) ?? '[]') as CollectionDefinition[];
  if (!Array.isArray(saved) || !saved.some((item) => item.id === collection.id && item.name === collection.name)) {
    throw new Error('Collection save could not be verified. Check Collections before retrying.');
  }
  notifyRuntimeStorageChanged(key);
  return collection;
}

/** Explicit appearance edit, using the same synced collection definitions.
 * Never write a catalog entry or a personal book from this operation. */
export async function saveReferenceAppearance(uid: string, collectionId: string, appearance: ReferenceAppearance): Promise<void> {
  if (!referenceAccountReady(uid)) throw new Error('Wait for your account to finish opening.');
  const catalog = readReferenceCatalog(uid);
  if (!Object.values(catalog).some((entry) => entry.collectionId === collectionId)) throw new Error('Reference collection is unavailable.');
  const key = ACCOUNT_DATA_STORAGE_KEYS.collectionDefinitions;
  const storage = getRuntimeStorage();
  const raw = storage.getItem(key);
  const definitions = raw === null ? [] : JSON.parse(raw) as CollectionDefinition[];
  const next = updateReferenceAppearance(definitions, collectionId, appearance);
  if (!writeRuntimeJson(key, next, { trustedReaderIntent: true })) throw new Error('Collection appearance could not be saved.');
  await flushRuntimeStorage();
  if (!referenceAccountReady(uid)) throw new Error('Account changed. Reopen Collections.');
  const saved = JSON.parse(storage.getItem(key) ?? '[]') as CollectionDefinition[];
  const expected = next.find((item) => item.id === collectionId)?.referenceAppearance;
  const actual = Array.isArray(saved) ? saved.find((item) => item.id === collectionId)?.referenceAppearance : undefined;
  if (!actual || !expected || actual.name !== expected.name || actual.description !== expected.description || actual.bannerUrl !== expected.bannerUrl) {
    throw new Error('Could not verify the saved appearance. Reopen Collections and check before retrying.');
  }
  notifyRuntimeStorageChanged(key);
}

export async function saveReferenceImport(uid: string, collectionId: string, additions: ReferenceCatalog): Promise<number> {
  if (!referenceAccountReady(uid)) throw new Error('Wait for your signed-in library to finish opening.');
  const storage = getRuntimeStorage();
  const rawDefinitions = storage.getItem(ACCOUNT_DATA_STORAGE_KEYS.collectionDefinitions);
  const definitions = rawDefinitions === null ? [] : JSON.parse(rawDefinitions) as CollectionDefinition[];
  if (!referenceCollectionChoices(definitions, {}, 'import').has(collectionId)) {
    throw new Error('The destination collection changed. Choose an existing collection again.');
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
