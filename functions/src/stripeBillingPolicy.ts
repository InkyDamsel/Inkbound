// Pure Stripe policy. No credentials, network or Firestore dependencies.
export type BillingRecord = Record<string, unknown>;
export type StripeStatus = 'none' | 'active' | 'trialing' | 'past_due' | 'canceled';
const record = (value: unknown): BillingRecord => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as BillingRecord : {};
const string = (value: unknown) => typeof value === 'string' ? value.trim() : '';

export function stripeCheckoutAllowed(config: BillingRecord, uid: string): boolean {
  return config.checkoutEnabled === true || (uid.length > 0 && string(config.checkoutTestUid) === uid);
}

// Unknown or missing paid expiry blocks a new charge, but never grants new access.
export function billingTimestampMillis(value: unknown): number {
  if (typeof value === 'string') { const n = Date.parse(value); return Number.isFinite(n) ? n : 0; }
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof value.toMillis === 'function') {
    const n: unknown = value.toMillis(); return typeof n === 'number' && Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export function subscriptionBlocksCheckout(entitlement: BillingRecord, now: number): boolean {
  const status = entitlement.subscriptionStatus;
  if (status === 'active' || status === 'trialing' || status === 'past_due') return true;
  if (status === 'canceled') return billingTimestampMillis(entitlement.paidPremiumUntil) > now;
  return Boolean(status && status !== 'none');
}

export function stripeTerminal(status: unknown): boolean {
  return status === 'canceled' || status === 'incomplete_expired';
}

export function stripePaidAccess(status: StripeStatus, expiresAt: number, now: number): boolean {
  return Number.isFinite(expiresAt) && expiresAt > now &&
    (status === 'active' || status === 'trialing' || status === 'canceled');
}

// Exactly one known recurring plan, quantity one. Never infer membership from
// another studio product or use the maximum expiry of unrelated line items.
export function stripePlanExpiry(subscription: BillingRecord, priceIds: readonly string[]): number {
  const items = record(subscription.items);
  const rows = Array.isArray(items.data) ? items.data : [];
  if (items.has_more === true || rows.length !== 1) throw new Error('Unexpected Inkbound Stripe subscription items.');
  const row = record(rows[0]);
  const price = record(row.price);
  if (!priceIds.filter(Boolean).includes(string(price.id)) || row.quantity !== 1) {
    throw new Error('Stripe subscription is not an approved Inkbound price.');
  }
  const end = row.current_period_end ?? subscription.current_period_end;
  if (typeof end !== 'number' || !Number.isSafeInteger(end) || end <= 0 || end > 253402300799) return 0;
  return end * 1000;
}

export function stripeAccessProjection(entitlement: BillingRecord, status: StripeStatus, expiry: number, now: number) {
  // Preserve independently granted VIP, courtesy and trial access.
  const paid = stripePaidAccess(status, expiry, now);
  const effectiveSource = entitlement.vipEnabled === true ? 'vip' :
    paid ? 'subscription' :
    billingTimestampMillis(entitlement.courtesyPremiumUntil) > now ? 'courtesy' :
    billingTimestampMillis(entitlement.trialPremiumUntil) > now ? 'trial' : 'free';
  return { basePlan: effectiveSource === 'free' ? 'free' : 'premium', effectiveSource };
}

export function stripeEventOwnsSubscription(entitlement: BillingRecord, attempt: BillingRecord, uid: string, subscription: BillingRecord, live: boolean, now: number): boolean {
  const metadata = record(subscription.metadata);
  if (!uid || metadata.firebaseUid !== uid || subscription.livemode !== live || !string(subscription.id)) return false;
  if (entitlement.subscriptionProvider && entitlement.subscriptionProvider !== 'stripe' &&
      subscriptionBlocksCheckout(entitlement, now)) return false;
  const same = entitlement.subscriptionProvider === 'stripe' && entitlement.stripeSubscriptionId === subscription.id;
  const linkedAttempt = attempt.uid === uid && string(attempt.attemptId) !== '' &&
    metadata.inkboundCheckoutAttempt === attempt.attemptId;
  if (same) return true;
  // Delayed events for an old or unrelated subscription cannot replace the
  // currently owned subscription unless the new one has a reserved attempt.
  return linkedAttempt && !subscriptionBlocksCheckout(entitlement, now);
}
