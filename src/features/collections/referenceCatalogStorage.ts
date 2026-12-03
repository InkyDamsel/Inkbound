import { auth } from '../../lib/firebase';
import { flushRuntimeStorage, getRuntimeStorage, notifyRuntimeStorageChanged, writeRuntimeJson } from '../../platform/runtimeStorage';
import { ACCOUNT_DATA_STORAGE_KEYS, SYNC_STORAGE_KEYS } from '../sync/storageKeys';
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

export function readReferenceCatalog(): ReferenceCatalog {
  const raw = getRuntimeStorage().getItem(ACCOUNT_DATA_STORAGE_KEYS.referenceCatalog);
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
  const current = readReferenceCatalog();
  const next = mergeReferenceCatalogs(current, additions);
  assertReferenceCatalogFits(next);
  const added = Object.keys(next).length - Object.keys(current).length;
  if (added && !writeRuntimeJson(ACCOUNT_DATA_STORAGE_KEYS.referenceCatalog, next, { trustedReaderIntent: true })) {
    throw new Error('Reference catalog save failed. No personal books were changed.');
  }
  await flushRuntimeStorage();
  if (!referenceAccountReady(uid)) throw new Error('Account changed before verification. Reopen your collection.');
  const saved = readReferenceCatalog();
  if (Object.keys(next).some((id) => !saved[id])) {
    throw new Error('Reference save could not be verified. Reopen your collection and review before retrying.');
  }
  notifyRuntimeStorageChanged(ACCOUNT_DATA_STORAGE_KEYS.referenceCatalog);
  return added;
}
