import { flushLargeBrowserStorage, getLargeBrowserStorageKeys } from './largeBrowserStorage';
import { removeRuntimeMediaByPrefix } from './runtimeMediaStorage';

export interface RuntimeStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  getAllKeys(): string[];
  /** Resolve only when pending writes have reached durable storage. */
  flush?(): Promise<void>;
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

export const RUNTIME_STORAGE_JOURNAL_KEY = 'inkbound_backup_restore_journal_v1';

export interface RuntimeStorageBatchEntry {
  key: string;
  /** Raw storage representation; null is an explicitly requested removal. */
  value: string | null;
  explicitDeleteIds?: string[];
}

interface RuntimeStorageJournal {
  version: 1;
  phase: 'prepared' | 'committed';
  entries: Array<RuntimeStorageBatchEntry & { previous: string | null }>;
}

export class RuntimeStorageRecoveryRequiredError extends Error {
  constructor() {
    super('Inkbound could not finish recovering the previous library. Close and reopen the app to retry recovery. Your safety backup has been preserved.');
    this.name = 'RuntimeStorageRecoveryRequiredError';
  }
}

export async function flushRuntimeStorage(): Promise<void> {
  if (activeStorageAdapter.flush) await activeStorageAdapter.flush();
  else await flushLargeBrowserStorage();
}

function setRawVerified(adapter: RuntimeStorageAdapter, key: string, value: string | null) {
  if (value === null) adapter.removeItem(key);
  else adapter.setItem(key, value);
  if (adapter.getItem(key) !== value) throw new Error('Inkbound could not verify a saved backup value.');
}

function readStorageJournal(adapter: RuntimeStorageAdapter): RuntimeStorageJournal | null {
  const raw = adapter.getItem(RUNTIME_STORAGE_JOURNAL_KEY);
  if (raw === null) return null;
  const journal = JSON.parse(raw) as RuntimeStorageJournal;
  if (journal?.version !== 1 || !['prepared', 'committed'].includes(journal.phase)
    || !Array.isArray(journal.entries) || journal.entries.some((entry) => !entry
      || typeof entry.key !== 'string' || !entry.key.startsWith('inkbound_')
      || entry.key === RUNTIME_STORAGE_JOURNAL_KEY
      || (entry.previous !== null && typeof entry.previous !== 'string')
      || (entry.value !== null && typeof entry.value !== 'string'))
    || new Set(journal.entries.map((entry) => entry.key)).size !== journal.entries.length) {
    throw new RuntimeStorageRecoveryRequiredError();
  }
  return journal;
}

async function clearStorageJournal(adapter: RuntimeStorageAdapter) {
  setRawVerified(adapter, RUNTIME_STORAGE_JOURNAL_KEY, null);
  await flushRuntimeStorage();
}

async function rollBackStorageJournal(adapter: RuntimeStorageAdapter, journal: RuntimeStorageJournal) {
  // Attempt every entry even when one adapter operation fails. Keep the journal
  // until the entire original state is durably restored, so startup can retry.
  let failed = false;
  for (const entry of [...journal.entries].reverse()) {
    try { setRawVerified(adapter, entry.key, entry.previous); } catch { failed = true; }
  }
  try { await flushRuntimeStorage(); } catch { failed = true; }
  if (journal.entries.some((entry) => adapter.getItem(entry.key) !== entry.previous)) failed = true;
  if (failed) throw new RuntimeStorageRecoveryRequiredError();
  await clearStorageJournal(adapter);
}

/** Run after storage hydration and before mounting App or any sync bridge. */
export async function recoverRuntimeStorageBatch(): Promise<boolean> {
  const adapter = getRuntimeStorage();
  const journal = readStorageJournal(adapter);
  if (!journal) return false;
  if (journal.phase === 'prepared') await rollBackStorageJournal(adapter, journal);
  else await clearStorageJournal(adapter);
  return journal.phase === 'prepared';
}

/**
 * One canonical multi-key mutation with a durable undo journal. No listener sees
 * a success signal before both the records and the commit marker are durable.
 * A process interruption before that marker rolls back on the next startup.
 */
export async function commitRuntimeStorageBatch(
  entries: readonly RuntimeStorageBatchEntry[],
  options: { notify?: boolean; verifyBeforeWrite?: () => void; verifyBeforeCommit?: () => void } = {},
): Promise<void> {
  const adapter = getRuntimeStorage();
  if (adapter.getItem(RUNTIME_STORAGE_JOURNAL_KEY) !== null) {
    throw new RuntimeStorageRecoveryRequiredError();
  }
  const keys = new Set<string>();
  const prepared = entries.map((entry) => {
    if (!entry.key.startsWith('inkbound_') || entry.key === RUNTIME_STORAGE_JOURNAL_KEY || keys.has(entry.key)) {
      throw new Error('Invalid or repeated backup storage key.');
    }
    keys.add(entry.key);
    return { ...entry, previous: adapter.getItem(entry.key) };
  }).filter((entry) => entry.previous !== entry.value);
  if (!prepared.length) return;
  const journal: RuntimeStorageJournal = { version: 1, phase: 'prepared', entries: prepared };
  let journalPrepared = false;
  let canonicalWritesStarted = false;
  let commitMarkerAttempted = false;
  try {
    setRawVerified(adapter, RUNTIME_STORAGE_JOURNAL_KEY, JSON.stringify(journal));
    await flushRuntimeStorage();
    journalPrepared = true;
    options.verifyBeforeWrite?.();
    canonicalWritesStarted = true;
    for (const entry of prepared) setRawVerified(adapter, entry.key, entry.value);
    await flushRuntimeStorage();
    for (const entry of prepared) {
      if (adapter.getItem(entry.key) !== entry.value) throw new Error('Backup save verification failed.');
    }
    options.verifyBeforeCommit?.();
    commitMarkerAttempted = true;
    setRawVerified(adapter, RUNTIME_STORAGE_JOURNAL_KEY, JSON.stringify({ ...journal, phase: 'committed' }));
    await flushRuntimeStorage();
    options.verifyBeforeCommit?.();
  } catch (error) {
    if (commitMarkerAttempted) {
      // The adapter may have persisted 'committed' before its flush failed.
      // Re-arm recovery durably BEFORE rolling back any canonical entry.
      try {
        setRawVerified(adapter, RUNTIME_STORAGE_JOURNAL_KEY, JSON.stringify(journal));
        await flushRuntimeStorage();
      } catch { throw new RuntimeStorageRecoveryRequiredError(); }
    }
    if (journalPrepared && canonicalWritesStarted) await rollBackStorageJournal(adapter, journal);
    else {
      // No canonical entries have been touched. A failed journal save cannot
      // authorize a restore; cleanup is best effort and startup remains gated.
      try { await clearStorageJournal(adapter); } catch { throw new RuntimeStorageRecoveryRequiredError(); }
    }
    throw error;
  }
  // A committed marker is sufficient for crash recovery. Cleanup failure must
  // never roll back a successfully committed restore or report it as partial.
  try { await clearStorageJournal(adapter); } catch (error) {
    console.warn('[Inkbound persistence] Committed restore journal cleanup will retry on startup.', error);
  }
  if (options.notify !== false) {
    for (const entry of prepared) {
      notifyLocalRuntimeMutation(entry.key, true, entry.explicitDeleteIds);
      notifyRuntimeStorageChanged(entry.key);
    }
  }
}

export async function writeRuntimeJsonBatch(entries: readonly {
  key: string;
  value: unknown;
  explicitDeleteIds?: string[];
}[]): Promise<void> {
  await commitRuntimeStorageBatch(entries.map((entry) => {
    const value = JSON.stringify(entry.value);
    if (value === undefined) throw new Error('Invalid backup value.');
    return { ...entry, value };
  }));
}

