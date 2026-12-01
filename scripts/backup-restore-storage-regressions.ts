import assert from 'node:assert/strict';
import {
  commitRuntimeStorageBatch,
  configureRuntimeStorage,
  getRuntimeStorage,
  INKBOUND_LOCAL_DATA_CHANGED_EVENT,
  INKBOUND_RUNTIME_STORAGE_REFRESH_EVENT,
  recoverRuntimeStorageBatch,
  RUNTIME_STORAGE_JOURNAL_KEY,
  RuntimeStorageRecoveryRequiredError,
  writeRuntimeJsonBatch,
  type RuntimeStorageAdapter,
  type RuntimeStorageBatchEntry,
} from '../src/platform/runtimeStorage';

const BOOKS = 'inkbound_books';
const SESSIONS = 'inkbound_sessions';
const THEME = 'inkbound_theme';
const EXTRA = 'inkbound_test_auxiliary';
const BASE = new Map<string, string>([
  [BOOKS, '[{"id":"before-book","dateFinished":"2026-10-29"}]'],
  [SESSIONS, '[{"id":"before-session","bookId":"before-book"}]'],
  [THEME, 'dark'],
  [EXTRA, '"preserve this unrelated value"'],
]);
const NEXT_BOOKS = '[{"id":"restored-book","dateFinished":"2026-08-17"}]';
const NEXT_SESSIONS = '[{"id":"restored-session","bookId":"restored-book"}]';

interface Mutation { kind: 'set' | 'remove'; key: string; value: string | null }

/** The working copy can change before flush; only durable survives restart. */
class TestStorage implements RuntimeStorageAdapter {
  current: Map<string, string>;
  durable: Map<string, string>;
  writes: Mutation[] = [];
  flushCount = 0;
  beforeSet?: (key: string, value: string) => void;
  beforeRemove?: (key: string) => void;
  beforeFlush?: (number: number) => void | Promise<void>;
  afterFlush?: (number: number) => void;

  constructor(initial: Map<string, string> = BASE) {
    this.current = new Map(initial);
    this.durable = new Map(initial);
  }

  getItem(key: string) { return this.current.get(key) ?? null; }
  getAllKeys() { return [...this.current.keys()]; }
  setItem(key: string, value: string) {
    this.writes.push({ kind: 'set', key, value });
    this.beforeSet?.(key, value);
    this.current.set(key, value);
  }
  removeItem(key: string) {
    this.writes.push({ kind: 'remove', key, value: null });
    this.beforeRemove?.(key);
    this.current.delete(key);
  }
  async flush() {
    const number = ++this.flushCount;
    await this.beforeFlush?.(number);
    this.durable = new Map(this.current);
    this.afterFlush?.(number);
  }
  restart() { this.current = new Map(this.durable); }
}

const previousAdapter = getRuntimeStorage();
const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
const customEventDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'CustomEvent');
const target = new EventTarget();
Object.defineProperty(globalThis, 'window', { configurable: true, value: target });
if (typeof CustomEvent === 'undefined') {
  class TestCustomEvent<T> extends Event {
    readonly detail: T;
    constructor(type: string, init: CustomEventInit<T>) {
      super(type);
      this.detail = init.detail as T;
    }
  }
  Object.defineProperty(globalThis, 'CustomEvent', { configurable: true, value: TestCustomEvent });
}

interface ObservedEvent {
  type: string;
  detail: { key?: string; keys?: string[]; trustedReaderIntent?: boolean; explicitDeleteIds?: string[] };
  current: Map<string, string>;
  durable: Map<string, string>;
}
let store: TestStorage;
let events: ObservedEvent[] = [];
const recordEvent = (event: Event) => {
  events.push({
    type: event.type,
    detail: (event as CustomEvent).detail,
    current: new Map(store.current),
    durable: new Map(store.durable),
  });
};
target.addEventListener(INKBOUND_LOCAL_DATA_CHANGED_EVENT, recordEvent);
target.addEventListener(INKBOUND_RUNTIME_STORAGE_REFRESH_EVENT, recordEvent);

const entries = (): RuntimeStorageBatchEntry[] => [
  { key: BOOKS, value: NEXT_BOOKS, explicitDeleteIds: ['before-book'] },
  { key: SESSIONS, value: NEXT_SESSIONS, explicitDeleteIds: ['before-session'] },
  { key: THEME, value: 'light' },
];

function expectedState(changes = entries()): Map<string, string> {
  const expected = new Map(BASE);
  for (const entry of changes) {
    if (entry.value === null) expected.delete(entry.key);
    else expected.set(entry.key, entry.value);
  }
  return expected;
}

function sameState(actual: Map<string, string>, expected: Map<string, string>) {
  assert.deepEqual([...actual].sort(([left], [right]) => left.localeCompare(right)), [...expected].sort(([left], [right]) => left.localeCompare(right)));
}

function prepareJournal(phase: 'prepared' | 'committed', changes = entries()) {
  return JSON.stringify({
    version: 1,
    phase,
    entries: changes.map((entry) => ({ ...entry, previous: BASE.get(entry.key) ?? null })),
  });
}

let passed = 0;
async function check(name: string, run: () => void | Promise<void>) {
  store = new TestStorage();
  events = [];
  configureRuntimeStorage(store);
  await run();
  passed += 1;
  console.log(`PASS ${name}`);
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

try {
  await check('commits books, sessions, raw theme and explicit removal as one verified result', async () => {
    const changes = [...entries(), { key: EXTRA, value: null }];
    await commitRuntimeStorageBatch(changes);
    sameState(store.current, expectedState(changes));
    sameState(store.durable, expectedState(changes));
    assert.equal(store.getItem(THEME), 'light'); // Theme is raw text, not a JSON string.
    assert.equal(store.getItem(RUNTIME_STORAGE_JOURNAL_KEY), null);
    assert.equal(events.filter((event) => event.type === INKBOUND_LOCAL_DATA_CHANGED_EVENT).length, changes.length);
    const bookEvent = events.find((event) => event.detail.keys?.[0] === BOOKS)!;
    assert.equal(bookEvent.detail.trustedReaderIntent, true);
    assert.deepEqual(bookEvent.detail.explicitDeleteIds, ['before-book']);
    for (const event of events) {
      sameState(event.current, expectedState(changes));
      sameState(event.durable, expectedState(changes));
    }
    store.restart();
    sameState(store.current, expectedState(changes));
  });

  await check('publishes no mutation or refresh until the commit marker is durable', async () => {
    const arrived = [deferred(), deferred(), deferred()];
    const release = [deferred(), deferred(), deferred()];
    store.beforeFlush = async (number) => {
      if (number <= 3) {
        arrived[number - 1].resolve();
        await release[number - 1].promise;
      }
    };
    const operation = commitRuntimeStorageBatch(entries());
    for (let stage = 0; stage < 3; stage += 1) {
      await arrived[stage].promise;
      assert.deepEqual(events, []);
      if (stage === 0) sameState(store.durable, BASE);
      if (stage === 2) assert.equal(JSON.parse(store.durable.get(RUNTIME_STORAGE_JOURNAL_KEY)!).phase, 'prepared');
      release[stage].resolve();
    }
    await operation;
    assert.equal(events.length, 6);
    for (const event of events) sameState(event.durable, expectedState());
  });

  await check('notify false leaves publication to the canonical restore coordinator', async () => {
    await commitRuntimeStorageBatch(entries(), { notify: false });
    sameState(store.durable, expectedState());
    assert.deepEqual(events, []);
  });

  await check('a synchronous partial write failure restores every original value', async () => {
    let failOnce = true;
    store.beforeSet = (key, value) => {
      if (key === SESSIONS && value === NEXT_SESSIONS && failOnce) {
        failOnce = false;
        throw new Error('Injected session write failure');
      }
    };
    await assert.rejects(commitRuntimeStorageBatch(entries()), /Injected session write failure/);
    sameState(store.current, BASE);
    sameState(store.durable, BASE);
    assert.deepEqual(events, []);
  });

  await check('late durable-storage failure rolls back already accepted working-copy writes', async () => {
    store.beforeFlush = (number) => {
      if (number === 2) {
        // A backend may have committed one key before reporting failure.
        store.durable.set(BOOKS, NEXT_BOOKS);
        throw new Error('Injected durable session failure');
      }
    };
    await assert.rejects(commitRuntimeStorageBatch(entries()), /Injected durable session failure/);
    sameState(store.current, BASE);
    sameState(store.durable, BASE);
    assert.deepEqual(events, []);
    store.restart();
    sameState(store.current, BASE);
  });

  await check('a failed durable commit marker cannot expose a successful restore', async () => {
    store.beforeFlush = (number) => {
      if (number === 3) throw new Error('Injected marker failure');
    };
    await assert.rejects(commitRuntimeStorageBatch(entries()), /Injected marker failure/);
    sameState(store.current, BASE);
    sameState(store.durable, BASE);
    assert.deepEqual(events, []);
  });

  await check('a partially durable commit marker is rearmed before a failed rollback', async () => {
    let markerFailed = false;
    store.beforeFlush = (number) => {
      if (number === 3) {
        // localStorage may already have saved the marker while IndexedDB fails.
        store.durable = new Map(store.current);
        markerFailed = true;
        throw new Error('Injected partially durable commit marker');
      }
    };
    store.beforeSet = (key, value) => {
      if (markerFailed && key === BOOKS && value === BASE.get(BOOKS)) {
        throw new Error('Injected rollback interruption after commit marker');
      }
    };
    await assert.rejects(commitRuntimeStorageBatch(entries()), RuntimeStorageRecoveryRequiredError);
    assert.equal(JSON.parse(store.durable.get(RUNTIME_STORAGE_JOURNAL_KEY)!).phase, 'prepared');
    assert.deepEqual(events, []);
    store.beforeSet = undefined;
    store.beforeFlush = undefined;
    store.restart();
    assert.equal(await recoverRuntimeStorageBatch(), true);
    sameState(store.durable, BASE);
  });

  await check('a failed journal prepare never starts canonical record writes', async () => {
    store.beforeFlush = (number) => {
      if (number === 1) throw new Error('Injected journal prepare failure');
    };
    await assert.rejects(commitRuntimeStorageBatch(entries()), /Injected journal prepare failure/);
    sameState(store.current, BASE);
    sameState(store.durable, BASE);
    assert.equal(store.writes.filter((write) => write.key !== RUNTIME_STORAGE_JOURNAL_KEY).length, 0);
    assert.deepEqual(events, []);
  });

  await check('a changed prewrite snapshot is preserved without writing or rolling back canonical records', async () => {
    const concurrentBooks = '[{"id":"new-local-edit","dateFinished":"2026-11-01"}]';
    store.afterFlush = (number) => {
      if (number === 1) {
        // Simulate an external write during the asynchronous journal flush.
        store.current.set(BOOKS, concurrentBooks);
        store.durable.set(BOOKS, concurrentBooks);
      }
    };
    await assert.rejects(commitRuntimeStorageBatch(entries(), {
      verifyBeforeWrite: () => { throw new Error('The library changed after preview'); },
    }), /library changed after preview/);
    const expected = new Map(BASE).set(BOOKS, concurrentBooks);
    sameState(store.current, expected);
    sameState(store.durable, expected);
    assert.equal(store.writes.filter((write) => write.key !== RUNTIME_STORAGE_JOURNAL_KEY).length, 0);
    assert.deepEqual(events, []);
  });

  await check('startup rolls back an interrupted prepared journal before exposing data', async () => {
    const changes = [...entries(), { key: 'inkbound_new_preference', value: '"new"' }];
    store.durable.set(RUNTIME_STORAGE_JOURNAL_KEY, prepareJournal('prepared', changes));
    store.durable.set(BOOKS, NEXT_BOOKS);
    store.durable.set('inkbound_new_preference', '"new"');
    store.restart();
    assert.equal(await recoverRuntimeStorageBatch(), true);
    sameState(store.current, BASE);
    sameState(store.durable, BASE);
    assert.deepEqual(events, []);
    assert.equal(await recoverRuntimeStorageBatch(), false);
  });

  await check('startup cleans a committed journal without undoing its restored records', async () => {
    store.durable = expectedState();
    store.durable.set(RUNTIME_STORAGE_JOURNAL_KEY, prepareJournal('committed'));
    store.restart();
    assert.equal(await recoverRuntimeStorageBatch(), false);
    sameState(store.current, expectedState());
    sameState(store.durable, expectedState());
    assert.deepEqual(events, []);
  });

  await check('cleanup failure after commit retains a committed recovery record and never rolls back', async () => {
    let failOnce = true;
    store.beforeRemove = (key) => {
      if (key === RUNTIME_STORAGE_JOURNAL_KEY && failOnce) {
        failOnce = false;
        throw new Error('Injected journal cleanup failure');
      }
    };
    const previousWarn = console.warn;
    try {
      console.warn = () => undefined;
      await commitRuntimeStorageBatch(entries());
    } finally { console.warn = previousWarn; }
    assert.equal(JSON.parse(store.durable.get(RUNTIME_STORAGE_JOURNAL_KEY)!).phase, 'committed');
    assert.equal(store.durable.get(BOOKS), NEXT_BOOKS);
    assert.equal(store.durable.get(SESSIONS), NEXT_SESSIONS);
    assert.equal(events.length, 6);
    store.restart();
    assert.equal(await recoverRuntimeStorageBatch(), false);
    sameState(store.durable, expectedState());
  });

  await check('irrecoverable rollback retains the prepared journal so startup can retry', async () => {
    let dataWriteFailed = false;
    store.beforeSet = (key, value) => {
      if (key === SESSIONS && value === NEXT_SESSIONS) {
        dataWriteFailed = true;
        throw new Error('Injected failed session write');
      }
      if (key === BOOKS && value === BASE.get(BOOKS) && dataWriteFailed) {
        throw new Error('Injected rollback failure');
      }
    };
    await assert.rejects(commitRuntimeStorageBatch(entries()), RuntimeStorageRecoveryRequiredError);
    assert.equal(JSON.parse(store.getItem(RUNTIME_STORAGE_JOURNAL_KEY)!).phase, 'prepared');
    assert.equal(JSON.parse(store.durable.get(RUNTIME_STORAGE_JOURNAL_KEY)!).phase, 'prepared');
    assert.deepEqual(events, []);
    store.beforeSet = undefined;
    store.restart();
    assert.equal(await recoverRuntimeStorageBatch(), true);
    sameState(store.current, BASE);
    sameState(store.durable, BASE);
  });

  await check('duplicate or reserved batch keys fail before any write', async () => {
    await assert.rejects(commitRuntimeStorageBatch([{ key: BOOKS, value: '[]' }, { key: BOOKS, value: '[]' }]), /repeated/);
    await assert.rejects(commitRuntimeStorageBatch([{ key: RUNTIME_STORAGE_JOURNAL_KEY, value: '[]' }]), /Invalid/);
    await assert.rejects(commitRuntimeStorageBatch([{ key: 'unrelated-app-data', value: '[]' }]), /Invalid/);
    sameState(store.current, BASE);
    sameState(store.durable, BASE);
    assert.deepEqual(store.writes, []);
    assert.deepEqual(events, []);
  });

  await check('an unfinished journal blocks a new restore until recovery completes', async () => {
    const journal = prepareJournal('prepared');
    store.current.set(RUNTIME_STORAGE_JOURNAL_KEY, journal);
    store.durable.set(RUNTIME_STORAGE_JOURNAL_KEY, journal);
    await assert.rejects(commitRuntimeStorageBatch(entries()), RuntimeStorageRecoveryRequiredError);
    assert.deepEqual(store.writes, []);
    assert.deepEqual(events, []);
    await recoverRuntimeStorageBatch();
    sameState(store.durable, BASE);
  });

  await check('invalid recovery journal is preserved and cannot mutate account data', async () => {
    const journal = JSON.stringify({ version: 1, phase: 'prepared', entries: [{ key: BOOKS, previous: '[]', value: '{}' }, { key: BOOKS, previous: null, value: '[]' }] });
    store.current.set(RUNTIME_STORAGE_JOURNAL_KEY, journal);
    await assert.rejects(recoverRuntimeStorageBatch(), RuntimeStorageRecoveryRequiredError);
    assert.equal(store.getItem(RUNTIME_STORAGE_JOURNAL_KEY), journal);
    assert.equal(store.getItem(BOOKS), BASE.get(BOOKS));
    assert.deepEqual(store.writes, []);
    assert.deepEqual(events, []);
  });

  await check('no-op batches perform no writes and JSON batches preserve serialization', async () => {
    await commitRuntimeStorageBatch([{ key: BOOKS, value: BASE.get(BOOKS)! }]);
    assert.deepEqual(store.writes, []);
    assert.deepEqual(events, []);
    await writeRuntimeJsonBatch([{ key: BOOKS, value: [{ id: 'json-book', dateFinished: '2026-01-05' }] }]);
    assert.deepEqual(JSON.parse(store.getItem(BOOKS)!), [{ id: 'json-book', dateFinished: '2026-01-05' }]);
    sameState(store.current, store.durable);
  });

  console.log(`Passed ${passed} backup restore storage regression checks.`);
} finally {
  configureRuntimeStorage(previousAdapter);
  if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
  else Reflect.deleteProperty(globalThis, 'window');
  if (customEventDescriptor) Object.defineProperty(globalThis, 'CustomEvent', customEventDescriptor);
  else Reflect.deleteProperty(globalThis, 'CustomEvent');
}
