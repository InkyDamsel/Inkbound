# Inkbound Premium billing setup

Inkbound has one entitlement source of truth: `entitlements/{firebaseUid}` in Firestore. Clients may read their own entitlement, but only Firebase Functions can write it.

## Product contract

- Web checkout provider: Stripe Checkout
- Android checkout provider: Google Play Billing
- Canonical Premium entitlement: Firebase `entitlements/{uid}`
- Monthly price shown in Inkbound: $6.99 USD
- Annual price shown in Inkbound: $59.99 USD
- Google Play subscription product ID: `inkbound_premium`
- Google Play base plan IDs: `monthly` and `annual`

Do not change the Play IDs in Console without changing the native/server constants in Inkbound first.

## 1. Stripe

Create one Premium product in Stripe with two recurring prices:

- Monthly: $6.99 USD / month
- Annual: $59.99 USD / year

Copy both `price_...` IDs.

Deploy the billing functions once so Firebase prints the URL for `stripeBillingWebhook`. In Stripe Workbench / Webhooks, add that HTTPS endpoint and subscribe to:

- `checkout.session.completed`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`

Copy the webhook signing secret (`whsec_...`).

Configure the single Firebase JSON secret:

```powershell
npm run firebase:secret:stripe
```

Enter one line of valid JSON when prompted:

```json
{"secretKey":"sk_live_...","webhookSecret":"whsec_...","monthlyPriceId":"price_...","annualPriceId":"price_..."}
```

Then redeploy Functions:

```powershell
npm run firebase:deploy:functions
```

Stripe Checkout and the Stripe Customer Portal are created on the server. No Stripe secret key or customer-specific portal URL belongs in the web/Android bundle.

## 2. Google Play Console

Under Monetize > Products > Subscriptions, create:

- Product ID: `inkbound_premium`

Create two auto-renewing base plans:

- Base plan ID: `monthly` — monthly billing period, launch price matching $6.99 USD
- Base plan ID: `annual` — yearly billing period, launch price matching $59.99 USD

Activate the subscription/base plans in the closed-test-compatible configuration before testing purchases.

Inkbound uses Google Play Billing Library 9.1.0. Android never redirects Premium purchases to Stripe.

## 3. Let Firebase verify Play purchases

The deployed Firebase Functions service account must be allowed to use the Google Play Android Publisher API for this developer account/app. Grant the Firebase Functions runtime service account the required Play Console API access for subscriptions/orders.

The verification function calls `purchases.subscriptionsv2.get` for package:

`com.inkydameinteractive.inkbound`

The client sends a SHA-256 hash of the Firebase UID as Play's `obfuscatedAccountId`. The server compares the returned account identifier before granting Premium.

Verified purchase tokens are stored only in the server-only `billingSubscriptions` collection. Firestore rules do not expose that collection to clients.

## 4. Web subscriptions are live; native purchases remain closed

The permanent source-controlled web release policy is in `src/config/billingReleasePolicy.ts` and `src/config/productPolicy.ts`. Production web builds show both recurring plans and the canonical one-time support link without shell variables or ignored env files. The old VITE_PREMIUM_SUBSCRIPTIONS_OPEN flag is a local web development opt-in only. Android/iOS purchases stay closed even if that flag is true. Reopening native purchases requires a separate reviewed release.

The Stripe server-side checkout gate in INKBOUND_STRIPE_CONFIG remains authoritative. Never modify a secret or deploy Functions just to build Hosting. Keep the billing hotfix in the release lineage; a stale backend deploy could undo the safeguards. Use `npm run firebase:deploy:web` from the verified current release branch; Hosting predeploy independently checks the built billing controls and support URL. Do not use the old divergent main or an unmerged feature worktree for release.

No payment details or secret keys are in the client policy. The support link is public, one-time, and not an entitlement grant. No additional test payment is necessary for a UI smoke test.

## Required release tests

1. Web monthly checkout -> entitlement becomes Premium -> Android sees Premium.
2. Web annual checkout -> entitlement becomes Premium.
3. Stripe Customer Portal opens for a Stripe subscriber.
4. Android monthly purchase -> server verifies -> purchase acknowledged -> web sees Premium.
5. Android annual purchase -> same flow.
6. Android Restore Google Play purchase works after reinstall/sign-in.
7. Google Play Manage Subscription opens Play, not Stripe.
8. Canceled subscription retains access only through its paid-through date.
9. Expired/stale paid-through date cannot leave Premium enabled forever.
10. VIP/courtesy Premium still works independently of paid subscriptions.

Do not use a client-side plan flag as payment proof. Stripe/Google Play state must be verified by the backend before the canonical entitlement changes.
