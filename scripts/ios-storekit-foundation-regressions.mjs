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
for (const method of ['prices', 'purchase', 'restore', 'finish', 'manage']) {
  assert.ok(source.includes(`CAPPluginMethod(name: "${method}"`), `Missing StoreKit ${method} bridge method`);
  assert.ok(source.includes(`@objc public func ${method}(_ call: CAPPluginCall)`),
    `Missing StoreKit ${method} implementation`);
}
for (const id of ['com.inkydameinteractive.inkbound.premium.monthly', 'com.inkydameinteractive.inkbound.premium.annual']) {
  assert.ok(source.includes(id) && plan.includes(id), `StoreKit product ${id} must match the activation plan`);
}
assert.match(source, /\.appAccountToken\(accountToken\)/);
assert.match(source, /transaction\.appAccountToken == accountToken/);
assert.match(source, /transaction\.jwsRepresentation/);
assert.match(source, /case \.verified\(let transaction\)/);
assert.match(source, /case \.pending/);
assert.match(source, /case \.userCancelled/);
assert.match(source, /AppStore\.sync\(\)/);
assert.match(source, /Transaction\.currentEntitlements/);
assert.match(source, /Transaction\.unfinished/);
assert.match(source, /AppStore\.showManageSubscriptions/);

// Client must NOT acknowledge purchases before Firebase server verification.
const buyMethod = source.split('@objc public func purchase(')[1]?.split('@objc public func restore(')[0];
const restoreMethod = source.split('@objc public func restore(')[1]?.split('@objc public func finish(')[0];
assert.ok(buyMethod && restoreMethod, 'Cannot delimit native purchase and restore');
assert.doesNotMatch(buyMethod, /await\s+transaction\.finish\(/);
assert.doesNotMatch(restoreMethod, /await\s+transaction\.finish\(/);
assert.match(source.split('@objc public func finish(')[1] ?? '', /await transaction\.finish\(\)/);

// Apple Premium remains hidden and cannot charge or grant entitlement without
// a separately reviewed and deployed Apple verification service.
assert.match(runtime, /isAvailable: \(\) => false/);
assert.match(runtime, /canRestore: \(\) => false/);
assert.match(runtime, /canShowPurchaseOptions: \(\) => false/);
assert.ok(!runtime.includes("registerPlugin<InkboundStoreKit"), 'iOS purchase UI was unexpectedly connected');
assert.match(productPolicy, /androidBillingIsSupported\(getRuntimePlatform\(\)\)/);
assert.ok(!android.includes('InkboundStoreKit'), 'StoreKit must not leak into Android runtime');
assert.match(bridge, /registerPluginInstance\(InkboundStoreKitPlugin\(\)\)/);
assert.equal(xcode.split('/* InkboundStoreKitPlugin.swift in Sources */').length - 1, 2,
  'Xcode must include StoreKit plugin in PBXBuildFile and Sources references');
assert.ok(xcode.includes('InkboundStoreKitPlugin.swift */ = {isa = PBXFileReference'));
assert.ok(xcode.includes('AB0000050000000000000005 /* InkboundStoreKitPlugin.swift */,'), 'Xcode App group must link native file');

console.log('PASS: StoreKit 2 native bridge is registered, server-first, and iOS checkout remains CLOSED.');
console.log('PENDING: Xcode native compile, server verification, App Store Connect and sandbox purchase.');
