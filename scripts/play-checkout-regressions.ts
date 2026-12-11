import assert from 'node:assert/strict';
import { createPlayCheckout, type PlayPurchaseResult } from '../src/platform/playCheckout';

type Dependencies = Parameters<typeof createPlayCheckout>[0];

function fixture() {
  const values = new Map<string, string>();
  const accountId = 'a'.repeat(64);
  const key = `inkbound:play-checkout:${accountId}`;
  const state = {
    uid: 'reader-1',
    attempts: [] as Array<{ plan: string; attemptId: string }>,
    cancellations: [] as string[],
    launches: 0,
    verified: [] as string[],
    purchases: [] as PlayPurchaseResult[],
    lostBeginResponses: 0,
    lostCancelResponses: 0,
    reservation: undefined as { plan: string; attemptId: string } | undefined,
  };
  let serial = 0;
  const deps: Dependencies = {
    currentUid: () => state.uid || undefined,
    accountId: async () => accountId,
    createAttemptId: () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`,
    storage: {
      getItem: name => values.get(name) ?? null,
      setItem: (name, value) => { values.set(name, value); },
      removeItem: name => { values.delete(name); },
    },
    begin: async input => {
      state.attempts.push(input);
      // Model the server's matching-identity replay, including a response lost
      // after the reservation has already committed.
      assert.ok(!state.reservation || state.reservation.attemptId === input.attemptId);
      state.reservation = input;
      if (state.lostBeginResponses-- > 0) throw new Error('lost begin response');
      return { attemptId: input.attemptId, accountId };
    },
    cancel: async input => {
      state.cancellations.push(input.attemptId);
      if (state.reservation?.attemptId === input.attemptId) state.reservation = undefined;
      if (state.lostCancelResponses-- > 0) throw new Error('lost cancel response');
    },
    queryPurchases: async () => ({ purchases: state.purchases }),
    launch: async () => {
      state.launches += 1;
      return { purchased: true, purchaseToken: 'verified-purchase' };
    },
    verify: async purchase => {
      assert.equal(state.uid, 'reader-1');
      state.verified.push(purchase.purchaseToken!);
      state.reservation = undefined;
    },
  };
  return { state, deps, values, key, marker: () => JSON.parse(values.get(key) ?? 'null') };
}

// A process restart after a lost reservation response reuses one request ID and
// launches exactly one payment sheet after the retry succeeds.
{
  const test = fixture();
  test.state.lostBeginResponses = 1;
  await assert.rejects(createPlayCheckout(test.deps).purchase('monthly'), /lost begin response/);
  assert.equal(test.marker().phase, 'prepared');
  assert.equal(test.state.launches, 0);
  await createPlayCheckout(test.deps).purchase('monthly');
  assert.equal(test.state.attempts.length, 2);
  assert.equal(new Set(test.state.attempts.map(attempt => attempt.attemptId)).size, 1);
  assert.equal(test.state.launches, 1);
  assert.equal(test.marker(), null);
}

// An uncertain native outcome is never silently re-launched. A later real
// purchase returned by Play can restore access and clear the recovery marker.
{
  const test = fixture();
  test.deps.launch = async () => { test.state.launches += 1; throw new Error('native result lost'); };
  await assert.rejects(createPlayCheckout(test.deps).purchase('monthly'), /native result lost/);
  assert.equal(test.marker().phase, 'launched');
  const restarted = createPlayCheckout(test.deps);
  await assert.rejects(restarted.purchase('monthly'), /still needs confirmation/);
  assert.equal(test.state.launches, 1);
  test.state.purchases = [{ purchased: true, purchaseToken: 'recovered-purchase' }];
  assert.equal(await restarted.restore(), 1);
  assert.deepEqual(test.state.verified, ['recovered-purchase']);
  assert.equal(test.marker(), null);
}

// Cancellation can be replayed after its response is lost. The known canceled
// reservation is released before a different plan gets a fresh reservation.
{
  const test = fixture();
  test.state.lostCancelResponses = 1;
  test.deps.launch = async () => { test.state.launches += 1; return { canceled: true }; };
  await assert.rejects(createPlayCheckout(test.deps).purchase('monthly'), /lost cancel response/);
  const oldId = test.marker().attemptId;
  assert.equal(test.marker().phase, 'canceled');
  await createPlayCheckout(test.deps).purchase('annual');
  assert.deepEqual(test.state.cancellations.slice(0, 2), [oldId, oldId]);
  assert.notEqual(test.state.attempts[1].attemptId, oldId);
  assert.equal(test.state.attempts[1].plan, 'annual');
  assert.equal(test.marker(), null);
}

// An account change while awaiting the reservation must never open checkout.
{
  const test = fixture();
  const begin = test.deps.begin;
  test.deps.begin = async input => { const result = await begin(input); test.state.uid = 'reader-2'; return result; };
  await assert.rejects(createPlayCheckout(test.deps).purchase('monthly'), /original Inkbound account/);
  assert.equal(test.state.launches, 0);
  assert.equal(test.state.verified.length, 0);
  assert.equal(test.marker().phase, 'prepared');
}

// An account change during the payment sheet cannot verify under another user.
{
  const test = fixture();
  test.deps.launch = async () => { test.state.uid = 'reader-2'; return { purchased: true, purchaseToken: 'original-reader-token' }; };
  await assert.rejects(createPlayCheckout(test.deps).purchase('monthly'), /original Inkbound account/);
  assert.equal(test.state.verified.length, 0);
  assert.equal(test.marker().phase, 'launched');
}

// The operation lock covers async store queries, before any reservation or
// native launch, and also prevents a competing manual restore.
{
  const test = fixture();
  let finishQuery!: () => void;
  const queryStarted = new Promise<void>(resolve => {
    test.deps.queryPurchases = () => new Promise(done => {
      finishQuery = () => done({ purchases: [] });
      resolve();
    });
  });
  const checkout = createPlayCheckout(test.deps);
  const first = checkout.purchase('monthly');
  await queryStarted;
  await assert.rejects(checkout.purchase('annual'), /current Google Play/);
  await assert.rejects(checkout.restore(), /current Google Play/);
  finishQuery();
  await first;
  assert.equal(test.state.launches, 1);
  assert.equal(test.state.attempts.length, 1);
}

// Recovery must not silently replace the plan the reader selected previously.
{
  const test = fixture();
  test.state.lostBeginResponses = 1;
  await assert.rejects(createPlayCheckout(test.deps).purchase('monthly'), /lost begin response/);
  await assert.rejects(createPlayCheckout(test.deps).purchase('annual'), /Retry the monthly plan/);
  assert.equal(test.state.attempts.length, 1);
  assert.equal(test.state.launches, 0);
}

// Store-confirmed pending payment and rejected identities cannot open another
// payment sheet or be mistaken for verified access.
{
  const test = fixture();
  test.state.purchases = [{ pending: true, purchased: false, purchaseToken: 'pending-purchase' }];
  await assert.rejects(createPlayCheckout(test.deps).purchase('monthly'), /payment is pending/);
  assert.equal(test.state.attempts.length, 0);
  assert.equal(test.state.verified.length, 0);
  test.state.purchases = [];
  test.deps.begin = async input => ({ attemptId: input.attemptId, accountId: 'wrong-account' });
  await assert.rejects(createPlayCheckout(test.deps).purchase('monthly'), /identity could not be verified/);
  assert.equal(test.state.launches, 0);
}

// Damaged local recovery data never blocks a server-verified store restore and
// is not discarded merely because the store query happens to be empty.
{
  const test = fixture();
  test.values.set(test.key, 'damaged-marker');
  assert.equal(await createPlayCheckout(test.deps).restore(), 0);
  assert.equal(test.values.get(test.key), 'damaged-marker');
  test.state.purchases = [{ purchased: true, purchaseToken: 'recovered-purchase' }];
  assert.equal(await createPlayCheckout(test.deps).restore(), 1);
  assert.equal(test.values.has(test.key), false);
}

console.log('Play checkout recovery regressions passed.');
