# Inkbound+ iOS subscriptions — StoreKit 2 implementation and activation plan

Owner: Inky Dame Interactive. Engineer: Dev Damien. Started: December 11, 2026.
Status: **StoreKit iOS and verified Apple backend staged in draft PR #29; NOT DEPLOYED, sandbox purchase and Xcode native build NOT VERIFIED. Public Apple checkout CLOSED by default.**

## Product/payment contract

Inkbound+ is an in-app digital feature subscription, so iOS must use **StoreKit in-app purchase**, not the Apple Pay wallet sheet. Android continues using Google Play Billing, and the website continues using Stripe. Readers signed into the same Firebase account keep their verified Premium entitlement on every platform.

The following StoreKit identifiers have been created in App Store Connect (owner-supplied screenshots):

| Plan | iOS product ID | Term | Intended US list price |
| --- | --- | --- | --- |
| Monthly | `com.inkydameinteractive.inkbound.premium.monthly` | 1 month | $6.99 |
| Annual | `com.inkydameinteractive.inkbound.premium.annual` | 1 year | $59.99 |

**Verified identifiers (December 11, 2026):** The publicly listed **Inkbound app Apple ID is `6819676622`** (`https://apps.apple.com/us/app/inkbound-reading-tracker/id6819676622`). The **Inkbound+ Monthly subscription Apple ID is `6846294294`**, shown in the **subscription's own details**, and is *not* the parent app Apple ID. Apple issues a distinct Apple ID for each in-app purchase; confusing them was a Dev Damien documentation error, not evidence the subscription was linked to another app. The owner created Monthly inside the **Inkbound Premium** group, using StoreKit product ID `com.inkydameinteractive.inkbound.premium.monthly` and **1 month** duration; state **Prepare for Submission**. Xcode's app target uses `PRODUCT_BUNDLE_IDENTIFIER = com.inkydameinteractive.inkbound` in both Debug and Release. Confirm the app Apple ID and bundle ID once in **General → App Information** before App Review. Availability and price setup are shown in later owner screenshots, but the exact US amount was not visible there; review submission is not confirmed. No deletion/recreation warranted. Apple reference: `https://developer.apple.com/help/app-store-connect/reference/in-app-purchases-and-subscriptions/in-app-purchase-information` and `https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/`.

**Product IDs checked against the owner's App Store Connect screenshots.** IDs are not the Google Play base-plan IDs. StoreKit's localized `displayPrice`, not a hardcoded US amount, must be displayed to a reader. Both products belong in **one** auto-renewable subscription group (single level, two durations).

**Owner-confirmed App Store Connect evidence (December 11, 2026):** **Inkbound+ Annual** created in the **Inkbound Premium** group with product ID `com.inkydameinteractive.inkbound.premium.annual`, duration **1 year**, state **Prepare for Submission**, and separate subscription Apple ID **`6846295364`** (not parent app ID). The initial screenshot showed neither upfront annual availability nor Annual subscription pricing. **Later owner screenshot confirms current Annual subscription pricing lists United States (USD) at $59.99, and the English (U.S.) localization lists display name `Inkbound+ Annual` and description `Advanced reading insights and reports`.** The later screenshot does not independently show the 1 Year Upfront availability status or multiseat Purchase Options; verify those separately before review. For the intended single $59.99/year charge, configure **1 Year Upfront** availability and leave **Monthly with a 12-Month Commitment** disabled. The latter is a distinct billing option, not the $6.99 month-to-month plan. Apple's help: https://developer.apple.com/help/app-store-connect/manage-subscriptions/set-availability-for-an-auto-renewable-subscription .

## Implemented on draft PR #29 (not deployed)

- **Native StoreKit 2:** `ios/App/App/InkboundStoreKitPlugin.swift` registered in the existing Capacitor bridge and Xcode App target. It supports localized prices, signed purchase results, manual Restore Purchases, noninteractive recovery of unfinished transactions, finish *only after* canonical server verification, native Apple subscription-management sheet, and allowlisted external provider management.
- **iOS adapter:** `src/platform/appStoreCheckout.ts` and `src/platform/iosStoreKitBilling.ts`. Purchases are gated by `getAppStoreCheckoutStatus` and `beginAppStoreCheckout` before any StoreKit charge. Missing/unavailable server functions fail closed; no iOS Stripe purchase redirect. The iOS Premium modal uses Apple's localized StoreKit prices, not hardcoded US figures, with native platform-specific wording.
- **Server signature validation:** official `@apple/app-store-server-library@3.1.0` pinned in Functions lockfile. The three bundled Apple PKI root certificate fingerprints are verified in CI. Device JWS, current Apple server-signed transaction JWS, renewal JWS and V2 notification signatures are verified against bundle `com.inkydameinteractive.inkbound`, Apple app ID `6819676622`, subscription group ID `22694495`, expected environment and approved product IDs.
- **Canonical entitlement:** `functions/src/appleBillingLedger.ts` persists a server-created UUID per signed-in Firebase UID, immutable original-transaction ownership, receipt evidence, current status, expiration/revocation, and canonical entitlements transactionally. The API queries Apple's authenticated current subscription state rather than trusting a client-declared status. An active Stripe or Play subscription cannot be overwritten. Monthly/Annual crossgrades can change original transaction ID and are reconciled using Apple's verified group status and the same user token.
- **Server endpoints:** `getAppStoreCheckoutStatus`, `beginAppStoreCheckout`, `verifyAppStoreSubscription`, and `appStoreSubscriptionNotification` (App Store Server Notifications V2). Apple's public checkout flag `INKBOUND_APP_STORE_CHECKOUT_ENABLED` defaults to **false**; a *single verified Firebase test email* can be allowlisted separately. `getMyEntitlement` performs periodic server-authenticated Apple status refresh for web, Android, and iOS readers. Apple's private signing key is read only from a Firebase Secret Manager secret.
- **Automatic safeguards:** policy regressions, native bridge/static checks, purchase/restore concurrency and user-switch regressions, official forged-JWS rejection and root-pin checks. A green Cloud Functions build alone does **not** prove an actual Apple transaction occurred.

**Still required before release:** Apple IAP private API key and issuer/key IDs stored locally and uploaded securely to Firebase Secret Manager; isolated deployment with public gate false; V2 production/sandbox endpoint configured; one successful Mac/Xcode native build; tightly scoped signed device/sandbox purchase and refund/expiration test; new iOS app version/TestFlight and first subscription review; owner approval before enabling public iOS checkout. Do not claim any of those as verified until observed.

## Installation and secure sandbox activation (owner's devices)

1. Obtain the **In-App Purchase API key** from **App Store Connect → Users and Access → Integrations → In-App Purchase**. This is **not** an ordinary App Store Connect API key. Save the downloaded `.p8` file **outside the Inkbound repo**. Keep the key private; do not paste it into chat or commit it. Note the IAP Key ID and Issuer ID on the same page.
2. On the existing **Windows development checkout**, fetch the isolated branch `feature/ios-storekit-premium-2026-12-11` and run `& .\\scripts\\prepare-ios-storekit-billing.ps1 -Mode Check`. Once its source tests pass, explicitly authorize `-Mode Deploy` using the key stored locally and one verified Firebase Inkbound tester email. The script writes the key to a temporary private-local JSON file, uploads it to Secret Manager, deletes the temporary file and targets **only four Apple functions plus `getMyEntitlement`**. It preserves the existing Android/Stripe env, **does not redeploy the live getMyEntitlement callable during initial sandbox setup**, and re-reads both new Apple public gates as **false**. After Apple sandbox receipt and notification lifecycle is verified, deploy and validate the independent `getMyEntitlement` Apple-refresh change as a separate, explicitly approved step; the existing live callable already returns canonical `subscriptionProvider`, `subscriptionStatus`, and `paidPremiumUntil` written by the new Apple verification function.
3. Copy the verified `appStoreSubscriptionNotification` HTTPS URL printed by the deployment script into App Store Connect's **App Store Server Notifications V2** settings for **both Production and Sandbox**. Use the same URL only if Apple allows both fields. Request Apple's test notification and verify a signed TEST event was received before purchasing.
4. On the **Mac**, fetch/switch to the same branch and run `bash scripts/verify-ios-storekit-on-mac.sh`. This builds a Simulator App without signing, charging or submitting. Resolve native compile errors first. Then build/sign for a test device via Xcode, using the existing iOS app bundle ID, preserving users' installed data.
5. Create a **Sandbox Apple Account** under App Store Connect tester settings. Sign into the same *verified Firebase Inkbound test account* used by the backend allowlist, but use Apple's separate Sandbox Account for the StoreKit purchase. Apple sandbox cards do **not** charge a real payment method. Do **not** use a production Visa card.
6. Perform a **minimal controlled test**: one Monthly sandbox purchase → Firebase Premium → same signed-in web/Android Premium → Restore Purchases → cancellation/expiration → Free, then one Annual test for the correct product, price and Premium activation. Automated tests cover repeat error cases; no 300-case manual marathon.
7. Only after green evidence, create a new iOS app version, attach both subscriptions for first review, and obtain the owner's explicit approval before public Apple checkout is enabled. Never submit with unverified Server Notifications or paid entitlement lifecycle.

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

**Manual test budget requested by owner — avoid repetitive 300-case testing:** Use automated tests for receipt signature, mismatched owners, expired/refunded transactions, notifications and retries. On real sandbox/TestFlight devices perform only the essential controlled smoke paths: one Monthly sandbox purchase covering canonical Premium activation and same-account web access, restore and cancellation/expiry, plus one Annual sandbox purchase covering correct product/price and activation. Do not use production payment cards. A failed path gets a focused retest, not wholesale manual replay. This is a target for test efficiency, not a waiver of security/release gates. The server-side code is staged but not deployed, so no Apple purchases are enabled yet.

## iOS release safety

- Never change app library or reading-session storage to test billing.
- Do not delete or reinstall the existing iOS app to get a clean sandbox environment; verify upgrade over the installed build.
- Keep the Android public checkout and Stripe config untouched; do not run `firebase:deploy:functions` indiscriminately.
- A passing static/CI check does not establish a functioning Apple sandbox purchase; verify the complete signed transaction and refund/expiration lifecycle before review.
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
