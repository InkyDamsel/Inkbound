import assert from 'node:assert/strict';
import {
  APPLE_PRODUCT_IDS, createAppStoreCheckout, createAppStoreRecoveryQueue,
  type ApplePurchaseResult,
  type ApplePurchaseTransaction,
} from '../src/platform/appStoreCheckout';

const signed = 'a'.repeat(37) + '.' + 'b'.repeat(37) + '.' + 'c'.repeat(37);
const receipt: ApplePurchaseTransaction = {
  productId: APPLE_PRODUCT_IDS.monthly,
  transactionId: '2000000876543211',
  signedTransactionInfo: signed,
};
let uid = 'reader1';
let allowed = true;
let verified = true;
let pendingFinish = false;
let purchaseResult: ApplePurchaseResult = { status: 'purchased', ...receipt };
let restoration: ApplePurchaseTransaction[] = [receipt];
let recoverable: ApplePurchaseTransaction[] = [receipt];
const trace: string[] = [];

const checkout = createAppStoreCheckout({
  currentUid: () => uid,
  begin: async () => {
    trace.push('server-begin');
    if (!allowed) throw new Error('StoreKit gate closed');
    return { appAccountToken: '54e7566f-7f06-478d-ae3a-04ed9f749f87' };
  },
  launch: async () => {
    trace.push('native-purchase');
    return purchaseResult;
  },
  verify: async () => {
    trace.push('server-verify');
    return { verified };
  },
  finish: async () => {
    trace.push('native-finish');
    if (pendingFinish) throw new Error('network failure before finish');
  },
  restore: async () => { trace.push('interactive-sync'); return { transactions: restoration }; },
  recover: async () => { trace.push('unfinished-only'); return { transactions: recoverable }; },
  refresh: () => trace.push('entitlement-refresh'),
  logRecoveryFailure: () => trace.push('finish-retry-required'),
});

const reset = () => { trace.length = 0; uid = 'reader1'; allowed = true; verified = true; pendingFinish = false; purchaseResult = { status: 'purchased', ...receipt }; restoration = [receipt]; recoverable = [receipt]; };

await checkout.purchase('monthly');
assert.deepEqual(trace, ['server-begin', 'native-purchase', 'server-verify', 'entitlement-refresh', 'native-finish']);

reset(); allowed = false;
await assert.rejects(() => checkout.purchase('monthly'), /StoreKit gate closed/);
assert.deepEqual(trace, ['server-begin']); // No native charge.

reset(); purchaseResult = { status: 'pending' };
await assert.rejects(() => checkout.purchase('monthly'), /processing your purchase/i);
assert.deepEqual(trace, ['server-begin', 'native-purchase']); // Never grant/finish pending.

reset(); purchaseResult = { status: 'canceled' };
await checkout.purchase('monthly');
assert.deepEqual(trace, ['server-begin', 'native-purchase']); // No entitlement change.

reset(); verified = false;
await assert.rejects(() => checkout.purchase('monthly'), /not confirmed an active subscription/);
assert.deepEqual(trace, ['server-begin', 'native-purchase', 'server-verify']);

reset(); purchaseResult = { status: 'purchased', ...receipt, productId: APPLE_PRODUCT_IDS.annual };
await assert.rejects(() => checkout.purchase('monthly'), /different subscription plan/);
assert.deepEqual(trace, ['server-begin', 'native-purchase']);

reset(); pendingFinish = true;
await checkout.purchase('monthly');
assert.deepEqual(trace, ['server-begin', 'native-purchase', 'server-verify', 'entitlement-refresh', 'native-finish', 'finish-retry-required']);

reset(); restoration = [receipt, receipt];
assert.equal(await checkout.restore(), 1);
assert.deepEqual(trace, ['interactive-sync', 'server-verify', 'entitlement-refresh', 'native-finish']);

reset(); recoverable = [];
assert.equal(await checkout.recover(), 0);
assert.deepEqual(trace, ['unfinished-only']); // Recovery does not prompt Apple or buy.

reset(); recoverable = [receipt];
assert.equal(await checkout.recover(), 1);
assert.deepEqual(trace, ['unfinished-only', 'server-verify', 'entitlement-refresh', 'native-finish']);

reset(); uid = '';
await assert.rejects(() => checkout.restore(), /Sign in/);
assert.deepEqual(trace, []);

// Prevent two concurrent purchases and re-entrant restores.
reset();
let proceed!: () => void;
const wait = new Promise<void>(resolve => { proceed = resolve; });
const held = createAppStoreCheckout({
  currentUid: () => 'reader1',
  begin: async () => { await wait; return { appAccountToken: '54e7566f-7f06-478d-ae3a-04ed9f749f87' }; },
  launch: async () => ({ status: 'canceled' as const }),
  verify: async () => ({ verified: true }),
  finish: async () => undefined,
  restore: async () => ({ transactions: [] }),
  recover: async () => ({ transactions: [] }),
  refresh: () => undefined,
});
const first = held.purchase('monthly');
assert.equal(held.isBusy(), true);
await assert.rejects(() => held.purchase('annual'), /still processing/);
await assert.rejects(() => held.restore(), /still processing/);
proceed();
await first;
assert.equal(held.isBusy(), false);

// Identity switch before proof must not grant/finish under another Firebase UID.
reset();
const switched = createAppStoreCheckout({
  currentUid: () => uid,
  begin: async () => ({ appAccountToken: '54e7566f-7f06-478d-ae3a-04ed9f749f87' }),
  launch: async () => { uid = 'reader2'; return { status: 'purchased', ...receipt }; },
  verify: async () => { throw new Error('Must never run verification for wrong UID'); },
  finish: async () => { throw new Error('Must never finish for wrong UID'); },
  restore: async () => ({ transactions: [] }),
  recover: async () => ({ transactions: [] }),
  refresh: () => { throw new Error('Must never grant premium'); },
});
await assert.rejects(() => switched.purchase('monthly'), /account changed/);
assert.equal(switched.isBusy(), false);

console.log('PASS: Apple StoreKit client gate, dual-charge protection, verified purchase, pending, cancellation, restore and offline recovery.');


// A delayed StoreKit approval is recovered with the existing server-first
// sequence even if the user stays on the same screen after a pending purchase.
reset();
purchaseResult = { status: 'pending' };
await assert.rejects(() => checkout.purchase('monthly'), /processing your purchase/i);
const recovery = createAppStoreRecoveryQueue({
  ready: () => Boolean(uid),
  isBusy: checkout.isBusy,
  recover: checkout.recover,
  refresh: () => trace.push('update-refresh'),
  logFailure: () => trace.push('recovery-failed'),
});
trace.length = 0;
await recovery.request(true);
assert.deepEqual(trace, ['unfinished-only', 'server-verify', 'entitlement-refresh', 'native-finish', 'update-refresh']);

// Updates received before auth or during a purchase/restore cannot disappear.
// Repeated signals coalesce, and a signal during recovery gets a second pass.
let ready = false;
let busy = true;
let passes = 0;
let refreshes = 0;
let failures = 0;
let failNext = false;
let emitDuringRecovery = false;
const queued = createAppStoreRecoveryQueue({
  ready: () => ready,
  isBusy: () => busy,
  recover: async () => {
    passes++;
    if (emitDuringRecovery) {
      emitDuringRecovery = false;
      await queued.request(true);
    }
    if (failNext) {
      failNext = false;
      throw new Error('Offline');
    }
    return 0;
  },
  refresh: () => { refreshes++; },
  logFailure: () => { failures++; },
});
await queued.request(true);
await queued.request(true);
assert.equal(passes, 0);
ready = true;
await queued.resume();
assert.equal(passes, 0);
busy = false;
await queued.resume();
assert.equal(passes, 1);
assert.equal(refreshes, 1);
emitDuringRecovery = true;
await queued.request(true);
assert.equal(passes, 3);
assert.equal(refreshes, 3);
failNext = true;
await queued.request();
assert.equal(passes, 4);
assert.equal(failures, 1);
await queued.resume(); // no tight retry loop
assert.equal(passes, 4);
await queued.request(); // next foreground/online/auth event
assert.equal(passes, 5);

// Failed server verification of an observed receipt must never finish it.
reset(); verified = false;
await recovery.request(true);
assert.deepEqual(trace, ['unfinished-only', 'server-verify', 'recovery-failed', 'update-refresh']);
reset(); await recovery.request(true);
assert.deepEqual(trace, ['unfinished-only', 'server-verify', 'entitlement-refresh', 'native-finish', 'update-refresh']);

console.log('PASS: StoreKit live update recovery, pre-auth and busy deferral, coalescing, retry and server-first finish.');
