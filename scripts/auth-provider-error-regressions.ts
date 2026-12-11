import assert from 'node:assert/strict';
import { friendlyAuthMessage } from '../src/platform/authErrorMessage';
const fallback = 'Sign-in could not be completed.';
for (const provider of ['apple', 'google', 'email', 'generic'] as const) {
  const label = {apple: 'Sign in with Apple', google: 'Google sign-in', email: 'Email sign-in', generic: 'Sign-in'}[provider];
  for (const err of [new Error('Canceled'), {code: 'ERROR_WEB_CONTEXT_CANCELED'}, {message: 'The operation was cancelled'}]) {
    assert.equal(friendlyAuthMessage(err, fallback, provider), label + ' was canceled.');
  }
  assert.equal(friendlyAuthMessage({code:'auth/popup-closed-by-user'}, fallback, provider), label + ' was closed before it finished.');
}
assert.match(friendlyAuthMessage({code:'auth/invalid-credential'}, fallback, 'apple'), /Apple.*credentials/);
assert.equal(friendlyAuthMessage({code:'auth/invalid-credential'}, fallback, 'email'), 'The email or password is incorrect.');
assert.match(friendlyAuthMessage({code:'inkbound/native-google-timeout'}, fallback, 'google'), /Google sign-in did not return control/);
assert.equal(friendlyAuthMessage({code:'inkbound/native-google-timeout'}, fallback, 'apple'), fallback);
assert.equal(friendlyAuthMessage(new Error('10:'), fallback, 'apple'), fallback);
assert.match(friendlyAuthMessage(new Error('10:'), fallback, 'google'), /Google sign-in is not available/);
assert.match(friendlyAuthMessage({message:'network unavailable'}, fallback, 'apple'), /Apple/);
console.log('PASS: provider-specific cancellation, popup, credential, timeout and network messages');
