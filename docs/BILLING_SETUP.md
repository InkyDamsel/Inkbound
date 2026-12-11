# Inkbound Premium billing setup

Inkbound has one entitlement source of truth: `entitlements/{firebaseUid}` in Firestore. Clients may read their own entitlement, but only Firebase Functions can write it.

## Product contract

- Web checkout provider: Stripe Checkout
- Android checkout provider: Google Play Billing
- Canonical Premium entitlement: Firebase `entitlements/{uid}`
- Web USD monthly/annual prices: $6.99 / $59.99. Android displays Google Play's localized base-plan prices.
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

## 4. Web checkout stays live; Android native checkout has independent gates

The permanent source-controlled web release policy is in `src/config/billingReleasePolicy.ts` and `src/config/productPolicy.ts`. Production web builds show both recurring plans and the canonical one-time support link without shell variables or ignored env files. The old VITE_PREMIUM_SUBSCRIPTIONS_OPEN flag is a local web development opt-in only. iOS purchasing remains closed. Android checkout capability is compiled into the native billing candidate, never inherited from the web flag. Actual Android purchase buttons require a signed-in account, the server gate and a localized price returned by Google Play.

The Stripe server-side checkout gate in INKBOUND_STRIPE_CONFIG remains authoritative. Never modify a secret or deploy Functions just to build Hosting. Keep the billing hotfix in the release lineage; a stale backend deploy could undo the safeguards. Use `npm run firebase:deploy:web` from the verified current release branch; Hosting predeploy independently checks the built billing controls and support URL. Do not use the old divergent main or an unmerged feature worktree for release.

No payment details or secret keys are in the client policy. The support link is public, one-time, and not an entitlement grant. No additional test payment is necessary for a UI smoke test.

## 5. Android candidate deployment and activation

This is a staged release, not authorization to deploy or charge readers.

### Windows preparation

After pulling `release/android-native-billing-2026-12-11`, run
`./scripts/prepare-android-billing.ps1` from PowerShell. The script requires both
the preserved authentication checkpoint and reviewed billing history. It runs
the billing/authentication checks, uses the local Firebase/signing configuration
to build the release AAB, and only then configures the RTDN topic and deploys the
seven billing functions with checkout closed. Existing Stripe secret values and
other dotenv settings are retained. A failed command stops the sequence; a
retry uses normal Gradle incremental builds.

The Android billing Actions workflow separately compiles a debug app with the
repository's build-only fixture environment. It does not satisfy the real native
configuration gate, sign an upload bundle, deploy Functions or test a payment.

- Preserve the current Android authentication release lineage; integrate the billing branch without resetting divergent main or discarding local version metadata. Use a new unused version code for the signed candidate.
- Run `npm run test:billing-release`, `npm run lint`, `npm run functions:build`, and the existing Android release sync/build checks in one consolidated local pass. Resolve any failures before release.
- Use the existing Cloud runtime service account with the Android Publisher scope; do not create or distribute JSON keys.
- Configure the dedicated Pub/Sub topic `inkbound-play-billing` and allow the Google Play notification publisher `google-play-developer-notifications@system.gserviceaccount.com` to publish only to that topic. In Play Console, configure Real-time developer notifications to that fully qualified topic and verify the test notification. The trigger fetches canonical Play state rather than trusting message state.
- Deploy only the reviewed billing callables, Stripe checkout guard, Play notification trigger and entitlement refresh callable needed for this release. Keep `INKBOUND_PLAY_CHECKOUT_ENABLED=false` until the signed candidate and test configuration are ready. This is a non-secret Functions Boolean parameter, separate from Stripe config; no Stripe secret edits required.
- Activate both approved Play base plans for test purchase availability, register a license tester, open the native gate for the controlled candidate, verify purchase/restore and canonical Premium on the web before public rollout. Do not use a live payment card for the smoke test. Existing production builds with the old native closure do not expose checkout; verify rather than assume this for any other installed build.
- Disable the server gate if checkout needs to be paused; restore and backend verification remain available for already purchased subscriptions.
- A confirmed prelaunch failure or explicit store cancellation releases the matching checkout reservation. Ambiguous or pending outcomes must not be silently cleared or used to start another charge; recover the existing purchase first, or reconcile through support. Validate this lifecycle and notification delivery before release.

The Android client saves a checkout UUID, selected plan and recovery phase before requesting a reservation. `beginGooglePlayCheckout` requires that UUID and replays only the same account, plan and UUID. A lost response before launch can therefore be retried without losing the reservation identity. Once a native launch has an uncertain outcome, the client restores and verifies the purchase before allowing another launch. A confirmed cancellation can safely retry releasing its reservation. These local markers never grant Premium and contain no purchase tokens.

The billing regression command also exercises lost responses, restart recovery, cancellation retries, concurrent operations and account changes with fake store/server services. These checks do not replace the signed build and one controlled store purchase/restore check. Store responses without a valid expiry are rejected before changing the last verified entitlement.

No production activation, iOS StoreKit implementation, successful store payment, or full native build is implied by the presence of this branch.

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
