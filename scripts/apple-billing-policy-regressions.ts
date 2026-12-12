import assert from 'node:assert/strict';
import {
  APP_STORE_APPLE_ID, APP_STORE_BUNDLE_ID, APP_STORE_GROUP_ID, APP_STORE_PRODUCTS,
  appStoreCheckoutAllowed, appStoreEffectiveSource, appStoreEventIsNewer,
  appStoreMayApplyEntitlement, appStoreStatus, projectVerifiedAppStorePurchase, selectCurrentAppleSubscription,
  type VerifiedAppStoreTransaction,
} from '../functions/src/appleBillingPolicy';

assert.equal(APP_STORE_APPLE_ID, 6819676622);
assert.equal(APP_STORE_BUNDLE_ID, 'com.inkydameinteractive.inkbound');
assert.equal(APP_STORE_GROUP_ID, '22694495');
assert.equal(APP_STORE_PRODUCTS.monthly, 'com.inkydameinteractive.inkbound.premium.monthly');
assert.equal(APP_STORE_PRODUCTS.annual, 'com.inkydameinteractive.inkbound.premium.annual');

const now = Date.parse('2026-12-11T23:00:00.000Z');
const signedDummy = 'test-only-synthetic-not-an-Apple-JWS';
const token = '54e7566f-7f06-478d-ae3a-04ed9f749f87';
const otherToken = 'eb2d42ca-6c67-463b-99df-ce814ce613dd';
const period = 30 * 24 * 60 * 60 * 1000;
const good: VerifiedAppStoreTransaction = {
  bundleId: APP_STORE_BUNDLE_ID,
  subscriptionGroupIdentifier: APP_STORE_GROUP_ID,
  productId: APP_STORE_PRODUCTS.monthly,
  type: 'Auto-Renewable Subscription',
  environment: 'Sandbox',
  appAccountToken: token,
  originalTransactionId: '2000000912345678',
  transactionId: '2000000912345679',
  quantity: 1,
  inAppOwnershipType: 'PURCHASED',
  purchaseDate: now - 1000,
  expiresDate: now + period,
};

const project = (fields: Partial<VerifiedAppStoreTransaction> = {}, status = 1, account = token) =>
  projectVerifiedAppStorePurchase({ ...good, ...fields }, account, 'Sandbox', status, now);

assert.deepEqual(project(), {
  plan: 'monthly', originalTransactionId: good.originalTransactionId,
  transactionId: good.transactionId, appAccountToken: token, environment: 'Sandbox',
  expiryMillis: now + period, status: 'active', paid: true,
});
assert.equal(project({ productId: APP_STORE_PRODUCTS.annual }).plan, 'annual');
assert.equal(project({}, 4).status, 'active'); // grace with future expiry
assert.equal(projectVerifiedAppStorePurchase({ ...good, expiresDate: now - 500, purchaseDate: now - 3000 }, token, 'Sandbox', 4, now, 1, now + 5000).expiryMillis, now + 5000);
assert.equal(projectVerifiedAppStorePurchase({ ...good, expiresDate: now - 500, purchaseDate: now - 3000 }, token, 'Sandbox', 4, now).paid, false);
assert.equal(projectVerifiedAppStorePurchase(good, token, 'Sandbox', 1, now, 0).status, 'canceled');
assert.equal(project({ expiresDate: now - 1 }, 2).paid, false);
assert.equal(project({}, 3).paid, false);
assert.equal(project({}, 5).paid, false);
assert.deepEqual({ paid: project({ revocationDate: now - 1 }, 5).paid, status: project({ revocationDate: now - 1 }, 5).status }, { paid: false, status: 'none' });
assert.deepEqual({ paid: project({ isUpgraded: true }, 1).paid, status: project({ isUpgraded: true }, 1).status }, { paid: false, status: 'none' });
assert.equal(appStoreStatus(1, now - 1, now).paid, false);
for (const status of [0, -1, 6, null, 1.5]) {
  assert.throws(() => appStoreStatus(status, now + 1000, now));
}
for (const bad of [
  { bundleId: 'com.someoneelse.app' },
  { subscriptionGroupIdentifier: '1234' },
  { productId: 'bad_product' },
  { type: 'Non-Consumable' },
  { environment: 'Production' },
  { appAccountToken: otherToken },
  { appAccountToken: undefined },
  { appAccountToken: 'not-a-uuid' },
  { transactionId: 'not-valid' },
  { originalTransactionId: undefined },
  { quantity: 2 },
  { inAppOwnershipType: 'FAMILY_SHARED' },
  { purchaseDate: now + period },
  { expiresDate: undefined },
  { expiresDate: (now - 1000) - 1 },
]) {
  assert.throws(() => project(bad), 'Unacceptable signed Apple data ' + JSON.stringify(bad));
}
assert.throws(() => project({}, 1, otherToken));
assert.throws(() => projectVerifiedAppStorePurchase(good, token, 'Production', 1, now));

assert.equal(appStoreCheckoutAllowed(false, '', 'reader@example.org', true), false);
assert.equal(appStoreCheckoutAllowed(false, 'tester@example.org', 'tester@example.org', false), false);
assert.equal(appStoreCheckoutAllowed(false, 'tester@example.org', 'Tester@Example.org', true), true);
assert.equal(appStoreCheckoutAllowed(false, 'tester@example.org', 'wrong@example.org', true), false);
assert.equal(appStoreCheckoutAllowed(true, '', '', false), true);

assert.equal(appStoreMayApplyEntitlement({}, now, good.originalTransactionId!), true);
assert.equal(appStoreMayApplyEntitlement({
  subscriptionStatus: 'active', subscriptionProvider: 'stripe',
}, now, good.originalTransactionId!), false);
assert.equal(appStoreMayApplyEntitlement({
  subscriptionStatus: 'active', subscriptionProvider: 'google_play',
}, now, good.originalTransactionId!), false);
assert.equal(appStoreMayApplyEntitlement({
  subscriptionStatus: 'past_due', subscriptionProvider: 'stripe',
}, now, good.originalTransactionId!), false);
assert.equal(appStoreMayApplyEntitlement({
  subscriptionStatus: 'canceled', paidPremiumUntil: now + 1000,
}, now, good.originalTransactionId!), false);
assert.equal(appStoreMayApplyEntitlement({
  subscriptionStatus: 'canceled', paidPremiumUntil: now - 1000,
}, now, good.originalTransactionId!), true);
assert.equal(appStoreMayApplyEntitlement({
  subscriptionStatus: 'active', subscriptionProvider: 'app_store',
  appleOriginalTransactionId: good.originalTransactionId,
}, now, good.originalTransactionId!), true);
assert.equal(appStoreMayApplyEntitlement({
  subscriptionStatus: 'active', subscriptionProvider: 'app_store',
  appleOriginalTransactionId: '2000000099999999',
}, now, good.originalTransactionId!), false);
assert.equal(appStoreMayApplyEntitlement({
  subscriptionStatus: 'active', subscriptionProvider: 'app_store',
  appleOriginalTransactionId: '2000000099999999',
}, now, good.originalTransactionId!, true), true);
assert.equal(appStoreEventIsNewer(110, 100), true);
assert.equal(appStoreEventIsNewer(100, 100), false);
assert.equal(appStoreEventIsNewer(90, 100), false);
assert.equal(appStoreEventIsNewer(-1, null), false);
assert.deepEqual(appStoreEffectiveSource({ vipEnabled: true }, false, now),
  { basePlan: 'premium', effectiveSource: 'vip' });
assert.deepEqual(appStoreEffectiveSource({}, false, now),
  { basePlan: 'free', effectiveSource: 'free' });


const oldMonthly = {
  serverStatus: 2,
  signedServerTransactionInfo: signedDummy,
  transaction: { ...good, signedDate: now - 2000, expiresDate: now - 1000 },
};
const activeAnnual = {
  serverStatus: 1,
  signedServerTransactionInfo: signedDummy,
  transaction: { ...good, productId: APP_STORE_PRODUCTS.annual,
    originalTransactionId: '2000000912345800', transactionId: '2000000912345801',
    purchaseDate: now - 500, expiresDate: now + 365 * 86400000, signedDate: now },
};
const renewedMonthly = {
  serverStatus: 1,
  signedServerTransactionInfo: signedDummy,
  transaction: { ...good, transactionId: '2000000912345900', expiresDate: now + period,
    purchaseDate: now - 200 },
};
const wrongOwnerAnnual = {
  ...activeAnnual,
  transaction: { ...activeAnnual.transaction, appAccountToken: otherToken },
};
assert.equal(selectCurrentAppleSubscription(
  [oldMonthly, activeAnnual], token, 'Sandbox', now,
).transaction.originalTransactionId, activeAnnual.transaction.originalTransactionId);
assert.equal(selectCurrentAppleSubscription(
  [activeAnnual, wrongOwnerAnnual], token, 'Sandbox', now,
).transaction.appAccountToken, token);
assert.equal(selectCurrentAppleSubscription(
  [oldMonthly, renewedMonthly], token, 'Sandbox', now,
).transaction.transactionId, renewedMonthly.transaction.transactionId);
assert.throws(() => selectCurrentAppleSubscription(
  [wrongOwnerAnnual], token, 'Sandbox', now,
), /no subscription/);
assert.throws(() => selectCurrentAppleSubscription(
  [activeAnnual], token, 'Production', now,
), /no subscription/);
assert.throws(() => selectCurrentAppleSubscription(
  [], token, 'Sandbox', now,
), /Missing or ambiguous/);

console.log('PASS: Apple StoreKit product, account, cross-provider, status, replay and checkout gates.');
console.log('NOTE: Synthetic policy fixtures are NOT signed Apple transactions or a live purchase.');
