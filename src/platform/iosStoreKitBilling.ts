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
  createAppStoreCheckout, type StoreKitPlugin,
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
let recoveryRunning = false;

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
    purchase: nativeCheckout.purchase,
    restore: nativeCheckout.restore,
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
    const attemptRecovery = async () => {
      if (recoveryRunning || nativeCheckout.isBusy() || !functions || !auth?.currentUser) return;
      recoveryRunning = true;
      try {
        // Unfinished transactions only; no Apple sign-in prompt, no charge.
        await nativeCheckout.recover();
      } catch {
        console.info('Apple unfinished purchase verification will retry on foreground or Restore Purchases.');
      } finally {
        recoveryRunning = false;
      }
    };
    onAuthStateChanged(auth, user => { if (user) void attemptRecovery(); });
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void attemptRecovery();
    }).catch(() => {
      console.info('Automatic Apple purchase recovery is unavailable; manual Restore Purchases remains available.');
    });
  }

  // Explicitly retain Apple's subscription management URL for cross-device
  // callers even though same-device iOS management opens the native sheet.
  void APP_STORE_MANAGEMENT_URL;
}
