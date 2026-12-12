import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { AppStoreServerAPIClient, SignedDataVerifier, Environment } from '@apple/app-store-server-library';

const pins = [
  ['apple-inc-root.pem', 'B0:B1:73:0E:CB:C7:FF:45:05:14:2C:49:F1:29:5E:6E:DA:6B:CA:ED:7E:2C:68:C5:BE:91:B5:A1:10:01:F0:24'],
  ['apple-root-g2.pem', 'C2:B9:B0:42:DD:57:83:0E:7D:11:7D:AC:55:AC:8A:E1:94:07:D3:8E:41:D8:8F:32:15:BC:3A:89:04:44:A0:50'],
  ['apple-root-g3.pem', '63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79'],
];
const roots = pins.map(([name, expected]) => {
  const pem = readFileSync(new URL('./certificates/' + name, import.meta.url));
  const cert = new X509Certificate(pem);
  assert.equal(cert.ca, true, name + ' must be a CA');
  assert.equal(cert.subject, cert.issuer, name + ' must be an Apple self-signed root');
  assert.equal(cert.fingerprint256, expected, name + ' root fingerprint drift');
  return cert.raw;
});
const sandboxVerifier = new SignedDataVerifier(
  roots, true, Environment.SANDBOX, 'com.inkydameinteractive.inkbound',
);
const productionVerifier = new SignedDataVerifier(
  roots, true, Environment.PRODUCTION, 'com.inkydameinteractive.inkbound', 6819676622,
);
assert.equal(typeof sandboxVerifier.verifyAndDecodeTransaction, 'function');
assert.equal(typeof sandboxVerifier.verifyAndDecodeNotification, 'function');
assert.equal(typeof productionVerifier.verifyAndDecodeTransaction, 'function');
assert.equal(typeof AppStoreServerAPIClient.prototype.getAllSubscriptionStatuses, 'function');

// Negative path: a plausible-looking payload without an Apple x5c signature
// must never be interpreted as a verified purchase. No network is necessary.
const fake = [
  Buffer.from(JSON.stringify({ alg: 'ES256' })).toString('base64url'),
  Buffer.from(JSON.stringify({
    bundleId: 'com.inkydameinteractive.inkbound',
    productId: 'com.inkydameinteractive.inkbound.premium.monthly',
    expiresDate: Date.now() + 100000000,
    appAccountToken: '123e4567-e89b-42d3-a456-426614174000',
  })).toString('base64url'),
  Buffer.from('fake-signature').toString('base64url'),
].join('.');
await assert.rejects(() => sandboxVerifier.verifyAndDecodeTransaction(fake));
await assert.rejects(() => productionVerifier.verifyAndDecodeTransaction(fake));
await assert.rejects(() => sandboxVerifier.verifyAndDecodeNotification(fake));

const source = readFileSync(new URL('./src/index.ts', import.meta.url), 'utf8');
assert.match(source, /from ['"]\.\/appleBillingServer\.js['"]/);
assert.match(source, /getAppStoreCheckoutStatus, beginAppStoreCheckout, verifyAppStoreSubscription, appStoreSubscriptionNotification/);
const appleServer = readFileSync(new URL('./src/appleBillingServer.ts', import.meta.url), 'utf8');
assert.match(appleServer, /defineBoolean\('INKBOUND_APP_STORE_CHECKOUT_ENABLED', \{ default: false \}\)/);
assert.match(appleServer, /authenticateAppleStorePurchase\(signed, appleConfigSecret\.value\(\), allowSandbox\)/);
console.log('PASS: official Apple PKI roots, pinned SHA-256 certificates, JWS rejection and closed public Apple checkout gate.');
console.log('NOTE: These tests are not a real Apple sandbox purchase.');
