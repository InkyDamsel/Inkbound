/**
 * Apple billing handlers are exported behind independent server-side gates.
 * Keep public checkout CLOSED until a verified Apple sandbox release and approval.
 *
 * Public checkout gate defaults false. Sandbox only for Firebase verified
 * tester. Production transaction verification remains available to existing
 * owners if public purchasing is later closed.
 */
import { createHash } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { Timestamp, getFirestore } from 'firebase-admin/firestore';
import { defineBoolean, defineSecret, defineString } from 'firebase-functions/params';
import { HttpsError, onCall, onRequest } from 'firebase-functions/v2/https';
import { appStoreCheckoutAllowed, type AppStoreEnvironment } from './appleBillingPolicy.js';
import { reserveAppleAccountToken, persistVerifiedAppleSubscription } from './appleBillingLedger.js';
import { authenticateAppleStorePurchase, authenticateAppleNotification } from './appleStoreServerVerifier.js';

const app = getApps()[0] ?? initializeApp();
const db = getFirestore(app);
const authAdmin = getAuth(app);
const appStoreCheckoutEnabled = defineBoolean('INKBOUND_APP_STORE_CHECKOUT_ENABLED', { default: false });
const appStoreCheckoutTestEmail = defineString('INKBOUND_APP_STORE_CHECKOUT_TEST_EMAIL', { default: '' });
export const appleConfigSecret = defineSecret('INKBOUND_APP_STORE_CONFIG');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

const validUid = (uid: string) => uid.length > 0 && uid.length <= 128 && !uid.includes('/');
const userIsTester = (email: unknown, verified: boolean) =>
  appStoreCheckoutAllowed(false, appStoreCheckoutTestEmail.value(), email, verified);

const APPLE_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Canonical same-account refresh for Apple subscribers on every platform.
 * Replays an existing server-verified JWS, fetching the *current* subscription
 * status from Apple again. No additional purchase or grant occurs from a
 * locally cached receipt. The owner record remains server-only.
 *
 * This function is called only from getMyEntitlement with the secret bound.
 */
export async function refreshAppStoreEntitlementForUser(uid: string, force = false): Promise<void> {
  if (!validUid(uid)) throw new Error('Invalid Inkbound identity.');
  const entitlement = await db.doc('entitlements/' + uid).get();
  if (entitlement.get('subscriptionProvider') !== 'app_store') return;
  const verifiedAt = entitlement.get('billingVerifiedAt');
  const last = verifiedAt instanceof Timestamp ? verifiedAt.toMillis() : 0;
  if (!force && last && Date.now() - last < APPLE_REFRESH_INTERVAL_MS) return;

  const originalId = entitlement.get('appleOriginalTransactionId');
  const environment = entitlement.get('appleEnvironment');
  if (typeof originalId !== 'string' || !/^[1-9]\d{4,29}$/.test(originalId) ||
      (environment !== 'Sandbox' && environment !== 'Production')) {
    throw new Error('Apple subscription ownership cannot be refreshed.');
  }
  const owner = await db.doc('billingSubscriptions/apple_original_' + hash(environment + ':' + originalId)).get();
  if (!owner.exists || owner.get('uid') !== uid || owner.get('provider') !== 'app_store' ||
      owner.get('originalTransactionId') !== originalId) {
    throw new Error('Apple original transaction ownership is not verified.');
  }
  const signed = owner.get('signedServerTransactionInfo');
  if (typeof signed !== 'string') throw new Error('Apple server-signed transaction cannot be refreshed.');
  const proof = await authenticateAppleStorePurchase(signed, appleConfigSecret.value(), environment === 'Sandbox');
  // A verified Monthly/Annual crossgrade may legitimately produce a NEW
  // Apple originalTransactionId. Preserve the same verified server-owned
  // App Account Token while allowing that new original to become canonical.
  if (proof.environment !== environment ||
      proof.verifiedTransaction.appAccountToken?.toLowerCase() !== owner.get('appAccountToken')) {
    throw new Error('Apple entitlement refresh belongs to another account.');
  }
  await persistVerifiedAppleSubscription(uid, proof);
}

export const getAppStoreCheckoutStatus = onCall(
  { invoker: 'public', enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== 'true' },
  async request => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to check subscription availability.');
    return { open: appStoreCheckoutAllowed(
      appStoreCheckoutEnabled.value(), appStoreCheckoutTestEmail.value(),
      request.auth.token.email, request.auth.token.email_verified === true,
    ) };
  },
);

export const beginAppStoreCheckout = onCall(
  { invoker: 'public', enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== 'true' },
  async request => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to purchase Inkbound+.');
    const { uid, token } = { uid: request.auth.uid, token: request.auth.token };
    if (!validUid(uid) || !appStoreCheckoutAllowed(
      appStoreCheckoutEnabled.value(), appStoreCheckoutTestEmail.value(),
      token.email, token.email_verified === true,
    )) {
      throw new HttpsError('failed-precondition', 'App Store subscriptions are not open for this account.');
    }
    try {
      const appAccountToken = await reserveAppleAccountToken(uid);
      return { appAccountToken };
    } catch {
      throw new HttpsError('failed-precondition', 'A subscription or checkout needs review before buying again.');
    }
  },
);

export const verifyAppStoreSubscription = onCall(
  { invoker: 'public', enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== 'true', secrets: [appleConfigSecret] },
  async request => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to verify your Apple subscription.');
    const uid = request.auth.uid;
    if (!validUid(uid)) throw new HttpsError('invalid-argument', 'Invalid account.');
    const data = request.data && typeof request.data === 'object' ? request.data as Record<string, unknown> : {};
    const signed = data.signedTransactionInfo;
    if (typeof signed !== 'string' || signed.length < 100 || signed.length > 100_000) {
      throw new HttpsError('invalid-argument', 'A signed Apple transaction is required.');
    }

    // A previous owned sandbox purchase must remain restorable even after the
    // tester allowlist is closed. Apple-signed account identity is still checked.
    const ent = await db.doc('entitlements/' + uid).get();
    const allowSandbox = userIsTester(request.auth.token.email, request.auth.token.email_verified === true) ||
      (ent.get('subscriptionProvider') === 'app_store' && ent.get('appleEnvironment') === 'Sandbox');
    try {
      const proof = await authenticateAppleStorePurchase(signed, appleConfigSecret.value(), allowSandbox);
      const result = await persistVerifiedAppleSubscription(uid, proof);
      return {
        verified: result.paid,
        subscriptionStatus: result.status,
        paidPremiumUntil: result.expiryMillis > 0 ? new Date(result.expiryMillis).toISOString() : null,
      };
    } catch {
      // Never expose account tokens, raw JWS, key material, or ownership docs.
      throw new HttpsError('failed-precondition', 'Apple could not validate this subscription for your account.');
    }
  },
);

/**
 * App Store Server Notifications V2: signedPayload verification is mandatory.
 * We resolve a UID from server-owned ownership records only; clients cannot
 * choose which reader receives a notification. Never use unsigned event state.
 */
export const appStoreSubscriptionNotification = onRequest(
  { invoker: 'public', secrets: [appleConfigSecret], timeoutSeconds: 120 },
  async (request, response) => {
    if (request.method !== 'POST') {
      response.status(405).send('Method not allowed');
      return;
    }
    const data = request.body && typeof request.body === 'object' && !Array.isArray(request.body)
      ? request.body as Record<string, unknown> : {};
    const payload = data.signedPayload;
    if (typeof payload !== 'string' || payload.length < 100 || payload.length > 100_000) {
      response.status(400).send('Invalid notification');
      return;
    }

    let notification: Awaited<ReturnType<typeof authenticateAppleNotification>>;
    try {
      notification = await authenticateAppleNotification(payload);
    } catch {
      response.status(400).send('Invalid Apple signature');
      return;
    }
    if (!notification) {
      console.info('Apple Store V2 test/non-subscription notification verified.');
      response.status(200).json({ received: true });
      return;
    }

    try {
      const transaction = notification.transaction;
      const originalId = transaction.originalTransactionId;
      const token = transaction.appAccountToken;
      if (!originalId || !token) {
        response.status(200).json({ received: true });
        return;
      }
      const env: AppStoreEnvironment = notification.environment;
      const owner = await db.doc('billingSubscriptions/apple_original_' + hash(env + ':' + originalId)).get();
      let uid = typeof owner.get('uid') === 'string' ? owner.get('uid') as string : '';
      if (!uid) {
        // Recover a successful purchase even if the app was force-closed before
        // its first verification callable returned.
        const candidates = await db.collection('billingSubscriptions')
          .where('appAccountToken', '==', token.toLowerCase()).limit(20).get();
        const matches = candidates.docs.filter(doc => doc.get('provider') === 'app_store_account');
        if (matches.length === 1 && typeof matches[0].get('uid') === 'string') {
          uid = matches[0].get('uid') as string;
        }
      }
      if (!validUid(uid)) {
        // Unknown purchase: no user can receive access by guessing a token.
        response.status(200).json({ received: true });
        return;
      }
      const record = await db.doc('entitlements/' + uid).get();
      const knownSandbox = owner.exists && owner.get('uid') === uid && env === 'Sandbox';
      let sandboxAllowed = knownSandbox || (record.get('subscriptionProvider') === 'app_store' &&
        record.get('appleEnvironment') === 'Sandbox');
      if (!sandboxAllowed && env === 'Sandbox') {
        const user = await authAdmin.getUser(uid);
        sandboxAllowed = user.emailVerified && userIsTester(user.email, user.emailVerified);
      }

      const proof = await authenticateAppleStorePurchase(
        notification.signedTransactionInfo, appleConfigSecret.value(), sandboxAllowed,
      );
      await persistVerifiedAppleSubscription(uid, proof);
      response.status(200).json({ received: true });
    } catch {
      // Apple retries transient failures. Do not acknowledge an event whose
      // authoritative subscription state could not be saved.
      console.error('Verified Apple subscription notification could not be reconciled.');
      response.status(500).send('Subscription reconciliation unavailable');
    }
  },
);
