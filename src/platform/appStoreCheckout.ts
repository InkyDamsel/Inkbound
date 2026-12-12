/**
 * StoreKit orchestration for the Capacitor iOS adapter.
 *
 * No client-only entitlement mutation. Only a verified Firebase callable can
 * activate Premium. Native transactions stay unfinished until that succeeds.
 * In-flight purchase recovery never calls AppStore.sync or launches a charge.
 */
import type { PremiumBillingPlan } from './runtimePremiumPurchase';
import type { PluginListenerHandle } from '@capacitor/core';

export const APPLE_PRODUCT_IDS: Record<PremiumBillingPlan, string> = {
  monthly: 'com.inkydameinteractive.inkbound.premium.monthly',
  annual: 'com.inkydameinteractive.inkbound.premium.annual',
};

export interface ApplePurchaseTransaction {
  productId: string;
  transactionId: string;
  signedTransactionInfo: string;
}

export type ApplePurchaseResult =
  | ({ status: 'purchased' } & ApplePurchaseTransaction)
  | { status: 'pending' | 'canceled' };

export interface StoreKitPlugin {
  addListener(eventName: 'transactionUpdated', listener: () => void): Promise<PluginListenerHandle>;
  prices(): Promise<{ prices: Partial<Record<PremiumBillingPlan, string>> }>;
  purchase(input: { plan: PremiumBillingPlan; appAccountToken: string }): Promise<ApplePurchaseResult>;
  restore(): Promise<{ transactions: ApplePurchaseTransaction[] }>;
  recover(): Promise<{ transactions: ApplePurchaseTransaction[] }>;
  finish(input: { transactionId: string }): Promise<void>;
  manage(): Promise<void>;
  openExternal(input: { url: string }): Promise<void>;
}

interface CheckoutDeps {
  currentUid(): string | undefined;
  begin(): Promise<{ appAccountToken: string }>;
  launch(input: { plan: PremiumBillingPlan; appAccountToken: string }): Promise<ApplePurchaseResult>;
  restore(): Promise<{ transactions: ApplePurchaseTransaction[] }>;
  recover(): Promise<{ transactions: ApplePurchaseTransaction[] }>;
  verify(input: { signedTransactionInfo: string }): Promise<{ verified: boolean }>;
  finish(input: { transactionId: string }): Promise<void>;
  refresh(): void;
  logRecoveryFailure?(message: string): void;
}

const validTransaction = (transaction: ApplePurchaseTransaction): boolean =>
  Object.values(APPLE_PRODUCT_IDS).includes(transaction.productId) &&
  typeof transaction.transactionId === 'string' && /^[1-9]\d{4,29}$/.test(transaction.transactionId) &&
  typeof transaction.signedTransactionInfo === 'string' &&
  transaction.signedTransactionInfo.length > 100 &&
  transaction.signedTransactionInfo.length <= 100_000 &&
  transaction.signedTransactionInfo.split('.').length === 3;

const requireUid = (deps: CheckoutDeps): string => {
  const uid = deps.currentUid();
  if (!uid) throw new Error('Sign in to your Inkbound account before purchasing or restoring Apple subscriptions.');
  return uid;
};

export function createAppStoreCheckout(deps: CheckoutDeps) {
  let busy = false;
  const isBusy = () => busy;

  const verifyReceipt = async (uid: string, transaction: ApplePurchaseTransaction) => {
    if (!validTransaction(transaction)) {
      throw new Error('Apple did not provide a valid subscription transaction.');
    }
    if (deps.currentUid() !== uid) {
      throw new Error('The Inkbound account changed. Sign in to the original account and restore your purchase.');
    }
    // Firebase verifies Apple x5c JWS + current App Store Server status and
    // binds originalTransactionId to the server-owned Inkbound account UUID.
    const result = await deps.verify({ signedTransactionInfo: transaction.signedTransactionInfo });
    if (deps.currentUid() !== uid) {
      throw new Error('The Inkbound account changed while verifying the Apple subscription.');
    }
    if (!result.verified) {
      throw new Error('Apple has not confirmed an active subscription for this Inkbound account.');
    }
    deps.refresh();
    // Failure to finish must not undo already verified Premium. AppStore will
    // return this unfinished transaction on next foreground recovery.
    try {
      await deps.finish({ transactionId: transaction.transactionId });
    } catch {
      deps.logRecoveryFailure?.('Apple verified Premium but the transaction finish needs a retry.');
    }
  };

  const run = async <T>(callback: () => Promise<T>): Promise<T> => {
    if (busy) throw new Error('A previous Apple purchase or restore is still processing.');
    busy = true;
    try { return await callback(); } finally { busy = false; }
  };

  const purchase = async (plan: PremiumBillingPlan): Promise<void> => run(async () => {
    const uid = requireUid(deps);
    if (plan !== 'monthly' && plan !== 'annual') throw new Error('Choose a valid Inkbound+ subscription.');
    const { appAccountToken } = await deps.begin(); // Firebase gate BEFORE StoreKit.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(appAccountToken) ||
        deps.currentUid() !== uid) {
      throw new Error('Could not safely reserve an Apple subscription for this Inkbound account.');
    }
    const result = await deps.launch({ plan, appAccountToken });
    if (result.status !== 'purchased') {
      if (result.status === 'pending') {
        throw new Error('Apple is processing your purchase. Premium will unlock once payment is confirmed. You can use Restore Purchases later.');
      }
      return; // user canceled; no verification and no entitlement grant
    }
    if (result.productId !== APPLE_PRODUCT_IDS[plan]) {
      throw new Error('Apple returned a different subscription plan. Restore your purchase rather than paying again.');
    }
    await verifyReceipt(uid, result);
  });

  const collect = async (interactive: boolean): Promise<number> => run(async () => {
    const uid = requireUid(deps);
    const response = interactive ? await deps.restore() : await deps.recover();
    if (!Array.isArray(response.transactions)) throw new Error('Apple did not return valid restoration data.');
    const seen = new Set<string>();
    let restored = 0;
    const errors: string[] = [];
    for (const receipt of response.transactions) {
      if (seen.has(receipt.transactionId)) continue;
      seen.add(receipt.transactionId);
      try {
        await verifyReceipt(uid, receipt);
        restored++;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'Apple could not validate this transaction.');
      }
    }
    if (errors.length) {
      throw new Error(errors[0]); // ownership failures must not be silently accepted
    }
    return restored;
  });

  return {
    isBusy,
    purchase,
    restore: () => collect(true),
    recover: () => collect(false),
  };
}


/**
 * Coalesce StoreKit updates without losing an event while a purchase, restore,
 * sign-in or earlier recovery is in flight. Receipts remain in StoreKit (or
 * the native observer) until server verification; failures retry on the next
 * sign-in, foreground, online or StoreKit update, never in a tight loop.
 */
export function createAppStoreRecoveryQueue(deps: {
  ready(): boolean;
  isBusy(): boolean;
  recover(): Promise<number>;
  refresh(): void;
  logFailure(): void;
}) {
  let pending = false;
  let refreshPending = false;
  let draining = false;

  const resume = async (): Promise<void> => {
    if (draining || !deps.ready() || deps.isBusy()) return;
    draining = true;
    try {
      while (pending && deps.ready() && !deps.isBusy()) {
        pending = false;
        const refresh = refreshPending;
        refreshPending = false;
        try {
          await deps.recover();
        } catch {
          deps.logFailure();
        } finally {
          // Non-active changes (e.g. revocations) are reconciled by the
          // authoritative Apple server notification path, not local receipts.
          if (refresh && deps.ready()) deps.refresh();
        }
      }
    } finally {
      draining = false;
    }
  };

  return {
    request: (refresh = false): Promise<void> => {
      pending = true;
      refreshPending ||= refresh;
      return resume();
    },
    resume,
  };
}
