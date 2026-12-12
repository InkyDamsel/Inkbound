import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { playStatus, playExpiryMillis, playPaidAccess, playAccountMatches, playCheckoutAllowed } from '../functions/src/playBillingPolicy';
import { webBillingIsOpen, WEB_SUPPORT_DEVELOPER_URL, androidBillingIsSupported, iosBillingIsSupported } from '../src/config/billingReleasePolicy';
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
assert.equal(iosBillingIsSupported('ios'), true);
for (const platform of ['android', 'web', 'native', 'unknown']) assert.equal(iosBillingIsSupported(platform), false);
const now = Date.parse('2026-12-11T00:00:00Z');
const expiry = now + 86400000;
const approved = { productId: 'inkbound_premium', offerDetails: { basePlanId: 'monthly' }, autoRenewingPlan: {}, expiryTime: new Date(expiry).toISOString() };
assert.equal(playExpiryMillis({ lineItems: [approved] }, 'inkbound_premium'), expiry);
for (const expiryTime of [undefined, null, '', 'not-a-date', 0, '1970-01-01T00:00:00Z']) {
  assert.throws(
    () => playExpiryMillis({ lineItems: [{ ...approved, expiryTime }] }, 'inkbound_premium'),
    /valid paid-through date/,
    'invalid store expiry must stop verification before an active entitlement can lose its expiry',
  );
}
assert.equal(playExpiryMillis({ lineItems: [{ ...approved, expiryTime: new Date(now - 1).toISOString() }] }, 'inkbound_premium'), now - 1,
  'a valid elapsed expiry must still be available to revoke paid access');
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
for (const [publicOpen, configuredEmail, callerEmail, verified, allowed] of [
  [false, '', 'reader@example.com', true, false],
  [false, 'tester@example.com', 'reader@example.com', true, false],
  [false, 'tester@example.com', 'tester@example.com', false, false],
  [false, 'tester@example.com', undefined, true, false],
  [false, 'TESTER@EXAMPLE.COM', 'tester@example.com', true, true],
  [false, 'tester@example.com', ' TESTER@example.COM ', true, true],
  [false, ' tester@example.com ', 'tester@example.com', true, true],
  [true, '', undefined, false, true],
] as const) {
  assert.equal(playCheckoutAllowed(publicOpen, configuredEmail, callerEmail, verified), allowed,
    'only globally enabled checkout or exactly one verified test email may initiate a charge');
}
console.log('PASS: Play plan allowlist, expiry, state, ownership, Android-only capability, verified tester gate');


const upgradeSource = readFileSync(new URL('../src/components/UpgradeModal.tsx', import.meta.url), 'utf8');
const actionLines = upgradeSource.split(/\r?\n/);
for (const action of ["beginTrial()", "beginPurchase('monthly')", "beginPurchase('annual')"]) {
  const button = actionLines.find(line => line.includes(`onClick={() => void ${action}}`));
  assert.ok(button, `${action} must have an accessible purchase/trial button`);
  assert.ok(button!.includes('style={upgradeActionStyle}'),
    `${action} must share the full-width primary-action styling, even on narrow Android screens`);
}
for (const key of ['width', 'minWidth', 'maxWidth']) {
  assert.ok(upgradeSource.includes(`${key}: '100%'`), `${key} must be 100% on premium actions`);
}
console.log('PASS: trial, monthly and annual Premium CTAs share full-width mobile styling');

await import('./play-checkout-regressions');
