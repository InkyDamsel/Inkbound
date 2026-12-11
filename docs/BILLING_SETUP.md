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

Activate the subscription/base plans in Play Console before testing purchases; no separate testing track is required for a license tester.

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

### Android 30.0.15 no-test-track checkout verification (December 11, 2026)

Observed: production Play Console accepted 3015 (30.0.15) as a saved, unsubmitted production change; both `monthly` and `annual` base plans are Active (175 regions each). The owner supplied signed AAB SHA256 `2DA10B851D1E45ECC75FDF27843CE4530F52C347C709ED3BAD86D8A58A4F604F`. Firebase deployed the six billing callables in `us-central1` and the Pub/Sub notification handler in `us-east1`, with a confirmed Play RTDN test receipt and retry enabled. The notification region differs from the callables; the preparation script's readback was corrected. The public checkout gate was previously confirmed false. No real subscription test or Premium entitlement verification has succeeded yet.

The owner declined an internal test track. Play Billing license testers may use test purchases without real charges, but this app requires Firebase App Check via Play Integrity. The safest route avoids replacing a Play-signed existing app with a separately signed APK. Distribute 3015 through the regular Play production update while keeping checkout disabled for everyone except a single verified Firebase test account. Only that account can see localized prices and start checkout when `INKBOUND_PLAY_CHECKOUT_ENABLED=false` and `INKBOUND_PLAY_CHECKOUT_TEST_EMAIL` exactly matches its verified Firebase email. Both `getGooglePlayCheckoutStatus` and `beginGooglePlayCheckout` independently enforce the exception; restore and server verification are not gated. No debug token or signing-key bypass is required for a Play-installed build.

Register the matching Google Play account under **Manage account → Play apps settings → Monetization settings → License testing**; ensure a separate non-Premium Inkbound login has the same verified email. Run `scripts/authorize-android-play-tester.ps1` from the Windows checkout once the reviewed backend changes are pulled. That script prompts locally for the account address, preserves all other Functions settings, requires the public gate to remain `false`, redeploys only the two checkout entrypoints, and verifies both backends. It does not deploy the app or enable public checkout.

After the Play-installed 3015 update is available, use the Google Play test payment method to make **one monthly test purchase**, verify Premium on device and web plus purchase acknowledgement, and reopen or restore to confirm recovery. Real payment methods should not be selected for this smoke test. The test subscription may renew on an accelerated schedule; cancel it through Google Play after verifying to avoid continuing test renewals. Public checkout may only be enabled by a separate explicit owner decision after observed payment, entitlement and recovery evidence. If the test fails, leave the public gate closed, investigate billing only, and preserve the canonical entitlement and purchase audit records.

This tester-only authorization is a backend-only addition after the signed AAB build: it must compile and pass the billing and project security CI gates before targeted deployment. It does not require a new Android bundle. Do not conflate a saved 3015 production draft with a published app, or a delivered RTDN test message with a successful purchase.
