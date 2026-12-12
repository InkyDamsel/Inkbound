/**
 * App Store billing ownership ledger — STAGED, NOT EXPORTED AS A LIVE CALLABLE.
 *
 * The only permitted caller is a future server function that verifies Apple's
 * JWS certificate chain AND retrieves the authoritative current subscription
 * status through Apple's authenticated App Store Server API.
 *
 * Do not call either mutating function with client-supplied JSON, decoded but
 * UNVERIFIED JWS, or status taken from an unverified notification.
 */
import { createHash, randomUUID } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import {
  appStoreEffectiveSource,
  appStoreMayApplyEntitlement,
  projectVerifiedAppStorePurchase,
  type AppStoreEnvironment,
  type VerifiedAppStoreTransaction,
} from './appleBillingPolicy.js';
import { subscriptionBlocksCheckout } from './stripeBillingPolicy.js';

const app = getApps()[0] ?? initializeApp();
const db = getFirestore(app);

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const validUid = (value: string) => value.length > 0 && value.length <= 128 && !value.includes('/');

const appleAccountRef = (uid: string) => db.doc('billingSubscriptions/apple_account_' + hash(uid));
const appleOriginalRef = (env: AppStoreEnvironment, originalId: string) =>
  db.doc('billingSubscriptions/apple_original_' + hash(env + ':' + originalId));

/**
 * The authenticated reader's stable, random UUID. Unlike Firebase UIDs, this
 * does not expose an account identifier to Apple.
 * Called only AFTER checking the independent iOS checkout server gate.
 */
export async function reserveAppleAccountToken(uid: string): Promise<string> {
  if (!validUid(uid)) throw new Error('Invalid Inkbound identity.');

  return db.runTransaction(async tx => {
    const entitlementRef = db.doc('entitlements/' + uid);
    const [entitlementDoc, accountDoc, playAttempt, stripeAttempt] = await Promise.all([
      tx.get(entitlementRef),
      tx.get(appleAccountRef(uid)),
      tx.get(db.doc('billingSubscriptions/play_checkout_' + hash(uid))),
      tx.get(db.doc('billingSubscriptions/stripe_checkout_' + hash(uid))),
    ]);
    if (!entitlementDoc.exists) throw new Error('Initialize your Inkbound account before subscribing.');
    // A previously issued Apple account UUID must NOT bypass current checkout
    // conflict checks when a reader has since subscribed through another store.
    if (subscriptionBlocksCheckout(entitlementDoc.data() ?? {}, Date.now()) ||
        playAttempt.exists || stripeAttempt.exists) {
      throw new Error('A previous subscription or checkout must be resolved before Apple billing.');
    }
    const account = accountDoc.data() ?? {};
    if (accountDoc.exists) {
      if (account.uid !== uid || account.provider !== 'app_store_account' ||
          typeof account.appAccountToken !== 'string' || !/^[0-9a-f-]{36}$/i.test(account.appAccountToken)) {
        throw new Error('Apple account token ownership could not be verified.');
      }
      return account.appAccountToken as string;
    }
    const appAccountToken = randomUUID();
    tx.create(appleAccountRef(uid), {
      uid, provider: 'app_store_account', appAccountToken,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    return appAccountToken;
  });
}

/**
 * Source MUST already be verified against Apple roots and fresh server state.
 * checkedAtMillis is captured immediately before requesting current Apple
 * status, not supplied by the reader or by a notification event.
 *
 * This ledger is never called directly from a user callable; the future
 * trusted Apple adapter will supply the proof.
 */
export interface AuthenticatedAppleServerProof {
  readonly verifiedTransaction: VerifiedAppStoreTransaction;
  /** Latest Apple JWS from authenticated App Store Server API, server-only. */
  readonly signedServerTransactionInfo: string;
  readonly storeStatus: number;
  readonly environment: AppStoreEnvironment;
  readonly autoRenewStatus?: number;
  readonly verifiedGraceUntilMillis?: number;
  readonly checkedAtMillis: number;
  readonly sandboxAllowedForNewPurchase: boolean;
}

export async function persistVerifiedAppleSubscription(
  uid: string,
  proof: AuthenticatedAppleServerProof,
): Promise<{ paid: boolean; status: string; expiryMillis: number; updated: boolean }> {
  if (!validUid(uid) || !Number.isSafeInteger(proof.checkedAtMillis) ||
      proof.checkedAtMillis < Date.parse('2026-01-01T00:00:00Z') ||
      proof.checkedAtMillis > Date.now() + 120_000) {
    throw new Error('Invalid Apple verification context.');
  }

  if (typeof proof.signedServerTransactionInfo !== 'string' ||
      proof.signedServerTransactionInfo.length < 100 ||
      proof.signedServerTransactionInfo.length > 100_000 ||
      proof.signedServerTransactionInfo.split('.').length !== 3) {
    throw new Error('A signed Apple server transaction is required to persist billing.');
  }

  const accountSnapshot = await appleAccountRef(uid).get();
  const account = accountSnapshot.data() ?? {};
  if (!accountSnapshot.exists || account.uid !== uid || account.provider !== 'app_store_account') {
    throw new Error('Apple account reservation not found for the signed-in reader.');
  }

  const projection = projectVerifiedAppStorePurchase(
    proof.verifiedTransaction,
    typeof account.appAccountToken === 'string' ? account.appAccountToken : '',
    proof.environment,
    proof.storeStatus,
    proof.checkedAtMillis,
    proof.autoRenewStatus,
    proof.verifiedGraceUntilMillis,
  );
  const ownerRef = appleOriginalRef(proof.environment, projection.originalTransactionId);
  const entitlementRef = db.doc('entitlements/' + uid);

  return db.runTransaction(async tx => {
    const [entitlementDoc, tokenDoc, originalDoc] = await Promise.all([
      tx.get(entitlementRef), tx.get(appleAccountRef(uid)), tx.get(ownerRef),
    ]);
    if (!entitlementDoc.exists) throw new Error('Account has no canonical Inkbound entitlement.');
    if (!tokenDoc.exists || tokenDoc.get('uid') !== uid ||
        tokenDoc.get('appAccountToken') !== account.appAccountToken) {
      throw new Error('Apple account token reservation changed during verification.');
    }

    const entitlement = entitlementDoc.data() ?? {};
    if (originalDoc.exists && (originalDoc.get('uid') !== uid ||
        originalDoc.get('provider') !== 'app_store' ||
        originalDoc.get('environment') !== proof.environment ||
        originalDoc.get('appAccountToken') !== projection.appAccountToken)) {
      throw new Error('The Apple subscription belongs to another Inkbound account.');
    }
    if (proof.environment === 'Sandbox' && !originalDoc.exists &&
        !proof.sandboxAllowedForNewPurchase) {
      throw new Error('Sandbox purchases are restricted to verified test accounts.');
    }

    // An expired original purchase cannot create an ownership record by itself.
    if (!projection.paid && !originalDoc.exists) {
      return { paid: false, status: projection.status, expiryMillis: projection.expiryMillis, updated: false };
    }
    // An old known Apple offering must not replace a newer active Apple
    // original transaction after a Monthly/Annual crossgrade. A new *paid*
    // original is accepted only with the same server-reserved account token.
    const otherAppleOriginal = entitlement.subscriptionProvider === 'app_store' &&
      entitlement.appleOriginalTransactionId !== projection.originalTransactionId;
    const staleKnownOffering = originalDoc.exists && otherAppleOriginal &&
      subscriptionBlocksCheckout(entitlement, proof.checkedAtMillis);
    const verifiedCrossgrade = !originalDoc.exists && otherAppleOriginal && projection.paid;
    if (staleKnownOffering || !appStoreMayApplyEntitlement(
      entitlement, proof.checkedAtMillis, projection.originalTransactionId, verifiedCrossgrade,
    )) {
      // A late refund/expiration notification for an old Apple purchase must
      // not roll back a newer Stripe/Play subscription. Update the ORIGINAL
      // Apple ownership record when it already belongs to this reader, while
      // preserving the current canonical cross-provider entitlement.
      if (!originalDoc.exists) {
        throw new Error('Another active subscription must be resolved before using Apple billing.');
      }
      const observed = originalDoc.get('lastObservedAtMillis');
      if (typeof observed !== 'number' || observed < proof.checkedAtMillis) {
        tx.set(ownerRef, {
          subscriptionStatus: projection.status,
          expiresAt: Timestamp.fromMillis(projection.expiryMillis),
          signedServerTransactionInfo: proof.signedServerTransactionInfo,
          lastObservedAtMillis: proof.checkedAtMillis,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      return { paid: false, status: 'none', expiryMillis: 0, updated: false };
    }
    const lastObserved = originalDoc.get('lastObservedAtMillis');
    if (typeof lastObserved === 'number' && lastObserved >= proof.checkedAtMillis) {
      const latestUntil = entitlement.paidPremiumUntil instanceof Timestamp
        ? entitlement.paidPremiumUntil.toMillis() : 0;
      return {
        paid: latestUntil > proof.checkedAtMillis &&
          (entitlement.subscriptionStatus === 'active' || entitlement.subscriptionStatus === 'canceled'),
        status: String(entitlement.subscriptionStatus ?? 'none'),
        expiryMillis: latestUntil,
        updated: false,
      };
    }

    tx.set(ownerRef, {
      uid, provider: 'app_store', environment: proof.environment,
      originalTransactionId: projection.originalTransactionId,
      transactionId: projection.transactionId,
      productId: proof.verifiedTransaction.productId,
      appAccountToken: projection.appAccountToken,
      signedServerTransactionInfo: proof.signedServerTransactionInfo,
      subscriptionStatus: projection.status,
      lastObservedAtMillis: proof.checkedAtMillis,
      expiresAt: Timestamp.fromMillis(projection.expiryMillis),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    tx.set(entitlementRef, {
      ...appStoreEffectiveSource(entitlement, projection.paid, proof.checkedAtMillis),
      subscriptionProvider: 'app_store',
      subscriptionStatus: projection.status,
      appleOriginalTransactionId: projection.originalTransactionId,
      appleLastTransactionId: projection.transactionId,
      appleEnvironment: proof.environment,
      paidPremiumUntil: Timestamp.fromMillis(projection.expiryMillis),
      billingVerifiedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: 'app_store',
    }, { merge: true });

    return {
      paid: projection.paid,
      status: projection.status,
      expiryMillis: projection.expiryMillis,
      updated: true,
    };
  });
}
