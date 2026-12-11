import assert from 'node:assert/strict';
import { playStatus, playExpiryMillis, playPaidAccess, playAccountMatches } from '../functions/src/playBillingPolicy';
import { webBillingIsOpen, WEB_SUPPORT_DEVELOPER_URL, androidBillingIsSupported } from '../src/config/billingReleasePolicy';
for (const flag of [undefined, 'false', 'true', 'invalid']) {
  assert.equal(webBillingIsOpen(true, false, flag), true, 'production web must retain checkout');
  assert.equal(webBillingIsOpen(true, true, flag), false, 'native production stays closed');
  assert.equal(webBillingIsOpen(false, true, flag), false, 'native dev stays closed');
}
assert.equal(webBillingIsOpen(false, false, undefined), false);
assert.equal(webBillingIsOpen(false, false, 'false'), false);
assert.equal(webBillingIsOpen(false, false, 'true'), true);
assert.equal(new URL(WEB_SUPPORT_DEVELOPER_URL).origin, 'https://buy.stripe.com');
assert.equal(WEB_SUPPORT_DEVELOPER_URL, 'https://buy.stripe.com/8x28wI5K22g30ohgtYa7C00');
console.log('PASS: web billing persistence, native isolation, dev opt-in, canonical support URL');

assert.equal(androidBillingIsSupported('android'), true);
for (const platform of ['ios', 'web', 'native', 'unknown']) assert.equal(androidBillingIsSupported(platform), false);
const now = Date.parse('2026-12-11T00:00:00Z');
const expiry = now + 86400000;
const approved = { productId: 'inkbound_premium', offerDetails: { basePlanId: 'monthly' }, autoRenewingPlan: {}, expiryTime: new Date(expiry).toISOString() };
assert.equal(playExpiryMillis({ lineItems: [approved] }, 'inkbound_premium'), expiry);
assert.equal(playExpiryMillis({ lineItems: [{ ...approved, expiryTime: '' }] }, 'inkbound_premium'), 0);
assert.throws(() => playExpiryMillis({ lineItems: [{ ...approved, productId: 'other' }] }, 'inkbound_premium'));
assert.throws(() => playExpiryMillis({ lineItems: [{ ...approved, offerDetails: { basePlanId: 'other' } }] }, 'inkbound_premium'));
assert.throws(() => playExpiryMillis({ lineItems: [approved, approved] }, 'inkbound_premium'));
for (const state of ['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 'SUBSCRIPTION_STATE_CANCELED']) {
  assert.equal(playPaidAccess(playStatus(state), expiry, now), true);
  assert.equal(playPaidAccess(playStatus(state), now, now), false);
  assert.equal(playPaidAccess(playStatus(state), 0, now), false);
}
for (const state of ['SUBSCRIPTION_STATE_PENDING', 'SUBSCRIPTION_STATE_EXPIRED', 'SUBSCRIPTION_STATE_ON_HOLD', 'SUBSCRIPTION_STATE_PAUSED', 'UNKNOWN']) {
  assert.equal(playPaidAccess(playStatus(state), expiry, now), false);
}
assert.equal(playAccountMatches('owner', 'owner', false), true);
assert.equal(playAccountMatches('other', 'owner', true), false);
assert.equal(playAccountMatches('', 'owner', false), false);
assert.equal(playAccountMatches('', 'owner', true), true);
console.log('PASS: Play plan allowlist, expiry, state, ownership, Android-only capability');
