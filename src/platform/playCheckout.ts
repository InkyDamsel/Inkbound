import type { PremiumBillingPlan } from './runtimePremiumPurchase';

export interface PlayPurchaseResult {
  purchaseToken?: string;
  purchased?: boolean;
  pending?: boolean;
  acknowledged?: boolean;
  canceled?: boolean;
  notStarted?: boolean;
  message?: string;
}

interface CheckoutAttempt {
  attemptId: string;
  plan: PremiumBillingPlan;
  phase: 'prepared' | 'launched' | 'canceled';
}

interface PlayCheckoutDependencies {
  currentUid(): string | undefined;
  accountId(uid: string): Promise<string>;
  createAttemptId(): string;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  begin(input: { plan: PremiumBillingPlan; attemptId: string }): Promise<{ attemptId: string; accountId: string }>;
  cancel(input: { attemptId: string }): Promise<unknown>;
  queryPurchases(): Promise<{ purchases: PlayPurchaseResult[] }>;
  launch(input: { basePlanId: PremiumBillingPlan; obfuscatedAccountId: string }): Promise<PlayPurchaseResult>;
  verify(purchase: PlayPurchaseResult): Promise<void>;
}

// This is recovery information, not purchase authority. Only verified server
// entitlements unlock Premium; no purchase token is persisted in this marker.
export function createPlayCheckout(deps: PlayCheckoutDependencies) {
  let busy = false;
  const assertUser = (uid: string) => {
    if (deps.currentUid() !== uid) throw new Error('Sign back into your original Inkbound account to restore this purchase.');
  };
  const readAttempt = (key: string): CheckoutAttempt | undefined => {
    const raw = deps.storage.getItem(key);
    if (!raw) return undefined;
    let value: Partial<CheckoutAttempt>;
    try { value = JSON.parse(raw); } catch { throw new Error('An earlier checkout needs billing support before you can subscribe again.'); }
    if (!value || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.attemptId ?? '') ||
        !['monthly', 'annual'].includes(value.plan ?? '') || !['prepared', 'launched', 'canceled'].includes(value.phase ?? '')) {
      throw new Error('An earlier checkout needs billing support before you can subscribe again.');
    }
    return value as CheckoutAttempt;
  };
  const saveAttempt = (key: string, attempt: CheckoutAttempt) => deps.storage.setItem(key, JSON.stringify(attempt));
  const clearAttempt = (key: string, attempt?: CheckoutAttempt) => {
    if (attempt && readAttempt(key)?.attemptId === attempt.attemptId) deps.storage.removeItem(key);
  };
  const withOperation = async <T>(operation: (uid: string, accountId: string, key: string) => Promise<T>): Promise<T> => {
    if (busy) throw new Error('Wait for the current Google Play purchase or restore to finish.');
    const uid = deps.currentUid();
    if (!uid) throw new Error('Sign in before purchasing or restoring Premium.');
    busy = true;
    try {
      const accountId = await deps.accountId(uid);
      assertUser(uid);
      return await operation(uid, accountId, `inkbound:play-checkout:${accountId}`);
    } finally { busy = false; }
  };
  const releaseCanceledAttempt = async (uid: string, key: string, attempt: CheckoutAttempt) => {
    saveAttempt(key, { ...attempt, phase: 'canceled' });
    assertUser(uid);
    await deps.cancel({ attemptId: attempt.attemptId });
    assertUser(uid);
    clearAttempt(key, attempt);
  };
  const recoverPurchases = async (uid: string, key: string, attempt?: CheckoutAttempt) => {
    const result = await deps.queryPurchases();
    assertUser(uid);
    let restored = 0;
    for (const purchase of result.purchases ?? []) {
      assertUser(uid);
      if (!purchase.purchased) continue;
      await deps.verify(purchase);
      assertUser(uid);
      restored += 1;
    }
    if (restored > 0) clearAttempt(key, attempt);
    if (!restored && (result.purchases ?? []).some(purchase => purchase.pending)) {
      throw new Error('Your Google Play payment is pending. Premium will unlock after Google confirms payment.');
    }
    return restored;
  };

  return {
    isBusy: () => busy,
    purchase: (plan: PremiumBillingPlan) => withOperation(async (uid, accountId, key) => {
      let attempt = readAttempt(key);
      if (await recoverPurchases(uid, key, attempt)) return;
      if (attempt?.phase === 'canceled') {
        await releaseCanceledAttempt(uid, key, attempt);
        attempt = undefined;
      }
      if (attempt?.phase === 'launched') {
        throw new Error('Your earlier checkout still needs confirmation. Use Restore Purchases, or contact billing support before trying another purchase.');
      }
      if (attempt && attempt.plan !== plan) {
        throw new Error(`Retry the ${attempt.plan} plan to recover your earlier checkout before choosing a different plan.`);
      }
      if (!attempt) {
        attempt = { attemptId: deps.createAttemptId(), plan, phase: 'prepared' };
        saveAttempt(key, attempt);
      }
      // Persist before the request. A lost response can then retry the exact
      // reservation instead of leaving the account behind an unknown lock.
      assertUser(uid);
      const identity = await deps.begin({ plan, attemptId: attempt.attemptId });
      assertUser(uid);
      if (identity.attemptId !== attempt.attemptId || identity.accountId !== accountId) {
        throw new Error('Inkbound checkout identity could not be verified.');
      }
      saveAttempt(key, { ...attempt, phase: 'launched' });
      let purchase: PlayPurchaseResult;
      try {
        purchase = await deps.launch({ basePlanId: plan, obfuscatedAccountId: accountId });
      } catch (error) {
        if ((error as { code?: string })?.code === 'PLAY_PRELAUNCH') await releaseCanceledAttempt(uid, key, attempt);
        throw error;
      }
      if (purchase.canceled || purchase.notStarted) {
        await releaseCanceledAttempt(uid, key, attempt);
        if (purchase.notStarted) throw new Error(purchase.message || 'Google Play could not open checkout.');
        return;
      }
      assertUser(uid);
      await deps.verify(purchase);
      assertUser(uid);
      clearAttempt(key, attempt);
    }),
    restore: () => withOperation(async (uid, _accountId, key) => {
      const savedMarker = deps.storage.getItem(key);
      let attempt: CheckoutAttempt | undefined;
      // A damaged local recovery marker must not block a real store purchase
      // from restoring. Only successful server verification permits clearing it.
      try { attempt = readAttempt(key); } catch { /* Leave it until verified. */ }
      const restored = await recoverPurchases(uid, key, attempt);
      if (restored && savedMarker === deps.storage.getItem(key)) deps.storage.removeItem(key);
      if (!restored && attempt?.phase === 'canceled') await releaseCanceledAttempt(uid, key, attempt);
      return restored;
    }),
  };
}
