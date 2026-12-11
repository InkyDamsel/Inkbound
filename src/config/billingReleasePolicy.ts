// Public web release policy, not a payment authorization mechanism.
// The Stripe callable still independently enforces its server-side checkout gate.
export const WEB_SUPPORT_DEVELOPER_URL = 'https://buy.stripe.com/8x28wI5K22g30ohgtYa7C00';

export function webBillingIsOpen(production: boolean, native: boolean, devOptIn: string | undefined): boolean {
  return !native && (production || devOptIn === 'true');
}
