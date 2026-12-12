// Public web release policy, not a payment authorization mechanism.
// The Stripe callable still independently enforces its server-side checkout gate.
export const WEB_SUPPORT_DEVELOPER_URL = 'https://buy.stripe.com/8x28wI5K22g30ohgtYa7C00';

// The Android candidate supports native checkout. The callable still requires
// an independent server gate and an active approved Play base plan.
export function androidBillingIsSupported(platform: string): boolean {
  return platform === 'android';
}

// A native StoreKit-capable build may display Apple plans, but the Firebase
// getAppStoreCheckoutStatus/beginAppStoreCheckout gates remain authoritative.
// A client build flag is never permission to charge an account.
export function iosBillingIsSupported(platform: string): boolean {
  return platform === 'ios';
}

export function webBillingIsOpen(production: boolean, native: boolean, devOptIn: string | undefined): boolean {
  return !native && (production || devOptIn === 'true');
}
