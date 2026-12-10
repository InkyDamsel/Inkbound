import assert from 'node:assert/strict';
import { createNativeGoogleCredentialRequest } from '../src/platform/nativeGoogleCredentialRequest';

async function main() {
  const token = { credential: { idToken: 'synthetic-test-only' } };
  const success = createNativeGoogleCredentialRequest(async () => token, 100);
  assert.equal(await success(), token);
  assert.equal(await success(), token);
  const canceled = new Error('Sign in canceled');
  let attempts = 0;
  const retry = createNativeGoogleCredentialRequest(async () => {
    if (++attempts === 1) throw canceled;
    return token;
  }, 100);
  await assert.rejects(retry(), e => e === canceled);
  assert.equal(await retry(), token);
  let resolve!: (value: typeof token) => void;
  let calls = 0;
  const stalled = createNativeGoogleCredentialRequest(() => {
    calls++;
    return new Promise<typeof token>(r => { resolve = r; });
  }, 10);
  const first = stalled();
  await assert.rejects(stalled(), { code: 'inkbound/native-google-pending' });
  await assert.rejects(first, { code: 'inkbound/native-google-timeout' });
  await assert.rejects(stalled(), { code: 'inkbound/native-google-pending' });
  assert.equal(calls, 1);
  // Late resolution cannot resolve an already rejected caller. Only after
  // settlement may the next explicit request reach the plugin.
  resolve(token);
  await Promise.resolve();
  await Promise.resolve();
  const next = stalled();
  await Promise.resolve();
  resolve(token);
  assert.equal(await next, token);
  assert.equal(calls, 2);
  let fails = true;
  const syncThrow = createNativeGoogleCredentialRequest(() => {
    if (fails) { fails = false; throw new Error('synthetic failure'); }
    return Promise.resolve(token);
  }, 100);
  await assert.rejects(syncThrow(), /synthetic failure/);
  assert.equal(await syncThrow(), token);
  console.log('PASS: 12 Android native Google request guard assertions');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
