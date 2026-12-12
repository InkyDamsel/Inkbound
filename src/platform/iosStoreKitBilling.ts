/**
 * Inkbound+ iOS billing adapter. Native StoreKit is the ONLY iOS purchase
 * surface. Firebase server verification is the only Premium authority.
 *
 * The latest iOS release must not be shipped until Apple backend functions,
 * configured App Store Server secrets and sandbox purchases are verified.
 */
import { registerPlugin } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { onAuthStateChanged } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { auth, functions } from '../lib/firebase';
import {
  createAppStoreCheckout, createAppStoreRecoveryQueue, type StoreKitPlugin,
} from './appStoreCheckout';
import {
  configureRuntimePremiumPurchase,
  signalPremiumEntitlementRefresh,
} from './runtimePremiumPurchase';
import {
  APP_STORE_MANAGEMENT_URL,
  PLAY_MANAGEMENT_URL,
  configureRuntimeSubscriptionManagement,
  getStripeSubscriptionPortalUrl,
} from './runtimeSubscriptionManagement';

const StoreKit = registerPlugin<StoreKitPlugin>('InkboundStoreKit');
let checkout: ReturnType<typeof createAppStoreCheckout> | undefined;
let recoveryRegistered = false;
let recoveryQueue: ReturnType<typeof createAppStoreRecoveryQueue> | undefined;

function requireBilling() {
  if (!functions || !auth?.currentUser) {
    throw new Error('Sign in to your Inkbound account before starting or restoring an Apple subscription.');
  }
  return functions;
}

export function initializeIOSStoreKitBilling() {
  const nativeCheckout = checkout ??= createAppStoreCheckout({
    currentUid: () => functions ? auth?.currentUser?.uid : undefined,
    begin: async () => {
      const callable = httpsCallable<void, { appAccountToken: string }>(requireBilling(), 'beginAppStoreCheckout');
      return (await callable()).data;
    },
    launch: input => StoreKit.purchase(input),
    verify: async input => {
      const callable = httpsCallable<typeof input, { verified: boolean }>(requireBilling(), 'verifyAppStoreSubscription');
      return (await callable(input)).data;
    },
    finish: input => StoreKit.finish(input),
    restore: () => StoreKit.restore(),
    recover: () => StoreKit.recover(),
    refresh: signalPremiumEntitlementRefresh,
    logRecoveryFailure: message => console.warn(message),
  });

  const recovery = recoveryQueue ??= createAppStoreRecoveryQueue({
    ready: () => Boolean(functions && auth?.currentUser),
    isBusy: nativeCheckout.isBusy,
    recover: nativeCheckout.recover,
    refresh: signalPremiumEntitlementRefresh,
    logFailure: () => console.info('Apple purchase recovery will retry on sign-in, foreground, online or Restore Purchases.'),
  });

  configureRuntimePremiumPurchase({
    isAvailable: () => Boolean(auth?.currentUser && functions),
    canRestore: () => Boolean(auth?.currentUser && functions),
    canShowPurchaseOptions: () => true,
    requiresStorePrices: () => true,
    getPrices: async () => {
      if (!auth?.currentUser || !functions) return {};
      // StoreKit cannot show an actionable purchase price until the *server*
      // approves this Firebase account. A missing callable fails CLOSED.
      const status = httpsCallable<void, { open: boolean }>(functions, 'getAppStoreCheckoutStatus');
      if (!(await status()).data.open) return {};
      const priceResult = await StoreKit.prices();
      const prices = priceResult.prices || {};
      return {
        ...(typeof prices.monthly === 'string' && prices.monthly.trim() ? { monthly: prices.monthly } : {}),
        ...(typeof prices.annual === 'string' && prices.annual.trim() ? { annual: prices.annual } : {}),
      };
    },
    purchase: async plan => {
      try { await nativeCheckout.purchase(plan); }
      finally { void recovery.resume(); }
    },
    restore: async () => {
      try { return await nativeCheckout.restore(); }
      finally { void recovery.resume(); }
    },
  });

  configureRuntimeSubscriptionManagement({
    isAvailable: () => Boolean(auth?.currentUser && functions),
    open: async provider => {
      if (provider === 'app_store') {
        await StoreKit.manage();
        return;
      }
      if (provider === 'google_play') {
        await StoreKit.openExternal({ url: PLAY_MANAGEMENT_URL });
        return;
      }
      if (provider === 'stripe') {
        await StoreKit.openExternal({ url: await getStripeSubscriptionPortalUrl() });
        return;
      }
      // Never send a subscription owner to the wrong billing provider.
      throw new Error('Inkbound could not identify the original subscription provider.');
    },
  });

  if (!recoveryRegistered && auth) {
    recoveryRegistered = true;
    // Native observation begins before JS/auth. The retained event and initial
    // auth recovery together cover purchases completed before sign-in.
    void StoreKit.addListener('transactionUpdated', () => {
      void recovery.request(true);
    }).catch(() => {
      console.info('Apple live update listener unavailable; foreground and manual recovery remain available.');
    });
    onAuthStateChanged(auth, user => { if (user) void recovery.request(); });
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void recovery.request();
    }).catch(() => {
      console.info('Automatic Apple foreground recovery is unavailable; manual Restore Purchases remains available.');
    });
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => { void recovery.request(); });
    }
  }

  // Explicitly retain Apple's subscription management URL for cross-device
  // callers even though same-device iOS management opens the native sheet.
  void APP_STORE_MANAGEMENT_URL;
}
