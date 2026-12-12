import assert from 'node:assert/strict';
import { createNativeGoogleCredentialRequest } from '../src/platform/nativeGoogleCredentialRequest';
import { androidGoogleAuthFailure } from '../src/platform/androidGoogleAuthDiagnostics';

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

  // Reproduces the evidence limitation on 30.0.15: Google Credential Manager
  // and Firebase are separate stages, but the old UI collapsed both into
  // "check your internet". Diagnostics must identify the stage without
  // showing raw provider errors or credential material.
  const credentialFailure = androidGoogleAuthFailure('credential', {
    code: 'CREDENTIAL_NOT_AVAILABLE',
    message: 'private user@gmail.com JWT: sensitive-test-token',
  });
  assert.equal(credentialFailure.code, 'inkbound/android-google-credential-unavailable');
  assert.match(credentialFailure.message, /IG-C-UNAVAILABLE/);
  assert.doesNotMatch(credentialFailure.message, /gmail|sensitive-test-token|private/);

  const firebaseNetwork = androidGoogleAuthFailure('firebase', Object.assign(
    new Error('Firebase network failed with secret sensitive-test-token'),
    { code: 'auth/network-request-failed' },
  ));
  assert.equal(firebaseNetwork.code, 'inkbound/android-google-firebase-network');
  assert.match(firebaseNetwork.message, /IG-F-NETWORK/);
  assert.match(firebaseNetwork.message, /auth\/network-request-failed/);
  assert.doesNotMatch(firebaseNetwork.message, /sensitive-test-token|secret/);

  const nativeNetwork = androidGoogleAuthFailure('credential', Object.assign(
    new Error('NETWORK_ERROR private-credential'),
    { code: 'NETWORK_ERROR' },
  ));
  assert.equal(nativeNetwork.code, 'inkbound/android-google-credential-network');
  assert.doesNotMatch(nativeNetwork.message, /private-credential/);
  assert.match(androidGoogleAuthFailure('credential', new Error('10: Developer error')).message, /IG-C-CONFIGURATION/);
  assert.equal(androidGoogleAuthFailure('credential', Object.assign(new Error('user canceled'), { code: 'SIGN_IN_CANCELED' })).code,
    'inkbound/android-google-credential-canceled');
  assert.equal(androidGoogleAuthFailure('firebase', { code: 'strange_🚀_not_safe', message: 'user@example.com' }).message.includes('strange'), false);
  console.log('PASS: stage-specific Android Google auth errors, sanitized codes, no credential leakage');
  console.log('PASS: 12 Android native Google request guard assertions');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
