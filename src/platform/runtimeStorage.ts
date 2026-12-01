import { getLargeBrowserStorageKeys } from './largeBrowserStorage';
import { removeRuntimeMediaByPrefix } from './runtimeMediaStorage';

export interface RuntimeStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  getAllKeys(): string[];
}

export const INKBOUND_RUNTIME_STORAGE_REFRESH_EVENT = 'inkbound:runtime-storage-refresh';
export const INKBOUND_LOCAL_DATA_CHANGED_EVENT = 'inkbound:local-data-changed';

const browserStorageAdapter: RuntimeStorageAdapter = {
  getItem: (key) => {
    if (typeof window === 'undefined') return null;
    return window.localStorage.getItem(key);
  },
  setItem: (key, value) => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(key, value);
  },
  removeItem: (key) => {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(key);
  },
  getAllKeys: () => {
    if (typeof window === 'undefined') return [];
    return [...new Set([...Object.keys(window.localStorage), ...getLargeBrowserStorageKeys()])];
  },
};

let activeStorageAdapter: RuntimeStorageAdapter = browserStorageAdapter;

/**
 * Single runtime-storage boundary for Inkbound UI preferences and local caches.
 *
 * The web build currently uses localStorage. A native shell can install an
 * adapter backed by its durable preferences/database layer during bootstrap
 * without changing feature components or hooks.
 */
export function configureRuntimeStorage(adapter: RuntimeStorageAdapter) {
  activeStorageAdapter = adapter;
}

export function getRuntimeStorage(): RuntimeStorageAdapter {
  return activeStorageAdapter;
}

/**
 * Use after an external source (for example cloud reconciliation) changes a
 * runtime value behind a mounted usePersistentState hook. Local hook mutations
 * do not need this signal because React state is already updated directly.
 */
export function notifyRuntimeStorageChanged(key: string) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(INKBOUND_RUNTIME_STORAGE_REFRESH_EVENT, { detail: { key } }));
}

function notifyLocalRuntimeMutation(key: string, trustedReaderIntent = false, explicitDeleteIds?: string[]) {
  if (typeof window === 'undefined') return;
  // Auxiliary account sync also listens to the canonical local-data event. Emit
  // it from the runtime-storage boundary so web localStorage and Android native
  // storage behave the same way. Canonical storage already has a debounced web
  // signal; duplicate canonical notifications are harmless because persistence
  // fingerprints remove no-op work, while auxiliary values now sync immediately
  // instead of waiting for the 30-second fallback poll.
  window.dispatchEvent(new CustomEvent(INKBOUND_LOCAL_DATA_CHANGED_EVENT, {
    detail: { keys: [key], trustedReaderIntent, explicitDeleteIds },
  }));
}

export function readRuntimeJson<T>(key: string, fallback: T): T {
  try {
    const stored = activeStorageAdapter.getItem(key);
    return stored === null ? fallback : (JSON.parse(stored) as T);
  } catch {
    return fallback;
  }
}

export function writeRuntimeJson(
  key: string,
  value: unknown,
  options?: { trustedReaderIntent?: boolean; explicitDeleteIds?: string[] },
): boolean {
  let serialized = '';
  try {
    serialized = JSON.stringify(value);
    if (activeStorageAdapter.getItem(key) === serialized) return true;
    activeStorageAdapter.setItem(key, serialized);
    notifyLocalRuntimeMutation(key, options?.trustedReaderIntent === true, options?.explicitDeleteIds);
    return true;
  } catch (error) {
    console.error('[Inkbound persistence] Runtime JSON write failed.', {
      operation: 'writeRuntimeJson',
      key,
      backend: activeStorageAdapter === browserStorageAdapter ? 'browser-storage' : 'configured-runtime-adapter',
      payloadBytes: serialized ? new Blob([serialized]).size : 0,
      timestamp: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export function writeRuntimeValue(key: string, value: string): boolean {
  try {
    if (activeStorageAdapter.getItem(key) === value) return true;
    activeStorageAdapter.setItem(key, value);
    notifyLocalRuntimeMutation(key);
    return true;
  } catch (error) {
    console.error('[Inkbound persistence] Runtime value write failed.', {
      operation: 'writeRuntimeValue',
      key,
      backend: activeStorageAdapter === browserStorageAdapter ? 'browser-storage' : 'configured-runtime-adapter',
      payloadBytes: new Blob([value]).size,
      timestamp: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export function readRuntimeValue(key: string): string | null {
  try {
    return activeStorageAdapter.getItem(key);
  } catch {
    return null;
  }
}

export function removeRuntimeValue(key: string): boolean {
  try {
    if (activeStorageAdapter.getItem(key) === null) return true;
    activeStorageAdapter.removeItem(key);
    notifyLocalRuntimeMutation(key);
    return true;
  } catch {
    return false;
  }
}

export function removeRuntimeValuesByPrefix(prefix: string): number {
  let removed = 0;
  try {
    activeStorageAdapter.getAllKeys()
      .filter((key) => key.startsWith(prefix))
      .forEach((key) => {
        activeStorageAdapter.removeItem(key);
        removed += 1;
      });

    // A full Inkbound device wipe also owns large media blobs. This module is
    // already part of the app runtime for photo/profile media, so importing it
    // statically avoids a misleading split-chunk warning without increasing the
    // effective startup graph.
    if (prefix === 'inkbound_') {
      void Promise.all([
        removeRuntimeMediaByPrefix('photo-memory:'),
        removeRuntimeMediaByPrefix('profile-media:'),
      ]);
    }
  } catch {
    return removed;
  }
  return removed;
}

/** Apply a prepared batch before publishing mutation events. Roll back synchronous
 * adapter failures; this is not a durable transaction across process termination. */
export function writeRuntimeJsonBatch(entries: readonly {
  key: string;
  value: unknown;
  explicitDeleteIds?: string[];
}[]): void {
  const adapter = getRuntimeStorage();
  const keys = new Set<string>();
  const prepared = entries.map(entry => {
    if (keys.has(entry.key)) throw new Error('Duplicate restore storage key.');
    keys.add(entry.key);
    const serialized = JSON.stringify(entry.value);
    if (serialized === undefined) throw new Error('Invalid restore value.');
    return { ...entry, serialized, previous: adapter.getItem(entry.key) };
  }).filter(entry => entry.previous !== entry.serialized);
  const attempted: typeof prepared = [];
  try {
    for (const entry of prepared) {
      attempted.push(entry);
      adapter.setItem(entry.key, entry.serialized);
      if (adapter.getItem(entry.key) !== entry.serialized) throw new Error('Restore write verification failed.');
    }
  } catch (error) {
    const failures: string[] = [];
    for (const entry of attempted.reverse()) {
      try {
        if (entry.previous === null) adapter.removeItem(entry.key);
        else adapter.setItem(entry.key, entry.previous);
        if (adapter.getItem(entry.key) !== entry.previous) failures.push(entry.key);
      } catch { failures.push(entry.key); }
    }
    if (failures.length) throw new Error('Restore rollback failed for: ' + failures.join(', '));
    throw error;
  }
  for (const entry of prepared) {
    notifyLocalRuntimeMutation(entry.key, true, entry.explicitDeleteIds);
    notifyRuntimeStorageChanged(entry.key);
  }
}
