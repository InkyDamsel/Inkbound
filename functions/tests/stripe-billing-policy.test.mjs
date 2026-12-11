import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripeCheckoutAllowed, subscriptionBlocksCheckout, stripeTerminal, stripePlanExpiry, stripePaidAccess, stripeAccessProjection, stripeEventOwnsSubscription } from '../lib/stripeBillingPolicy.js';

const now = 1_800_000_000_000;
const uid = 'synthetic-reader';
const attempt = { uid, attemptId: 'synthetic-attempt' };
const sub = { id: 'sub_test', livemode: true, metadata: { firebaseUid: uid, inkboundCheckoutAttempt: attempt.attemptId },
  items: { data: [{ price: { id: 'price_month' }, quantity: 1, current_period_end: now/1000+3600 }] } };
const prices = ['price_month','price_year'];
test('checkout defaults closed; exact boolean and test UID only', () => {
  assert.equal(stripeCheckoutAllowed({}, uid), false);
  assert.equal(stripeCheckoutAllowed({checkoutEnabled:'true'}, uid), false);
  assert.equal(stripeCheckoutAllowed({checkoutEnabled:true}, uid), true);
  assert.equal(stripeCheckoutAllowed({checkoutTestUid:uid}, uid), true);
  assert.equal(stripeCheckoutAllowed({checkoutTestUid:uid}, 'another'), false);
  assert.equal(stripeCheckoutAllowed({}, ''), false);
});
test('existing active, trialing, overdue, unknown and paid-through canceled states block new checkout', () => {
  for (const subscriptionStatus of ['active','trialing','past_due','unrecognized']) assert.equal(subscriptionBlocksCheckout({subscriptionStatus},now),true);
  assert.equal(subscriptionBlocksCheckout({subscriptionStatus:'canceled',paidPremiumUntil:now+1},now),true);
  assert.equal(subscriptionBlocksCheckout({subscriptionStatus:'canceled',paidPremiumUntil:now},now),false);
  assert.equal(subscriptionBlocksCheckout({subscriptionStatus:'none'},now),false);
  assert.equal(subscriptionBlocksCheckout({},now),false);
  assert.equal(stripeTerminal('incomplete_expired'),true);
  assert.equal(stripeTerminal('canceled'),true);
  assert.equal(stripeTerminal('past_due'),false);
});
test('approved single Stripe price and exact quantity; modern item and legacy expiry', () => {
  assert.equal(stripePlanExpiry(sub,prices),now+3600000);
  assert.equal(stripePlanExpiry({current_period_end:now/1000+100,items:{data:[{price:{id:'price_year'},quantity:1}]}},prices),now+100000);
  assert.equal(stripePlanExpiry({items:{data:[{price:{id:'price_year'},quantity:1}]}},prices),0);
  for (const items of [{data:[]},{data:[...sub.items.data,...sub.items.data]},{data:[{price:{id:'price_other'},quantity:1}]},{data:[{price:{id:'price_month'},quantity:2}]},{has_more:true,data:sub.items.data}]) {
    assert.throws(()=>stripePlanExpiry({items},prices));
  }
});
test('no new paid access without verified future expiry; independent access survives', () => {
  for (const status of ['active','trialing','canceled']) {
    assert.equal(stripePaidAccess(status,0,now),false);
    assert.equal(stripePaidAccess(status,now,now),false);
    assert.equal(stripePaidAccess(status,now+1,now),true);
  }
  assert.equal(stripePaidAccess('past_due',now+1,now),false);
  assert.deepEqual(stripeAccessProjection({vipEnabled:true},'none',0,now),{basePlan:'premium',effectiveSource:'vip'});
  assert.deepEqual(stripeAccessProjection({courtesyPremiumUntil:now+1},'none',0,now),{basePlan:'premium',effectiveSource:'courtesy'});
  assert.deepEqual(stripeAccessProjection({trialPremiumUntil:now+1},'none',0,now),{basePlan:'premium',effectiveSource:'trial'});
  assert.deepEqual(stripeAccessProjection({},'active',now+1,now),{basePlan:'premium',effectiveSource:'subscription'});
  assert.deepEqual(stripeAccessProjection({},'active',0,now),{basePlan:'free',effectiveSource:'free'});
});
test('account, Stripe mode, reservation and current subscription ownership are required', () => {
  assert.equal(stripeEventOwnsSubscription({},attempt,uid,sub,true,now),true);
  assert.equal(stripeEventOwnsSubscription({}, {},uid,sub,true,now),false);
  assert.equal(stripeEventOwnsSubscription({},attempt,'wrong',sub,true,now),false);
  assert.equal(stripeEventOwnsSubscription({},attempt,uid,sub,false,now),false);
  assert.equal(stripeEventOwnsSubscription({subscriptionProvider:'google_play',subscriptionStatus:'active'},attempt,uid,sub,true,now),false);
  assert.equal(stripeEventOwnsSubscription({subscriptionProvider:'stripe',stripeSubscriptionId:'sub_other',subscriptionStatus:'active'},attempt,uid,sub,true,now),false);
  assert.equal(stripeEventOwnsSubscription({subscriptionProvider:'stripe',stripeSubscriptionId:'sub_test',subscriptionStatus:'active'}, {},uid,sub,true,now),true);
  assert.equal(stripeEventOwnsSubscription({subscriptionProvider:'stripe',stripeSubscriptionId:'sub_new',subscriptionStatus:'active'}, {},uid,sub,true,now),false);
});
