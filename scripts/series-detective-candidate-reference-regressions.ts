import assert from 'node:assert/strict';
import type { UserBookRecord } from '../src/types';
import type { SeriesDetectiveCandidate } from '../src/features/series/seriesDetective';
import { createDetectiveCandidateRegistry, projectDetectiveRosterCandidates } from '../src/features/series/seriesDetectiveCandidateRegistry';
import { canPersistDetectiveMembership, membershipClaim, verifiedDetectiveWritePosition } from '../src/features/series/seriesDetectiveClaims';
import { resolveDetectiveOwnership } from '../src/features/series/seriesDetectiveDiscovery';
import { planDetectiveSeriesUpdates } from '../src/features/series/seriesDetectiveMutations';
import { createBookFromSearchEdition } from '../src/features/book-search/mapping/bookSearchMapper';

const fixture = (): SeriesDetectiveCandidate => {
  const edition = {
    source: 'hardcover' as const, externalEditionId: 'reference-edition',
    title: 'Reference Novel', authors: ['A. Reader'], genres: [], publicationYear: 0,
    format: 'paperback' as const, specialFeatures: [], isbn13: '9780062024039',
  };
  return {
    work: { key: 'hardcover:reference-work', observedWorkKeys: ['hardcover:reference-work', 'penguin-random-house:reference-work'],
      title: edition.title, authors: [...edition.authors], genres: [], editions: [edition] },
    edition, seriesName: 'Fixture Saga', position: 2, verification: 'verified',
    membershipClaims: [
      ...membershipClaim('hardcover', edition.externalEditionId, 'Fixture Saga', 2, 'hardcover-series'),
      ...membershipClaim('penguin-random-house', 'prh-reference-edition', 'Fixture Saga', 2, 'prh-series'),
    ],
  };
};

const registry = createDetectiveCandidateRegistry();
const scope = registry.begin();
const original = fixture();
const expected = structuredClone(original);
const display = scope.retain(original);
assert.ok(display.candidateRef);
const reference = display.candidateRef;

// Only a reference issued by this registry can cross the event boundary. A
// complete fabricated candidate is insufficient even if its claims look valid.
const fabricated = fixture();
for (const payload of [undefined, null, {}, reference, fabricated, [fabricated], [{ candidateRef: reference }],
  ['unissued-reference'], [reference, 'unissued-reference'], [reference, null], [reference, 7]]) {
  assert.equal(registry.resolveAdds(payload), null);
}
for (const payload of [undefined, null, {}, [{ bookId: 'target-book', candidate: fabricated }],
  [{ bookId: 'target-book', candidateRef: 'unissued-reference' }],
  [{ bookId: 'target-book', candidateRef: reference }, { bookId: 'other', candidate: fabricated }],
  [{ bookId: ' ', candidateRef: reference }], [{ bookId: 7, candidateRef: reference }],
  [reference], [null]]) {
  assert.equal(registry.resolveUpdates(payload), null);
}
assert.deepEqual(registry.resolveAdds([]), []);
assert.deepEqual(registry.resolveUpdates([]), []);
assert.equal(createDetectiveCandidateRegistry().resolveAdds([reference]), null,
  'Creating another registry must not grant access to the production registry.');

// Event-carried metadata can never replace the retained evidence, even when
// included alongside a genuine reference.
const forgedPayload = { bookId: 'target-book', candidateRef: reference,
  candidate: { ...fabricated, seriesName: 'Forged Saga', position: 999 },
  seriesName: 'Forged Saga', position: 999 };
assert.deepEqual(registry.resolveUpdates([forgedPayload])?.[0].candidate, expected);

// Provider/display mutation after issuance cannot rewrite the private snapshot.
original.work.title = 'Changed display title';
original.work.authors[0] = 'Changed Author';
original.work.observedWorkKeys![0] = 'hardcover:forged';
original.work.editions[0].isbn13 = '9780007420421';
original.membershipClaims![0].seriesName = 'Forged Saga';
display.membershipClaims![1].position = 999;
display.seriesName = 'Forged Saga';
assert.deepEqual(registry.resolveAdds([reference]), [expected]);
const firstResolution = registry.resolveAdds([reference])!;
firstResolution[0].work.editions[0].title = 'Changed resolved edition';
firstResolution[0].membershipClaims!.splice(0);
firstResolution[0].work.observedWorkKeys!.push('hardcover:injected');
assert.deepEqual(registry.resolveAdds([reference]), [expected],
  'A resolver caller must never receive the mutable registry snapshot.');

// Unverified and disputed results never gain a reference. A pre-existing field
// on an input object is stripped rather than treated as engine provenance.
for (const candidate of [
  { ...fixture(), verification: 'review' as const },
  { ...fixture(), membershipClaims: [] },
  { ...fixture(), evidenceDisputed: true },
  { ...fixture(), ownershipReview: 'multiple-library-matches' as const },
  { ...fixture(), membershipClaims: [
    ...membershipClaim('hardcover', 'one', 'Fixture Saga', 2),
    ...membershipClaim('penguin-random-house', 'two', 'Fixture Saga', 3),
  ] },
]) {
  const untrusted = { ...candidate, candidateRef: reference };
  const retained = scope.retain(untrusted);
  assert.equal(retained.candidateRef, undefined);
  assert.equal(Object.hasOwn(retained, 'candidateRef'), false);
  assert.equal(untrusted.candidateRef, reference, 'Issuance must not mutate the caller object.');
}
assert.equal(scope.retain(fixture(), ' ').candidateRef, undefined);

// Both the canonical creation mapper and existing-book planner receive only
// resolved evidence; live library and manual-override checks still decide writes.
const safe = registry.resolveAdds([reference])![0];
assert.equal(canPersistDetectiveMembership(safe), true);
assert.equal(verifiedDetectiveWritePosition(safe), 2);
assert.equal(resolveDetectiveOwnership(safe, []).status, 'unmatched');
const created = createBookFromSearchEdition({ work: safe.work, edition: safe.edition, status: 'tbr' });
assert.equal(created.work.title, expected.work.title);
assert.equal(created.work.publicationYear, 0);
assert.equal(created.editions[0].externalEditionId, expected.edition.externalEditionId);
assert.equal(created.ownership, 'owned', 'Reference resolution must retain the canonical mapper defaults.');
assert.equal(resolveDetectiveOwnership(safe, [created]).status, 'owned',
  'A replay must be rechecked against newly added and pending books.');

const target: UserBookRecord = { ...created, id: 'target-book',
  work: { ...created.work, seriesName: undefined, seriesOrder: undefined } };
const books = [target];
const before = JSON.stringify(books);
const requests = registry.resolveUpdates([{ bookId: target.id, candidateRef: reference }])!;
const plan = planDetectiveSeriesUpdates(books, requests);
assert.equal(plan.updated, 1);
assert.equal(plan.books[0].work.seriesName, 'Fixture Saga');
assert.equal(plan.books[0].work.seriesOrder, 2);
assert.equal(plan.books[0].editions, target.editions);
assert.equal(JSON.stringify(books), before);
assert.equal(planDetectiveSeriesUpdates(plan.books, requests).updated, 0);

const duplicateTargets = registry.resolveUpdates([
  { bookId: target.id, candidateRef: reference }, { bookId: target.id, candidateRef: reference },
])!;
assert.equal(duplicateTargets.length, 2, 'Resolution must preserve ambiguity for the planner to reject.');
assert.equal(planDetectiveSeriesUpdates(books, duplicateTargets).updated, 0);
const repeatedAdds = registry.resolveAdds([reference, reference])!;
assert.equal(resolveDetectiveOwnership(repeatedAdds[0], []).status, 'unmatched');
assert.equal(resolveDetectiveOwnership(repeatedAdds[1], [created]).status, 'owned');

const manual = { manual: { id: 'manual', name: 'Reader Order', author: 'A. Reader',
  books: [{ bookId: target.id, position: 7 }], createdAt: '2026-01-01', updatedAt: '2026-01-01' } };
assert.equal(planDetectiveSeriesUpdates(books, requests, manual).books, books);
for (const current of [
  { ...target, work: { ...target.work, seriesName: 'Reader Order', seriesOrder: 7 } },
  { ...target, work: { ...target.work, seriesName: 'Fixture Saga', seriesOrder: 7 } },
  { ...target, work: { ...target.work, author: 'Another Author' } },
]) assert.equal(planDetectiveSeriesUpdates([current], requests).updated, 0);
assert.equal(planDetectiveSeriesUpdates([target, { ...target, id: 'duplicate-book' }], requests).updated, 0);
assert.equal(resolveDetectiveOwnership(safe, [target, { ...target, id: 'duplicate-book' }]).status, 'review');

// A seed result is bound to the requested existing book. Roster evidence can
// serve either action, with live ownership checks remaining mandatory.
const controller = new AbortController();
const sharedRun = registry.begin(controller.signal);
const seed = sharedRun.retain(fixture(), target.id);
const roster = sharedRun.retain(fixture());
assert.ok(seed.candidateRef && roster.candidateRef && seed.candidateRef !== roster.candidateRef);
assert.equal(registry.resolveAdds([seed.candidateRef]), null);
assert.equal(registry.resolveAdds([roster.candidateRef, seed.candidateRef]), null);
assert.ok(registry.resolveUpdates([{ bookId: target.id, candidateRef: seed.candidateRef }]));
assert.equal(registry.resolveUpdates([{ bookId: 'other-book', candidateRef: seed.candidateRef }]), null);
assert.ok(registry.resolveAdds([roster.candidateRef]));
assert.ok(registry.resolveUpdates([{ bookId: target.id, candidateRef: roster.candidateRef }]));

const concurrentController = new AbortController();
const concurrent = registry.begin(concurrentController.signal).retain(fixture());
controller.abort();
assert.equal(registry.resolveUpdates([{ bookId: target.id, candidateRef: seed.candidateRef }]), null);
assert.equal(registry.resolveAdds([roster.candidateRef]), null);
assert.equal(sharedRun.retain(fixture()).candidateRef, undefined);
assert.equal(registry.begin(controller.signal).retain(fixture()).candidateRef, undefined);
assert.ok(registry.resolveAdds([concurrent.candidateRef]), 'Aborting one lookup must not revoke another lookup.');

// Account/context clearing invalidates both existing refs and late async results.
const pendingRun = registry.begin();
registry.clear();
assert.equal(registry.resolveAdds([reference]), null);
assert.equal(registry.resolveAdds([concurrent.candidateRef]), null);
assert.equal(pendingRun.retain({ ...fixture(), candidateRef: reference }).candidateRef, undefined);
assert.equal(registry.begin(concurrentController.signal).retain(fixture()).candidateRef, undefined,
  'A late roster call using an old seed signal must not enter the new account generation.');
const freshController = new AbortController();
assert.ok(registry.begin(freshController.signal).retain(fixture()).candidateRef);
const fresh = registry.begin().retain(fixture());
assert.ok(fresh.candidateRef && registry.resolveAdds([fresh.candidateRef]));

// Capacity and age bound retained evidence without timers or persistent storage.
let time = 1000;
const bounded = createDetectiveCandidateRegistry({ now: () => time, maxEntries: 2, maxAgeMs: 100 });
const boundedRun = bounded.begin();
const oldest = boundedRun.retain(fixture());
time++;
const middle = boundedRun.retain(fixture());
time++;
const newest = boundedRun.retain(fixture());
assert.equal(bounded.resolveAdds([oldest.candidateRef]), null);
assert.ok(bounded.resolveAdds([middle.candidateRef, newest.candidateRef]));
time = 1101;
assert.equal(bounded.resolveAdds([middle.candidateRef]), null);
assert.ok(bounded.resolveAdds([newest.candidateRef]));
time = 1102;
assert.equal(bounded.resolveAdds([newest.candidateRef]), null);
const renewed = boundedRun.retain(fixture());
assert.ok(bounded.resolveAdds([renewed.candidateRef]));
time = 1000;
assert.equal(bounded.resolveAdds([renewed.candidateRef]), null, 'A clock rollback cannot prolong old evidence.');
time = Number.NaN;
assert.equal(boundedRun.retain(fixture()).candidateRef, undefined);

let defaultTime = 0;
const defaultLifetime = createDetectiveCandidateRegistry({ now: () => defaultTime });
const defaultRef = defaultLifetime.begin().retain(fixture()).candidateRef;
defaultTime = 30 * 60 * 1000 - 1;
assert.ok(defaultLifetime.resolveAdds([defaultRef]));
defaultTime++;
assert.equal(defaultLifetime.resolveAdds([defaultRef]), null);

// If strong randomness is unavailable, the engine produces a read-only result.
// Restoring the host descriptor also keeps this suite safe in the shared runner.
const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
try {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  assert.equal(createDetectiveCandidateRegistry().begin().retain(fixture()).candidateRef, undefined);
} finally {
  if (cryptoDescriptor) Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
  else Reflect.deleteProperty(globalThis, 'crypto');
}

// Exercise the actual engine's roster projection, not a copy of its logic.
const rosterRegistry = createDetectiveCandidateRegistry();
const rosterScope = rosterRegistry.begin();
const rosterFixture = { ...fixture(), candidateRef: 'untrusted-roster-reference' };
let retainCalls = 0;
const retainRoster = (candidate: SeriesDetectiveCandidate) => {
  retainCalls++;
  return rosterScope.retain(candidate);
};
const readOnlyRoster = projectDetectiveRosterCandidates([rosterFixture], retainRoster, true);
assert.equal(retainCalls, 0, 'Read-only roster must never call the retain capability');
assert.equal(Object.hasOwn(readOnlyRoster[0], 'candidateRef'), false);
assert.equal(rosterFixture.candidateRef, 'untrusted-roster-reference');
assert.equal(readOnlyRoster[0].verification, 'verified', 'Read-only projection preserves catalog assessment');
assert.deepEqual(readOnlyRoster[0].membershipClaims, rosterFixture.membershipClaims);
assert.equal(rosterRegistry.resolveAdds([readOnlyRoster[0].candidateRef]), null);
assert.equal(rosterRegistry.resolveUpdates([{ bookId: 'target-book', candidateRef: readOnlyRoster[0].candidateRef }]), null);
const ordinaryRoster = projectDetectiveRosterCandidates([rosterFixture, { ...fixture(), verification: 'review' }], retainRoster, false);
assert.equal(retainCalls, 2);
assert.ok(ordinaryRoster[0].candidateRef);
assert.notEqual(ordinaryRoster[0].candidateRef, rosterFixture.candidateRef);
assert.equal(ordinaryRoster[1].candidateRef, undefined);
assert.equal(rosterRegistry.resolveAdds([ordinaryRoster[0].candidateRef])?.length, 1);
assert.equal(rosterRegistry.resolveAdds([rosterFixture.candidateRef]), null);
console.log('Detective read-only roster reference issuance regressions passed.');
console.log('Detective opaque candidate references and retained-evidence mutation regressions passed.');
