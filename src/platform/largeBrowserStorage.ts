import { notifyCloudDataUpdated } from '../features/sync/cloudSyncEvents';
import { CANONICAL_SYNC_COLLECTION_KEYS, REFERENCE_CATALOG_STORAGE_PREFIX, SYNC_STORAGE_KEYS } from '../features/sync/storageKeys';

const DB_NAME = 'inkbound-large-storage';
const STORE_NAME = 'entries';
const DB_VERSION = 1;
const LOCAL_STORAGE_SOFT_LIMIT = 1_500_000;

export const LARGE_BROWSER_STORAGE_HYDRATED_EVENT = 'inkbound:large-browser-storage-hydrated';
export const LARGE_BROWSER_STORAGE_WRITE_FAILED_EVENT = 'inkbound:large-browser-storage-write-failed';

const exactManagedKeys = new Set([
  ...CANONICAL_SYNC_COLLECTION_KEYS,
  SYNC_STORAGE_KEYS.theme,
  'inkbound_backup_restore_journal_v1',
  SYNC_STORAGE_KEYS.books,
  SYNC_STORAGE_KEYS.importEnrichmentQueue,
  'inkbound_import_history_v1',
  'inkbound_import_metadata_pending_v1',
  'inkbound_import_verification_result_v2',
]);

const managedPrefixes = [
  REFERENCE_CATALOG_STORAGE_PREFIX,
  'inkbound_backup_restore_safety_',
  'inkbound_auxiliary_pending_',
  'inkbound_auxiliary_baseline_',
  'inkbound_pending_sync_',
  'inkbound_sync_baseline_',
  'inkbound_account_library_migration_snapshot_',
];

const STARTUP_EXACT_KEYS = new Set<string>([
  ...CANONICAL_SYNC_COLLECTION_KEYS,
  SYNC_STORAGE_KEYS.theme,
  'inkbound_backup_restore_journal_v1',
]);
const STARTUP_PREFIXES = [
  REFERENCE_CATALOG_STORAGE_PREFIX,
  'inkbound_auxiliary_pending_',
  'inkbound_auxiliary_baseline_',
  'inkbound_pending_sync_',
  'inkbound_sync_baseline_',
];

const cache = new Map<string, string>();
const pendingWrites = new Set<Promise<void>>();
const failedWriteKeys = new Set<string>();
let databasePromise: Promise<IDBDatabase | null> | null = null;
let installed = false;
let startupHydrationPending = false;
let startupHydrationFailed = false;
let startupHydrationPromise: Promise<void> | null = null;
let deferredHydrationPromise: Promise<void> | null = null;
let originalGetItem: Storage['getItem'] | null = null;
let originalSetItem: Storage['setItem'] | null = null;
let originalRemoveItem: Storage['removeItem'] | null = null;

function isManagedKey(key: string) {
  return exactManagedKeys.has(key) || managedPrefixes.some((prefix) => key.startsWith(prefix));
}

function isStartupKey(key: string) {
  return STARTUP_EXACT_KEYS.has(key) || STARTUP_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function isWindowLocalStorage(storage: Storage) {
  try {
    return typeof window !== 'undefined' && storage === window.localStorage;
  } catch {
    return false;
  }
}

function announceStartupHydrated() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(LARGE_BROWSER_STORAGE_HYDRATED_EVENT));
  notifyCloudDataUpdated([SYNC_STORAGE_KEYS.books]);
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return databasePromise;
}

async function putLargeValue(key: string, value: string): Promise<boolean> {
  const database = await openDatabase();
  if (!database) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).put(value, key);
      let settled = false;
      const finish = (saved: boolean) => {
        if (settled) return;
        settled = true;
        resolve(saved);
      };
      transaction.oncomplete = () => finish(true);
      transaction.onerror = () => finish(false);
      transaction.onabort = () => finish(false);
    } catch {
      resolve(false);
    }
  });
}

async function deleteLargeValue(key: string): Promise<boolean> {
  const database = await openDatabase();
  if (!database) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).delete(key);
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      transaction.oncomplete = () => finish(true);
      transaction.onerror = () => finish(false);
      transaction.onabort = () => finish(false);
    } catch {
      resolve(false);
    }
  });
}

function trackWrite(promise: Promise<unknown>, key: string) {
  const tracked = promise.then(() => undefined, (error) => {
    failedWriteKeys.add(key);
    console.error('[Inkbound persistence] Managed storage commit failed.', { key, reason: error instanceof Error ? error.message : String(error), error });
  });
  pendingWrites.add(tracked);
  void tracked.finally(() => pendingWrites.delete(tracked));
}

async function readMatchingLargeValues(predicate: (key: string) => boolean): Promise<Array<[string, string]>> {
  const database = await openDatabase();
  if (!database) throw new Error('IndexedDB is unavailable; canonical library hydration cannot be verified.');

  return new Promise((resolve, reject) => {
    const entries: Array<[string, string]> = [];
    try {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return; // Resolve only when the read transaction commits.
        const key = String(cursor.key);
        if (predicate(key) && typeof cursor.value === 'string' && cursor.value.length > 0) entries.push([key, cursor.value]);
        cursor.continue();
      };
      transaction.oncomplete = () => resolve(entries);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB cursor read failed.'));
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB read transaction failed.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB read transaction aborted.'));
    } catch (error) {
      reject(error);
    }
  });
}

function installStorageBridge() {
  if (installed || typeof window === 'undefined' || typeof Storage === 'undefined') return;
  installed = true;

  originalGetItem = Storage.prototype.getItem;
  originalSetItem = Storage.prototype.setItem;
  originalRemoveItem = Storage.prototype.removeItem;

  Storage.prototype.getItem = function getItem(key: string): string | null {
    if (isWindowLocalStorage(this) && isManagedKey(key) && cache.has(key)) return cache.get(key) ?? null;
    return originalGetItem!.call(this, key);
  };

  Storage.prototype.setItem = function setItem(key: string, value: string): void {
    if (!isWindowLocalStorage(this) || !isManagedKey(key)) {
      originalSetItem!.call(this, key, value);
      return;
    }

    if ((startupHydrationPending || startupHydrationFailed) && isStartupKey(key)) {
      throw new Error(`Inkbound blocked a write to ${key} until canonical large-storage hydration completed.`);
    }

    const normalized = String(value);
    const previousCached = cache.get(key);
    let previousLocal: string | null = null;
    try {
      previousLocal = originalGetItem!.call(this, key);
    } catch {
      previousLocal = null;
    }

    // Keep localStorage as the synchronous write-ahead copy when the payload
    // fits, but do not require a large canonical library to fit inside the
    // browser's much smaller localStorage quota. IndexedDB is the canonical
    // large-payload backend for exactly that case.
    let localBackupWritten = false;
    try {
      originalSetItem!.call(this, key, normalized);
      localBackupWritten = originalGetItem!.call(this, key) === normalized;
    } catch {
      // Preserve the previous localStorage value if the new payload is too
      // large. The new value will commit through IndexedDB below.
    }

    cache.set(key, normalized);

    const persist = putLargeValue(key, normalized).then((saved) => {
      if (!saved && !localBackupWritten && cache.get(key) === normalized) {
        if (previousCached === undefined) cache.delete(key);
        else cache.set(key, previousCached);

        // If a browser partially changed localStorage before throwing, restore
        // the previous durable copy rather than leaving an uncertain value.
        try {
          if (previousLocal === null) originalRemoveItem!.call(window.localStorage, key);
          else originalSetItem!.call(window.localStorage, key, previousLocal);
        } catch { /* The restored cache still prevents publishing phantom state. */ }

        console.error('[Inkbound persistence] IndexedDB commit failed after localStorage rejected a managed write.', {
          key,
          payloadLength: normalized.length,
          timestamp: new Date().toISOString(),
        });
        window.dispatchEvent(new CustomEvent(LARGE_BROWSER_STORAGE_WRITE_FAILED_EVENT, {
          detail: { key },
        }));
        throw new Error(`IndexedDB failed to commit managed key ${key}.`);
      }
      if (!saved && !localBackupWritten) {
        throw new Error(`IndexedDB failed to commit managed key ${key}.`);
      }
      if (saved) failedWriteKeys.delete(key);

      if (
        saved
        && normalized.length > LOCAL_STORAGE_SOFT_LIMIT
        && localBackupWritten
        && cache.get(key) === normalized
      ) {
        try {
          if (originalGetItem!.call(window.localStorage, key) === normalized) {
            originalRemoveItem!.call(window.localStorage, key);
          }
        } catch { /* Keeping the backup is safer than deleting uncertain state. */ }
      }
    });
    trackWrite(persist, key);
  };

  Storage.prototype.removeItem = function removeItem(key: string): void {
    if (isWindowLocalStorage(this) && isManagedKey(key)) {
      if (startupHydrationPending && isStartupKey(key)) {
        throw new Error(`Inkbound blocked a removal of ${key} until canonical large-storage hydration completed.`);
      }
      cache.delete(key);
      trackWrite(deleteLargeValue(key).then((saved) => {
        if (!saved) throw new Error(`IndexedDB failed to delete managed key ${key}.`);
        failedWriteKeys.delete(key);
      }), key);
    }
    originalRemoveItem!.call(this, key);
  };

  window.addEventListener('beforeunload', (event) => {
    if (pendingWrites.size === 0) return;
    event.preventDefault();
    event.returnValue = '';
  });
}

async function migrateManagedLocalStorageValues(predicate: (key: string) => boolean) {
  for (const key of Object.keys(window.localStorage)) {
    if (!isManagedKey(key) || !predicate(key)) continue;
    try {
      const value = originalGetItem?.call(window.localStorage, key);
      if (value !== null) {
        // A localStorage copy is written synchronously before IndexedDB. If the
        // two disagree after a crash/refresh, localStorage is the newer
        // write-ahead value and must repair the stale IndexedDB/cache copy.
        if (cache.get(key) !== value) {
          cache.set(key, value);
          await putLargeValue(key, value);
        }
      }
    } catch {
      // Best effort only. Existing localStorage remains untouched.
    }
  }
}

export function getLargeBrowserStorageKeys(): string[] {
  return [...cache.keys()];
}

export function hasPendingLargeBrowserStorageWrites(): boolean {
  return pendingWrites.size > 0;
}

export function isLargeBrowserStorageHydrated(): boolean {
  return startupHydrationPromise !== null && !startupHydrationPending && !startupHydrationFailed;
}

export async function flushLargeBrowserStorage(): Promise<void> {
  while (pendingWrites.size > 0) await Promise.all([...pendingWrites]);
  if (failedWriteKeys.size > 0) {
    throw new Error(`Managed storage failed to commit: ${[...failedWriteKeys].join(', ')}`);
  }
}

export function prepareLargeBrowserStorageForStartup(): void {
  if (typeof window === 'undefined' || typeof Storage === 'undefined') return;
  startupHydrationPending = true;
  startupHydrationFailed = false;
  installStorageBridge();
}

export function hydrateLargeBrowserStorage(): Promise<void> {
  if (startupHydrationPromise) return startupHydrationPromise;
  if (typeof window === 'undefined' || typeof Storage === 'undefined') return Promise.resolve();

  installStorageBridge();
  startupHydrationPending = true;
  startupHydrationPromise = (async () => {
    {
      const startupEntries = await readMatchingLargeValues((key) => isManagedKey(key) && isStartupKey(key));
      startupEntries.forEach(([key, value]) => cache.set(key, value));
      await migrateManagedLocalStorageValues(isStartupKey);
    }
  })()
    .catch((error) => {
      startupHydrationFailed = true;
      console.error('Inkbound blocked startup because canonical large browser storage could not be restored.', error);
      throw error;
    })
    .finally(() => {
      startupHydrationPending = false;
      if (!startupHydrationFailed) announceStartupHydrated();
    });

  return startupHydrationPromise;
}

export function hydrateDeferredLargeBrowserStorage(): Promise<void> {
  if (deferredHydrationPromise) return deferredHydrationPromise;
  if (typeof window === 'undefined' || typeof Storage === 'undefined' || typeof indexedDB === 'undefined') return Promise.resolve();

  installStorageBridge();
  deferredHydrationPromise = (async () => {
    const deferredEntries = await readMatchingLargeValues((key) => isManagedKey(key) && !isStartupKey(key));
    deferredEntries.forEach(([key, value]) => {
      if (!cache.has(key)) cache.set(key, value);
    });
    await migrateManagedLocalStorageValues((key) => !isStartupKey(key));
  })().catch(() => undefined);

  return deferredHydrationPromise;
}
