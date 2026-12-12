import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('ios/App/App/InkboundStoreKitPlugin.swift', 'utf8');
const bridge = readFileSync('ios/App/App/InkboundBridgeViewController.swift', 'utf8');
const xcode = readFileSync('ios/App/App.xcodeproj/project.pbxproj', 'utf8');
const runtime = readFileSync('src/platform/initializeIOSRuntime.ts', 'utf8');
const productPolicy = readFileSync('src/config/productPolicy.ts', 'utf8');
const android = readFileSync('src/platform/initializeAndroidRuntime.ts', 'utf8');
const plan = readFileSync('docs/IOS_STOREKIT_BILLING_ACTIVATION.md', 'utf8');

assert.match(source, /import StoreKit/);
assert.match(source, /CAPPlugin, CAPBridgedPlugin/);
assert.match(source, /public let jsName = "InkboundStoreKit"/);
for (const method of ['prices', 'purchase', 'restore', 'recover', 'finish', 'manage', 'openExternal']) {
  assert.ok(source.includes(`CAPPluginMethod(name: "${method}"`), `Missing StoreKit ${method} bridge method`);
  assert.ok(source.includes(`@objc public func ${method}(_ call: CAPPluginCall)`),
    `Missing StoreKit ${method} implementation`);
}
for (const id of ['com.inkydameinteractive.inkbound.premium.monthly', 'com.inkydameinteractive.inkbound.premium.annual']) {
  assert.ok(source.includes(id) && plan.includes(id), `StoreKit product ${id} must match the activation plan`);
}
assert.match(source, /\.appAccountToken\(accountToken\)/);
assert.match(source, /transaction\.appAccountToken == accountToken/);
assert.match(source, /verification\.jwsRepresentation/);
assert.doesNotMatch(source, /transaction\.jwsRepresentation/);
assert.match(source, /case \.verified\(let transaction\)/);
assert.match(source, /case \.pending/);
assert.match(source, /case \.userCancelled/);
assert.match(source, /AppStore\.sync\(\)/);
assert.match(source, /Transaction\.currentEntitlements/);
assert.match(source, /Transaction\.unfinished/);
assert.match(source, /override public func load\(\)/);
assert.match(source, /for await verification in Transaction\.updates/);
assert.match(source, /transactionUpdatesTask\?\.cancel\(\)/);
assert.match(source, /notifyListeners\("transactionUpdated", data: \[:\], retainUntilConsumed: true\)/);
const observer = source.split('override public func load()')[1]?.split('deinit')[0];
assert.ok(observer, 'StoreKit must observe at native plugin load');
assert.doesNotMatch(observer, /transaction\.finish\(|AppStore\.sync\(/);
assert.match(source, /observedTransactions\[transaction\.id\] = verification/);
assert.match(source, /candidates\[id\] = verification/);
assert.match(source, /AppStore\.showManageSubscriptions/);

// Client must NOT acknowledge purchases before Firebase server verification.
const buyMethod = source.split('@objc public func purchase(')[1]?.split('@objc public func restore(')[0];
const restoreMethod = source.split('@objc public func restore(')[1]?.split('@objc public func finish(')[0];
assert.ok(buyMethod && restoreMethod, 'Cannot delimit native purchase and restore');
assert.doesNotMatch(buyMethod, /await\s+transaction\.finish\(/);
assert.doesNotMatch(restoreMethod, /await\s+transaction\.finish\(/);
assert.match(source.split('@objc public func finish(')[1] ?? '', /await transaction\.finish\(\)/);

// The iOS adapter may display StoreKit prices but ONLY after Firebase returns
// open=true. The purchase callable checks authorization again before charging.
const iosAdapter = readFileSync('src/platform/iosStoreKitBilling.ts', 'utf8');
const checkout = readFileSync('src/platform/appStoreCheckout.ts', 'utf8');
assert.match(runtime, /initializeIOSStoreKitBilling\(\)/);
assert.match(iosAdapter, /getAppStoreCheckoutStatus/);
assert.match(iosAdapter, /if \(!\(await status\(\)\)\.data\.open\) return \{\}/);
assert.match(iosAdapter, /beginAppStoreCheckout/);
assert.match(iosAdapter, /verifyAppStoreSubscription/);
assert.match(checkout, /await deps\.begin\(\)/);
assert.match(checkout, /await deps\.verify\(\{/);
assert.match(checkout, /await deps\.finish\(\{/);
assert.match(iosAdapter, /StoreKit\.recover\(\)/);
assert.match(iosAdapter, /StoreKit\.addListener\('transactionUpdated'/);
assert.match(iosAdapter, /recovery\.request\(true\)/);
assert.equal((iosAdapter.match(/finally \{ void recovery\.resume\(\); \}/g) ?? []).length, 2);
assert.match(iosAdapter, /window\.addEventListener\('online'/);
assert.doesNotMatch(iosAdapter, /createStripeCheckoutSession/);
assert.match(productPolicy, /androidBillingIsSupported\(getRuntimePlatform\(\)\)/);
assert.match(productPolicy, /iosBillingIsSupported\(getRuntimePlatform\(\)\)/);
assert.ok(!android.includes('InkboundStoreKit'), 'StoreKit must not leak into Android runtime');
assert.match(bridge, /registerPluginInstance\(InkboundStoreKitPlugin\(\)\)/);
assert.equal(xcode.split('/* InkboundStoreKitPlugin.swift in Sources */').length - 1, 2,
  'Xcode must include StoreKit plugin in PBXBuildFile and Sources references');
assert.ok(xcode.includes('InkboundStoreKitPlugin.swift */ = {isa = PBXFileReference'));
assert.ok(xcode.includes('AB0000050000000000000005 /* InkboundStoreKitPlugin.swift */,'), 'Xcode App group must link native file');

console.log('PASS: StoreKit 2 native bridge is registered, server-first, and purchase prices stay behind Firebase authorization.');
console.log('PENDING: Xcode native compile, Firebase deployment credentials and sandbox purchase.');
