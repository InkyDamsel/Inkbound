// Pure Google Play policy: no Firebase, network or clock dependencies.
type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
export type PlayStatus = 'active' | 'canceled' | 'past_due' | 'none';
export function playStatus(state: unknown): PlayStatus {
  if (state === 'SUBSCRIPTION_STATE_ACTIVE' || state === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD') return 'active';
  if (state === 'SUBSCRIPTION_STATE_CANCELED') return 'canceled';
  if (state === 'SUBSCRIPTION_STATE_ON_HOLD' || state === 'SUBSCRIPTION_STATE_PAUSED') return 'past_due';
  return 'none';
}
export function playExpiryMillis(subscription: RecordValue, productId: string): number {
  const items = Array.isArray(subscription.lineItems) ? subscription.lineItems : [];
  if (items.length !== 1) throw new Error('Unexpected Google Play subscription items.');
  const item = record(items[0]);
  const plan = record(item.offerDetails).basePlanId;
  if (item.productId !== productId || (plan !== 'monthly' && plan !== 'annual') || !item.autoRenewingPlan) {
    throw new Error('The Google Play purchase is not an approved Inkbound subscription plan.');
  }
  const expiry = typeof item.expiryTime === 'string' ? Date.parse(item.expiryTime) : NaN;
  // Validation runs before the caller writes the entitlement. Returning zero
  // would erase a previously verified expiry while leaving an active status.
  if (!Number.isFinite(expiry) || expiry <= 0) {
    throw new Error('Google Play did not return a valid paid-through date.');
  }
  return expiry;
}
export function playPaidAccess(status: PlayStatus, expiry: number, now: number): boolean {
  return Number.isFinite(expiry) && expiry > now && (status === 'active' || status === 'canceled');
}
export function playAccountMatches(account: string, expected: string, knownOwnership: boolean): boolean {
  return account ? account === expected : knownOwnership;
}

/**
 * Production checkout stays closed until a separately approved release.
 * A single verified Firebase test account may perform a controlled Play
 * purchase without exposing the checkout to other readers.
 */
export function playCheckoutAllowed(
  publicOpen: boolean,
  testEmail: string,
  callerEmail: unknown,
  emailVerified: boolean,
): boolean {
  if (publicOpen) return true;
  const allowed = testEmail.trim().toLowerCase();
  const caller = typeof callerEmail === 'string' ? callerEmail.trim().toLowerCase() : '';
  return emailVerified && allowed.length > 3 && allowed.includes('@') && caller === allowed;
}
