import assert from 'node:assert/strict';
import { CatalogRequestTimeout, requestProtectedCatalog, requireCatalogResponse } from '../src/features/book-search/data/catalogRequestDeadline';

async function verify() {
  const valid = { groups: [{ key: 'stephen-king' }], totalItems: 1 };
  assert.deepEqual(await requireCatalogResponse('Google Books', Promise.resolve(valid), 50), valid,
    'A successful provider response must be returned intact.');

  const rejected = new Error('functions/permission-denied: App Check failed');
  await assert.rejects(
    requireCatalogResponse('Google Books', Promise.reject(rejected), 50),
    (error: unknown) => error === rejected,
    'A protected-call rejection must retain its original error.',
  );

  await assert.rejects(
    requireCatalogResponse('Google Books', new Promise<never>(() => {}), 5),
    (error: unknown) => error instanceof CatalogRequestTimeout && error.message.includes('Google Books'),
    'A timeout must reject, not fabricate a successful empty catalog.',
  );

  let resolveLate!: (value: number) => void;
  const late = new Promise<number>((resolve) => { resolveLate = resolve; });
  const pending = requireCatalogResponse('Author page', late, 5);
  await assert.rejects(pending, CatalogRequestTimeout,
    'A failed author page must not silently terminate pagination.');
  resolveLate(40);
  await Promise.resolve();

  const authError = Object.assign(new Error('Rejected authentication'), { code: 'functions/unauthenticated' });
  const calls: string[] = [];
  const result = await requestProtectedCatalog({
    native: true, deadlineMs: 500,
    verifyNative: async (force) => { calls.push('verify:' + force); },
    invoke: async () => {
      calls.push('invoke');
      if (calls.filter((call) => call === 'invoke').length === 1) throw authError;
      return valid;
    },
  });
  assert.deepEqual(result, valid);
  assert.deepEqual(calls, ['verify:false', 'invoke', 'verify:true', 'invoke']);
  let attempts = 0;
  await assert.rejects(requestProtectedCatalog({
    native: true, deadlineMs: 500, verifyNative: async () => {},
    invoke: async () => { attempts++; throw authError; },
  }), (error: unknown) => error === authError);
  assert.equal(attempts, 2, 'Repeated auth rejection must stop after one retry.');
  for (const code of ['functions/permission-denied', 'functions/resource-exhausted', 'functions/unavailable']) {
    let refreshes = 0;
    const error = Object.assign(new Error(code), { code });
    await assert.rejects(requestProtectedCatalog({
      native: true, deadlineMs: 500, verifyNative: async (force) => { if (force) refreshes++; },
      invoke: async () => { throw error; },
    }), (caught: unknown) => caught === error);
    assert.equal(refreshes, 0, 'Non-auth errors must not refresh or retry.');
  }
  const abort = new AbortController();
  await assert.rejects(requestProtectedCatalog({
    native: true, deadlineMs: 500, signal: abort.signal,
    verifyNative: async (force) => { assert.equal(force, false); },
    invoke: async () => { abort.abort(); throw authError; },
  }), (error: unknown) => error instanceof DOMException && error.name === 'AbortError');
  await assert.rejects(requestProtectedCatalog({
    native: true, deadlineMs: 15,
    verifyNative: async () => new Promise<never>(() => {}),
    invoke: async () => { throw new Error('Must not invoke after failed verification'); },
  }), CatalogRequestTimeout);
  await assert.rejects(requestProtectedCatalog({
    native: true, deadlineMs: 15, verifyNative: async () => {},
    invoke: async () => new Promise<never>(() => {}),
  }), CatalogRequestTimeout);
  assert.deepEqual(await requestProtectedCatalog({
    native: false, deadlineMs: 500,
    verifyNative: async () => { throw new Error('Web must not use native preflight'); },
    invoke: async () => valid,
  }), valid);
  console.log('Catalog deadline and protected request behavioral regressions passed.');
}

void verify().catch((error) => { console.error(error); process.exitCode = 1; });
