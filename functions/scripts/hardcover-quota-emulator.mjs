// Standalone, network-free transaction test apart from loopback Firestore.
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { hardcoverQuotaLocalHost } from '../lib/hardcoverQuotaPolicy.js';
import { reserveHardcoverBudget, recordSharedHardcoverCooldown } from '../lib/hardcoverQuotaExperiment.js';

if (process.env.GCLOUD_PROJECT !== 'demo-inkbound'
  || !hardcoverQuotaLocalHost(process.env.FIRESTORE_EMULATOR_HOST)) {
  throw new Error('A fresh loopback Firestore emulator for demo-inkbound is required.');
}
process.env.FUNCTIONS_EMULATOR = 'true';
process.env.HARDCOVER_QUOTA_EXPERIMENT = 'true';
const app = initializeApp({ projectId: 'demo-inkbound' });
const db = getFirestore(app);
const ref = db.doc('internalProviderQuota/hardcover');
const detective = 'query SeriesDetectiveSearch($q: String!) { search { results } }';
const search = 'query SearchBookDetails($ids: [Int!]!) { books { id } editions { id } }';
try {
  assert.equal((await ref.get()).exists, false, 'Use a fresh emulator, not an existing quota document.');
  const at = Date.now();
  const clock = () => at;
  const results = await Promise.allSettled(Array.from({ length: 6 }, () =>
    reserveHardcoverBudget('detective', detective, clock)));
  const accepted = results.filter((result) => result.status === 'fulfilled');
  const rejected = results.filter((result) => result.status === 'rejected');
  assert.equal(accepted.length, 4);
  assert.equal(rejected.length, 2);
  for (const result of rejected) assert.equal(result.reason?.code, 'local-quota-exhausted');
  // The remaining two shared units are reserved for the ordinary lane.
  await reserveHardcoverBudget('search', search, clock);
  await assert.rejects(reserveHardcoverBudget('search', search, clock), { code: 'local-quota-exhausted' });
  const state = (await ref.get()).data();
  assert.equal(state.events.length, 5);
  assert.equal(state.events.reduce((sum, event) => sum + event.cost, 0), 6);
  assert.equal(state.events.filter((event) => event.lane === 'detective').length, 4);
  const retryAt = Date.now() + 120_000;
  await recordSharedHardcoverCooldown(retryAt);
  assert.ok((await ref.get()).data().cooldownUntil >= retryAt);
  await assert.rejects(reserveHardcoverBudget('search', search), { code: 'local-quota-exhausted' });
  await assert.rejects(reserveHardcoverBudget('detective', detective), { code: 'local-quota-exhausted' });
  console.log(JSON.stringify({ concurrentDetectiveAccepted: accepted.length,
    concurrentDetectiveRejected: rejected.length, reservedSearchUnits: 2,
    persistedUnits: 6, sharedCooldown: 'passed', liveHardcoverRequests: 0 }, null, 2));
  console.log('Hardcover shared quota emulator transaction test passed.');
} finally {
  await db.terminate();
  await deleteApp(app);
}
