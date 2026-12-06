import assert from 'node:assert/strict';
import { mapDetectiveOpenLibraryCandidate, parseDetectiveOpenLibrarySeries, searchDetectiveOpenLibraryContext } from '../src/features/series/seriesDetectiveOpenLibraryApi';
import { openLibraryContextCandidates } from '../src/features/series/seriesDetectiveOpenLibraryCandidates';
import { assembleDetectiveCandidates } from '../src/features/series/seriesDetectiveDiscovery';
import { assessDetectiveClaims, canPersistDetectiveMembership, membershipClaim, selectDetectiveBookMembership } from '../src/features/series/seriesDetectiveClaims';
import { createBookFromSeriesDetectiveCandidate } from '../src/features/series/seriesDetectiveToLibrary';
import type { DetectiveMergeCandidate } from '../src/features/series/seriesDetectiveMerge';

const author = 'Fixture Author';
const requestedSeries = 'Fixture Saga';
const providerRecord = (
  provider: 'hardcover' | 'penguin-random-house', title: string, position: number,
): DetectiveMergeCandidate => {
  const key = `${provider}:${title}`;
  const edition: DetectiveMergeCandidate['edition'] = {
    source: provider, externalEditionId: key, title, authors: [author],
    genres: [], publicationYear: 0, format: 'hardcover', specialFeatures: [],
  };
  return {
    provider, work: { key, title, authors: [author], genres: [], editions: [edition] }, edition,
    seriesName: requestedSeries, position, seriesStructured: true,
    membershipClaims: membershipClaim(provider, key, requestedSeries, position, provider === 'hardcover' ? 'fixture-series' : undefined),
  };
};
const anchor = providerRecord('hardcover', 'Anchor Novel', 1);
const anchorOther = providerRecord('penguin-random-house', 'Anchor Novel', 1);
const owned = createBookFromSeriesDetectiveCandidate({
  work: anchor.work, edition: anchor.edition, seriesName: requestedSeries, position: 1, verification: 'verified',
  membershipClaims: [...anchor.membershipClaims!, ...anchorOther.membershipClaims!],
});
const ownedBefore = JSON.stringify(owned);
const hardcoverSibling = providerRecord('hardcover', 'Second Novel', 2);
const prhSibling = providerRecord('penguin-random-house', 'Second Novel', 2);
const rawWork = { key: '/works/OL90001W', title: 'Second Novel', author_name: [author] };
const rawEdition = { key: '/books/OL90001M', title: 'Second Novel' };
const assembleSibling = (records: DetectiveMergeCandidate[]) =>
  assembleDetectiveCandidates(requestedSeries, author, [anchor, ...records], [owned])
    .candidates.find((candidate) => candidate.work.title === 'Second Novel');
const map = (
  work: Parameters<typeof mapDetectiveOpenLibraryCandidate>[0],
  edition: Parameters<typeof mapDetectiveOpenLibraryCandidate>[1],
  wanted?: string,
) => {
  const candidate = mapDetectiveOpenLibraryCandidate(work, edition, 0, wanted, author);
  assert.ok(candidate);
  return candidate;
};

// Plain catalog labels may be imprints. They remain review context without
// acting as an independent provider assertion or a contradiction.
const weakMatching = map(rawWork, { ...rawEdition, series: [requestedSeries] }, requestedSeries);
assert.equal(weakMatching.seriesName, requestedSeries);
assert.equal(weakMatching.seriesStructured, false);
const weakMatchingRecord = openLibraryContextCandidates([weakMatching])[0];
assert.deepEqual(weakMatchingRecord.membershipClaims, []);
const weakSecondProvider = assembleSibling([hardcoverSibling, weakMatchingRecord]);
assert.equal(weakSecondProvider?.verification, 'review');
assert.equal(weakSecondProvider?.position, null);
assert.equal(canPersistDetectiveMembership(weakSecondProvider!), false);

const weakImprint = map(rawWork, { ...rawEdition, series: ['Example Modern Classics'] });
const weakImprintRecord = openLibraryContextCandidates([weakImprint])[0];
assert.equal(weakImprintRecord.seriesName, 'Example Modern Classics');
assert.deepEqual(weakImprintRecord.membershipClaims, []);
const unaffectedCorroboration = assembleSibling([hardcoverSibling, prhSibling, weakImprintRecord]);
assert.equal(unaffectedCorroboration?.verification, 'verified');
assert.equal(unaffectedCorroboration?.position, 2);
assert.equal(canPersistDetectiveMembership(unaffectedCorroboration!), true);

// Subject classifications stay weak even when they contain an ordinal.
for (const label of [requestedSeries, `${requestedSeries} #2`, `${requestedSeries} #9`]) {
  const candidate = map({ ...rawWork, subject: [`Series: ${label}`] }, rawEdition, requestedSeries);
  assert.equal(candidate.seriesName, requestedSeries);
  assert.equal(candidate.seriesStructured, false);
  const record = openLibraryContextCandidates([candidate])[0];
  assert.deepEqual(record.membershipClaims, []);
  assert.equal(assembleSibling([hardcoverSibling, record])?.verification, 'review');
  const corroborated = assembleSibling([hardcoverSibling, prhSibling, record]);
  assert.equal(corroborated?.verification, 'verified');
  assert.equal(corroborated?.position, 2);
}

// Bibliographic title/subtitle hints cannot upgrade a plain series field.
const brandedWeak = map({ ...rawWork, subtitle: `${requestedSeries} Book 2` }, {
  ...rawEdition, subtitle: `${requestedSeries} #2`, series: [requestedSeries],
}, requestedSeries);
const brandedRecord = openLibraryContextCandidates([brandedWeak])[0];
assert.equal(brandedRecord.seriesStructured, false);
assert.deepEqual(brandedRecord.membershipClaims, []);
assert.equal(assembleSibling([hardcoverSibling, brandedRecord])?.verification, 'review');

// Numbered real edition/work series fields retain their existing useful
// corroboration, including numbers written as words and decimal positions.
for (const label of [`${requestedSeries} #2`, `${requestedSeries}#2`, `${requestedSeries}, Book Two`,
  `${requestedSeries} (#2)`, `${requestedSeries}, 2`, `${requestedSeries} Volume 2`, `${requestedSeries} Part Two`]) {
  const candidate = map(rawWork, { ...rawEdition, series: [label] }, requestedSeries);
  assert.equal(candidate.seriesStructured, true, label);
  const record = openLibraryContextCandidates([candidate])[0];
  assert.deepEqual(record.membershipClaims, [{ provider: 'open-library', recordId: rawEdition.key,
    seriesName: requestedSeries, position: 2, externalSeriesId: undefined }]);
  const corroborated = assembleSibling([hardcoverSibling, record]);
  assert.equal(corroborated?.verification, 'verified', label);
  assert.equal(corroborated?.position, 2, label);
  assert.equal(canPersistDetectiveMembership(corroborated!), true, label);
}
assert.deepEqual(parseDetectiveOpenLibrarySeries(['Fixture Book 3']), { name: 'Fixture', position: 3 });
assert.deepEqual(parseDetectiveOpenLibrarySeries([`${requestedSeries} #2.5`]), { name: requestedSeries, position: 2.5 });
const workField = map({ ...rawWork, series: [`${requestedSeries} #2`] }, {
  ...rawEdition, series: ['Example Modern Classics', requestedSeries],
});
assert.equal(workField.seriesName, requestedSeries);
assert.equal(workField.seriesStructured, true);
assert.equal(workField.position, 2);
assert.equal(assembleSibling([hardcoverSibling, ...openLibraryContextCandidates([workField])])?.verification, 'verified');

// Ordinal markers must be separate words, and an ordinal alone is not a
// series identity. Names ending in the letters book/vol/part are plain labels.
for (const label of ['Facebook3', 'Acrovol3', 'Counterpart3', 'Facebook Three']) {
  const candidate = map(rawWork, { ...rawEdition, series: [label] });
  assert.equal(candidate.seriesName, label);
  assert.equal(candidate.seriesStructured, false);
  assert.deepEqual(openLibraryContextCandidates([candidate])[0].membershipClaims, []);
}
for (const label of ['Book3', '#3', '(#3)', 'Book Two', 'Volume 2', 'Part Three',
  'Book (#3)', 'Volume (#3)', 'Vol. (#3)', 'Part (#3)', 'Book Three (#4)']) {
  assert.equal(parseDetectiveOpenLibrarySeries([label]), null, label);
  const candidate = map(rawWork, { ...rawEdition, series: [label] });
  assert.equal(candidate.seriesName, undefined, label);
  assert.deepEqual(openLibraryContextCandidates([candidate])[0].membershipClaims, [], label);
}

// Retain every explicit assertion so edition/work disagreement is assessed,
// rather than choosing whichever position happens to appear first.
const conflictingWork = { ...rawWork, series: [`${requestedSeries} #3`] };
const conflictingEdition = { ...rawEdition, series: [`${requestedSeries} #2`] };
const conflictingBefore = JSON.stringify([conflictingWork, conflictingEdition]);
const conflicting = openLibraryContextCandidates([map(conflictingWork, conflictingEdition, requestedSeries)])[0];
assert.deepEqual(conflicting.membershipClaims?.map((claim) => claim.position), [2, 3]);
assert.equal(assessDetectiveClaims(requestedSeries, [...hardcoverSibling.membershipClaims!, ...conflicting.membershipClaims!]).positionConflict, true);
const conflictReview = assembleSibling([hardcoverSibling, conflicting]);
assert.equal(conflictReview?.verification, 'review');
assert.equal(conflictReview?.position, null);
assert.equal(canPersistDetectiveMembership(conflictReview!), false);
assert.equal(JSON.stringify([conflictingWork, conflictingEdition]), conflictingBefore);

const repeated = openLibraryContextCandidates([
  map(rawWork, { ...rawEdition, series: [`${requestedSeries} #2`] }),
  map(rawWork, { ...rawEdition, key: '/books/OL90002M', series: [`${requestedSeries} #2`] }),
]);
assert.equal(assessDetectiveClaims(requestedSeries, repeated.flatMap((record) => record.membershipClaims ?? [])).membershipVerified, false);
assert.equal(assembleSibling(repeated)?.verification, 'review');

// Weak labels cannot manufacture a second seed candidate or make a verified
// seed ambiguous merely because an imprint has a different name.
const seedImprint = map({ ...rawWork, title: 'Anchor Novel' }, {
  ...rawEdition, title: 'Anchor Novel', series: ['Example Modern Classics'],
});
assert.equal(selectDetectiveBookMembership([anchor, anchorOther, ...openLibraryContextCandidates([seedImprint])], owned)?.name, requestedSeries);
assert.equal(selectDetectiveBookMembership([anchor, ...openLibraryContextCandidates([seedImprint])], owned), null);
assert.equal(JSON.stringify(owned), ownedBefore);

// Context uses the same evidence extraction. The query can be a book title;
// it must neither filter out its real series nor become membership evidence.
const realFetch = globalThis.fetch;
const context = async (query: string, doc: Parameters<typeof mapDetectiveOpenLibraryCandidate>[0]) => {
  let requests = 0;
  const before = JSON.stringify(doc);
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    assert.equal(url.origin, 'https://openlibrary.org');
    assert.equal(url.pathname, '/search.json');
    assert.equal(url.searchParams.get('q'), `${query} ${author}`);
    requests += 1;
    return new Response(JSON.stringify({ docs: [doc] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const results = await searchDetectiveOpenLibraryContext(query, author, undefined, false, undefined, true);
    assert.equal(requests, 1);
    assert.equal(JSON.stringify(doc), before);
    return openLibraryContextCandidates(results);
  } finally { globalThis.fetch = realFetch; }
};
const contextStrong = await context('Anchor Novel', {
  key: '/works/OL91001W', title: 'Anchor Novel', author_name: [author],
  series: [`${requestedSeries}, Book One`], subject: [`Series: ${requestedSeries} #9`],
  editions: { docs: [{ key: '/books/OL91001M', title: 'Anchor Novel', series: ['Example Modern Classics'] }] },
});
assert.equal(contextStrong[0].seriesName, requestedSeries);
assert.deepEqual(contextStrong[0].membershipClaims?.map((claim) => [claim.seriesName, claim.position]), [[requestedSeries, 1]]);
assert.equal(selectDetectiveBookMembership([anchor, ...contextStrong], owned)?.name, requestedSeries);

const contextWeak = await context('Anchor Novel', {
  key: '/works/OL91002W', title: 'Anchor Novel', author_name: [author],
  subject: [`Series: ${requestedSeries} #1`],
  editions: { docs: [{ key: '/books/OL91002M', title: 'Anchor Novel', subtitle: `${requestedSeries} Book One`, series: [requestedSeries] }] },
});
assert.equal(contextWeak[0].seriesName, requestedSeries);
assert.equal(contextWeak[0].seriesStructured, false);
assert.deepEqual(contextWeak[0].membershipClaims, []);
assert.equal(selectDetectiveBookMembership([anchor, ...contextWeak], owned), null);

const contextQueryOnly = await context(requestedSeries, {
  key: '/works/OL91003W', title: 'Anchor Novel', author_name: [author],
  editions: { docs: [{ key: '/books/OL91003M', title: 'Anchor Novel' }] },
});
assert.equal(contextQueryOnly[0].seriesName, undefined);
assert.deepEqual(contextQueryOnly[0].membershipClaims, []);
assert.equal(selectDetectiveBookMembership([anchor, ...contextQueryOnly], owned), null);

// A context response must not hide a second returned edition's conflicting
// position by selecting the first edition. Each claim keeps its real record ID.
const contextEditionConflict = await context('Anchor Novel', {
  key: '/works/OL91004W', title: 'Anchor Novel', author_name: [author],
  editions: { docs: [
    { key: '/books/OL91004M', title: 'Anchor Novel', series: [`${requestedSeries} #1`] },
    { key: '/books/OL91005M', title: 'Anchor Novel', series: [`${requestedSeries} #2`] },
  ] },
});
assert.deepEqual(contextEditionConflict.map((record) => record.edition.externalEditionId), ['/books/OL91004M', '/books/OL91005M']);
assert.deepEqual(contextEditionConflict.flatMap((record) => record.membershipClaims ?? []).map((claim) =>
  [claim.recordId, claim.seriesName, claim.position]), [
  ['/books/OL91004M', requestedSeries, 1], ['/books/OL91005M', requestedSeries, 2],
]);
assert.equal(selectDetectiveBookMembership([anchor, ...contextEditionConflict], owned), null);
assert.equal(assessDetectiveClaims(requestedSeries, [
  ...anchor.membershipClaims!, ...contextEditionConflict.flatMap((record) => record.membershipClaims ?? []),
]).positionConflict, true);
assert.equal(globalThis.fetch, realFetch);
assert.equal(JSON.stringify(owned), ownedBefore);
console.log('Detective Open Library weak-evidence and scoped corroboration regressions passed.');
