import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { playStatus, playExpiryMillis, playPaidAccess, playAccountMatches, playCheckoutAllowed } from './playBillingPolicy.js';
import { stripeCheckoutAllowed, subscriptionBlocksCheckout, stripeTerminal, stripePlanExpiry, stripeAccessProjection, stripeEventOwnsSubscription } from './stripeBillingPolicy.js';
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { defineBoolean, defineSecret, defineString } from 'firebase-functions/params';
import { onMessagePublished } from 'firebase-functions/v2/pubsub';
import { CallableRequest, HttpsError, onCall, onRequest } from 'firebase-functions/v2/https';

const adminApp = getApps()[0] ?? initializeApp();
const db = getFirestore(adminApp);

const PLAY_PACKAGE_NAME = 'com.inkydameinteractive.inkbound';
const PLAY_PRODUCT_ID = 'inkbound_premium';
const PUBLIC_APP_URL = 'https://inkbound.inkydameinteractive.com';
const PLAY_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
const playCheckoutEnabled = defineBoolean('INKBOUND_PLAY_CHECKOUT_ENABLED', { default: false });
const playCheckoutTestEmail = defineString('INKBOUND_PLAY_CHECKOUT_TEST_EMAIL', { default: '' });
const playAttemptRef = (uid: string) => db.doc(`billingSubscriptions/play_checkout_${sha256(uid)}`);

interface StripeConfig {
  secretKey: string;
  webhookSecret: string;
  monthlyPriceId: string;
  annualPriceId: string;
  checkoutEnabled: boolean;
  checkoutTestUid: string;
}

const stripeConfigSecret = defineSecret('INKBOUND_STRIPE_CONFIG');

type SubscriptionStatus = 'none' | 'active' | 'trialing' | 'past_due' | 'canceled';

type JsonRecord = Record<string, unknown>;

function requireAuthenticated(request: CallableRequest<unknown>) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'You must be signed in.');
  return request.auth;
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function stripeConfigValue(): StripeConfig {
  const raw = stripeConfigSecret.value();
  let parsed: JsonRecord;
  try {
    parsed = asRecord(JSON.parse(raw));
  } catch {
    throw new Error('INKBOUND_STRIPE_CONFIG must contain valid JSON.');
  }

  return {
    secretKey: stringValue(parsed.secretKey),
    webhookSecret: stringValue(parsed.webhookSecret),
    monthlyPriceId: stringValue(parsed.monthlyPriceId),
    annualPriceId: stringValue(parsed.annualPriceId),
    checkoutEnabled: parsed.checkoutEnabled === true,
    checkoutTestUid: stringValue(parsed.checkoutTestUid),
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function stripeStatus(value: unknown): SubscriptionStatus {
  const status = stringValue(value);
  if (status === 'active') return 'active';
  if (status === 'trialing') return 'trialing';
  if (status === 'canceled') return 'canceled';
  if (status === 'past_due' || status === 'unpaid' || status === 'incomplete' || status === 'paused') return 'past_due';
  return 'none';
}

function effectiveSource(status: SubscriptionStatus, expiresAtMillis: number): 'subscription' | 'free' {
  const now = Date.now();
  const active =
    ((status === 'active' || status === 'trialing') && (!expiresAtMillis || expiresAtMillis > now)) ||
    (status === 'canceled' && expiresAtMillis > now);
  return active ? 'subscription' : 'free';
}

async function stripeRequest(
  config: StripeConfig,
  method: 'GET' | 'POST',
  path: string,
  body?: URLSearchParams,
  idempotencyKey?: string,
): Promise<JsonRecord> {
  const response = await fetch(`https://api.stripe.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.secretKey}`,
      ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: body?.toString(),
    signal: AbortSignal.timeout(12_000),
  });
  const payload = asRecord(await response.json().catch(() => ({})));
  if (!response.ok) {
    const stripeError = asRecord(payload.error);
    const message = stringValue(stripeError.message) || 'Stripe rejected the billing request.';
    throw new Error(message);
  }
  return payload;
}

const stripeLiveMode = (config: StripeConfig) => /^(sk|rk)_live_/.test(config.secretKey);
const stripeAttemptRef = (uid: string) => db.doc(`billingSubscriptions/stripe_checkout_${sha256(uid)}`);
const validStripeUid = (uid: string) => uid.length > 0 && uid.length <= 128 && !uid.includes('/');

async function applyStripeSubscription(config: StripeConfig, uid: string, subscriptionId: string) {
  if (!validStripeUid(uid) || !subscriptionId.startsWith('sub_')) throw new Error('Invalid Stripe identity.');
  const entitlementRef = db.doc(`entitlements/${uid}`);
  const attemptRef = stripeAttemptRef(uid);
  // Read canonical Stripe state after reading the account within the transaction.
  // A transaction retry fetches fresh Stripe state, never an older event snapshot.
  await db.runTransaction(async transaction => {
    const entitlementSnapshot = await transaction.get(entitlementRef);
    const attemptSnapshot = await transaction.get(attemptRef);
    const entitlement = entitlementSnapshot.data() ?? {};
    const attempt = attemptSnapshot.data() ?? {};
    if (!entitlementSnapshot.exists && !attemptSnapshot.exists) return; // no account resurrection
    const subscription = await retrieveStripeSubscription(config, subscriptionId);
    if (subscription.id !== subscriptionId) throw new Error('Stripe subscription identity mismatch.');
    if (!stripeEventOwnsSubscription(entitlement, attempt, uid, subscription, stripeLiveMode(config), Date.now())) {
      // An old event cannot replace a different current subscription. A relevant
      // reserved attempt conflicting with paid access needs operator attention.
      if (attempt.attemptId && asRecord(subscription.metadata).inkboundCheckoutAttempt === attempt.attemptId) {
        throw new Error('Stripe subscription conflicts with existing billing ownership.');
      }
      return;
    }
    const status = stripeStatus(subscription.status);
    const expiryMillis = stripePlanExpiry(subscription, [config.monthlyPriceId, config.annualPriceId]);
    if ((status === 'active' || status === 'trialing') && !expiryMillis) {
      throw new Error('Active Stripe subscription has no verified paid-through date.');
    }
    const customer = typeof subscription.customer === 'string' ? subscription.customer : stringValue(asRecord(subscription.customer).id);
    if (!customer.startsWith('cus_')) throw new Error('Stripe subscription has no verified customer.');
    if (stringValue(entitlement.stripeCustomerId) && entitlement.stripeCustomerId !== customer) {
      throw new Error('Stripe customer ownership mismatch.');
    }
    transaction.set(entitlementRef, {
      ...stripeAccessProjection(entitlement, status, expiryMillis, Date.now()),
      subscriptionStatus: status,
      subscriptionProvider: 'stripe',
      stripeCustomerId: customer,
      stripeSubscriptionId: subscriptionId,
      paidPremiumUntil: expiryMillis > 0 ? Timestamp.fromMillis(expiryMillis) : FieldValue.delete(),
      billingVerifiedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: 'stripe',
    }, { merge: true });
    if (attemptSnapshot.exists && asRecord(subscription.metadata).inkboundCheckoutAttempt === attempt.attemptId) {
      transaction.set(attemptRef, { subscriptionId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
  });
}

async function retrieveStripeSubscription(config: StripeConfig, subscriptionId: string): Promise<JsonRecord> {
  return stripeRequest(config, 'GET', `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`);
}

function verifyStripeSignature(rawBody: Buffer, signatureHeader: string, secret: string): boolean {
  const parts = signatureHeader.split(',').map((part) => part.trim());
  const timestampPart = parts.find((part) => part.startsWith('t='));
  const signatures = parts.filter((part) => part.startsWith('v1=')).map((part) => part.slice(3));
  const timestamp = Number(timestampPart?.slice(2));
  if (!timestamp || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) > 300) return false;

  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody.toString('utf8')}`)
    .digest('hex');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return signatures.some((signature) => {
    const candidate = Buffer.from(signature, 'utf8');
    return candidate.length === expectedBuffer.length && timingSafeEqual(candidate, expectedBuffer);
  });
}

// Persist one attempt before calling Stripe. The same attempt always uses the
// same Stripe idempotency key and immutable request fields. Never replace an
// uncertain attempt just because a local clock expired.
interface StripeCheckoutAttempt {
  uid: string;
  attemptId: string;
  plan: 'monthly' | 'annual';
  priceId: string;
  customer: string;
  email: string;
  expiresAtSeconds: number;
  sessionId?: string;
  subscriptionId?: string;
}

function readCheckoutAttempt(value: JsonRecord): StripeCheckoutAttempt {
  if (!stringValue(value.uid) || !stringValue(value.attemptId) ||
      (value.plan !== 'monthly' && value.plan !== 'annual') ||
      !stringValue(value.priceId) || !Number.isSafeInteger(value.expiresAtSeconds)) {
    throw new HttpsError('failed-precondition', 'An earlier checkout needs billing support.');
  }
  return {
    uid: stringValue(value.uid), attemptId: stringValue(value.attemptId),
    plan: value.plan, priceId: stringValue(value.priceId),
    customer: stringValue(value.customer), email: stringValue(value.email),
    expiresAtSeconds: numberValue(value.expiresAtSeconds),
    sessionId: stringValue(value.sessionId), subscriptionId: stringValue(value.subscriptionId),
  };
}

function verifiedSession(session: JsonRecord, attempt: StripeCheckoutAttempt, config: StripeConfig) {
  const meta = asRecord(session.metadata);
  if (!stringValue(session.id).startsWith('cs_') || session.mode !== 'subscription' ||
      session.livemode !== stripeLiveMode(config) || meta.firebaseUid !== attempt.uid ||
      meta.inkboundCheckoutAttempt !== attempt.attemptId) {
    throw new Error('Stripe checkout session ownership mismatch.');
  }
  return session;
}

async function reserveStripeCheckout(config: StripeConfig, uid: string, plan: 'monthly' | 'annual', email: string): Promise<{ attempt: StripeCheckoutAttempt; url?: string }> {
  const entitlementRef = db.doc(`entitlements/${uid}`);
  const attemptRef = stripeAttemptRef(uid);
  return db.runTransaction(async transaction => {
    const entitlement = (await transaction.get(entitlementRef)).data() ?? {};
    const oldSnapshot = await transaction.get(attemptRef);
    const playAttempt = await transaction.get(playAttemptRef(uid));
    if (playAttempt.exists) throw new HttpsError('failed-precondition', 'A Google Play checkout is unresolved. Restore or manage your purchase first.');
    if (subscriptionBlocksCheckout(entitlement, Date.now())) {
      throw new HttpsError('failed-precondition', 'This account already has a subscription. Manage your existing subscription first.');
    }
    if (oldSnapshot.exists) {
      const old = readCheckoutAttempt(oldSnapshot.data() ?? {});
      if (old.uid !== uid) throw new Error('Checkout reservation ownership mismatch.');
      if (!old.sessionId) {
        // Stripe accepts expires_at at least 30 minutes in the future. If we
        // lost the response and cannot safely replay, require reconciliation.
        if (old.expiresAtSeconds - Math.floor(Date.now() / 1000) <= 31 * 60 || old.plan !== plan ||
            old.priceId !== (plan === 'monthly' ? config.monthlyPriceId : config.annualPriceId)) {
          throw new HttpsError('failed-precondition', 'An earlier checkout is unresolved. Contact Inkbound support before trying again.');
        }
        return { attempt: old };
      }
      const session = verifiedSession(await stripeRequest(config, 'GET', `/v1/checkout/sessions/${encodeURIComponent(old.sessionId)}`), old, config);
      if (session.status === 'open') {
        if (old.plan !== plan) throw new HttpsError('failed-precondition', 'An existing checkout is open for a different plan. Finish or let that checkout expire first.');
        const url = stringValue(session.url);
        if (!url) throw new Error('Open checkout has no URL.');
        return { attempt: old, url };
      }
      if (session.status === 'complete') {
        // Do not start a second charge while the webhook is still pending.
        const subId = typeof session.subscription === 'string' ? session.subscription : stringValue(asRecord(session.subscription).id);
        if (!subId || entitlement.stripeSubscriptionId !== subId ||
            !stripeTerminal((await retrieveStripeSubscription(config, subId)).status)) {
          throw new HttpsError('failed-precondition', 'Your earlier checkout is complete. Wait for Premium to update or manage your subscription.');
        }
      } else if (session.status !== 'expired') {
        throw new HttpsError('failed-precondition', 'Your earlier checkout is still being verified.');
      }
    }
    const customer = stringValue(entitlement.stripeCustomerId);
    const previousSubscription = stringValue(entitlement.stripeSubscriptionId);
    if (previousSubscription && !stripeTerminal((await retrieveStripeSubscription(config, previousSubscription)).status)) {
      throw new HttpsError('failed-precondition', 'An existing Stripe subscription still needs to be resolved.');
    }
    if (customer) {
      const list = await stripeRequest(config, 'GET', `/v1/subscriptions?customer=${encodeURIComponent(customer)}&status=all&limit=100`);
      const subscriptions = Array.isArray(list.data) ? list.data : [];
      if (!Array.isArray(list.data) || list.has_more === true || subscriptions.some(item => !stripeTerminal(asRecord(item).status))) {
        throw new HttpsError('failed-precondition', 'An existing Stripe subscription needs billing review.');
      }
    }
    const attempt: StripeCheckoutAttempt = {
      uid, attemptId: randomUUID(), plan,
      priceId: plan === 'monthly' ? config.monthlyPriceId : config.annualPriceId,
      customer, email: customer ? '' : email,
      expiresAtSeconds: Math.floor(Date.now() / 1000) + 60 * 60,
    };
    transaction.set(attemptRef, { ...attempt, provider: 'stripe_checkout', updatedAt: FieldValue.serverTimestamp() });
    return { attempt };
  });
}

export const createStripeCheckoutSession = onCall(
  { invoker: 'public', enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== 'true', secrets: [stripeConfigSecret] },
  async (request) => {
    const auth = requireAuthenticated(request);
    const plan = stringValue(asRecord(request.data).plan);
    if (plan !== 'monthly' && plan !== 'annual') throw new HttpsError('invalid-argument', 'Choose a valid Premium plan.');
    const config = stripeConfigValue();
    if (!stripeCheckoutAllowed({ ...config }, auth.uid)) {
      throw new HttpsError('failed-precondition', 'Inkbound+ subscriptions are not open yet.');
    }
    if (!validStripeUid(auth.uid) || !/^(sk|rk)_(live|test)_/.test(config.secretKey) ||
        !config.webhookSecret.startsWith('whsec_') || !config.monthlyPriceId.startsWith('price_') ||
        !config.annualPriceId.startsWith('price_') || config.monthlyPriceId === config.annualPriceId) {
      throw new HttpsError('failed-precondition', 'Stripe subscriptions are not configured yet.');
    }

    try {
      const { attempt, url } = await reserveStripeCheckout(config, auth.uid, plan, stringValue(auth.token.email));
      if (url) return { url };
      const form = new URLSearchParams();
      form.set('mode', 'subscription');
      form.set('line_items[0][price]', attempt.priceId);
      form.set('line_items[0][quantity]', '1');
      form.set('expires_at', String(attempt.expiresAtSeconds));
      form.set('success_url', `${PUBLIC_APP_URL}/?billing=success`);
      form.set('cancel_url', `${PUBLIC_APP_URL}/?billing=canceled`);
      form.set('client_reference_id', auth.uid);
      form.set('metadata[firebaseUid]', auth.uid);
      form.set('metadata[inkboundCheckoutAttempt]', attempt.attemptId);
      form.set('subscription_data[metadata][firebaseUid]', auth.uid);
      form.set('subscription_data[metadata][inkboundCheckoutAttempt]', attempt.attemptId);
      form.set('allow_promotion_codes', 'true');
      if (attempt.customer) form.set('customer', attempt.customer);
      else if (attempt.email) form.set('customer_email', attempt.email);

      const session = verifiedSession(await stripeRequest(config, 'POST', '/v1/checkout/sessions', form, `inkbound-checkout-${attempt.attemptId}`), attempt, config);
      const sessionId = stringValue(session.id);
      const checkoutUrl = stringValue(session.url);
      if (session.status !== 'open' || !checkoutUrl) throw new Error('Stripe checkout is not open.');
      await db.runTransaction(async transaction => {
        const ref = stripeAttemptRef(auth.uid);
        const current = (await transaction.get(ref)).data() ?? {};
        if (current.attemptId !== attempt.attemptId || (current.sessionId && current.sessionId !== sessionId)) {
          throw new Error('Stripe checkout reservation changed.');
        }
        transaction.set(ref, { sessionId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      });
      return { url: checkoutUrl };
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      console.error('Could not safely create Stripe Checkout session.', error instanceof Error ? error.message : 'unknown error');
      throw new HttpsError('internal', 'Could not start Stripe Checkout. Retry the same plan or contact Inkbound support.');
    }
  },
);

export const createStripeBillingPortalSession = onCall(
  { invoker: 'public', enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== 'true', secrets: [stripeConfigSecret] },
  async (request) => {
    const auth = requireAuthenticated(request);
    const config = stripeConfigValue();
    const entitlement = (await db.doc(`entitlements/${auth.uid}`).get()).data() ?? {};
    const customerId = stringValue(entitlement.stripeCustomerId);
    if (entitlement.subscriptionProvider !== 'stripe' || !customerId) throw new HttpsError('failed-precondition', 'This account does not have a Stripe subscription to manage.');

    const form = new URLSearchParams();
    form.set('customer', customerId);
    form.set('return_url', PUBLIC_APP_URL);
    try {
      const session = await stripeRequest(config, 'POST', '/v1/billing_portal/sessions', form);
      const url = stringValue(session.url);
      if (!url) throw new Error('Stripe did not return a billing portal URL.');
      return { url };
    } catch (error) {
      console.error('Could not create Stripe billing portal session.', error);
      throw new HttpsError('internal', error instanceof Error ? error.message : 'Could not open subscription management.');
    }
  },
);

export const stripeBillingWebhook = onRequest(
  // The service's unauthenticated Cloud Run access is managed once in Cloud Run.
  // Omitting invoker here prevents every Functions deploy from trying to rewrite
  // the IAM policy on projects where the Firebase CLI identity cannot set it.
  { secrets: [stripeConfigSecret] },
  async (request, response) => {
    if (request.method !== 'POST') {
      response.status(405).send('Method not allowed');
      return;
    }
    const config = stripeConfigValue();
    const signature = request.header('stripe-signature') ?? '';
    if (!config.webhookSecret || !verifyStripeSignature(request.rawBody, signature, config.webhookSecret)) {
      response.status(400).send('Invalid signature');
      return;
    }

    const event = asRecord(request.body);
    const type = stringValue(event.type);
    const object = asRecord(asRecord(asRecord(event.data).object));

    try {
      if (event.livemode !== stripeLiveMode(config)) {
        response.status(400).send('Stripe mode mismatch');
        return;
      }
      if (type === 'checkout.session.completed') {
        const uid = stringValue(asRecord(object.metadata).firebaseUid);
        if (uid && object.client_reference_id !== uid) throw new Error('Checkout account mismatch.');
        const subscriptionId = typeof object.subscription === 'string' ? object.subscription : stringValue(asRecord(object.subscription).id);
        if (uid && subscriptionId) await applyStripeSubscription(config, uid, subscriptionId);
      } else if (type === 'customer.subscription.created' || type === 'customer.subscription.updated' || type === 'customer.subscription.deleted') {
        const uid = stringValue(asRecord(object.metadata).firebaseUid);
        if (uid) await applyStripeSubscription(config, uid, stringValue(object.id));
      }
      response.status(200).json({ received: true });
    } catch (error) {
      console.error('Stripe webhook processing failed.', { type, error });
      response.status(500).send('Webhook processing failed');
    }
  },
);

async function googleAccessToken(): Promise<string> {
  const scope = encodeURIComponent('https://www.googleapis.com/auth/androidpublisher');
  const response = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=' + scope, {
    headers: { 'Metadata-Flavor': 'Google' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Google metadata token request failed (${response.status}).`);
  const payload = asRecord(await response.json());
  const token = stringValue(payload.access_token);
  if (!token) throw new Error('Google metadata service did not return an access token.');
  return token;
}

async function fetchPlaySubscription(purchaseToken: string): Promise<JsonRecord> {
  const accessToken = await googleAccessToken();
  const response = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(PLAY_PACKAGE_NAME)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`,
    { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(12_000) },
  );
  const payload = asRecord(await response.json().catch(() => ({})));
  if (!response.ok) {
    console.error('Google Play subscription verification failed.', { status: response.status });
    throw new Error(`Google Play verification failed (${response.status}).`);
  }
  return payload;
}

// Verify the actual store configuration before allowing a native charge.
async function checkPlayCatalog(plan: string): Promise<void> {
  const accessToken = await googleAccessToken();
  const response = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PLAY_PACKAGE_NAME}/subscriptions/${PLAY_PRODUCT_ID}`,
    { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(12_000) },
  );
  if (!response.ok) throw new HttpsError('unavailable', 'Google Play billing is temporarily unavailable.');
  const product = asRecord(await response.json());
  const plans = Array.isArray(product.basePlans) ? product.basePlans : [];
  if (product.productId !== PLAY_PRODUCT_ID || !plans.some(value => {
    const candidate = asRecord(value);
    return candidate.basePlanId === plan && candidate.state === 'ACTIVE' && Boolean(candidate.autoRenewingBasePlanType);
  })) throw new HttpsError('failed-precondition', 'This Google Play subscription plan is not available yet.');
}

export const getGooglePlayCheckoutStatus = onCall(
  { invoker: 'public', enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== 'true' },
  async request => {
    const auth = requireAuthenticated(request);
    return { open: playCheckoutAllowed(playCheckoutEnabled.value(), playCheckoutTestEmail.value(), auth.token.email, auth.token.email_verified === true) };
  },
);

export const beginGooglePlayCheckout = onCall(
  { invoker: 'public', enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== 'true', secrets: [stripeConfigSecret] },
  async request => {
    const auth = requireAuthenticated(request);
    const uid = auth.uid;
    const data = asRecord(request.data);
    const plan = stringValue(data.plan);
    // The app saves this identity before the request, so a lost response can
    // retry the same reservation without creating another checkout.
    const attemptId = stringValue(data.attemptId);
    if (!validStripeUid(uid) || !['monthly', 'annual'].includes(plan) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attemptId)) {
      throw new HttpsError('invalid-argument', 'Choose a valid Premium plan and checkout identity.');
    }
    if (!playCheckoutAllowed(playCheckoutEnabled.value(), playCheckoutTestEmail.value(), auth.token.email, auth.token.email_verified === true)) {
      throw new HttpsError('failed-precondition', 'Google Play subscriptions are not open yet.');
    }
    await checkPlayCatalog(plan);
    const config = stripeConfigValue();
    await db.runTransaction(async transaction => {
      const entitlement = (await transaction.get(db.doc(`entitlements/${uid}`))).data();
      const attempt = await transaction.get(playAttemptRef(uid));
      const stripe = await transaction.get(stripeAttemptRef(uid));
      if (!entitlement) throw new HttpsError('failed-precondition', 'Refresh your Inkbound account before subscribing.');
      if (subscriptionBlocksCheckout(entitlement, Date.now())) {
        throw new HttpsError('failed-precondition', 'Manage or restore your existing subscription before subscribing.');
      }
      if (attempt.exists) {
        if (attempt.get('uid') === uid && attempt.get('provider') === 'google_play_checkout' &&
            attempt.get('attemptId') === attemptId && attempt.get('plan') === plan) return;
        throw new HttpsError('failed-precondition', 'An earlier checkout needs to be restored or canceled before subscribing.');
      }
      if (stripe.exists) {
        const prior = readCheckoutAttempt(stripe.data() ?? {});
        if (prior.uid !== uid || !prior.sessionId) throw new HttpsError('failed-precondition', 'An earlier web checkout needs billing review.');
        const session = verifiedSession(await stripeRequest(config, 'GET', `/v1/checkout/sessions/${encodeURIComponent(prior.sessionId)}`), prior, config);
        if (session.status === 'complete') {
          const subId = typeof session.subscription === 'string' ? session.subscription : stringValue(asRecord(session.subscription).id);
          if (!subId || entitlement.stripeSubscriptionId !== subId || !stripeTerminal((await retrieveStripeSubscription(config, subId)).status)) {
            throw new HttpsError('failed-precondition', 'An earlier web subscription needs billing review.');
          }
        } else if (session.status !== 'expired') {
          throw new HttpsError('failed-precondition', 'Finish your earlier web checkout first.');
        }
        // Reconciled terminal attempt: retain evidence, mark it safe for the
        // specific Play attempt without removing Stripe's audit record.
      }
      const stripeId = stringValue(entitlement.stripeSubscriptionId);
      if (stripeId && !stripeTerminal((await retrieveStripeSubscription(config, stripeId)).status)) {
        throw new HttpsError('failed-precondition', 'Manage your existing web subscription first.');
      }
      transaction.set(playAttemptRef(uid), { uid, provider: 'google_play_checkout', plan, attemptId,
        stripeAttemptId: stringValue(stripe.data()?.attemptId), createdAt: FieldValue.serverTimestamp() });
    });
    return { attemptId, accountId: sha256(uid) };
  },
);

// Cancellation releases only the matching reservation, never an entitlement.
// Uncertain outcomes remain reserved until store recovery or support review.
export const cancelGooglePlayCheckout = onCall(
  { invoker: 'public', enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== 'true' },
  async request => {
    const auth = requireAuthenticated(request);
    const attemptId = stringValue(asRecord(request.data).attemptId);
    if (!attemptId) throw new HttpsError('invalid-argument', 'Missing checkout identity.');
    await db.runTransaction(async transaction => {
      const ref = playAttemptRef(auth.uid);
      const attempt = await transaction.get(ref);
      if (attempt.exists && attempt.get('uid') === auth.uid && attempt.get('attemptId') === attemptId) transaction.delete(ref);
    });
    return { ok: true };
  },
);

async function acknowledgePlaySubscription(token: string): Promise<void> {
  const accessToken = await googleAccessToken();
  const response = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PLAY_PACKAGE_NAME}/purchases/subscriptions/${PLAY_PRODUCT_ID}/tokens/${encodeURIComponent(token)}:acknowledge`,
    { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(12_000) },
  );
  if (!response.ok) {
    // Another verified request may have acknowledged concurrently.
    const current = await fetchPlaySubscription(token);
    if (current.acknowledgementState !== 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED') throw new Error('Google Play acknowledgement could not be confirmed.');
  }
}

async function applyPlaySubscription(uid: string, purchaseToken: string, refreshOnly = false) {
  if (!validStripeUid(uid)) throw new Error('Invalid Inkbound account.');
  const tokenHash = sha256(purchaseToken);
  const tokenRef = db.doc(`billingSubscriptions/${tokenHash}`);
  const entitlementRef = db.doc(`entitlements/${uid}`);
  return db.runTransaction(async transaction => {
    const entitlementSnapshot = await transaction.get(entitlementRef);
    const tokenSnapshot = await transaction.get(tokenRef);
    const stripeAttemptSnapshot = await transaction.get(stripeAttemptRef(uid));
    const playAttemptSnapshot = await transaction.get(playAttemptRef(uid));
    const playAttempt = playAttemptSnapshot.data() ?? {};
    const entitlement = entitlementSnapshot.data() ?? {};
    const token = tokenSnapshot.data() ?? {};
    const stripeAttempt = stripeAttemptSnapshot.data() ?? {};
    if (!entitlementSnapshot.exists) throw new Error('Inkbound account entitlement is not initialized.');
    if (tokenSnapshot.exists && (token.uid !== uid || token.provider !== 'google_play')) {
      throw new Error('The Google Play purchase belongs to a different account.');
    }
    if (token.supersededBy) throw new Error('This Google Play purchase has been replaced.');
    const current = entitlement.subscriptionProvider === 'google_play' && entitlement.playPurchaseTokenHash === tokenHash;
    if (refreshOnly && !current) return { status: 'none' as SubscriptionStatus, expiryMillis: 0, source: 'free' };
    // Fetch the authoritative state after reading ownership. Transaction retries
    // re-fetch it instead of applying a stale purchase snapshot.
    const subscription = await fetchPlaySubscription(purchaseToken);
    const state = stringValue(subscription.subscriptionState);
    const status = playStatus(state);
    const expiryMillis = playExpiryMillis(subscription, PLAY_PRODUCT_ID);
    const now = Date.now();
    const paid = playPaidAccess(status, expiryMillis, now);
    const source = paid ? 'subscription' : 'free';
    const account = stringValue(asRecord(subscription.externalAccountIdentifiers).obfuscatedExternalAccountId);
    const linkedToken = stringValue(subscription.linkedPurchaseToken);
    const linkedHash = linkedToken ? sha256(linkedToken) : '';
    if (linkedHash === tokenHash) throw new Error('Invalid linked Google Play purchase.');
    const linkedRef = linkedHash ? db.doc(`billingSubscriptions/${linkedHash}`) : null;
    const linked = linkedRef ? await transaction.get(linkedRef) : null;
    if (linked?.exists && (linked.get('uid') !== uid || linked.get('provider') !== 'google_play')) {
      throw new Error('The linked Google Play purchase belongs to a different account.');
    }
    const existingOwnership = tokenSnapshot.exists || linked?.exists === true;
    if (!playAccountMatches(account, sha256(uid), existingOwnership)) {
      throw new Error('The Google Play purchase could not be bound to this Inkbound account.');
    }
    if (!current) {
      if (!paid) throw new Error('Google Play has not confirmed active paid access.');
      const linkedCurrent = entitlement.subscriptionProvider === 'google_play' &&
        Boolean(linkedHash) && entitlement.playPurchaseTokenHash === linkedHash && linked?.exists === true;
      if (!linkedCurrent && subscriptionBlocksCheckout(entitlement, now)) {
        throw new Error('This account already has a subscription. Manage it before subscribing again.');
      }
      // A Stripe checkout can be in flight even before it appears in entitlements.
      // Fail closed on an unresolved reservation; never infer cancellation.
      if (stripeAttemptSnapshot.exists && !(playAttempt.uid === uid && playAttempt.attemptId &&
          playAttempt.stripeAttemptId === stripeAttempt.attemptId) && !(stripeAttempt.uid === uid &&
          stripeAttempt.subscriptionId && stripeAttempt.subscriptionId === entitlement.stripeSubscriptionId &&
          entitlement.subscriptionStatus === 'canceled' && !subscriptionBlocksCheckout(entitlement, now))) {
        throw new Error('An earlier Stripe checkout needs billing review.');
      }
    }
    transaction.set(tokenRef, {
      uid, provider: 'google_play', packageName: PLAY_PACKAGE_NAME,
      productId: PLAY_PRODUCT_ID, purchaseToken, subscriptionStatus: status,
      expiresAt: expiryMillis > 0 ? Timestamp.fromMillis(expiryMillis) : null,
      lastVerifiedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    if (linkedRef && linked?.exists && paid) {
      transaction.set(linkedRef, { supersededBy: tokenHash, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    transaction.set(entitlementRef, {
      ...stripeAccessProjection(entitlement, status, expiryMillis, now),
      subscriptionStatus: status, subscriptionProvider: 'google_play',
      paidPremiumUntil: expiryMillis > 0 ? Timestamp.fromMillis(expiryMillis) : FieldValue.delete(),
      playPurchaseTokenHash: tokenHash, billingVerifiedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(), updatedBy: 'google_play',
    }, { merge: true });
    if (paid && playAttemptSnapshot.exists && playAttempt.uid === uid) transaction.delete(playAttemptRef(uid));
    return { status, expiryMillis, source, needsAcknowledgement: paid && subscription.acknowledgementState !== 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED' };
  });
}

export async function refreshGooglePlayEntitlementForUser(uid: string, force = false): Promise<void> {
  const entitlementRef = db.doc(`entitlements/${uid}`);
  const entitlement = await entitlementRef.get();
  if (stringValue(entitlement.get('subscriptionProvider')) !== 'google_play') return;
  const verifiedAt = entitlement.get('billingVerifiedAt');
  const lastVerifiedMillis = verifiedAt instanceof Timestamp ? verifiedAt.toMillis() : 0;
  if (!force && lastVerifiedMillis && Date.now() - lastVerifiedMillis < PLAY_REFRESH_INTERVAL_MS) return;

  const tokenHash = stringValue(entitlement.get('playPurchaseTokenHash'));
  if (!tokenHash) return;
  const purchaseRecord = await db.doc(`billingSubscriptions/${tokenHash}`).get();
  const purchaseToken = stringValue(purchaseRecord.get('purchaseToken'));
  if (!purchaseToken || purchaseRecord.get('uid') !== uid) return;

  const result = await applyPlaySubscription(uid, purchaseToken, true);
  if (result.needsAcknowledgement) await acknowledgePlaySubscription(purchaseToken);
}

export const verifyGooglePlaySubscription = onCall(
  { invoker: 'public', enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== 'true' },
  async (request) => {
    const auth = requireAuthenticated(request);
    const data = asRecord(request.data);
    const purchaseToken = stringValue(data.purchaseToken);
    if (!purchaseToken || purchaseToken.length > 4096) throw new HttpsError('invalid-argument', 'A valid Google Play purchase token is required.');

    try {
      const result = await applyPlaySubscription(auth.uid, purchaseToken);
      if (result.needsAcknowledgement) await acknowledgePlaySubscription(purchaseToken);
      return {
        verified: result.source === 'subscription',
        subscriptionStatus: result.status,
        paidPremiumUntil: result.expiryMillis > 0 ? new Date(result.expiryMillis).toISOString() : null,
      };
    } catch (error) {
      console.error('Could not verify Google Play subscription.', error instanceof Error ? error.message : 'unknown error');
      throw new HttpsError('failed-precondition', error instanceof Error ? error.message : 'Google Play could not verify this subscription.');
    }
  },
);

// Google Play publishes lifecycle notifications to this dedicated Pub/Sub topic.
// Never trust notification state; retrieve canonical store state and resolve
// ownership through an existing token or a server-created checkout reservation.
export const googlePlaySubscriptionNotification = onMessagePublished(
  { topic: 'inkbound-play-billing', retry: true },
  async event => {
    const data = asRecord(event.data.message.json);
    if (data.packageName !== PLAY_PACKAGE_NAME) return;
    if (data.testNotification) {
      console.info('Google Play RTDN test notification received.', { messageId: event.data.message.messageId });
      return;
    }
    const notice = asRecord(data.subscriptionNotification);
    const token = stringValue(notice.purchaseToken);
    if (!token || token.length > 4096) return;
    const saved = await db.doc(`billingSubscriptions/${sha256(token)}`).get();
    if (saved.exists && saved.get('supersededBy')) return;
    const subscription = await fetchPlaySubscription(token);
    const accountHash = stringValue(asRecord(subscription.externalAccountIdentifiers).obfuscatedExternalAccountId);
    const linkedToken = stringValue(subscription.linkedPurchaseToken);
    const linked = linkedToken ? await db.doc(`billingSubscriptions/${sha256(linkedToken)}`).get() : null;
    const attempt = /^[a-f0-9]{64}$/.test(accountHash) ? await db.doc(`billingSubscriptions/play_checkout_${accountHash}`).get() : null;
    const uid = stringValue(saved.get('uid')) || stringValue(linked?.get('uid')) || stringValue(attempt?.get('uid'));
    if (!uid || !validStripeUid(uid) || (accountHash && accountHash !== sha256(uid))) return;
    const state = stringValue(subscription.subscriptionState);
    if (!saved.exists && !['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 'SUBSCRIPTION_STATE_CANCELED'].includes(state)) {
      // Pending and failed initial purchases never grant entitlement.
      return;
    }
    const result = await applyPlaySubscription(uid, token);
    if (result.needsAcknowledgement) await acknowledgePlaySubscription(token);
  },
);
