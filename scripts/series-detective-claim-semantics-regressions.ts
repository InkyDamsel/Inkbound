import assert from 'node:assert/strict';
import type { UserBookRecord } from '../src/types';
import type { DetectiveMergeCandidate } from '../src/features/series/seriesDetectiveMerge';
import {
  assessDetectiveClaims, canPersistDetectiveMembership, membershipClaim,
  selectDetectiveBookMembership, selectReportedDetectiveBookMembership, selectDetectiveSeedEvidence, reportedDetectiveOrder, verifiedDetectiveWritePosition,
  type DetectiveMembershipClaim,
} from '../src/features/series/seriesDetectiveClaims';
import { assembleDetectiveCandidates, describeDetectiveMembershipPreviews } from '../src/features/series/seriesDetectiveDiscovery';
import { comparableDetectiveIdentityTitle } from '../src/features/series/seriesDetectiveEvidence';
import { directDetectiveDiscoveryOrder, detectiveDiscoveryTitle } from '../src/features/series/seriesDetectiveClaims';
import { createDetectiveChoiceHandoff } from '../src/features/series/seriesDetectiveAuthorReuse';
import { selectDetectiveSeriesAlternatives, describeDetectiveSeedEvidence } from '../src/features/series/seriesDetectiveClaims';
import { isDetectiveRosterNoise, isDetectiveCombinedTitle } from '../src/features/series/seriesDetectiveBranding';
import { buildSeriesRoster } from '../src/features/series/seriesDetectiveRoster';
import { classifySeriesCandidates } from '../src/features/series/seriesDetectiveDiscovery';

const requestedSeries = 'Fixture Saga';
const fixtureAuthor = 'A. Reader';
const fixtureRecord = (
  provider: DetectiveMergeCandidate['provider'],
  options: {
    title?: string; subtitle?: string; workId?: string; editionId?: string;
    seriesName?: string; position?: number | null; seriesId?: string;
    isbn13?: string; claims?: DetectiveMembershipClaim[]; structured?: boolean;
  } = {},
): DetectiveMergeCandidate => {
  const { title = 'Second Novel', subtitle, workId = 'second', position = 2,
    seriesName = requestedSeries, seriesId = provider + '-series' } = options;
  const edition = {
    source: provider, externalEditionId: options.editionId ?? provider + ':' + workId + '-edition',
    title, subtitle, authors: [fixtureAuthor], genres: [], publicationYear: 0,
    format: 'hardcover' as const, specialFeatures: [], isbn13: options.isbn13,
  };
  return {
    work: { key: provider + ':' + workId, title, subtitle, authors: [fixtureAuthor], genres: [], editions: [edition] },
    edition, provider, seriesName, position, seriesStructured: options.structured ?? true,
    membershipClaims: options.claims ?? membershipClaim(provider, edition.externalEditionId, seriesName, position, seriesId),
  };
};

const ownedAnchor: UserBookRecord = {
  id: 'owned-anchor',
  work: { id: 'owned-work', title: 'Anchor Novel', author: fixtureAuthor, summary: '',
    genres: [], publicationYear: 0, seriesName: requestedSeries, seriesOrder: 1 },
  activeEditionId: 'owned-edition', editions: [{ id: 'owned-edition', format: 'ebook', coverGradient: '' }],
  status: 'tbr', ownership: 'owned', progressPages: 0, progressMinutes: 0, progressPercentage: 0,
  privateTags: [], priority: 'medium', moods: [], collections: [], dateAdded: '2026-01-01',
};
const hardcover = fixtureRecord('hardcover');
const prh = fixtureRecord('penguin-random-house');
const targetRecords = [hardcover, prh];
const targetClaims = targetRecords.flatMap((record) => record.membershipClaims ?? []);

const permutations = <T>(values: readonly T[]): T[][] => values.length <= 1 ? [[...values]]
  : values.flatMap((value, index) => permutations(values.filter((_, other) => other !== index))
    .map((rest) => [value, ...rest]));
const claimSignatures = (claims: readonly DetectiveMembershipClaim[] = []): string[] =>
  claims.map((claim) => JSON.stringify(Object.fromEntries(Object.entries(claim)
    .sort(([left], [right]) => left.localeCompare(right))))).sort();

const expectVerified = (records: DetectiveMergeCandidate[], expectedClaims = records.flatMap((record) => record.membershipClaims ?? [])) => {
  const before = JSON.stringify([records, ownedAnchor]);
  for (const ordered of permutations(records)) {
    const candidates = assembleDetectiveCandidates(requestedSeries, fixtureAuthor, ordered, [ownedAnchor]).candidates;
    assert.equal(candidates.length, 1);
    const candidate = candidates[0];
    assert.equal(candidate.work.title, 'Second Novel');
    assert.equal(candidate.seriesName, requestedSeries);
    assert.equal(candidate.verification, 'verified');
    assert.equal(candidate.position, 2);
    assert.equal(candidate.evidenceDisputed, false);
    assert.equal(canPersistDetectiveMembership(candidate), true);
    assert.equal(verifiedDetectiveWritePosition(candidate), 2);
    assert.deepEqual(claimSignatures(candidate.membershipClaims), claimSignatures(expectedClaims));
  }
  assert.equal(JSON.stringify([records, ownedAnchor]), before, 'Claim assessment must not rewrite provider evidence or reader state.');
};
const expectReview = (records: DetectiveMergeCandidate[], identityDispute = false) => {
  const before = JSON.stringify([records, ownedAnchor]);
  for (const ordered of permutations(records)) {
    const candidates = assembleDetectiveCandidates(requestedSeries, fixtureAuthor, ordered, [ownedAnchor]).candidates;
    assert.equal(candidates.length, 1);
    const candidate = candidates[0];
    assert.equal(candidate.verification, 'review');
    assert.equal(candidate.position, null);
    assert.equal(canPersistDetectiveMembership(candidate), false);
    assert.equal(verifiedDetectiveWritePosition(candidate), undefined);
    assert.deepEqual(claimSignatures(candidate.membershipClaims),
      claimSignatures(records.flatMap((record) => record.membershipClaims ?? [])));
    if (identityDispute) assert.equal(candidate.evidenceDisputed, true);
  }
  assert.equal(JSON.stringify([records, ownedAnchor]), before);
};

// Positive membership in another series is not a denial of the requested
// membership. This holds across providers, across records, and on one record.
expectVerified(targetRecords);
for (const other of [
  fixtureRecord('google-books', { seriesName: 'Other Saga', position: 9 }),
  fixtureRecord('hardcover', { seriesName: 'Other Saga', position: 9, seriesId: 'other-series' }),
  fixtureRecord('hardcover', { seriesName: 'Other Saga', position: 9, seriesId: 'other-series', editionId: 'another-hardcover-edition' }),
]) {
  const claims = [...targetClaims, ...other.membershipClaims!];
  assert.equal(assessDetectiveClaims(requestedSeries, claims).membershipVerified, true);
  assert.equal(assessDetectiveClaims(requestedSeries, claims).positionConflict, false);
  assert.equal(assessDetectiveClaims(requestedSeries, claims).position, 2);
  expectVerified([...targetRecords, other]);
}
const dualMembership = { ...hardcover, membershipClaims: [...hardcover.membershipClaims!,
  ...membershipClaim('hardcover', hardcover.edition.externalEditionId, 'Other Saga', 9, 'other-series')] };
expectVerified([dualMembership, prh]);

// A provider's unrelated membership cannot stand in for missing requested
// evidence; repeated records from one provider still count as one provider.
const oneTarget = [...hardcover.membershipClaims!, ...membershipClaim('google-books', 'other-record', 'Other Saga', 9, 'other-series')];
assert.equal(assessDetectiveClaims(requestedSeries, oneTarget).membershipVerified, false);
assert.equal(assessDetectiveClaims(requestedSeries, oneTarget).conflicting, false);
assert.equal(assessDetectiveClaims(requestedSeries, [...hardcover.membershipClaims!, ...hardcover.membershipClaims!]).membershipVerified, false);
expectVerified([...targetRecords, fixtureRecord('hardcover', { editionId: 'duplicate-work-record' })]);

// Weak labels without claims and unrelated subtitle hints neither verify nor
// veto stronger membership assertions. No extra claim is manufactured.
const weakOther = fixtureRecord('open-library', { seriesName: 'Other Saga', position: 19, structured: false, claims: [] });
expectVerified([...targetRecords, weakOther], targetClaims);
expectVerified([fixtureRecord('hardcover', { subtitle: 'Other Saga #9' }), prh]);
expectReview([hardcover, fixtureRecord('open-library', { structured: false, claims: [] })]);

// Provider namespaces apply to series IDs and work IDs. Equal bare IDs in
// another provider are not evidence of either contradiction or work identity.
const namespacedTarget = fixtureRecord('hardcover', { workId: '101', seriesId: '101' });
const namespacedOther = fixtureRecord('google-books', { workId: '101', seriesId: '101', seriesName: 'Other Saga', position: 9 });
expectVerified([namespacedTarget, prh, namespacedOther]);
const unrelatedNamespacedWork = fixtureRecord('google-books', {
  workId: '101', seriesId: '101', title: 'Different Novel', seriesName: 'Other Saga', position: 9,
});
expectVerified([namespacedTarget, prh, unrelatedNamespacedWork], [...namespacedTarget.membershipClaims!, ...prh.membershipClaims!]);

// Incompatible names on the same provider-scoped series ID remain an actual
// identity conflict, even across records or with whitespace around an ID.
for (const editionId of [hardcover.edition.externalEditionId, 'different-hardcover-record']) {
  const conflictingLabel = fixtureRecord('hardcover', {
    editionId, seriesName: 'Different Label', seriesId: 'hardcover-series', position: 9,
  });
  const claims = [...targetClaims, ...conflictingLabel.membershipClaims!];
  assert.equal(assessDetectiveClaims(requestedSeries, claims).conflicting, true);
  assert.equal(assessDetectiveClaims(requestedSeries, claims).membershipVerified, false);
  expectReview([...targetRecords, conflictingLabel]);
}
const paddedIdentityConflict = { ...membershipClaim('hardcover', 'padded-record', 'Different Label', 9, 'hardcover-series')[0], externalSeriesId: ' hardcover-series ' };
assert.equal(assessDetectiveClaims(requestedSeries, [...targetClaims, paddedIdentityConflict]).conflicting, true);

// Distinct IDs carrying the same provider label remain unresolved, and real
// requested-series position disagreements still forbid a canonical write.
const distinctSeriesId = fixtureRecord('hardcover', { editionId: 'different-series-record', seriesId: 'another-hardcover-series' });
assert.equal(assessDetectiveClaims(requestedSeries, [...targetClaims, ...distinctSeriesId.membershipClaims!]).conflicting, true);
expectReview([...targetRecords, distinctSeriesId]);
const wrongPosition = fixtureRecord('google-books', { position: 3 });
assert.equal(assessDetectiveClaims(requestedSeries, [...targetClaims, ...wrongPosition.membershipClaims!]).positionConflict, true);
expectReview([...targetRecords, wrongPosition]);
assert.equal(assessDetectiveClaims(requestedSeries, targetClaims, true).membershipVerified, false);
assert.equal(assessDetectiveClaims(requestedSeries, [...targetClaims, null] as unknown as DetectiveMembershipClaim[]).conflicting, true);
assert.equal(assessDetectiveClaims(requestedSeries, null as unknown as DetectiveMembershipClaim[]).conflicting, true);
for (const invalidId of [101, null, { id: 'hardcover-series' }]) {
  const malformedClaim = { ...targetClaims[0], externalSeriesId: invalidId } as unknown as DetectiveMembershipClaim;
  const confidence = assessDetectiveClaims(requestedSeries, [malformedClaim, targetClaims[1]]);
  assert.equal(confidence.conflicting, true, 'A supplied malformed identity must not silently become an absent identity.');
  assert.equal(confidence.membershipVerified, false);
}
for (const validId of ['hardcover-series', undefined]) {
  const confidence = assessDetectiveClaims(requestedSeries, [{ ...targetClaims[0], externalSeriesId: validId }, targetClaims[1]]);
  assert.equal(confidence.conflicting, false);
  assert.equal(confidence.membershipVerified, true);
  assert.equal(confidence.position, 2);
}

// Removing a series-label veto must not clear a real work-identity dispute.
// In some permutations the requested group keeps the PRH key as its primary
// key; the conflicting Hardcover key then exists only in observedWorkKeys.
const differentTitleSameWork = fixtureRecord('hardcover', {
  title: 'Different Novel', seriesName: 'Other Saga', seriesId: 'other-series', editionId: 'other-title-edition',
});
expectReview([...targetRecords, differentTitleSameWork], true);
const sharedIsbn = '9780306406157';
expectReview([
  fixtureRecord('hardcover', { isbn13: sharedIsbn }),
  fixtureRecord('penguin-random-house', { isbn13: sharedIsbn }),
  fixtureRecord('google-books', { title: 'Different Novel', seriesName: 'Other Saga', isbn13: sharedIsbn }),
], true);

// Unscoped seed selection cannot choose a preferred real membership on the
// reader's behalf. An unrelated weak label contributes no such ambiguity.
const seedBook = { ...ownedAnchor, work: { ...ownedAnchor.work, title: 'Second Novel', seriesName: undefined, seriesOrder: undefined } };
for (const ordered of permutations([...targetRecords, weakOther])) {
  const seed = selectDetectiveBookMembership(ordered, seedBook);
  assert.equal(seed?.name, requestedSeries);
  assert.equal(seed?.position, 2);
  assert.ok(seed?.writeCandidate);
  assert.equal(canPersistDetectiveMembership(seed.writeCandidate), true);
  assert.deepEqual(claimSignatures(seed.writeCandidate.membershipClaims), claimSignatures(targetClaims));
}
const realOtherMembership = fixtureRecord('google-books', { seriesName: 'Other Saga', position: 9 });
for (const ordered of permutations([...targetRecords, realOtherMembership])) {
  assert.equal(selectDetectiveBookMembership(ordered, seedBook), null);
}

// Independent catalog corroboration still cannot transplant its order into a
// custom reader collection. The saved label and position remain unchanged.
const customLabel = 'My Combined Reading Order';
const customOwned = { ...ownedAnchor, work: { ...ownedAnchor.work, seriesName: customLabel, seriesOrder: 7 } };
const customBefore = JSON.stringify(customOwned);
const catalogAnchor = fixtureRecord('hardcover', { title: 'Anchor Novel', workId: 'anchor', position: 1 });
const customCandidate = assembleDetectiveCandidates(customLabel, fixtureAuthor,
  [catalogAnchor, ...targetRecords], [customOwned]).candidates.find((candidate) => candidate.work.title === 'Second Novel');
assert.ok(customCandidate);
assert.equal(customCandidate.seriesName, customLabel);
assert.equal(customCandidate.verification, 'review');
assert.equal(customCandidate.position, null);
assert.equal(canPersistDetectiveMembership(customCandidate), false);
assert.equal(verifiedDetectiveWritePosition(customCandidate), undefined);
assert.equal(customCandidate.membershipClaims?.some((claim) => claim.seriesName === customLabel), false);
assert.equal(JSON.stringify(customOwned), customBefore);

console.log('Detective requested-series claim semantics and identity safeguards regressions passed.');

 // Discovery usefulness is independent of canonical write permission.
const reportedSeed = selectReportedDetectiveBookMembership([hardcover], seedBook);
assert.equal(reportedSeed?.name, requestedSeries);
assert.equal(reportedSeed?.position, null);
assert.equal(reportedSeed?.reportedPosition, 2);
assert.deepEqual(reportedSeed?.reportedBy, ['hardcover']);
assert.equal(reportedSeed?.writeCandidate, undefined);
assert.equal(selectReportedDetectiveBookMembership([weakOther], seedBook), null);
assert.equal(selectReportedDetectiveBookMembership([hardcover, realOtherMembership], seedBook), null);
assert.equal(selectReportedDetectiveBookMembership([{ ...hardcover, evidenceDisputed: true }], seedBook), null);
assert.equal(selectReportedDetectiveBookMembership([fixtureRecord('hardcover', { title: 'Different Novel' })], seedBook), null);
const reportedCandidate = { work: hardcover.work, edition: hardcover.edition, seriesName: requestedSeries,
  position: null, verification: 'review' as const, membershipClaims: hardcover.membershipClaims };
assert.deepEqual(reportedDetectiveOrder(reportedCandidate), { position: 2, source: 'hardcover' });
assert.equal(canPersistDetectiveMembership(reportedCandidate), false);
assert.equal(verifiedDetectiveWritePosition(reportedCandidate), undefined);
assert.equal(reportedDetectiveOrder({ ...reportedCandidate, evidenceDisputed: true }), null);
assert.equal(reportedDetectiveOrder({ ...reportedCandidate, membershipClaims: [...hardcover.membershipClaims!, ...wrongPosition.membershipClaims!] }), null);
const titleOnly = fixtureRecord('google-books', { title: 'Second Novel (Fixture Saga, Book 2)', claims: [], structured: false });
const titleOnlyCandidate = { ...reportedCandidate, work: titleOnly.work, edition: titleOnly.edition, membershipClaims: [] };
assert.deepEqual(reportedDetectiveOrder(titleOnlyCandidate), { position: 2, source: 'google-books title metadata' });
assert.equal(canPersistDetectiveMembership(titleOnlyCandidate), false);
assert.equal(selectReportedDetectiveBookMembership([titleOnly], seedBook), null);
console.log('Detective read-only catalog membership and reported order regressions passed.');

 // Raw seed records survive the phase boundary; they are reassessed, not
// promoted by the fact that a previous phase had a verified result.
const carried = selectDetectiveSeedEvidence([hardcover, prh,
  fixtureRecord('hardcover', { title: 'Different Novel', workId: 'different' })], seedBook);
assert.deepEqual(carried, [hardcover, prh]);
assert.deepEqual(selectDetectiveSeedEvidence([hardcover], { ...seedBook, work: { ...seedBook.work, author: 'Different Author' } }), []);
const seedRoster = assembleDetectiveCandidates(requestedSeries, fixtureAuthor, [hardcover, ...carried], [seedBook]).candidates;
assert.equal(seedRoster.length, 1);
assert.equal(seedRoster[0].position, 2);
assert.equal(canPersistDetectiveMembership(seedRoster[0]), true);
const conflictRoster = assembleDetectiveCandidates(requestedSeries, fixtureAuthor, [wrongPosition, ...carried], [seedBook]).candidates;
assert.equal(conflictRoster.length, 1);
assert.equal(conflictRoster[0].position, null);
assert.equal(canPersistDetectiveMembership(conflictRoster[0]), false);
const oneSourceRoster = assembleDetectiveCandidates(requestedSeries, fixtureAuthor, [hardcover, ...selectDetectiveSeedEvidence([hardcover], seedBook)], [seedBook]).candidates;
assert.equal(oneSourceRoster[0].position, null);
assert.equal(canPersistDetectiveMembership(oneSourceRoster[0]), false);
console.log('Detective seed-to-roster raw evidence handoff regressions passed.');

 // An explicitly marked retailer edition is not a conflicting literary
// title. A genuinely different subtitle/title still requires review.
assert.equal(comparableDetectiveIdentityTitle('Second Novel (B&n Exclusive)', requestedSeries),
  comparableDetectiveIdentityTitle('Second Novel (Fixture Saga, Book 2)', requestedSeries));
assert.notEqual(comparableDetectiveIdentityTitle('Second Novel (Different Story)', requestedSeries),
  comparableDetectiveIdentityTitle('Second Novel', requestedSeries));
assert.notEqual(comparableDetectiveIdentityTitle('Different Novel (B&N Exclusive)', requestedSeries),
  comparableDetectiveIdentityTitle('Second Novel', requestedSeries));
const retailEdition = fixtureRecord('hardcover', { title: 'Second Novel (B&N Exclusive)', isbn13: sharedIsbn });
const retailOther = fixtureRecord('google-books', { title: 'Second Novel (Fixture Saga, Book 2)',
  seriesName: 'Other Saga', isbn13: sharedIsbn, structured: false, claims: [] });
const retailRoster = assembleDetectiveCandidates(requestedSeries, fixtureAuthor, [retailEdition, retailOther], [ownedAnchor]);
const retailRow = retailRoster.candidates.find((candidate) => candidate.seriesName === requestedSeries);
assert.ok(retailRow);
assert.equal(retailRow.evidenceDisputed, false);
assert.equal(canPersistDetectiveMembership(retailRow), false);
assert.equal(reportedDetectiveOrder(retailRow)?.position, 2);
const genuineDispute = assembleDetectiveCandidates(requestedSeries, fixtureAuthor, [
  fixtureRecord('hardcover', { isbn13: sharedIsbn }),
  fixtureRecord('google-books', { title: 'Different Novel', isbn13: sharedIsbn }),
], [ownedAnchor]);
assert.ok(genuineDispute.diagnostics.titleDisputes.length > 0);
assert.equal(genuineDispute.candidates.every((candidate) => !canPersistDetectiveMembership(candidate)), true);
console.log('Detective retailer edition identity and dispute diagnostics regressions passed.');

 // Distinguish direct discovery evidence from disputed edition identity.
const directDispute = { ...reportedCandidate, evidenceDisputed: true };
assert.deepEqual(directDetectiveDiscoveryOrder(directDispute, [hardcover]), { position: 2, source: 'hardcover' });
assert.equal(directDetectiveDiscoveryOrder(directDispute, [fixtureRecord('hardcover', { title: 'Different Novel', isbn13: sharedIsbn })]), undefined);
assert.equal(directDetectiveDiscoveryOrder(directDispute, [{ ...hardcover, evidenceDisputed: true }]), undefined);
assert.equal(directDetectiveDiscoveryOrder({ ...directDispute, membershipClaims: [...hardcover.membershipClaims!, ...wrongPosition.membershipClaims!] }, [hardcover]), undefined);
assert.equal(directDetectiveDiscoveryOrder(directDispute, [hardcover, wrongPosition]), undefined);
const directProjected = { ...directDispute, discoveryOrder: directDetectiveDiscoveryOrder(directDispute, [hardcover]) };
assert.equal(canPersistDetectiveMembership(directProjected), false);
assert.equal(detectiveDiscoveryTitle('A Little Story: A Fixture Saga Novella (Fixture Saga)', requestedSeries), detectiveDiscoveryTitle('A Little Story', requestedSeries));
assert.notEqual(detectiveDiscoveryTitle('A Little Story: A Different Saga Novella', requestedSeries), detectiveDiscoveryTitle('A Little Story', requestedSeries));
const firstNovel = fixtureRecord('hardcover', { title: 'First Novel', workId: 'first', position: 1 });
const combinedTitle = fixtureRecord('hardcover', { title: 'First Novel / Second Novel', workId: 'bundle', position: 1 });
assert.equal(isDetectiveCombinedTitle(combinedTitle, requestedSeries, [firstNovel, hardcover]), true);
assert.equal(isDetectiveCombinedTitle(combinedTitle, requestedSeries, [firstNovel]), false);
assert.equal(isDetectiveCombinedTitle(combinedTitle, requestedSeries, [firstNovel, { ...hardcover, membershipClaims: [] }]), false);
const combinedDiscovery = assembleDetectiveCandidates(requestedSeries, fixtureAuthor, [firstNovel, hardcover, combinedTitle], []);
assert.equal(combinedDiscovery.candidates.length, 2);
assert.equal(combinedDiscovery.candidates.some((candidate) => candidate.work.title.includes(' / ')), false);
const projected = { ...directDispute, discoveryOrder: { position: 2, source: 'hardcover' } };
const firstCandidate = { ...reportedCandidate, work: firstNovel.work, edition: firstNovel.edition, membershipClaims: firstNovel.membershipClaims };
const unknown = { ...reportedCandidate, work: { ...reportedCandidate.work, title: 'Aardvark Story', key: 'unknown' }, membershipClaims: [] };
const projectionResult = classifySeriesCandidates(requestedSeries, [unknown, projected, firstCandidate], []);
const projectionRows = buildSeriesRoster(projectionResult, [], () => null);
assert.deepEqual(projectionRows.map((entry) => entry.title), ['First Novel', 'Second Novel', 'Aardvark Story']);
assert.ok(projectionRows.every((entry) => entry.position === null));
console.log('Detective direct discovery order, combined-title and preview sorting regressions passed.');

// Seed diagnostics expose the evidence without changing the selectors.
const noClaimSeed = describeDetectiveSeedEvidence([titleOnly], seedBook);
assert.equal(noClaimSeed.titleExact.records, 1);
assert.equal(noClaimSeed.titleExact.distinctSeries, 0);
const ambiguousSeed = describeDetectiveSeedEvidence([hardcover, realOtherMembership], seedBook);
assert.equal(ambiguousSeed.titleExact.distinctSeries, 2);
assert.equal(selectReportedDetectiveBookMembership([hardcover, realOtherMembership], seedBook), null);
const singleClaimSeed = describeDetectiveSeedEvidence([hardcover], seedBook);
assert.equal(singleClaimSeed.titleExact.distinctSeries, 1);
assert.deepEqual(singleClaimSeed.titleExact.series[0].providers, ['hardcover']);
assert.equal(singleClaimSeed.titleExact.series[0].assessment.membershipVerified, false);
assert.equal(describeDetectiveSeedEvidence([fixtureRecord('hardcover', { title: 'Different Novel' })], seedBook).titleExact.records, 0);
for (const record of [
  fixtureRecord('hardcover', { title: 'The Fixture Saga 6-Book Bundle' }),
  fixtureRecord('hardcover', { title: 'Fixture Saga', subtitle: 'Books 2–4: A Thriller Collection Featuring Second Novel, Third Novel, Fourth Novel' }),
  fixtureRecord('hardcover', { title: '5 books Fixture Saga First Novel, Second Novel, Third Novel, Fourth Novel, Fifth Novel' }),
]) assert.equal(isDetectiveRosterNoise(record, requestedSeries), true, record.work.title);
for (const title of ['Second Novel (Fixture Saga, Book 2)', 'The Collection', 'A Little Story: A Fixture Saga Novella']) {
  assert.equal(isDetectiveRosterNoise(fixtureRecord('hardcover', { title }), requestedSeries), false, title);
}
console.log('Detective seed evidence and counted bundle regressions passed.');

// Multiple exact memberships offer only attributed, read-only choices.
const crossProviderChoices = selectDetectiveSeriesAlternatives([hardcover, realOtherMembership], seedBook);
assert.equal(crossProviderChoices.length, 2);
assert.deepEqual(crossProviderChoices.map((choice) => choice.name), ['Fixture Saga', 'Other Saga']);
assert.deepEqual(crossProviderChoices.map((choice) => choice.reportedBy), [['hardcover'], ['google-books']]);
assert.deepEqual(crossProviderChoices.map((choice) => choice.reportedPosition), [2, 9]);
assert.ok(crossProviderChoices.every((choice) => choice.position === null && !choice.writeCandidate));
const sameProviderOther = fixtureRecord('hardcover', { seriesName: 'Other Saga', seriesId: 'other-series', position: 1 });
const sameProviderChoices = selectDetectiveSeriesAlternatives([hardcover, sameProviderOther], seedBook);
assert.equal(sameProviderChoices.length, 2);
assert.ok(sameProviderChoices.every((choice) => choice.reportedBy?.length === 1 && !choice.writeCandidate));
assert.deepEqual(selectDetectiveSeriesAlternatives([hardcover], seedBook), []);
assert.deepEqual(selectDetectiveSeriesAlternatives([hardcover, { ...sameProviderOther, work: { ...sameProviderOther.work, authors: ['Unrelated Author'] } }], seedBook), []);
assert.deepEqual(selectDetectiveSeriesAlternatives([hardcover, fixtureRecord('hardcover', { seriesId: 'conflicting-id' }), sameProviderOther], seedBook), []);
assert.equal(selectDetectiveBookMembership([hardcover, sameProviderOther], seedBook), null);
assert.equal(selectReportedDetectiveBookMembership([hardcover, sameProviderOther], seedBook), null);
const choiceStore = createDetectiveChoiceHandoff<string>();
const choiceSignal = new AbortController();
assert.equal(choiceStore.begin()(choiceSignal.signal, fixtureAuthor, seedBook.id, ['Fixture Saga', 'Other Saga'], 'raw seed'), true);
const selectedChoice = choiceStore.take(choiceSignal.signal, fixtureAuthor, 'Other Saga', [seedBook.id]);
assert.equal(selectedChoice.kind, 'selected');
if (selectedChoice.kind !== 'selected') throw new Error('Expected selected choice');
assert.equal(selectedChoice.result, 'raw seed');
assert.equal(selectedChoice.isCurrent(), true);
assert.equal(choiceStore.begin()(choiceSignal.signal, fixtureAuthor, seedBook.id, ['Fixture Saga', 'Other Saga'], 'raw seed'), false);
assert.deepEqual(choiceStore.take(choiceSignal.signal, fixtureAuthor, 'Fixture Saga', [seedBook.id]), { kind: 'invalid' });
const wrongChoice = new AbortController();
choiceStore.begin()(wrongChoice.signal, fixtureAuthor, seedBook.id, ['Fixture Saga', 'Other Saga'], 'raw seed');
assert.deepEqual(choiceStore.take(wrongChoice.signal, fixtureAuthor, 'Unrelated Series', [seedBook.id]), { kind: 'invalid' });
const wrongBook = new AbortController();
choiceStore.begin()(wrongBook.signal, fixtureAuthor, seedBook.id, ['Fixture Saga', 'Other Saga'], 'raw seed');
assert.deepEqual(choiceStore.take(wrongBook.signal, fixtureAuthor, 'Other Saga', ['different-book']), { kind: 'invalid' });
const cancelledChoice = new AbortController();
choiceStore.begin()(cancelledChoice.signal, fixtureAuthor, seedBook.id, ['Fixture Saga', 'Other Saga'], 'raw seed');
cancelledChoice.abort();
assert.deepEqual(choiceStore.take(cancelledChoice.signal, fixtureAuthor, 'Other Saga', [seedBook.id]), { kind: 'invalid' });
const retiredChoice = new AbortController();
const lateChoice = new AbortController();
const rememberBeforeClear = choiceStore.begin();
rememberBeforeClear(retiredChoice.signal, fixtureAuthor, seedBook.id, ['Fixture Saga', 'Other Saga'], 'raw seed');
choiceStore.clear();
assert.equal(selectedChoice.isCurrent(), false);
assert.equal(rememberBeforeClear(lateChoice.signal, fixtureAuthor, seedBook.id, ['Fixture Saga', 'Other Saga'], 'raw seed'), false);
assert.deepEqual(choiceStore.take(retiredChoice.signal, fixtureAuthor, 'Other Saga', [seedBook.id]), { kind: 'invalid' });
assert.deepEqual(choiceStore.take(lateChoice.signal, fixtureAuthor, 'Other Saga', [seedBook.id]), { kind: 'invalid' });
assert.deepEqual(choiceStore.take(new AbortController().signal, fixtureAuthor, 'Other Saga', [seedBook.id]), { kind: 'ordinary' });
const wrongAuthor = new AbortController();
choiceStore.begin()(wrongAuthor.signal, fixtureAuthor, seedBook.id, ['Fixture Saga', 'Other Saga'], 'raw seed');
assert.deepEqual(choiceStore.take(wrongAuthor.signal, 'Unrelated Author', 'Other Saga', [seedBook.id]), { kind: 'invalid' });
const unrelatedRosterRecord = fixtureRecord('hardcover', { title: 'Unrelated Installment', workId: 'unrelated', position: 3 });
const choiceScopedRoster = assembleDetectiveCandidates('Other Saga', fixtureAuthor,
  [hardcover, sameProviderOther, unrelatedRosterRecord], [seedBook], {}, true).candidates;
assert.ok(choiceScopedRoster.some((row) => row.work.title === 'Second Novel'));
assert.ok(choiceScopedRoster.every((row) => row.seriesName === 'Other Saga' && row.work.title !== 'Unrelated Installment'));
const absentChosenLabel = assembleDetectiveCandidates('Absent Catalog Label', fixtureAuthor,
  [hardcover, sameProviderOther, unrelatedRosterRecord], [seedBook], {}, true).candidates;
assert.equal(absentChosenLabel.length, 0, 'Explicit choice must not relabel an unrelated anchored catalog series');
console.log('Detective multiple-membership choice and read-only handoff regressions passed.');

// The reader sees catalog evidence for each membership without selecting it.
// Other-order branding and structured flags alone cannot leak into a chosen roster.
const otherOrderBranded = fixtureRecord('hardcover', { title: 'Other Order Novel', subtitle: 'Other Saga', workId: 'other-order-only', position: 3 });
const strictlyScoped = assembleDetectiveCandidates('Other Saga', fixtureAuthor,
  [hardcover, sameProviderOther, otherOrderBranded], [seedBook], {}, true).candidates;
assert.ok(strictlyScoped.some((row) => row.work.title === 'Second Novel'));
assert.ok(strictlyScoped.every((row) => row.work.title !== 'Other Order Novel'));
const nextOriginal = fixtureRecord('hardcover', { title: 'Third Novel', workId: 'third', position: 3 });
const nextOther = fixtureRecord('hardcover', { title: 'Other Reading Order Novel', workId: 'fourth', seriesName: 'Other Saga', seriesId: 'other-series', position: 2 });
const comparisonRecords = [hardcover, sameProviderOther, nextOriginal, nextOther, otherOrderBranded];
const comparisonBefore = JSON.stringify([comparisonRecords, seedBook]);
const compared = describeDetectiveMembershipPreviews(sameProviderChoices, comparisonRecords, seedBook);
assert.deepEqual(compared.map((choice) => choice.name), sameProviderChoices.map((choice) => choice.name));
assert.ok(compared.every((choice) => choice.preview && !choice.writeCandidate && choice.position === null));
const originalPreview = compared.find((choice) => choice.name === requestedSeries)!.preview!;
const otherPreview = compared.find((choice) => choice.name === 'Other Saga')!.preview!;
assert.ok(originalPreview.rows.some((row) => row.title === 'Third Novel' && row.position === 3));
assert.ok(originalPreview.rows.every((row) => row.title !== 'Other Reading Order Novel'));
assert.ok(otherPreview.rows.some((row) => row.title === 'Other Reading Order Novel' && row.position === 2));
assert.ok(otherPreview.rows.every((row) => row.title !== 'Third Novel' && row.title !== 'Other Order Novel'));
assert.equal(JSON.stringify([comparisonRecords, seedBook]), comparisonBefore);
assert.ok(compared.every((choice) => choice.preview!.rows.every((row) => !Object.hasOwn(row, 'candidateRef'))));
assert.equal(isDetectiveRosterNoise(fixtureRecord('hardcover', { title: 'A Fixture Saga Collection: First Novel / Second Novel / Third Novel - Alternate Title' }), requestedSeries), true);
assert.equal(isDetectiveRosterNoise(fixtureRecord('hardcover', { title: 'The Collection: A Novel' }), requestedSeries), false);
assert.equal(isDetectiveRosterNoise(fixtureRecord('hardcover', { title: 'First Novel / Second Novel' }), requestedSeries), false);
console.log('Detective automatic membership comparison and strict catalog scope regressions passed.');
