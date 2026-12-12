/**
 * Authenticated Apple Store verification facade. This MUST execute on Firebase
 * Functions only; never bundle Apple's App Store Server API signing key in iOS.
 *
 * Uses Apple's maintained library, pinned trusted Apple PKI roots, certificate
 * revocation checking, and the current authenticated subscription status API.
 * Merely decoding JWT payloads is never evidence of payment.
 */
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  AppStoreServerAPIClient,
  Environment,
  SignedDataVerifier,
  type JWSTransactionDecodedPayload,
} from '@apple/app-store-server-library';
import {
  APP_STORE_APPLE_ID, APP_STORE_BUNDLE_ID, APP_STORE_GROUP_ID,
  selectCurrentAppleSubscription, type VerifiedAppleSubscriptionCandidate,
  type AppStoreEnvironment,
} from './appleBillingPolicy.js';
import type { AuthenticatedAppleServerProof } from './appleBillingLedger.js';

interface ServerConfig {
  keyId: string;
  issuerId: string;
  signingKey: string;
}

function configFromSecret(raw: string): ServerConfig {
  let obj: unknown;
  try { obj = JSON.parse(raw); } catch { throw new Error('Apple billing configuration is unavailable.'); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('Apple billing configuration is unavailable.');
  }
  const item = obj as Record<string, unknown>;
  const keyId = typeof item.keyId === 'string' ? item.keyId.trim() : '';
  const issuerId = typeof item.issuerId === 'string' ? item.issuerId.trim() : '';
  const signingKey = typeof item.signingKey === 'string' ? item.signingKey.replace(/\\n/g, '\n') : '';
  if (!/^[A-Z0-9]{10}$/.test(keyId) ||
      !/^[0-9a-f-]{36}$/i.test(issuerId) ||
      !signingKey.includes('-----BEGIN PRIVATE KEY-----') ||
      !signingKey.includes('-----END PRIVATE KEY-----')) {
    throw new Error('Apple billing configuration is incomplete.');
  }
  return { keyId, issuerId, signingKey };
}

const appleRoots = [
  'apple-inc-root.pem',
  'apple-root-g2.pem',
  'apple-root-g3.pem',
].map(name => {
  // functions/src/*.ts -> functions/lib/*.js; verified certificates remain at
  // functions/certificates/ and are packaged with the function deployment.
  const pem = readFileSync(new URL('../certificates/' + name, import.meta.url));
  const cert = new X509Certificate(pem);
  if (!cert.ca || cert.subject !== cert.issuer) {
    throw new Error('Bundled Apple PKI root certificate is invalid.');
  }
  return cert.raw;
});

const getVerifier = (env: AppStoreEnvironment): SignedDataVerifier =>
  new SignedDataVerifier(
    appleRoots,
    true, // validate certificate chains and online revocation status
    env === 'Production' ? Environment.PRODUCTION : Environment.SANDBOX,
    APP_STORE_BUNDLE_ID,
    env === 'Production' ? APP_STORE_APPLE_ID : undefined,
  );

async function verifiedClientTransaction(
  signed: string,
  allowSandbox: boolean,
): Promise<{ environment: AppStoreEnvironment; transaction: JWSTransactionDecodedPayload; verifier: SignedDataVerifier }> {
  if (typeof signed !== 'string' || signed.length < 100 || signed.length > 100_000 ||
      signed.split('.').length !== 3) {
    throw new Error('Missing signed Apple transaction.');
  }
  for (const environment of (['Production', 'Sandbox'] as const)) {
    if (environment === 'Sandbox' && !allowSandbox) continue;
    const verifier = getVerifier(environment);
    try {
      const transaction = await verifier.verifyAndDecodeTransaction(signed);
      if (transaction.bundleId !== APP_STORE_BUNDLE_ID ||
          transaction.environment !== environment ||
          !transaction.originalTransactionId) {
        throw new Error('Wrong App Store account or application.');
      }
      return { environment, transaction, verifier };
    } catch {
      // The other environment may validate it. Never trust the environment
      // field from an unverified JWT to select the verification root.
    }
  }
  throw new Error('Apple could not verify the signed transaction.');
}

/**
 * Fully authenticate a device-originated JWS, then independently query Apple
 * for current subscription status; verify Apple's NEW signed transaction and
 * renewal information before returning an entitlement ledger proof.
 */
export async function authenticateAppleStorePurchase(
  signedTransactionInfo: string,
  configSecretJson: string,
  sandboxAllowed: boolean,
): Promise<AuthenticatedAppleServerProof> {
  const verified = await verifiedClientTransaction(signedTransactionInfo, sandboxAllowed);
  const originalId = verified.transaction.originalTransactionId;
  if (!originalId) throw new Error('Apple transaction has no original identity.');

  const config = configFromSecret(configSecretJson);
  const client = new AppStoreServerAPIClient(
    config.signingKey, config.keyId, config.issuerId, APP_STORE_BUNDLE_ID,
    verified.environment === 'Production' ? Environment.PRODUCTION : Environment.SANDBOX,
  );
  // Capture before API fetch, allowing monotonic comparisons to suppress
  // slower earlier status requests. The value is generated on our server.
  const checkedAtMillis = Date.now();
  const statuses = await client.getAllSubscriptionStatuses(originalId);
  if (statuses.bundleId !== APP_STORE_BUNDLE_ID ||
      statuses.environment !== verified.environment ||
      (verified.environment === 'Production' && statuses.appAppleId !== APP_STORE_APPLE_ID)) {
    throw new Error('Apple subscription status response is for another app.');
  }
  const matchingGroups = (statuses.data ?? []).filter(group =>
    group.subscriptionGroupIdentifier === APP_STORE_GROUP_ID);
  if (matchingGroups.length !== 1) {
    throw new Error('Apple returned ambiguous or missing Inkbound subscription group.');
  }

  const lastTransactions = matchingGroups[0].lastTransactions ?? [];
  if (!verified.transaction.appAccountToken ||
      lastTransactions.length === 0 || lastTransactions.length > 20) {
    throw new Error('Apple did not return authoritative subscription offerings.');
  }
  const seenOriginals = new Set<string>();
  const candidates: VerifiedAppleSubscriptionCandidate[] = [];
  for (const item of lastTransactions) {
    if (!item.signedTransactionInfo || !item.originalTransactionId ||
        typeof item.status !== 'number') {
      throw new Error('Apple returned incomplete subscription status.');
    }
    if (seenOriginals.has(item.originalTransactionId)) {
      throw new Error('Apple returned ambiguous original subscription identities.');
    }
    seenOriginals.add(item.originalTransactionId);
    // Every candidate must carry an authenticated Apple JWS before selection.
    const transaction = await verified.verifier.verifyAndDecodeTransaction(item.signedTransactionInfo);
    if (transaction.originalTransactionId !== item.originalTransactionId ||
        transaction.subscriptionGroupIdentifier !== APP_STORE_GROUP_ID) {
      throw new Error('Apple server subscription identity mismatch.');
    }
    if (transaction.appAccountToken?.toLowerCase() !==
        verified.transaction.appAccountToken.toLowerCase()) {
      continue; // Never adopt a different in-app account's Apple subscription.
    }

    let autoRenewStatus: number | undefined;
    let verifiedGraceUntilMillis: number | undefined;
    if (item.signedRenewalInfo) {
      const renewal = await verified.verifier.verifyAndDecodeRenewalInfo(item.signedRenewalInfo);
      if (renewal.originalTransactionId !== item.originalTransactionId ||
          renewal.environment !== verified.environment) {
        throw new Error('Apple renewal belongs to a different subscription.');
      }
      if (typeof renewal.autoRenewStatus === 'number') autoRenewStatus = renewal.autoRenewStatus;
      if (typeof renewal.gracePeriodExpiresDate === 'number') {
        verifiedGraceUntilMillis = renewal.gracePeriodExpiresDate;
      }
    }
    candidates.push({
      transaction,
      signedServerTransactionInfo: item.signedTransactionInfo,
      serverStatus: item.status,
      autoRenewStatus,
      verifiedGraceUntilMillis,
    });
  }
  // Current Apple status can include two different original transaction IDs
  // after a same-level Monthly <-> Annual crossgrade. Always choose the most
  // current paid offering for this SAME verified App Account UUID.
  const current = selectCurrentAppleSubscription(
    candidates, verified.transaction.appAccountToken, verified.environment, checkedAtMillis,
  );

  return {
    verifiedTransaction: current.transaction,
    signedServerTransactionInfo: current.signedServerTransactionInfo,
    storeStatus: current.serverStatus,
    autoRenewStatus: current.autoRenewStatus,
    verifiedGraceUntilMillis: current.verifiedGraceUntilMillis,
    environment: verified.environment,
    checkedAtMillis,
    sandboxAllowedForNewPurchase: sandboxAllowed,
  };
}

/**
 * The notification JWS is cryptographically authenticated BEFORE any
 * transaction ID, environment or user lookup can be trusted.
 */
export async function authenticateAppleNotification(
  signedPayload: string,
): Promise<{ environment: AppStoreEnvironment; signedTransactionInfo: string; transaction: JWSTransactionDecodedPayload } | null> {
  if (typeof signedPayload !== 'string' || signedPayload.length < 100 ||
      signedPayload.length > 100_000 || signedPayload.split('.').length !== 3) {
    throw new Error('Invalid Apple subscription notification.');
  }
  for (const env of (['Production', 'Sandbox'] as const)) {
    const verifier = getVerifier(env);
    try {
      const notification = await verifier.verifyAndDecodeNotification(signedPayload);
      if (notification.notificationType === 'TEST') return null;
      const signed = notification.data?.signedTransactionInfo;
      if (typeof signed !== 'string') return null; // no entitlement mutation
      const transaction = await verifier.verifyAndDecodeTransaction(signed);
      return { environment: env, signedTransactionInfo: signed, transaction };
    } catch {
      // Other Apple environment may validate it.
    }
  }
  throw new Error('Unverifiable Apple subscription notification.');
}
