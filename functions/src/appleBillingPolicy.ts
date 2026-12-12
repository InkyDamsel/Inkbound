/**
 * Pure App Store billing rules — no Firestore, Apple network calls, or receipts
 * are decoded here. Call ONLY with the payload produced by Apple's official
 * SignedDataVerifier or verified App Store Server API responses.
 *
 * Client-provided JSON must never be passed into this policy as verification.
 */
import { subscriptionBlocksCheckout, billingTimestampMillis } from './stripeBillingPolicy.js';

export const APP_STORE_BUNDLE_ID = 'com.inkydameinteractive.inkbound';
export const APP_STORE_APPLE_ID = 6819676622;
export const APP_STORE_GROUP_ID = '22694495';

export const APP_STORE_PRODUCTS = {
  monthly: 'com.inkydameinteractive.inkbound.premium.monthly',
  annual: 'com.inkydameinteractive.inkbound.premium.annual',
} as const;
export type AppStorePlan = keyof typeof APP_STORE_PRODUCTS;
export type AppStoreEnvironment = 'Production' | 'Sandbox';
export type AppStoreStatus = 'active' | 'canceled' | 'past_due' | 'none';

export interface VerifiedAppStoreTransaction {
  bundleId?: string;
  productId?: string;
  originalTransactionId?: string;
  transactionId?: string;
  subscriptionGroupIdentifier?: string;
  appAccountToken?: string;
  environment?: string;
  inAppOwnershipType?: string;
  type?: string;
  expiresDate?: number;
  purchaseDate?: number;
  signedDate?: number;
  revocationDate?: number;
  isUpgraded?: boolean;
  quantity?: number;
}

export interface AppStorePurchaseProjection {
  plan: AppStorePlan;
  originalTransactionId: string;
  transactionId: string;
  appAccountToken: string;
  environment: AppStoreEnvironment;
  expiryMillis: number;
  paid: boolean;
  status: AppStoreStatus;
}

const transactionId = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{4,29}$/.test(value);

const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export function appStoreCheckoutAllowed(
  publicOpen: boolean,
  testerEmail: string,
  email: unknown,
  verified: boolean,
): boolean {
  if (publicOpen) return true;
  const allow = testerEmail.trim().toLowerCase();
  return verified && allow.length > 3 && allow.includes('@') &&
    typeof email === 'string' && email.trim().toLowerCase() === allow;
}

/**
 * A known, valid App Store Server API state is required for a grant. Do not
 * confuse autoRenewStatus=0 (canceled future renewal) with revoked access:
 * cancellation still has paid access until the current expiresDate.
 *
 * Status 1=active; 2=expired; 3=billing retry; 4=billing grace;
 * 5=revoked. These are Apple status codes, not notification event labels.
 */
export function appStoreStatus(
  status: unknown,
  expiresAt: number,
  now: number,
  autoRenewStatus?: unknown,
): { status: AppStoreStatus; paid: boolean } {
  if (!Number.isSafeInteger(status) || ![1, 2, 3, 4, 5].includes(status as number)) {
    throw new Error('Unknown authoritative App Store subscription status.');
  }
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0 || !Number.isSafeInteger(now)) {
    throw new Error('Missing App Store paid-through date.');
  }
  if (status === 5 || status === 2) return { status: 'none', paid: false };
  if (status === 3) return { status: 'past_due', paid: false };
  // Apple grace may extend the paid-through date; only trust the signed date.
  if (expiresAt <= now) return { status: 'none', paid: false };
  if (status === 4) return { status: 'active', paid: true };
  if (autoRenewStatus === 0) return { status: 'canceled', paid: true };
  return { status: 'active', paid: true };
}

/**
 * Validate *already cryptographically verified* transaction payload against
 * the exact app, group, plan, one-seat owner, expected Firebase account token
 * and StoreKit environment, then reconcile Apple server subscription status.
 *
 * No accepted JWS is enough by itself to grant service: caller must first
 * check current App Store Server API status, signed latest transaction, and
 * original transaction ownership (within a Firestore transaction).
 */
export function projectVerifiedAppStorePurchase(
  item: VerifiedAppStoreTransaction,
  expectedAccountToken: string,
  expectedEnvironment: AppStoreEnvironment,
  serverStatus: number,
  now: number,
  autoRenewStatus?: unknown,
  verifiedGraceUntilMillis?: number,
): AppStorePurchaseProjection {
  if (item.bundleId !== APP_STORE_BUNDLE_ID ||
      item.subscriptionGroupIdentifier !== APP_STORE_GROUP_ID ||
      item.environment !== expectedEnvironment ||
      item.type !== 'Auto-Renewable Subscription') {
    throw new Error('App Store purchase does not belong to Inkbound+.');
  }
  const plan = (Object.entries(APP_STORE_PRODUCTS) as [AppStorePlan, string][])
    .find(([, productId]) => productId === item.productId)?.[0];
  if (!plan) {
    throw new Error('App Store subscription product is not an Inkbound+ plan.');
  }
  // A signed revoked/refunded or superseded transaction can withdraw access
  // from its *existing* owner; it must never grant or transfer new Premium.
  if ((item.quantity != null && item.quantity !== 1) ||
      (item.inAppOwnershipType != null && item.inAppOwnershipType !== 'PURCHASED')) {
    throw new Error('Inkbound+ does not support multiple subscription seats or shared ownership.');
  }
  if (!transactionId(item.originalTransactionId) || !transactionId(item.transactionId)) {
    throw new Error('Invalid App Store transaction identity.');
  }
  if (!uuid(expectedAccountToken) || !uuid(item.appAccountToken) ||
      item.appAccountToken.toLowerCase() !== expectedAccountToken.toLowerCase()) {
    throw new Error('This Apple purchase is not bound to the signed-in Inkbound account.');
  }
  const expiry = item.expiresDate;
  if (!Number.isSafeInteger(expiry) || !expiry || expiry <= 0 ||
      !Number.isSafeInteger(item.purchaseDate) || !item.purchaseDate ||
      item.purchaseDate > now + 5 * 60 * 1000 ||
      expiry <= item.purchaseDate) {
    throw new Error('Apple did not provide plausible signed subscription dates.');
  }
  const graceUntil = serverStatus === 4 && Number.isSafeInteger(verifiedGraceUntilMillis) &&
    (verifiedGraceUntilMillis as number) > expiry ? verifiedGraceUntilMillis as number : 0;
  const paidThrough = graceUntil || expiry;
  const access = (item.revocationDate != null || item.isUpgraded === true)
    ? { status: 'none' as const, paid: false }
    : appStoreStatus(serverStatus, paidThrough, now, autoRenewStatus);
  return {
    plan,
    originalTransactionId: item.originalTransactionId,
    transactionId: item.transactionId,
    appAccountToken: item.appAccountToken.toLowerCase(),
    environment: expectedEnvironment,
    expiryMillis: paidThrough,
    ...access,
  };
}

/**
 * Do not clobber another provider's active, trialing, pending or unresolved
 * subscription. Current Apple ownership may refresh its own existing record.
 */
export function appStoreMayApplyEntitlement(
  entitlement: Record<string, unknown>,
  now: number,
  originalTransactionId: string,
  verifiedSameOwnerCrossgrade = false,
): boolean {
  if (!transactionId(originalTransactionId)) return false;
  if (entitlement.subscriptionProvider === 'app_store') {
    if (entitlement.appleOriginalTransactionId === originalTransactionId) return true;
    // A new Apple originalTransactionId is allowed ONLY when the caller has
    // verified the same app-account UUID, same subscription group, same UID,
    // and the new original transaction is currently PAID via Apple's API.
    if (verifiedSameOwnerCrossgrade) return true;
  }
  return !subscriptionBlocksCheckout(entitlement, now);
}

/**
 * Apple returns status for every subscription offering in a group, not only
 * the original ID passed to Get All Subscription Statuses. A reader who
 * crossgrades from Monthly to Annual may have two original transaction IDs.
 * Select the newest currently paid and verified offering for the SAME signed
 * App Account Token; never let an expired old plan overwrite the new plan.
 *
 * Call with Apple cryptographically verified transaction/renewal JWS ONLY.
 */
export interface VerifiedAppleSubscriptionCandidate {
  transaction: VerifiedAppStoreTransaction;
  signedServerTransactionInfo: string;
  serverStatus: number;
  autoRenewStatus?: number;
  verifiedGraceUntilMillis?: number;
}

export function selectCurrentAppleSubscription(
  candidates: readonly VerifiedAppleSubscriptionCandidate[],
  expectedAccountToken: string,
  expectedEnvironment: AppStoreEnvironment,
  now: number,
): VerifiedAppleSubscriptionCandidate {
  if (!uuid(expectedAccountToken) || !Number.isSafeInteger(now) ||
      candidates.length === 0 || candidates.length > 20) {
    throw new Error('Missing or ambiguous Apple subscription status.');
  }
  const rows = candidates.filter(candidate => {
    const transaction = candidate.transaction;
    return transaction.appAccountToken?.toLowerCase() === expectedAccountToken.toLowerCase() &&
      transaction.bundleId === APP_STORE_BUNDLE_ID &&
      transaction.environment === expectedEnvironment &&
      transaction.subscriptionGroupIdentifier === APP_STORE_GROUP_ID &&
      Object.values(APP_STORE_PRODUCTS).includes(transaction.productId as typeof APP_STORE_PRODUCTS[AppStorePlan]);
  });
  if (!rows.length) throw new Error('Apple reported no subscription for this Inkbound account.');
  const scored = rows.map(candidate => {
    const item = candidate.transaction;
    const paidThrough = (candidate.serverStatus === 4 &&
        typeof candidate.verifiedGraceUntilMillis === 'number' &&
        candidate.verifiedGraceUntilMillis > (item.expiresDate ?? 0))
      ? candidate.verifiedGraceUntilMillis : item.expiresDate ?? 0;
    const paid = (candidate.serverStatus === 1 || candidate.serverStatus === 4) &&
      item.revocationDate == null && item.isUpgraded !== true &&
      Number.isSafeInteger(paidThrough) && paidThrough > now;
    const signed = Number.isSafeInteger(item.signedDate) ? item.signedDate as number : 0;
    const purchased = Number.isSafeInteger(item.purchaseDate) ? item.purchaseDate as number : 0;
    return { candidate, paid: paid ? 1 : 0, purchased, signed, paidThrough };
  });
  scored.sort((a, b) =>
    b.paid - a.paid || b.purchased - a.purchased ||
    b.signed - a.signed || b.paidThrough - a.paidThrough);
  return scored[0].candidate;
}

/** Suppress old lifecycle notifications; never apply an earlier signed state. */
export function appStoreEventIsNewer(signedDate: unknown, prior: unknown): boolean {
  return typeof signedDate === 'number' && Number.isSafeInteger(signedDate) && signedDate > 0 &&
    (prior == null || typeof prior === 'number' && Number.isSafeInteger(prior) && signedDate > prior);
}

/** Compatibility with canonical entitlement status/source projection. */
export function appStoreEffectiveSource(entitlement: Record<string, unknown>, paid: boolean, now: number) {
  const source = entitlement.vipEnabled === true ? 'vip' : paid ? 'subscription' :
    billingTimestampMillis(entitlement.courtesyPremiumUntil) > now ? 'courtesy' :
    billingTimestampMillis(entitlement.trialPremiumUntil) > now ? 'trial' : 'free';
  return { basePlan: source === 'free' ? 'free' : 'premium', effectiveSource: source };
}
