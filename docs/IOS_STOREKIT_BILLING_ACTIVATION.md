# Inkbound+ iOS subscriptions — StoreKit 2 implementation and activation plan

Owner: Inky Dame Interactive. Engineer: Dev Damien. Started: December 11, 2026.
Status: **native StoreKit foundation staged only — NOT READY FOR PURCHASING OR RELEASE**.

## Product/payment contract

Inkbound+ is an in-app digital feature subscription, so iOS must use **StoreKit in-app purchase**, not the Apple Pay wallet sheet. Android continues using Google Play Billing, and the website continues using Stripe. Readers signed into the same Firebase account keep their verified Premium entitlement on every platform.

The native StoreKit product IDs proposed for App Store Connect are:

| Plan | iOS product ID | Term | Intended US list price |
| --- | --- | --- | --- |
| Monthly | `com.inkydameinteractive.inkbound.premium.monthly` | 1 month | $6.99 |
| Annual | `com.inkydameinteractive.inkbound.premium.annual` | 1 year | $59.99 |

**Verified identifiers (December 11, 2026):** The publicly listed **Inkbound app Apple ID is `6819676622`** (`https://apps.apple.com/us/app/inkbound-reading-tracker/id6819676622`). The **Inkbound+ Monthly subscription Apple ID is `6846294294`**, shown in the **subscription's own details**, and is *not* the parent app Apple ID. Apple issues a distinct Apple ID for each in-app purchase; confusing them was a Dev Damien documentation error, not evidence the subscription was linked to another app. The owner created Monthly inside the **Inkbound Premium** group, using StoreKit product ID `com.inkydameinteractive.inkbound.premium.monthly` and **1 month** duration; state **Prepare for Submission**. Xcode's app target uses `PRODUCT_BUNDLE_IDENTIFIER = com.inkydameinteractive.inkbound` in both Debug and Release. Confirm the app Apple ID and bundle ID once in **General → App Information** before App Review. Availability and price setup are shown in later owner screenshots, but the exact US amount was not visible there; review submission is not confirmed. No deletion/recreation warranted. Apple reference: `https://developer.apple.com/help/app-store-connect/reference/in-app-purchases-and-subscriptions/in-app-purchase-information` and `https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/`.

**Verify the product IDs in App Store Connect BEFORE creating products or shipping code.** IDs are not the Google Play base-plan IDs. StoreKit's localized `displayPrice`, not a hardcoded US amount, must be displayed to a reader. Both products belong in **one** auto-renewable subscription group (single level, two durations).

**Owner-confirmed App Store Connect evidence (December 11, 2026):** **Inkbound+ Annual** created in the **Inkbound Premium** group with product ID `com.inkydameinteractive.inkbound.premium.annual`, duration **1 year**, state **Prepare for Submission**, and separate subscription Apple ID **`6846295364`** (not parent app ID). The initial screenshot showed neither upfront annual availability nor Annual subscription pricing. **Later owner screenshot confirms current Annual subscription pricing lists United States (USD) at $59.99, and the English (U.S.) localization lists display name `Inkbound+ Annual` and description `Advanced reading insights and reports`.** The later screenshot does not independently show the 1 Year Upfront availability status or multiseat Purchase Options; verify those separately before review. For the intended single $59.99/year charge, configure **1 Year Upfront** availability and leave **Monthly with a 12-Month Commitment** disabled. The latter is a distinct billing option, not the $6.99 month-to-month plan. Apple's help: https://developer.apple.com/help/app-store-connect/manage-subscriptions/set-availability-for-an-auto-renewable-subscription .

## Completed foundation (feature branch)

- `ios/App/App/InkboundStoreKitPlugin.swift`: local Capacitor 8 bridge with StoreKit 2 `prices`, `purchase`, `restore`, `finish`, `manage`. Handles purchase success, pending, and cancellation separately. The purchase request accepts a **server-issued UUID `appAccountToken`**. Return Apple signed transaction JWS to Firebase; native StoreKit verification alone does not grant Premium.
- Registered plugin in the existing singular `InkboundBridgeViewController` and Xcode App target's Sources. iOS 15+ StoreKit 2 APIs only.
- Existing `src/platform/initializeIOSRuntime.ts` remains **fail-closed**: `canShowPurchaseOptions = false`, `isAvailable = false`, no Stripe redirect, no runtime call to the new plugin. No iOS purchase button is active.

**Not done / must not be represented as complete:** Apple server cryptographic signature validation, account ownership binding, callable checkout gating, lifecycle notification handling, iOS JS adapter, subscription provider management for `app_store`, iOS signed archive, App Store Connect subscription products and payment setup, StoreKit sandbox test, paid-transaction verification, TestFlight purchase or App Review.

## Server requirements (must precede iOS purchase-button activation)

1. Use Apple's maintained App Store Server Node library (Node 22+), validate Apple JWS certificate chain against approved Apple PKI roots and production/sandbox bundle/environment, never parse an unsigned JWT and grant Premium from it. Keep private API keys, issuer/key IDs, Apple ID and product configuration in managed backend secrets; never embed them in the app.
2. Add independent `INKBOUND_APP_STORE_CHECKOUT_ENABLED=false` server gate, plus a single tester allowlist if required. Fetch localized product prices only for an authorized app user. No iOS checkout without server confirmation; preserve existing Android gate.
3. Bind purchases to the **same signed-in Firebase UID**. Server issues a stable UUID `appAccountToken` for each UID and records it alongside any original transaction ID. Validate the signed transaction's bundle ID, Apple environment, product ID, purchase type, app account token or existing securely bound original transaction. A purchase owned by another reader must never grant Premium.
4. On first verification, persist a uniquely indexed original transaction ID, its app-user owner and verified signed transaction state in server-only `billingSubscriptions`, then update `entitlements/{uid}` transactionally. Never overwrite an unrelated active Stripe or Google Play entitlement, and never store account-private purchase proofs in client-accessible Firestore.
5. Verify current status/expiry/revocation and handle cancellation, renewals, billing retries, refunds and out-of-order updates. Use **App Store Server Notifications V2** with signed JWS verification; optionally requery App Store Server API to resolve conflicting/out-of-order notifications. Reactivate only from verified current paid-through dates.
6. Only once server verification succeeds, finish the StoreKit transaction and refresh the canonical Firebase entitlement; **pending/canceled/unverified** purchases must never activate Premium. Restore on same user/device should reverify with backend; switching Firebase accounts must not transfer purchases.
7. Expand provider management enum to `app_store`: on iOS open native Apple subscription-management sheet; on Android/web link to Apple's subscription settings when the canonical entitlement provider is Apple. Do not accidentally route Apple subscribers to Stripe.
8. Add negative-path tests: tampered JWS, mismatched bundle or account token, sandbox vs production, expired/revoked, already-owned original transaction, active different-provider subscription, pending purchase, offline restart, force-closed app, sandbox renewal and cancellation, stale notification, entitlement restore, same-account web/Android Premium.
9. Keep native purchase launch disabled until Apple sandbox end-to-end test verifies purchase -> backend Premium -> web recognition -> cancel -> expiration -> Free, and the owner explicitly authorizes a public gate.

## Important 2026 App Store Connect default: Multiseat purchasing

As of December 2026, newly created auto-renewable subscriptions default to **Multiseat Purchases: Allowed** and availability in Apple Business and Apple School Manager, as confirmed in the owner's Annual subscription screenshot. Multiseat means a buyer can purchase several seats and allocate them to distinct users. **The current Inkbound+ Firebase entitlement model only binds a transaction to one verified user account.** It does not support multiseat invitations, assignees, multi-user entitlement reconciliation or group lifecycle events. Offering it would risk charged users without the correct Premium access.

**Prelaunch App Store Connect gate for BOTH Monthly and Annual:** In **Purchase Options > Edit**, choose **No, don't allow multiseat purchases** and **App Store only**, then save. Keep Family Sharing off until separately designed, as enabling it cannot be undone. Verify in the product details that the setting reads **Multiseat Purchases: Not Allowed** and **Available for Purchase From: App Store**. **Owner confirmation (December 11, 2026):** For both Monthly and Annual, Purchase Options were already configured to **App Store only** and **Multiseat Purchases: Not Allowed**. This is owner-reported, not independently re-read from App Store Connect; confirm on the product details before submitting for review.

Apple primary documentation: https://developer.apple.com/help/app-store-connect/manage-subscriptions/manage-purchase-options-for-auto-renewable-subscriptions/ and https://developer.apple.com/documentation/storekit/supporting-multiseat-purchases-in-your-app.

## App Store Connect work (requires the owner)

1. Verify active Apple Developer enrollment, **Paid Apps Agreement**, banking, and tax status in App Store Connect. No credentials or API private keys should be pasted into chat or committed to GitHub.
2. In Inkbound > Monetization > Subscriptions: create one `Inkbound+` auto-renewable group, then the two monthly/annual products with the exact IDs above, localization, disclosure, duration and intended US prices. Add availability. Check `Manage purchase options`/multiseat settings and any Family Sharing implications rather than accepting defaults without review.
3. **VERIFIED with owner-supplied App Store Connect → General → App Information screenshot (December 11, 2026):** parent app Apple ID is `6819676622`, app bundle ID is `com.inkydameinteractive.inkbound` (matches Xcode App target), and app SKU is `inkbound-ios`. **Do not use the Monthly subscription's separate Apple ID `6846294294` as the app Apple ID** in App Store Server verification configuration. Configure App Store Server Notifications **V2** production and sandbox HTTPS endpoints only after backend deployment and receipt verification.
4. Create a sandbox tester in App Store Connect. Sandbox is separate from the real Apple Account. Test in TestFlight with a real iOS device, not a paid production card.
5. Apple's **first** auto-renewable subscription submission must accompany a new iOS app version for review.

## Subscription level parity and minimal manual test commitment

**Owner screenshot (December 11, 2026):** Inkbound Premium subscription group shows Monthly at **Level 1** and Annual at **Level 2** even though both unlock the same Premium entitlement. **Before App Review, use Subscription Group > Subscriptions > Edit to put BOTH plans in Level 1**, rather than merely reversing their order. This keeps plan-duration switches as same-tier crossgrades rather than misleading upgrade/downgrade transitions. Apple guidance: https://developer.apple.com/help/app-store-connect/reference/in-app-purchases-and-subscriptions/auto-renewable-subscription-information/ . **Owner screenshot (December 11, 2026):** The subscription-group list now displays **Level 1** for *both* Inkbound+ Monthly and Inkbound+ Annual. **Owner later confirmed on December 11, 2026 that they finished and exited the subscription-level setup.** Both plans were visually shown at Level 1. This is owner-confirmed configuration; independent App Store Connect readback is not accessible to Dev Damien.

**Manual test budget requested by owner — avoid repetitive 300-case testing:** Use automated tests for receipt signature, mismatched owners, expired/refunded transactions, notifications and retries. On real sandbox/TestFlight devices perform only the essential controlled smoke paths: one Monthly sandbox purchase covering canonical Premium activation and same-account web access, restore and cancellation/expiry, plus one Annual sandbox purchase covering correct product/price and activation. Do not use production payment cards. A failed path gets a focused retest, not wholesale manual replay. This is a target for test efficiency, not a waiver of security/release gates. The backend server verifier, App Store Server Notifications and iOS JS adapter are still pending, so no purchases are enabled yet.

## iOS release safety

- Never change app library or reading-session storage to test billing.
- Do not delete or reinstall the existing iOS app to get a clean sandbox environment; verify upgrade over the installed build.
- Keep the Android public checkout and Stripe config untouched; do not run `firebase:deploy:functions` indiscriminately.
- The StoreKit bridge is not a billing implementation until independent server verification + account ownership + notifications are implemented and validated.
- Verify Xcode App build and existing scene lifecycle on Mac before review. GitHub Linux checks and source inspection are NOT an iOS native compile.
- Report only observed StoreKit transactions and entitlement state as passed; avoid guessing.

## References

Apple App Review guidelines: https://developer.apple.com/app-store/review/guidelines/
Apple subscriptions: https://developer.apple.com/app-store/subscriptions/
App Store Server Notifications V2: https://developer.apple.com/documentation/storekit/enabling-app-store-server-notifications
Official server library: https://github.com/apple/app-store-server-library-node
Capacitor 8 native iOS plugin guide: https://capacitorjs.com/docs/v8/plugins/ios
Apple first subscription submission: https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-in-app-purchase

ICC is presently disconnected per owner. Check existing ICC Inkbound tasks before recording this work there; do not create a duplicate or claim ICC persistence.
