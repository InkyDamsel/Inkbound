import assert from 'node:assert/strict';
import type { UserBookRecord } from '../src/types';
import { buildSeriesLibrary, canonicalSeriesIdentity, seriesNamesAreCompatible } from '../src/features/series/seriesLibrary';
import { buildSeriesRoster, summarizeSeriesRoster, type SeriesRosterEntry } from '../src/features/series/seriesDetectiveRoster';
// Discovery from search has no owned numbered anchor: probe opening volumes.
const unanchoredPlan = planSeriesDiscoveryQueries({ seriesName: 'Sample Chronicles', author: 'A. Reader', knownPositions: [] });
assert.deepEqual(unanchoredPlan.targetPositions, [1, 2, 3, 4, 5]);
assert.ok(unanchoredPlan.queries.includes('Sample Chronicles book 1 A. Reader'));
assert.ok(unanchoredPlan.queries.includes('"Sample Chronicles"'));
// Custom reading-order labels must still search by exact owned book anchors.
const anchoredPlan = planSeriesDiscoveryQueries({
  seriesName: 'My Reading Order', author: 'Example Author', knownPositions: [3],
  anchorTitles: ['A Touch of Ruin'],
});
assert.ok(anchoredPlan.queries.includes('intitle:"A Touch of Ruin" inauthor:"Example Author"'));
assert.ok(anchoredPlan.targetPositions.includes(1));
assert.ok(anchoredPlan.targetPositions.includes(2));

// A malformed very high position must never allocate a massive gap array.
const distantPlan = planSeriesDiscoveryQueries({ seriesName: 'Sample Chronicles', author: 'A. Reader', knownPositions: [1000000000] });
assert.deepEqual(distantPlan.targetPositions.slice(0, MAX_GAP_QUERY_TARGETS), [1, 2, 3, 4, 5]);
assert.equal(distantPlan.targetPositions.length, MAX_GAP_QUERY_TARGETS + FORWARD_QUERY_TARGETS);
assert.ok(!distantPlan.targetPositions.includes(1000000000));

import { planQuickDetectiveQueries, MAX_QUICK_GOOGLE_QUERIES, planSeriesDiscoveryQueries, MAX_GAP_QUERY_TARGETS, FORWARD_QUERY_TARGETS } from '../src/features/series/seriesDetectiveQueryPlan';
import { hasExplicitDetectiveSeriesBrand, classifyDetectiveSeriesAdmission, detectiveCandidatePublishers, isDetectiveRosterNoise, isDetectiveSeriesTitleCandidate } from '../src/features/series/seriesDetectiveBranding';
import { mapDetectiveOpenLibraryCandidate, parseDetectiveOpenLibrarySeries } from '../src/features/series/seriesDetectiveOpenLibraryApi';
import { detectiveIsbnIdentity, detectiveEditionIsbns, detectiveKnownAuthorsCompatible, selectDetectiveExplicitSeries, detectiveTitleSeriesHints } from '../src/features/series/seriesDetectiveEvidence';
import { selectDetectiveBookMembership, assessDetectiveClaims, membershipClaim, canPersistDetectiveMembership, verifiedDetectiveWritePosition } from '../src/features/series/seriesDetectiveClaims';
import { assembleDetectiveCandidates, classifySeriesCandidates, findLibraryBookForCandidate } from '../src/features/series/seriesDetectiveDiscovery';
import { hardcoverContextCandidates } from '../src/features/series/seriesDetectiveHardcoverCandidates';
import type { SeriesDetectiveWorkGroup } from '../src/features/series/seriesDetectiveCatalogTypes';
import { createBookFromSeriesDetectiveCandidate } from '../src/features/series/seriesDetectiveToLibrary';
import type { DetectiveMergeCandidate } from '../src/features/series/seriesDetectiveMerge';
import { mergeDetectiveCandidates } from '../src/features/series/seriesDetectiveMerge';
import {
  buildSeriesDetectionQueries,
  canonicalDetectiveAuthor,
  comparableDetectiveTitle,
  detectiveAuthorsCompatible,
  detectiveSeriesNamesCompatible,
  inferDetectiveSeriesFromDescription,
  inferDetectiveSeriesFromTitle,
  inferKnownDetectiveSeriesFromDescription,
  inferKnownDetectiveSeriesFromText,
  plausibleDetectiveSeriesSubtitle,
} from '../src/features/series/seriesDetectiveEvidence';

const divergent = {
  work: { title: 'Divergent', author: 'Veronica Roth' },
  editions: [
    { id: 'a', isbn13: '9780062024039', isbn10: '0062024035' },
    { id: 'b', isbn13: '9780007420421' },
  ],
} as unknown as UserBookRecord;


// A topical mythological description is not evidence of a specific series.
// Multi-author branded titles remain eligible for corroboration.
const brandedFixture = (title: string, subtitle: string) => ({
  work: { title, subtitle },
  edition: { title, subtitle },
}) as Parameters<typeof hasExplicitDetectiveSeriesBrand>[0];
assert.equal(hasExplicitDetectiveSeriesBrand(
  brandedFixture('Salt & Blood', 'A Hades and Persephone Romance'),
  'Hades x Persephone',
), false);
assert.equal(hasExplicitDetectiveSeriesBrand(
  brandedFixture('Lethal: Wellard Asylum Series', ''),
  'Wellard Asylum',
), true);
assert.equal(hasExplicitDetectiveSeriesBrand(
  brandedFixture('Lethal', 'Wellard Asylum Series'),
  'Wellard Asylum',
), true); // explicit series branding in a full subtitle is valid

assert.equal(hasExplicitDetectiveSeriesBrand(
  brandedFixture("Conceal, Don't Feel: A Twisted Tale", ''),
  'A Twisted Tale',
), true);
assert.equal(hasExplicitDetectiveSeriesBrand(
  brandedFixture('Exposed (Wellard Asylum)', ''),
  'Wellard Asylum',
), true);
assert.equal(hasExplicitDetectiveSeriesBrand(
  brandedFixture('Salt & Blood: A Hades and Persephone Romance', ''),
  'Hades x Persephone',
), false);

// Unverified catalog records must not inflate the verified missing count.
const rosterSummary = summarizeSeriesRoster([
  { kind: 'owned', key: 'owned', candidate: { verification: 'verified' } },
  { kind: 'library-only', key: 'library-only' },
  { kind: 'missing', key: 'verified-missing', candidate: { verification: 'verified' } },
  { kind: 'missing', key: 'review', candidate: { verification: 'review' } },
] as SeriesRosterEntry[]);
assert.deepEqual(rosterSummary, { inLibrary: 2, missing: 1, review: 1, libraryOnly: 1, total: 4 });

// Shared library normalization must agree with Detective evidence on leading articles.
for (const [label, expected] of [
  ['The Selection', 'selection'],
  ['Selection', 'selection'],
  ['A Twisted Tale', 'twisted tale'],
  ['Twisted Tale', 'twisted tale'],
  ['The Unhinged Love Trilogy', 'unhinged love'],
  ['Unhinged Love', 'unhinged love'],
] as const) {
  assert.equal(canonicalSeriesIdentity(label), expected);
  assert.equal(detectiveSeriesNamesCompatible(label, expected), true);
}
assert.equal(seriesNamesAreCompatible('The Selection', 'Selection'), true);
assert.equal(seriesNamesAreCompatible('A Twisted Tale', 'Twisted Tale'), true);
assert.equal(seriesNamesAreCompatible('The Heart Duology', 'The Heart of Darkness'), false);

// Never infer a franchise alias or singular/plural equivalence without bibliographic evidence.
assert.equal(detectiveSeriesNamesCompatible('Disney: A Twisted Tale', 'Twisted Tales'), false);
assert.equal(detectiveSeriesNamesCompatible('Twisted Tales', 'A Twisted Tale'), false);
assert.equal(detectiveSeriesNamesCompatible('Unhinged Love Trilogy', 'Unhinged Love'), true);
assert.equal(detectiveSeriesNamesCompatible('The Heart Duology', 'The Heart'), true);
assert.equal(detectiveSeriesNamesCompatible('The Heart Duology', 'The Heart of Darkness'), false);
assert.equal(hasExplicitDetectiveSeriesBrand(
  brandedFixture('Once Upon a Dream', 'A Twisted Tale'),
  'Twisted Tales',
), false);
assert.equal(hasExplicitDetectiveSeriesBrand(
  brandedFixture('Salt & Blood', 'A Hades and Persephone Romance'),
  'Hades x Persephone',
), false);
assert.equal(
  comparableDetectiveTitle("Conceal, Don't Feel (Disney: A Twisted Tale #6)"),
  comparableDetectiveTitle("Conceal, Don't Feel"),
);

// Work identity must include every known edition identifier, not only activeEditionId.
const queries = buildSeriesDetectionQueries(divergent);
assert.equal(queries.workQuery, 'Divergent Veronica Roth');
assert.deepEqual(new Set(queries.identifiers), new Set(['9780062024039', '0062024035', '9780007420421']));

// Common bibliographic series suffixes.
assert.deepEqual(inferDetectiveSeriesFromTitle('Example (Crown Trials, Book 2)'), {
  name: 'Crown Trials',
  position: 2,
});
assert.deepEqual(
  inferKnownDetectiveSeriesFromText('Example Book: Crown Trials #3', 'Crown Trials Series'),
  { name: 'Crown Trials', position: 3 },
);

// Provider naming variations must collapse to one series identity.
assert.equal(detectiveSeriesNamesCompatible('Hades x Persephone Saga', 'Hades & Persephone'), true);
assert.equal(detectiveSeriesNamesCompatible('The Harry Potter Series', 'Harry Potter'), true);
assert.equal(detectiveSeriesNamesCompatible('Hades x Persephone Saga', 'Adrian X Isolde'), false);
assert.equal(detectiveSeriesNamesCompatible('A Twisted Tale', 'Twisted Tale Series'), true);
assert.equal(detectiveSeriesNamesCompatible('Chronicles of the North', 'Chronicles of North'), false);

// Author normalization must understand "Last, First" without hardcoding an author.
assert.equal(canonicalDetectiveAuthor('Gilmore, Laurie'), 'laurie gilmore');
assert.equal(canonicalDetectiveAuthor('Laurie Gilmore'), 'laurie gilmore');
assert.equal(canonicalDetectiveAuthor('St. Clair, Scarlett'), 'scarlett st clair');
assert.equal(canonicalDetectiveAuthor('Scarlett St. Clair'), 'scarlett st clair');
assert.equal(detectiveAuthorsCompatible('Gilmore, Laurie', 'Laurie Gilmore'), true);
assert.equal(detectiveAuthorsCompatible('Neil Gaiman, Terry Pratchett', 'Neil Gaiman'), true);
assert.equal(detectiveAuthorsCompatible('Neil Gaiman, Terry Pratchett', 'Terry Pratchett'), true);
assert.equal(detectiveAuthorsCompatible('Neil Gaiman, Terry Pratchett', 'Someone Else'), false);

// Explicit publisher copy is bibliographic evidence, including ordinal words.
assert.deepEqual(
  inferKnownDetectiveSeriesFromDescription(
    'The Elite is the second book in The Selection series.',
    'Selection Series',
  ),
  { name: 'Selection Series', position: 2 },
);
assert.deepEqual(
  inferKnownDetectiveSeriesFromDescription(
    'A Touch of Ruin is the second novel in the Hades x Persephone Saga.',
    'Hades & Persephone',
  ),
  { name: 'Hades & Persephone', position: 2 },
);
assert.equal(
  inferKnownDetectiveSeriesFromDescription(
    'A sweeping story about a difficult selection process.',
    'Selection',
  ),
  null,
);

// Non-generic subtitles may provide context when we already know the series.
assert.equal(plausibleDetectiveSeriesSubtitle('A Twisted Tale'), 'A Twisted Tale');
assert.equal(plausibleDetectiveSeriesSubtitle('A Novel'), null);
assert.equal(plausibleDetectiveSeriesSubtitle('Illustrated Edition'), null);

assert.deepEqual(
  inferDetectiveSeriesFromTitle('Example (Crown Trials, Book Two)'),
  { name: 'Crown Trials', position: 2 },
);
assert.deepEqual(
  inferKnownDetectiveSeriesFromDescription(
    'Book Three of the Crown Trials series.',
    'Crown Trials',
  ),
  { name: 'Crown Trials', position: 3 },
);

assert.deepEqual(
  inferDetectiveSeriesFromDescription(
    'From the bestselling author comes the third book in the Vipers series, a dark hockey romance.',
  ),
  { name: 'Vipers', position: 3 },
);

assert.deepEqual(
  inferDetectiveSeriesFromDescription(
    'Book Two of the Crown Trials series.',
  ),
  { name: 'Crown Trials', position: 2 },
);

assert.equal(
  inferDetectiveSeriesFromDescription(
    'The third in a dark hockey romance series from a bestselling author.',
  ),
  null,
);

// Open Library exposes series membership as strings, sometimes with the
// installment number embedded and sometimes as a plain series name.
assert.deepEqual(
  parseDetectiveOpenLibrarySeries(['Hades x Persephone Saga, 2']),
  { name: 'Hades x Persephone Saga', position: 2 },
);
assert.deepEqual(
  parseDetectiveOpenLibrarySeries(['Selection series']),
  { name: 'Selection series', position: null },
);
assert.deepEqual(
  parseDetectiveOpenLibrarySeries(['Dream Harbor #3']),
  { name: 'Dream Harbor', position: 3 },
);
assert.deepEqual(
  parseDetectiveOpenLibrarySeries(['Dream Harbor, Book Three']),
  { name: 'Dream Harbor', position: 3 },
);

// Provider metadata is complementary. Google may know the exact edition
// while Open Library supplies the missing series relationship.
const mergedProviders = mergeDetectiveCandidates([
  {
    provider: 'google-books',
    seriesName: undefined,
    position: null,
    work: {
      key: 'google-books:a-touch-of-ruin::scarlett-st-clair',
      title: 'A Touch of Ruin',
      authors: ['Scarlett St. Clair'],
      genres: ['Fiction'],
      publisherSummary: 'Google summary',
      editions: [{
        source: 'google-books',
        externalEditionId: 'google-ruin',
        title: 'A Touch of Ruin',
        authors: ['Scarlett St. Clair'],
        genres: ['Fiction'],
        publicationYear: 2020,
        format: 'paperback',
        isbn13: '9780991132379',
        pageCount: 448,
        coverUrl: 'https://example.test/google-cover.jpg',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'google-books',
      externalEditionId: 'google-ruin',
      title: 'A Touch of Ruin',
      authors: ['Scarlett St. Clair'],
      genres: ['Fiction'],
      publicationYear: 2020,
      format: 'paperback',
      isbn13: '9780991132379',
      pageCount: 448,
      coverUrl: 'https://example.test/google-cover.jpg',
      specialFeatures: [],
    },
  },
  {
    provider: 'open-library',
    seriesName: 'Hades x Persephone Saga',
    position: 2,
    work: {
      key: 'open-library:/works/OL-ruin',
      title: 'A Touch of Ruin',
      authors: ['Scarlett St. Clair'],
      genres: [],
      editions: [{
        source: 'open-library',
        externalEditionId: '/books/OL-ruin',
        title: 'A Touch of Ruin',
        authors: ['Scarlett St. Clair'],
        genres: [],
        publicationYear: 2020,
        format: 'paperback',
        isbn13: '9780991132379',
        publisher: 'Bloom Books',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'open-library',
      externalEditionId: '/books/OL-ruin',
      title: 'A Touch of Ruin',
      authors: ['Scarlett St. Clair'],
      genres: [],
      publicationYear: 2020,
      format: 'paperback',
      isbn13: '9780991132379',
      publisher: 'Bloom Books',
      specialFeatures: [],
    },
  },
]);

assert.equal(mergedProviders.length, 1);
assert.equal(mergedProviders[0].seriesName, 'Hades x Persephone Saga');
assert.equal(mergedProviders[0].position, 2);
assert.equal(mergedProviders[0].edition.pageCount, 448);
assert.equal(mergedProviders[0].edition.publisher, 'Bloom Books');
assert.equal(mergedProviders[0].edition.coverUrl, 'https://example.test/google-cover.jpg');
assert.equal(mergedProviders[0].work.publisherSummary, 'Google summary');

// Different ISBNs are editions of the same work, not fields to flatten into
// one fake edition. Work/series evidence may merge while editions remain distinct.
const differentEditionMerge = mergeDetectiveCandidates([
  {
    provider: 'google-books',
    seriesName: undefined,
    position: null,
    work: {
      key: 'google-books:the-elite::kiera-cass',
      title: 'The Elite',
      authors: ['Kiera Cass'],
      genres: [],
      editions: [{
        source: 'google-books',
        externalEditionId: 'google-elite-hardcover',
        title: 'The Elite',
        authors: ['Kiera Cass'],
        genres: [],
        publicationYear: 2013,
        format: 'hardcover',
        isbn13: '9780062059963',
        pageCount: 336,
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'google-books',
      externalEditionId: 'google-elite-hardcover',
      title: 'The Elite',
      authors: ['Kiera Cass'],
      genres: [],
      publicationYear: 2013,
      format: 'hardcover',
      isbn13: '9780062059963',
      pageCount: 336,
      specialFeatures: [],
    },
  },
  {
    provider: 'open-library',
    seriesName: 'Selection series',
    position: 2,
    work: {
      key: 'open-library:/works/OL-elite',
      title: 'The Elite',
      authors: ['Kiera Cass'],
      genres: [],
      editions: [{
        source: 'open-library',
        externalEditionId: '/books/OL-elite-paperback',
        title: 'The Elite',
        authors: ['Kiera Cass'],
        genres: [],
        publicationYear: 2014,
        format: 'paperback',
        isbn13: '9780062059994',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'open-library',
      externalEditionId: '/books/OL-elite-paperback',
      title: 'The Elite',
      authors: ['Kiera Cass'],
      genres: [],
      publicationYear: 2014,
      format: 'paperback',
      isbn13: '9780062059994',
      specialFeatures: [],
    },
  },
]);

assert.equal(differentEditionMerge.length, 1);
assert.equal(differentEditionMerge[0].seriesName, 'Selection series');
assert.equal(differentEditionMerge[0].position, 2);
assert.equal(differentEditionMerge[0].work.editions.length, 2);

// Hardcover can supply the series relationship when Google is metadata-thin.
const googleHardcoverMerge = mergeDetectiveCandidates([
  {
    provider: 'google-books',
    seriesName: undefined,
    position: null,
    work: {
      key: 'google-books:the-elite::kiera-cass',
      title: 'The Elite',
      authors: ['Kiera Cass'],
      genres: [],
      editions: [{
        source: 'google-books',
        externalEditionId: 'google-elite',
        title: 'The Elite',
        authors: ['Kiera Cass'],
        genres: [],
        publicationYear: 2013,
        format: 'hardcover',
        isbn13: '9780062059963',
        pageCount: 336,
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'google-books',
      externalEditionId: 'google-elite',
      title: 'The Elite',
      authors: ['Kiera Cass'],
      genres: [],
      publicationYear: 2013,
      format: 'hardcover',
      isbn13: '9780062059963',
      pageCount: 336,
      specialFeatures: [],
    },
  },
  {
    provider: 'hardcover',
    seriesName: 'The Selection',
    position: 2,
    seriesProvider: 'hardcover',
    seriesStructured: true,
    work: {
      key: 'hardcover:elite',
      title: 'The Elite',
      authors: ['Kiera Cass'],
      genres: [],
      editions: [{
        source: 'hardcover',
        externalEditionId: 'hc-elite',
        title: 'The Elite',
        authors: ['Kiera Cass'],
        genres: [],
        publicationYear: 2013,
        format: 'hardcover',
        isbn13: '9780062059963',
        publisher: 'HarperTeen',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'hardcover',
      externalEditionId: 'hc-elite',
      title: 'The Elite',
      authors: ['Kiera Cass'],
      genres: [],
      publicationYear: 2013,
      format: 'hardcover',
      isbn13: '9780062059963',
      publisher: 'HarperTeen',
      specialFeatures: [],
    },
  },
]);

assert.equal(googleHardcoverMerge.length, 1);
assert.equal(googleHardcoverMerge[0].seriesName, 'The Selection');
assert.equal(googleHardcoverMerge[0].position, 2);
assert.equal(googleHardcoverMerge[0].edition.pageCount, 336);
assert.equal(googleHardcoverMerge[0].edition.publisher, 'HarperTeen');

// Provider agreement must survive canonical merging so contextual series
// evidence can distinguish one provider guess from independent corroboration.
assert.deepEqual(
  new Set(mergedProviders[0].providerSources),
  new Set(['google-books', 'open-library']),
);

// Provider work IDs and exact ISBNs are identity evidence even when catalog
// display titles differ. Conflicting titles must remain review-only.
const identityFixture = mergedProviders[0];
const sameProviderAlternateTitle = mergeDetectiveCandidates([
  { ...identityFixture, provider: 'google-books', providerSources: ['google-books'],
    work: { ...identityFixture.work, key: 'google-books:work-42', title: 'Original Title' },
    edition: { ...identityFixture.edition, source: 'google-books', externalEditionId: 'edition-a', isbn13: undefined, isbn10: undefined },
    seriesStructured: true },
  { ...identityFixture, provider: 'google-books', providerSources: ['google-books'],
    work: { ...identityFixture.work, key: 'google-books:work-42', title: 'Alternate Title' },
    edition: { ...identityFixture.edition, source: 'google-books', externalEditionId: 'edition-b', isbn13: undefined, isbn10: undefined },
    seriesStructured: true },
]);
assert.equal(sameProviderAlternateTitle.length, 1);
assert.equal(sameProviderAlternateTitle[0].seriesStructured, false);

const sharedIsbnAlternateTitle = mergeDetectiveCandidates([
  { ...identityFixture, provider: 'google-books', providerSources: ['google-books'],
    work: { ...identityFixture.work, key: 'google-books:one', title: 'Original Title' },
    edition: { ...identityFixture.edition, source: 'google-books', externalEditionId: 'edition-c', isbn13: '9780991132379' },
    seriesStructured: true },
  { ...identityFixture, provider: 'open-library', providerSources: ['open-library'],
    work: { ...identityFixture.work, key: 'open-library:two', title: 'Alternate Title' },
    edition: { ...identityFixture.edition, source: 'open-library', externalEditionId: 'edition-d', isbn13: '9780991132379' },
    seriesStructured: true },
]);
assert.equal(sharedIsbnAlternateTitle.length, 1);
assert.equal(sharedIsbnAlternateTitle[0].seriesStructured, false);

// Shared franchise prefixes are not work identity. Distinct installments by
// the same author must never collapse just because one title starts with the
// other's words.
const sharedPrefixDistinct = mergeDetectiveCandidates([
  {
    provider: 'google-books',
    position: 1,
    seriesName: 'Harry Potter',
    seriesProvider: 'google-books',
    seriesStructured: true,
    work: {
      key: 'hp-1',
      title: "Harry Potter and the Sorcerer's Stone",
      authors: ['J. K. Rowling'],
      genres: [],
      editions: [{
        source: 'google-books',
        externalEditionId: 'hp-ed-1',
        title: "Harry Potter and the Sorcerer's Stone",
        authors: ['J. K. Rowling'],
        genres: [],
        publicationYear: 1998,
        format: 'hardcover',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'google-books',
      externalEditionId: 'hp-ed-1',
      title: "Harry Potter and the Sorcerer's Stone",
      authors: ['J. K. Rowling'],
      genres: [],
      publicationYear: 1998,
      format: 'hardcover',
      specialFeatures: [],
    },
  },
  {
    provider: 'open-library',
    position: 2,
    seriesName: 'Harry Potter Series',
    seriesProvider: 'open-library',
    seriesStructured: true,
    work: {
      key: 'hp-2',
      title: 'Harry Potter and the Chamber of Secrets',
      authors: ['J. K. Rowling'],
      genres: [],
      editions: [{
        source: 'open-library',
        externalEditionId: 'hp-ed-2',
        title: 'Harry Potter and the Chamber of Secrets',
        authors: ['J. K. Rowling'],
        genres: [],
        publicationYear: 1999,
        format: 'hardcover',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'open-library',
      externalEditionId: 'hp-ed-2',
      title: 'Harry Potter and the Chamber of Secrets',
      authors: ['J. K. Rowling'],
      genres: [],
      publicationYear: 1999,
      format: 'hardcover',
      specialFeatures: [],
    },
  },
]);
assert.equal(sharedPrefixDistinct.length, 2);

// A provider omitting a colon subtitle is still the same work.
const colonSubtitleMerge = mergeDetectiveCandidates([
  {
    provider: 'google-books',
    position: 1,
    work: {
      key: 'colon-1',
      title: 'The Atlas',
      authors: ['Example Author'],
      genres: [],
      editions: [{
        source: 'google-books',
        externalEditionId: 'colon-ed-1',
        title: 'The Atlas',
        authors: ['Example Author'],
        genres: [],
        publicationYear: 2020,
        format: 'hardcover',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'google-books',
      externalEditionId: 'colon-ed-1',
      title: 'The Atlas',
      authors: ['Example Author'],
      genres: [],
      publicationYear: 2020,
      format: 'hardcover',
      specialFeatures: [],
    },
  },
  {
    provider: 'open-library',
    position: 1,
    work: {
      key: 'colon-2',
      title: 'The Atlas: A Novel',
      authors: ['Example Author'],
      genres: [],
      editions: [{
        source: 'open-library',
        externalEditionId: 'colon-ed-2',
        title: 'The Atlas: A Novel',
        authors: ['Example Author'],
        genres: [],
        publicationYear: 2020,
        format: 'paperback',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'open-library',
      externalEditionId: 'colon-ed-2',
      title: 'The Atlas: A Novel',
      authors: ['Example Author'],
      genres: [],
      publicationYear: 2020,
      format: 'paperback',
      specialFeatures: [],
    },
  },
]);
assert.equal(colonSubtitleMerge.length, 1);

// Equal-strength providers that disagree on installment number preserve the
// series identity but do not invent an order.
const conflictingOrder = mergeDetectiveCandidates([
  {
    provider: 'google-books',
    seriesName: 'Example Saga',
    position: 2,
    seriesProvider: 'google-books',
    seriesStructured: true,
    work: {
      key: 'order-example',
      title: 'Order Example',
      authors: ['Example Author'],
      genres: [],
      editions: [{
        source: 'google-books',
        externalEditionId: 'order-g',
        title: 'Order Example',
        authors: ['Example Author'],
        genres: [],
        publicationYear: 2020,
        format: 'hardcover',
        isbn13: '9780000000111',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'google-books',
      externalEditionId: 'order-g',
      title: 'Order Example',
      authors: ['Example Author'],
      genres: [],
      publicationYear: 2020,
      format: 'hardcover',
      isbn13: '9780000000111',
      specialFeatures: [],
    },
  },
  {
    provider: 'open-library',
    seriesName: 'Example Saga Series',
    position: 3,
    seriesProvider: 'open-library',
    seriesStructured: true,
    work: {
      key: 'order-example-ol',
      title: 'Order Example',
      authors: ['Example Author'],
      genres: [],
      editions: [{
        source: 'open-library',
        externalEditionId: 'order-ol',
        title: 'Order Example',
        authors: ['Example Author'],
        genres: [],
        publicationYear: 2020,
        format: 'paperback',
        isbn13: '9780000000111',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'open-library',
      externalEditionId: 'order-ol',
      title: 'Order Example',
      authors: ['Example Author'],
      genres: [],
      publicationYear: 2020,
      format: 'paperback',
      isbn13: '9780000000111',
      specialFeatures: [],
    },
  },
]);
assert.equal(conflictingOrder.length, 1);
assert.equal(detectiveSeriesNamesCompatible(conflictingOrder[0].seriesName, 'Example Saga'), true);
assert.equal(conflictingOrder[0].position, null);

// Bibliographic suffixes may vary by provider without splitting one work.
const suffixMerge = mergeDetectiveCandidates([
  {
    provider: 'google-books',
    position: null,
    work: {
      key: 'google:example',
      title: 'Example Story',
      authors: ['Example Author'],
      genres: [],
      editions: [{
        source: 'google-books',
        externalEditionId: 'g-example',
        title: 'Example Story',
        authors: ['Example Author'],
        genres: [],
        publicationYear: 2020,
        format: 'hardcover',
        isbn13: '9780000000001',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'google-books',
      externalEditionId: 'g-example',
      title: 'Example Story',
      authors: ['Example Author'],
      genres: [],
      publicationYear: 2020,
      format: 'hardcover',
      isbn13: '9780000000001',
      specialFeatures: [],
    },
  },
  {
    provider: 'open-library',
    seriesName: 'Example Saga',
    position: 2,
    seriesProvider: 'open-library',
    seriesStructured: true,
    work: {
      key: 'open:example',
      title: 'Example Story (Example Saga, Book 2)',
      authors: ['Example Author'],
      genres: [],
      editions: [{
        source: 'open-library',
        externalEditionId: 'ol-example',
        title: 'Example Story (Example Saga, Book 2)',
        authors: ['Example Author'],
        genres: [],
        publicationYear: 2020,
        format: 'paperback',
        isbn13: '9780000000002',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'open-library',
      externalEditionId: 'ol-example',
      title: 'Example Story (Example Saga, Book 2)',
      authors: ['Example Author'],
      genres: [],
      publicationYear: 2020,
      format: 'paperback',
      isbn13: '9780000000002',
      specialFeatures: [],
    },
  },
]);
assert.equal(suffixMerge.length, 1);
assert.equal(suffixMerge[0].seriesName, 'Example Saga');
assert.equal(suffixMerge[0].work.editions.length, 2);

// A reused/bad ISBN must never collapse unrelated works by the same author.
const sharedBadIsbn = mergeDetectiveCandidates([
  {
    provider: 'google-books',
    position: null,
    work: {
      key: 'google:first',
      title: 'First Story',
      authors: ['Example Author'],
      genres: [],
      editions: [{
        source: 'google-books',
        externalEditionId: 'g-first',
        title: 'First Story',
        authors: ['Example Author'],
        genres: [],
        publicationYear: 2020,
        format: 'hardcover',
        isbn13: '9780000000999',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'google-books',
      externalEditionId: 'g-first',
      title: 'First Story',
      authors: ['Example Author'],
      genres: [],
      publicationYear: 2020,
      format: 'hardcover',
      isbn13: '9780000000999',
      specialFeatures: [],
    },
  },
  {
    provider: 'open-library',
    seriesName: 'Other Saga',
    position: 3,
    seriesProvider: 'open-library',
    seriesStructured: true,
    work: {
      key: 'open:second',
      title: 'Completely Different Story',
      authors: ['Example Author'],
      genres: [],
      editions: [{
        source: 'open-library',
        externalEditionId: 'ol-second',
        title: 'Completely Different Story',
        authors: ['Example Author'],
        genres: [],
        publicationYear: 2021,
        format: 'paperback',
        isbn13: '9780000000999',
        specialFeatures: [],
      }],
    },
    edition: {
      source: 'open-library',
      externalEditionId: 'ol-second',
      title: 'Completely Different Story',
      authors: ['Example Author'],
      genres: [],
      publicationYear: 2021,
      format: 'paperback',
      isbn13: '9780000000999',
      specialFeatures: [],
    },
  },
]);
assert.equal(sharedBadIsbn.length, 2);

// Provider naming aliases must also collapse in the actual Series library,
 // not only inside Detective evidence comparison.
const aliasBookOne = {
  id: 'hades-1',
  work: {
    title: 'A Touch of Darkness',
    author: 'Scarlett St. Clair',
    seriesName: 'Hades x Persephone Saga',
    seriesOrder: 1,
    publicationYear: 2019,
  },
  ownership: 'owned',
  status: 'tbr',
  editions: [{ id: 'hades-ed-1', format: 'paperback' }],
  activeEditionId: 'hades-ed-1',
} as unknown as UserBookRecord;
const aliasBookTwo = {
  id: 'hades-2',
  work: {
    title: 'A Touch of Ruin',
    author: 'Scarlett St. Clair',
    seriesName: 'Hades & Persephone',
    seriesOrder: 2,
    publicationYear: 2020,
  },
  ownership: 'owned',
  status: 'tbr',
  editions: [{ id: 'hades-ed-2', format: 'paperback' }],
  activeEditionId: 'hades-ed-2',
} as unknown as UserBookRecord;
const aliasSeries = buildSeriesLibrary([aliasBookOne, aliasBookTwo]);
assert.equal(aliasSeries.length, 1);
assert.equal(aliasSeries[0].books.length, 2);
assert.equal(aliasSeries[0].books[0].position, 1);
assert.equal(aliasSeries[0].books[1].position, 2);

// Canonical publisher/shared-world series must not split just because authors differ.
const multiAuthorOne = {
  id: 'twisted-1',
  work: {
    title: "Conceal, Don't Feel",
    author: 'Jen Calonita',
    seriesName: 'A Twisted Tale',
    seriesOrder: 7,
    publicationYear: 2019,
  },
  ownership: 'owned',
  status: 'tbr',
  editions: [{ id: 'twisted-ed-1', format: 'paperback' }],
  activeEditionId: 'twisted-ed-1',
} as unknown as UserBookRecord;
const multiAuthorTwo = {
  id: 'twisted-2',
  work: {
    title: 'As Old as Time',
    author: 'Liz Braswell',
    seriesName: 'A Twisted Tale Series',
    seriesOrder: 3,
    publicationYear: 2016,
  },
  ownership: 'owned',
  status: 'tbr',
  editions: [{ id: 'twisted-ed-2', format: 'paperback' }],
  activeEditionId: 'twisted-ed-2',
} as unknown as UserBookRecord;
const multiAuthorSeries = buildSeriesLibrary([multiAuthorOne, multiAuthorTwo]);
assert.equal(multiAuthorSeries.length, 1);
assert.equal(multiAuthorSeries[0].books.length, 2);
assert.equal(multiAuthorSeries[0].author, 'Various authors');

// Shared-world series may span many authors. Numbered, non-conflicting
// metadata should group them without replacing each book's author.
const sharedWorldBooks = [
  ['Lethal', 'A.L. Maruga', 1],
  ['Writhe', 'K.T. Maddan', 2],
  ['Exposed', 'Audrey Rush', 3],
  ['Lonely', 'Harleigh Beck', 4],
  ['Atrocity', 'Nova Kane', 5],
].map(([title, author, position], index) => ({
  id: `shared-world-${index}`,
  work: { title, author, seriesName: 'Wellard Asylum Series', seriesOrder: position, publicationYear: 2024 },
  ownership: 'owned',
  status: 'tbr',
  editions: [{ id: `shared-world-edition-${index}`, format: 'ebook' }],
  activeEditionId: `shared-world-edition-${index}`,
} as unknown as UserBookRecord));
const sharedWorldSeries = buildSeriesLibrary(sharedWorldBooks);
assert.equal(sharedWorldSeries.length, 1, 'Verified numbered multi-author series should stay together.');
assert.equal(sharedWorldSeries[0].books.length, 5);
assert.equal(sharedWorldSeries[0].author, 'Various authors');
assert.deepEqual(sharedWorldSeries[0].books.map(({ book }) => book.work.author),
  ['A.L. Maruga', 'K.T. Maddan', 'Audrey Rush', 'Harleigh Beck', 'Nova Kane']);

// Same-name series from different authors remain separate when their explicit
// installment positions conflict. This prevents a generic reused series name
// from becoming a cross-author identity by accident.
const collisionOne = {
  id: 'collision-1',
  work: {
    title: 'First Collision Book',
    author: 'Author One',
    seriesName: 'Legacy',
    seriesOrder: 1,
    publicationYear: 2020,
  },
  ownership: 'owned',
  status: 'tbr',
  editions: [{ id: 'collision-ed-1', format: 'paperback' }],
  activeEditionId: 'collision-ed-1',
} as unknown as UserBookRecord;
const collisionTwo = {
  id: 'collision-2',
  work: {
    title: 'Other Collision Book',
    author: 'Author Two',
    seriesName: 'Legacy Series',
    seriesOrder: 1,
    publicationYear: 2021,
  },
  ownership: 'owned',
  status: 'tbr',
  editions: [{ id: 'collision-ed-2', format: 'paperback' }],
  activeEditionId: 'collision-ed-2',
} as unknown as UserBookRecord;
assert.equal(buildSeriesLibrary([collisionOne, collisionTwo]).length, 2);

const collisionDifferentPositions = buildSeriesLibrary([
  collisionOne,
  {
    ...collisionTwo,
    id: 'collision-3',
    work: { ...collisionTwo.work, seriesOrder: 2 },
  },
]);
assert.equal(collisionDifferentPositions.length, 2);

// A branded title with no installment number is not proof of membership.
assert.equal(inferDetectiveSeriesFromTitle('Disney A Twisted Tale'), null);

// Beta #001: the two Karin Slaughter series must retain distinct identities.
assert.equal(detectiveSeriesNamesCompatible('Grant County', 'Will Trent'), false);
assert.equal(detectiveSeriesNamesCompatible('Grant County', 'Grant County Series'), true);
assert.deepEqual(parseDetectiveOpenLibrarySeries(['Grant County (#1)']), {
  name: 'Grant County', position: 1,
});
assert.deepEqual(parseDetectiveOpenLibrarySeries(['Will Trent, Book Three']), {
  name: 'Will Trent', position: 3,
});
// Catalog edition suffixes are stripped only when the requested series agrees.
assert.equal(comparableDetectiveTitle('Tending to the Rot (High Crest Chronicles 1)', 'High Crest Chronicles'), comparableDetectiveTitle('Tending to the Rot'));
assert.notEqual(comparableDetectiveTitle('Tending to the Rot (High Crest Chronicles 1)', 'Grant County'), comparableDetectiveTitle('Tending to the Rot'));




// An exact anchored series is not a custom alias. Keep true aliases and
// cross-author discoveries review-only; do not promote title branding alone.
const admissionFixture = {
  matchingAuthor: true, anchoredSeriesIdentity: true, anchoredAlias: false,
  structured: true, independentlyCorroborated: true,
};
assert.equal(classifyDetectiveSeriesAdmission(admissionFixture), 'verified');
assert.equal(classifyDetectiveSeriesAdmission({ ...admissionFixture, anchoredAlias: true }), 'review');
assert.equal(classifyDetectiveSeriesAdmission({ ...admissionFixture, independentlyCorroborated: false }), 'review');
assert.equal(classifyDetectiveSeriesAdmission({ ...admissionFixture, structured: false }), 'review');
assert.equal(classifyDetectiveSeriesAdmission({ ...admissionFixture, matchingAuthor: false }), 'review');
assert.equal(classifyDetectiveSeriesAdmission({ ...admissionFixture, matchingAuthor: false, anchoredSeriesIdentity: false }), null);
const rosterFixture = (title: string, author: string, publisher = 'Example Publishing', subtitle = '') => {
  const edition = { title, subtitle, publisher, authors: [author] };
  return { work: { title, subtitle, authors: [author], editions: [edition] }, edition } as unknown as Parameters<typeof isDetectiveRosterNoise>[0];
};
assert.equal(isDetectiveRosterNoise(rosterFixture('Art of Coloring: A Twisted Tale', 'Disney Books'), 'A Twisted Tale'), true);
assert.equal(isDetectiveRosterNoise(rosterFixture('As Old As Time (The Manga), Vol. 1', 'Unknown author'), 'A Twisted Tale'), true);
assert.equal(isDetectiveRosterNoise(rosterFixture('A Grant County Collection', 'Karin Slaughter'), 'Grant County'), true);
assert.equal(isDetectiveRosterNoise(rosterFixture('Stephen King Classic Collection', 'Stephen King'), 'The Shining'), true);
assert.equal(isDetectiveRosterNoise(rosterFixture('Karin Slaughter Book 19 (Will Trent)', 'Karin Slaughter'), 'Will Trent'), true);
assert.equal(isDetectiveRosterNoise(rosterFixture('KARIN SLAUGHTER BOOK 21 (WILL TRENT).', 'Karin Slaughter'), 'Will Trent'), true);
assert.equal(isDetectiveRosterNoise(rosterFixture('A Whole New World', 'Liz Braswell'), 'A Twisted Tale'), false);
assert.equal(isDetectiveRosterNoise(rosterFixture('The Collection', 'Example Author'), 'Different Series'), false);
assert.equal(isDetectiveRosterNoise(rosterFixture('The Gingerbread Bakery (B&n Exclusive)', 'Laurie Gilmore'), 'Dream Harbor'), false);
assert.deepEqual(detectiveCandidatePublishers(rosterFixture('Sour', 'Ab Cynthe', 'Independently Published')), []);
assert.deepEqual(detectiveCandidatePublishers(rosterFixture('Example', 'J. R. Runnels', 'J. R. Runnels')), []);
assert.deepEqual(detectiveCandidatePublishers(rosterFixture('Example', 'Example Author', 'Random House')), ['random house']);
assert.equal(isDetectiveSeriesTitleCandidate(rosterFixture('The Shining', 'Stephen King'), 'The Shining', true), true);
assert.equal(isDetectiveSeriesTitleCandidate(rosterFixture('The Shining', 'Someone Else'), 'The Shining', false), false);
assert.equal(isDetectiveSeriesTitleCandidate({ ...rosterFixture('The Shining', 'Stephen King'), seriesName: 'Other Series' }, 'The Shining', true), false);
assert.ok(planSeriesDiscoveryQueries({ seriesName: 'The Shining', author: 'Stephen King', knownPositions: [2] }).queries.includes('intitle:"The Shining" inauthor:"Stephen King"'));


// Exercise the actual merge -> claim verification -> write eligibility chain.
const claimFixture = (provider: DetectiveMergeCandidate['provider'], series?: string, order: number | null = null): DetectiveMergeCandidate => {
  const edition: DetectiveMergeCandidate['edition'] = {
    source: provider, externalEditionId: provider + ':sour', title: 'Sour',
    authors: ['Ab Cynthe'], genres: [], publicationYear: 2025, format: 'hardcover',
    specialFeatures: [],
  };
  return {
    work: { key: provider + ':sour', title: 'Sour', authors: ['Ab Cynthe'], genres: [], editions: [edition] },
    edition, provider, seriesName: series, seriesStructured: Boolean(series), position: order,
    membershipClaims: membershipClaim(provider, edition.externalEditionId, series, order),
  };
};
const membershipOnly = claimFixture('google-books', 'Wellard Asylum', 1);
const existenceOnly = claimFixture('open-library');
const existenceMerge = mergeDetectiveCandidates([membershipOnly, existenceOnly])[0];
assert.equal(existenceMerge.providerSources?.length, 2);
assert.equal(existenceMerge.membershipClaims?.length, 1);
assert.equal(assessDetectiveClaims('Wellard Asylum', existenceMerge.membershipClaims).membershipVerified, false);
assert.equal(canPersistDetectiveMembership({ seriesName: 'Wellard Asylum', position: 1, verification: 'verified', membershipClaims: existenceMerge.membershipClaims }), false);

const matchingMembership = claimFixture('hardcover', 'Wellard Asylum');
const membershipMerge = mergeDetectiveCandidates([membershipOnly, matchingMembership])[0];
const membershipConfidence = assessDetectiveClaims('Wellard Asylum', membershipMerge.membershipClaims);
assert.equal(membershipConfidence.membershipVerified, true);
assert.equal(membershipConfidence.position, null);
const unnumberedWrite = { seriesName: 'Wellard Asylum', position: 1, verification: 'verified' as const, membershipClaims: membershipMerge.membershipClaims };
assert.equal(canPersistDetectiveMembership(unnumberedWrite), true);
assert.equal(verifiedDetectiveWritePosition(unnumberedWrite), undefined);

const agreeing = mergeDetectiveCandidates([membershipOnly, claimFixture('hardcover', 'Wellard Asylum', 1)])[0];
const verifiedWrite = { ...unnumberedWrite, membershipClaims: agreeing.membershipClaims };
assert.equal(verifiedDetectiveWritePosition(verifiedWrite), 1);
assert.equal(verifiedDetectiveWritePosition({ ...verifiedWrite, position: 2 }), undefined);
assert.equal(canPersistDetectiveMembership({ ...verifiedWrite, verification: 'review' }), false);
assert.equal(canPersistDetectiveMembership({ ...verifiedWrite, evidenceDisputed: true }), false);
assert.equal(canPersistDetectiveMembership({ ...verifiedWrite, membershipClaims: undefined }), false);
assert.equal(assessDetectiveClaims('Wellard Asylum', [...(membershipOnly.membershipClaims ?? []), ...(membershipOnly.membershipClaims ?? [])]).membershipVerified, false);
const conflictingClaimOrder = mergeDetectiveCandidates([membershipOnly, claimFixture('hardcover', 'Wellard Asylum', 2)])[0];
assert.equal(assessDetectiveClaims('Wellard Asylum', conflictingClaimOrder.membershipClaims).positionConflict, true);
assert.equal(canPersistDetectiveMembership({ ...verifiedWrite, membershipClaims: conflictingClaimOrder.membershipClaims }), false);
const conflictingSeries = mergeDetectiveCandidates([membershipOnly, claimFixture('hardcover', 'Different Series', 1)]);
assert.equal(conflictingSeries.length, 2);
assert.equal(assessDetectiveClaims('Wellard Asylum', conflictingSeries.flatMap((candidate) => candidate.membershipClaims ?? [])).membershipVerified, false);
assert.equal(assessDetectiveClaims('Wellard Asylum', conflictingSeries.flatMap((candidate) => candidate.membershipClaims ?? [])).conflicting, false);
// Scraped or title-inferred hints do not create raw API membership assertions.
const scrapedHint = { ...membershipOnly, membershipClaims: [] };
assert.equal(assessDetectiveClaims('Wellard Asylum', mergeDetectiveCandidates([scrapedHint, matchingMembership])[0].membershipClaims).membershipVerified, false);

// Production roster pipeline: raw provider records -> merge -> evidence ->
// ownership -> presentation -> canonical write eligibility. No network.
const pipelineRecord = (
  provider: DetectiveMergeCandidate['provider'], title: string, author: string,
  seriesName?: string, order: number | null = null, externalSeriesId?: string,
  publisher = 'Fixture Press',
): DetectiveMergeCandidate => {
  const key = provider + ':' + title + ':' + author;
  const edition: DetectiveMergeCandidate['edition'] = {
    source: provider, externalEditionId: key, title, authors: [author],
    genres: [], publicationYear: 2025, format: 'hardcover', specialFeatures: [], publisher,
  };
  return {
    work: { key, title, authors: [author], genres: [], editions: [edition] },
    edition, provider, seriesName, seriesStructured: Boolean(seriesName), position: order,
    membershipClaims: membershipClaim(provider, key, seriesName, order, externalSeriesId),
  };
};

const pipelineAnchor = pipelineRecord('hardcover', 'Anchor Novel', 'A. Reader', 'Fixture Saga', 1, 'fixture-series');
const pipelineAnchorSecond = pipelineRecord('open-library', 'Anchor Novel', 'A. Reader', 'Fixture Saga', 1);
const pipelineOwned = createBookFromSeriesDetectiveCandidate({
  work: pipelineAnchor.work, edition: pipelineAnchor.edition, seriesName: 'Fixture Saga',
  verification: 'verified', position: 1,
  membershipClaims: [...pipelineAnchor.membershipClaims!, ...pipelineAnchorSecond.membershipClaims!],
});
const pipelineBefore = JSON.stringify(pipelineOwned);
const pipelineSibling = pipelineRecord('hardcover', 'Second Novel', 'A. Reader', 'Fixture Saga', 2, 'fixture-series');
const pipelineExistence = pipelineRecord('open-library', 'Second Novel', 'A. Reader');
const pipelineSingleResult = assembleDetectiveCandidates('Fixture Saga', 'A. Reader',
  [pipelineAnchor, pipelineAnchorSecond, pipelineSibling, pipelineExistence], [pipelineOwned]);
const pipelineSingle = classifySeriesCandidates('Fixture Saga', pipelineSingleResult.candidates, [pipelineOwned]);
assert.equal(pipelineSingle.owned.length, 1);
assert.equal(pipelineSingle.missing.length, 1);
assert.equal(pipelineSingle.missing[0].verification, 'review');
assert.equal(pipelineSingle.missing[0].position, null);
assert.equal(canPersistDetectiveMembership(pipelineSingle.missing[0]), false);
assert.equal(pipelineSingle.completeness, 'partial');

const pipelineCorroborated = pipelineRecord('open-library', 'Second Novel', 'A. Reader', 'Fixture Saga', 2);
const pipelineVerified = classifySeriesCandidates('Fixture Saga',
  assembleDetectiveCandidates('Fixture Saga', 'A. Reader',
    [pipelineAnchor, pipelineAnchorSecond, pipelineSibling, pipelineCorroborated], [pipelineOwned]).candidates, [pipelineOwned]);
assert.equal(pipelineVerified.missing.length, 1);
assert.equal(pipelineVerified.missing[0].verification, 'verified');
assert.equal(pipelineVerified.missing[0].position, 2);
assert.equal(createBookFromSeriesDetectiveCandidate(pipelineVerified.missing[0]).work.seriesOrder, 2);

const pipelineUnnumbered = assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [
  pipelineSibling, pipelineRecord('open-library', 'Second Novel', 'A. Reader', 'Fixture Saga'),
], [pipelineOwned]).candidates[0];
assert.equal(pipelineUnnumbered.verification, 'verified');
assert.equal(pipelineUnnumbered.position, null);
assert.equal(createBookFromSeriesDetectiveCandidate(pipelineUnnumbered).work.seriesOrder, undefined);

const pipelineConflict = assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [
  pipelineSibling, pipelineCorroborated, pipelineRecord('google-books', 'Second Novel', 'A. Reader', 'Other Saga', 2),
], [pipelineOwned]).candidates;
assert.equal(pipelineConflict.length, 1);
assert.equal(pipelineConflict[0].verification, 'verified');
assert.equal(pipelineConflict[0].position, 2);

// Exact provider-scoped series identity permits cross-author review even
// without a shared publisher. Same imprint/label or same ID in another
// namespace must never establish that relationship.
const pipelineCrossAuthor = pipelineRecord('hardcover', 'Shared World Novel', 'B. Writer', 'Fixture Saga', 3, 'fixture-series', 'Independently Published');
const pipelinePublisherDecoy = pipelineRecord('hardcover', 'Unrelated Novel', 'C. Writer', 'Fixture Saga', 4, 'different-series');
const pipelineNamespaceDecoy = pipelineRecord('google-books', 'Another Unrelated Novel', 'D. Writer', 'Fixture Saga', 5, 'fixture-series');
const pipelineCrossResults = assembleDetectiveCandidates('Fixture Saga', 'A. Reader',
  [pipelineAnchor, pipelineCrossAuthor, pipelinePublisherDecoy, pipelineNamespaceDecoy], [pipelineOwned]).candidates;
assert.equal(pipelineCrossResults.find((candidate) => candidate.work.title === 'Shared World Novel')?.verification, 'review');
assert.equal(pipelineCrossResults.some((candidate) => candidate.work.title === 'Unrelated Novel'), false);
assert.equal(pipelineCrossResults.some((candidate) => candidate.work.title === 'Another Unrelated Novel'), false);

// Existing collected editions remain evidence anchors, never missing products.
const pipelineBox = pipelineRecord('hardcover', 'Fixture Saga Box Set', 'A. Reader', 'Fixture Saga', null, 'fixture-series');
const pipelineOwnedBox: UserBookRecord = {
  ...pipelineOwned, id: 'owned-box',
  work: { ...pipelineOwned.work, title: pipelineBox.work.title, externalWorkId: pipelineBox.work.key, seriesOrder: undefined },
};
const pipelineBoxResult = classifySeriesCandidates('Fixture Saga',
  assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [pipelineBox, pipelineCrossAuthor], [pipelineOwnedBox]).candidates, [pipelineOwnedBox]);
assert.equal(pipelineBoxResult.owned.length, 1);
assert.equal(pipelineBoxResult.missing.length, 1);
assert.equal(pipelineBoxResult.missing[0].work.title, 'Shared World Novel');
assert.equal(assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [pipelineBox], []).candidates.length, 0);

// A catalog outage does not remove the existing book from the roster.
const pipelineEmpty = classifySeriesCandidates('Fixture Saga', assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [], [pipelineOwned]).candidates, [pipelineOwned]);
const pipelineOutageRoster = buildSeriesRoster(pipelineEmpty, [pipelineOwned], () => ({ name: 'Fixture Saga', position: 1 }));
assert.equal(pipelineEmpty.completeness, 'unavailable');
assert.equal(pipelineOutageRoster.length, 1);
assert.equal(pipelineOutageRoster[0].kind, 'library-only');
assert.equal(pipelineOutageRoster[0].position, 1);
assert.equal(JSON.stringify(pipelineOwned), pipelineBefore);

// The actual Open Library mapping must preserve a work without a series
// field, but must not invent membership from the query or title.
const pipelineOlWork = { key: '/works/OL123W', title: 'Second Novel', author_name: ['A. Reader'] };
const pipelineOlEdition = { key: '/books/OL123M', title: 'Second Novel' };
const pipelineOlMapped = mapDetectiveOpenLibraryCandidate(pipelineOlWork, pipelineOlEdition, 0, undefined, 'A. Reader');
assert.ok(pipelineOlMapped);
assert.equal(pipelineOlMapped.seriesName, undefined);
assert.equal(pipelineOlMapped.seriesStructured, false);
assert.equal(pipelineOlMapped.position, null);
assert.equal(mapDetectiveOpenLibraryCandidate(pipelineOlWork, pipelineOlEdition, 0, 'Fixture Saga', 'A. Reader'), null);
assert.equal(mapDetectiveOpenLibraryCandidate(pipelineOlWork, pipelineOlEdition, 0, undefined, 'Different Author'), null);
const pipelineOlWithSeries = mapDetectiveOpenLibraryCandidate(pipelineOlWork, { ...pipelineOlEdition, series: ['Fixture Saga (#2)'] }, 0, 'Fixture Saga', 'A. Reader');
assert.equal(pipelineOlWithSeries?.seriesStructured, true);
assert.equal(pipelineOlWithSeries?.position, 2);

// ISBN equivalence and duplicate protection use the production ownership and
// roster paths. Only a valid ISBN-10 can establish a converted ISBN-13.
assert.equal(detectiveIsbnIdentity('0-306-40615-2'), '9780306406157');
assert.equal(detectiveIsbnIdentity('978-0-306-40615-7'), '9780306406157');
assert.equal(detectiveIsbnIdentity('0-8044-2957-X'), '9780804429573');
assert.equal(detectiveIsbnIdentity('0306406153'), '0306406153');
assert.equal(detectiveIsbnIdentity('9791234567896'), '9791234567896');
assert.equal(detectiveIsbnIdentity('123'), '');
assert.deepEqual(detectiveEditionIsbns([{ isbn10: '0306406152', isbn13: '9780306406157' }]), ['9780306406157']);
assert.equal(detectiveKnownAuthorsCompatible('Unknown author', 'Unknown author'), false);
assert.equal(detectiveKnownAuthorsCompatible('A. Reader', ''), false);
assert.equal(detectiveKnownAuthorsCompatible('Reader, A.', 'A. Reader'), true);

const isbnPipelineRecord = (provider: DetectiveMergeCandidate['provider'], title: string,
  author: string, series: string, isbn: { isbn10?: string; isbn13?: string }, position = 2): DetectiveMergeCandidate => {
  const record = pipelineRecord(provider, title, author, series, position);
  const edition = { ...record.edition, ...isbn };
  return { ...record, edition, work: { ...record.work, editions: [edition] } };
};
const isbnPipelineTen = isbnPipelineRecord('hardcover', 'Original Novel', 'A. Reader', 'Fixture Saga', { isbn10: '0306406152' });
const isbnPipelineThirteen = isbnPipelineRecord('open-library', 'International Title', 'A. Reader', 'Fixture Saga', { isbn13: '9780306406157' });
const isbnPipelineMerged = mergeDetectiveCandidates([isbnPipelineTen, isbnPipelineThirteen]);
assert.equal(isbnPipelineMerged.length, 1);
assert.equal(isbnPipelineMerged[0].evidenceDisputed, true);
const isbnPipelineRoster = assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [isbnPipelineTen, isbnPipelineThirteen], [pipelineOwned]).candidates;
assert.equal(isbnPipelineRoster.length, 1);
assert.equal(isbnPipelineRoster[0].verification, 'review');
assert.equal(canPersistDetectiveMembership(isbnPipelineRoster[0]), false);
assert.equal(isbnPipelineRoster[0].position, null);
assert.equal(isbnPipelineRoster[0].evidenceDisputed, true);
const isbnPipelineReverseRoster = assembleDetectiveCandidates('Fixture Saga', 'A. Reader',
  [isbnPipelineThirteen, isbnPipelineTen], [pipelineOwned]).candidates;
assert.equal(isbnPipelineReverseRoster.length, 1);
assert.equal(isbnPipelineReverseRoster[0].verification, 'review');
assert.equal(isbnPipelineReverseRoster[0].position, null);
assert.equal(canPersistDetectiveMembership(isbnPipelineReverseRoster[0]), false);

// A disputed merge with no original membership assertion is not entitled
// to a review row merely because its inferred series label matches.
const isbnPipelineWeak = assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [
  { ...isbnPipelineTen, membershipClaims: [], seriesStructured: false },
  { ...isbnPipelineThirteen, membershipClaims: [], seriesStructured: false },
], [pipelineOwned]).candidates;
assert.equal(isbnPipelineWeak.length, 0);


const isbnPipelineOtherSeries = isbnPipelineRecord('google-books', 'International Title', 'A. Reader', 'Other Saga', { isbn13: '9780306406157' });
const isbnPipelineConfirmed = isbnPipelineRecord('open-library', 'Original Novel', 'A. Reader', 'Fixture Saga', { isbn13: '9780306406157' });
const isbnPipelineDisputed = assembleDetectiveCandidates('Fixture Saga', 'A. Reader',
  [isbnPipelineTen, isbnPipelineConfirmed, isbnPipelineOtherSeries], [pipelineOwned]).candidates;
assert.equal(isbnPipelineDisputed.length, 1);
assert.equal(isbnPipelineDisputed[0].verification, 'review');

const isbnPipelineOwned: UserBookRecord = {
  ...pipelineOwned, id: 'isbn-owned',
  work: { ...pipelineOwned.work, title: 'International Title', externalWorkId: undefined },
  editions: [{ ...pipelineOwned.editions[0], isbn: '0306406152', isbn10: '0306406152' }],
};
const isbnPipelineCandidate = { ...isbnPipelineRoster[0], edition: { ...isbnPipelineRoster[0].edition, isbn10: undefined, isbn13: undefined } };
assert.equal(findLibraryBookForCandidate(isbnPipelineCandidate, [isbnPipelineOwned])?.id, 'isbn-owned');
const isbnPipelineWrongAuthor = { ...isbnPipelineOwned, work: { ...isbnPipelineOwned.work, title: 'Different Novel', author: 'B. Writer' } };
assert.equal(findLibraryBookForCandidate(isbnPipelineCandidate, [isbnPipelineWrongAuthor]), null);

// A shared number is never a work identifier, even across two providers.
const isbnPipelineDistinct = isbnPipelineRecord('google-books', 'Distinct Novel', 'A. Reader', 'Fixture Saga', { isbn13: '9780140328721' });
assert.equal(mergeDetectiveCandidates([isbnPipelineTen, isbnPipelineDistinct]).length, 2);

// Real catalog title patterns identified in the audit. These are fixtures,
// not series-specific rules in the production engine.
const noisePipelineCases = [
  ['Dream Harbor Book Set, Vol. I', 'Dream Harbor'],
  ['Dream Harbor Vol. 1-3, Collection 3 Books Set, Deluxe', 'Dream Harbor'],
  ['Dream Harbor Series 5 Book Collection Set- Paperback', 'Dream Harbor'],
  ['3 Book Dream Harbor Collection: The First Three Novels', 'Dream Harbor'],
  ['The Shining (Graphic Novel)', 'The Shining'],
  ['A Twisted Tale: The Manga', 'A Twisted Tale'],
  ['Will Trent Book 19', 'Will Trent'],
  ['Karin Slaughter Untitled (Will Trent)', 'Will Trent'],
] as const;
for (const [title, series] of noisePipelineCases) {
  const record = pipelineRecord('hardcover', title, 'Karin Slaughter', series, 2, 'noise-fixture');
  assert.equal(isDetectiveRosterNoise(record, series), true, title);
  assert.equal(assembleDetectiveCandidates(series, 'Karin Slaughter', [record], []).candidates.length, 0, title);
}
const noisePipelineUpcoming = pipelineRecord('hardcover', 'A Properly Titled Future Novel', 'A. Reader', 'Fixture Saga', 2, 'fixture-series');
const noisePipelineFuture = { ...noisePipelineUpcoming, edition: { ...noisePipelineUpcoming.edition, publicationDate: '2030-01-01', publicationYear: 2030, pageCount: 48 } };
assert.equal(isDetectiveRosterNoise(noisePipelineFuture, 'Fixture Saga'), false);
assert.equal(assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [noisePipelineFuture], [pipelineOwned]).candidates.length, 1);
assert.equal(isDetectiveRosterNoise(pipelineRecord('hardcover', 'The Collection', 'A. Reader', 'Fixture Saga'), 'Fixture Saga'), false);

// A conflicting explicit series label must survive selection, not be
// rewritten to match search context. Same-author decoys stay out.
const contaminationLabels = detectiveTitleSeriesHints('Feral Fated Alpha (Maple Hollow, Book 3)');
assert.equal(selectDetectiveExplicitSeries(contaminationLabels, 'Dream Harbor')?.name, 'Maple Hollow');
const contaminationDecoy = pipelineRecord('google-books', 'Feral Fated Alpha (Maple Hollow, Book 3)', 'A. Reader', 'Fixture Saga', 3);
assert.equal(assembleDetectiveCandidates('Fixture Saga', 'A. Reader',
  [{ ...contaminationDecoy, membershipClaims: [], seriesStructured: true }], [pipelineOwned]).candidates.length, 0);
assert.equal(isDetectiveRosterNoise(pipelineRecord('google-books', 'Dream Harbor-bundel', 'A. Reader', 'Dream Harbor'), 'Dream Harbor'), true);

// Preserve review-only suggestions for a reader-defined order when a real
// owned anchor carries an explicit external catalog label. No catalog number
// is transplanted into the custom reading order.
const customAnchor = pipelineRecord('google-books', 'Anchor Novel', 'A. Reader', 'External Saga', 1);
const customSibling = pipelineRecord('google-books', 'Sibling Novel', 'A. Reader', 'External Saga', 2);
const customReaderBook: UserBookRecord = { ...pipelineOwned, work: { ...pipelineOwned.work, seriesName: 'My Reading Order', seriesOrder: 3 } };
const customReview = assembleDetectiveCandidates('My Reading Order', 'A. Reader', [
  { ...customAnchor, membershipClaims: [] }, { ...customSibling, membershipClaims: [] },
], [customReaderBook]).candidates.find((candidate) => candidate.work.title === 'Sibling Novel');
assert.equal(customReview?.verification, 'review');
assert.equal(customReview?.position, null);
assert.equal(customReaderBook.work.seriesOrder, 3);
assert.equal(canPersistDetectiveMembership(customReview!), false);
const directAnchorWins = assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [
  pipelineAnchor, customAnchor, customSibling,
], [pipelineOwned]).candidates;
assert.equal(directAnchorWins.some((candidate) => candidate.work.title === 'Sibling Novel'), false);

// Exercise the production Hardcover adapter before roster assembly. A reader's
// renamed or combined shelf must not lose another owned anchor's author, and
// the provider's catalog orders must remain separate from the reader's order.
const hardcoverAliasGroup = (
  id: string, title: string, author: string,
  memberships: Array<{ name: string; position: number; externalSeriesId: string }>,
): SeriesDetectiveWorkGroup => {
  const edition: SeriesDetectiveWorkGroup['editions'][number] = {
    source: 'hardcover', externalEditionId: `${id}-edition`, title, authors: [author],
    genres: [], publicationYear: 0, format: 'hardcover', specialFeatures: [],
    seriesName: memberships[0]?.name, seriesOrder: memberships[0]?.position,
    seriesMemberships: memberships.map((membership) => ({ ...membership, provider: 'hardcover' as const })),
  };
  return { key: `hardcover:${id}`, title, authors: [author], genres: [], editions: [edition] };
};
const hardcoverAliasOwnedBook = (group: SeriesDetectiveWorkGroup, label: string, position: number): UserBookRecord => ({
  ...pipelineOwned, id: `owned-${group.key}`,
  work: { ...pipelineOwned.work, title: group.title, author: group.authors[0],
    externalWorkId: group.key, seriesName: label, seriesOrder: position },
});
const hardcoverNorthAnchor = hardcoverAliasGroup('8101', 'First Anchor Novel', 'A. Reader', [
  { name: 'Northern Saga', position: 1, externalSeriesId: '101' },
]);
const hardcoverNorthSibling = hardcoverAliasGroup('8102', 'Northern Sibling Novel', 'A. Reader', [
  { name: 'Northern Saga', position: 2, externalSeriesId: '101' },
]);
const renamedHardcoverOwned = hardcoverAliasOwnedBook(hardcoverNorthAnchor, 'My Reading Order', 7);
const renamedHardcoverBefore = JSON.stringify(renamedHardcoverOwned);
const renamedHardcoverResult = classifySeriesCandidates('My Reading Order',
  assembleDetectiveCandidates('My Reading Order', 'A. Reader',
    hardcoverContextCandidates([hardcoverNorthAnchor, hardcoverNorthSibling], 'My Reading Order'),
    [renamedHardcoverOwned]).candidates, [renamedHardcoverOwned]);
assert.equal(renamedHardcoverResult.owned.length, 1);
assert.equal(renamedHardcoverResult.missing.length, 1);
assert.equal(renamedHardcoverResult.missing[0].work.title, 'Northern Sibling Novel');
assert.equal(renamedHardcoverResult.missing[0].seriesName, 'My Reading Order');
assert.equal(renamedHardcoverResult.missing[0].verification, 'review');
assert.equal(renamedHardcoverResult.missing[0].position, null);
assert.equal(canPersistDetectiveMembership(renamedHardcoverResult.missing[0]), false);
assert.deepEqual(renamedHardcoverResult.missing[0].membershipClaims, [{
  provider: 'hardcover', recordId: '8102-edition', seriesName: 'Northern Saga', position: 2, externalSeriesId: '101',
}]);
assert.equal(JSON.stringify(renamedHardcoverOwned), renamedHardcoverBefore);

const hardcoverSouthAnchor = hardcoverAliasGroup('8201', 'Second Anchor Novel', 'B. Writer', [
  { name: 'Southern Cycle', position: 1, externalSeriesId: '102' },
]);
const hardcoverSouthSibling = hardcoverAliasGroup('8202', 'Southern Sibling Novel', 'B. Writer', [
  { name: 'Southern Cycle', position: 2, externalSeriesId: '102' },
]);
const hardcoverSecondaryMembership = hardcoverAliasGroup('8103', 'Later Membership Novel', 'A. Reader', [
  { name: 'Other Chronology', position: 9, externalSeriesId: '909' },
  { name: 'Northern Saga', position: 3, externalSeriesId: '101' },
]);
const hardcoverForeignAuthor = hardcoverAliasGroup('8104', 'Shared Catalog Novel', 'C. Author', [
  { name: 'Northern Saga', position: 4, externalSeriesId: '101' },
]);
const hardcoverWrongId = hardcoverAliasGroup('8301', 'Same Label Different Identity', 'D. Author', [
  { name: 'Northern Saga', position: 5, externalSeriesId: '901' },
]);
const hardcoverUnanchored = hardcoverAliasGroup('8302', 'Unanchored Author Bibliography', 'A. Reader', [
  { name: 'Unrelated Saga', position: 2, externalSeriesId: '902' },
]);
const combinedReaderLabel = 'My Combined Shelf';
const combinedHardcoverBooks = [
  hardcoverAliasOwnedBook(hardcoverNorthAnchor, combinedReaderLabel, 7),
  hardcoverAliasOwnedBook(hardcoverSouthAnchor, combinedReaderLabel, 15),
];
const combinedHardcoverBefore = JSON.stringify(combinedHardcoverBooks);
const combinedHardcoverGroups = [hardcoverNorthAnchor, hardcoverSouthAnchor,
  hardcoverNorthSibling, hardcoverSouthSibling, hardcoverSecondaryMembership,
  hardcoverForeignAuthor, hardcoverWrongId, hardcoverUnanchored];
const combinedHardcoverGroupsBefore = JSON.stringify(combinedHardcoverGroups);
const combinedHardcoverRecords = hardcoverContextCandidates(combinedHardcoverGroups, combinedReaderLabel);
const wrongProviderAlias = pipelineRecord('google-books', 'Same ID Different Provider', 'E. Author', 'Northern Saga', 6, '101');
const corroboratedNorthAlias = pipelineRecord('penguin-random-house', 'Northern Sibling Novel', 'A. Reader', 'Northern Saga', 2);
const combinedHardcoverResult = classifySeriesCandidates(combinedReaderLabel,
  assembleDetectiveCandidates(combinedReaderLabel, 'A. Reader',
    [...combinedHardcoverRecords, wrongProviderAlias, corroboratedNorthAlias], combinedHardcoverBooks).candidates, combinedHardcoverBooks);
assert.equal(combinedHardcoverResult.owned.length, 2);
assert.deepEqual(combinedHardcoverResult.missing.map((candidate) => candidate.work.title).sort(), [
  'Later Membership Novel', 'Northern Sibling Novel', 'Shared Catalog Novel', 'Southern Sibling Novel',
]);
for (const candidate of combinedHardcoverResult.candidates) {
  assert.equal(candidate.seriesName, combinedReaderLabel);
  assert.equal(candidate.verification, 'review');
  assert.equal(candidate.position, null);
  assert.equal(canPersistDetectiveMembership(candidate), false);
  assert.equal(verifiedDetectiveWritePosition(candidate), undefined);
  assert.equal(candidate.membershipClaims?.some((claim) => claim.seriesName === combinedReaderLabel), false);
}
const corroboratedNorthReview = combinedHardcoverResult.missing.find((candidate) => candidate.work.title === 'Northern Sibling Novel');
assert.equal(assessDetectiveClaims('Northern Saga', corroboratedNorthReview?.membershipClaims).membershipVerified, true);
const laterMembershipReview = combinedHardcoverResult.missing.find((candidate) => candidate.work.title === 'Later Membership Novel');
assert.deepEqual(laterMembershipReview?.membershipClaims, [
  { provider: 'hardcover', recordId: '8103-edition', seriesName: 'Other Chronology', position: 9, externalSeriesId: '909' },
  { provider: 'hardcover', recordId: '8103-edition', seriesName: 'Northern Saga', position: 3, externalSeriesId: '101' },
]);
assert.equal(JSON.stringify(combinedHardcoverBooks), combinedHardcoverBefore);
assert.equal(JSON.stringify(combinedHardcoverGroups), combinedHardcoverGroupsBefore);
const combinedPresentation = buildSeriesRoster(combinedHardcoverResult, combinedHardcoverBooks,
  (book) => ({ name: book.work.seriesName!, position: book.work.seriesOrder ?? null }));
assert.deepEqual(combinedPresentation.filter((entry) => entry.kind === 'owned').map((entry) => entry.position).sort((a, b) => (a ?? 0) - (b ?? 0)), [7, 15]);

// A direct requested-series anchor still excludes unrelated co-memberships.
const directHardcoverOwned = hardcoverAliasOwnedBook(hardcoverNorthAnchor, 'Northern Saga', 1);
const directHardcoverRecords = hardcoverContextCandidates([
  { ...hardcoverNorthAnchor, editions: [{ ...hardcoverNorthAnchor.editions[0], seriesMemberships: [
    ...hardcoverNorthAnchor.editions[0].seriesMemberships!,
    { name: 'Other Chronology', position: 8, externalSeriesId: '909', provider: 'hardcover' },
  ] }] },
  hardcoverAliasGroup('8401', 'Other Order Only Novel', 'A. Reader', [
    { name: 'Other Chronology', position: 10, externalSeriesId: '909' },
  ]),
], 'Northern Saga');
assert.equal(assembleDetectiveCandidates('Northern Saga', 'A. Reader', directHardcoverRecords,
  [directHardcoverOwned]).candidates.some((candidate) => candidate.work.title === 'Other Order Only Novel'), false);

// Deferring admission must not allow another author's same-title catalog work
// to verify a seed, even with independent agreement about that foreign work.
const foreignSeedRecords = hardcoverContextCandidates([
  hardcoverAliasGroup('8501', 'First Anchor Novel', 'Different Author', [
    { name: 'Northern Saga', position: 1, externalSeriesId: '101' },
  ]),
], '');
const foreignSeedOther = pipelineRecord('penguin-random-house', 'First Anchor Novel', 'Different Author', 'Northern Saga', 1);
assert.equal(assessDetectiveClaims('Northern Saga', [
  ...foreignSeedRecords[0].membershipClaims!, ...foreignSeedOther.membershipClaims!,
]).membershipVerified, true);
assert.equal(selectDetectiveBookMembership([...foreignSeedRecords, foreignSeedOther], renamedHardcoverOwned), null);
console.log('Detective Hardcover renamed and combined collection adapter regressions passed.');

// The default request plan is bounded independently of the length of a series.
const quickPlan = planQuickDetectiveQueries({ seriesName: 'Fixture Saga', author: 'A. Reader', knownPositions: [1000000000], anchorTitles: ['Anchor Novel', 'Other Novel'] });
assert.equal(quickPlan.length, MAX_QUICK_GOOGLE_QUERIES);
assert.ok(quickPlan.includes('intitle:"Anchor Novel" inauthor:"A. Reader"'));
assert.equal(quickPlan.some((query) => /book 1000000000|Other Novel/.test(query)), false);
assert.deepEqual(planQuickDetectiveQueries({ seriesName: '', author: '', knownPositions: [] }), []);
import { createDetectiveRequestScope } from '../src/features/series/seriesDetectiveRequestScope';
import { createDetectiveAuthorReuse } from '../src/features/series/seriesDetectiveAuthorReuse';
// Only the same live investigation and exact query may reuse a response.
{
  const reuse = createDetectiveAuthorReuse<{ status: string; groups: string[] }>();
  const first = new AbortController();
  const second = new AbortController();
  const partial = { status: 'partial', groups: ['known work'] };
  const remember = () => reuse.remember(first.signal, 'A. Reader', 'Fixture Saga', 'anchor', partial);
  remember();
  assert.equal(reuse.take(second.signal, 'A. Reader', 'Fixture Saga', ['anchor']), undefined);
  assert.equal(reuse.take(first.signal, ' A. Reader ', 'Fixture Saga', ['anchor']), partial);
  assert.equal(reuse.take(first.signal, 'A. Reader', 'Fixture Saga', ['anchor']), undefined);
  remember();
  assert.equal(reuse.take(first.signal, 'Different Author', 'Fixture Saga', ['anchor']), undefined);
  remember();
  assert.equal(reuse.take(first.signal, 'A. Reader', 'Other Series', ['anchor']), undefined);
  remember();
  assert.equal(reuse.take(first.signal, 'A. Reader', 'Fixture Saga', ['other']), undefined);
  remember(); reuse.forget(first.signal);
  assert.equal(reuse.take(first.signal, 'A. Reader', 'Fixture Saga', ['anchor']), undefined);
  remember(); first.abort();
  assert.equal(reuse.take(first.signal, 'A. Reader', 'Fixture Saga', ['anchor']), undefined);
  remember();
  assert.equal(reuse.take(first.signal, 'A. Reader', 'Fixture Saga', ['anchor']), undefined);
  assert.equal(reuse.take(undefined, 'A. Reader', 'Fixture Saga', ['anchor']), undefined);
  const failed = { status: 'unavailable', groups: [] };
  reuse.remember(second.signal, 'A. Reader', 'Fixture Saga', 'anchor', failed);
  assert.equal(reuse.take(second.signal, 'A. Reader', 'Fixture Saga', ['anchor']), failed);
}
console.log('Detective one-investigation Hardcover author reuse regressions passed.');
async function verifyDetectiveRequestBudget() {
  const scope = createDetectiveRequestScope(undefined, 10);
  try {
    const completed = scope.run(async () => ['usable record'], () => ['fallback']);
    const stalled = scope.run<string[]>(() => new Promise(() => {}), (reason) => [reason]);
    const [good, bad] = await Promise.all([completed, stalled]);
    assert.deepEqual(good, ['usable record']);
    assert.deepEqual(bad, ['timed-out']);
    let started = false;
    assert.equal(await scope.run(async () => { started = true; return 'unexpected'; }, (reason) => reason), 'timed-out');
    assert.equal(started, false);
  } finally { scope.dispose(); }
  const parent = new AbortController();
  const cancelled = createDetectiveRequestScope(parent.signal);
  try {
    const pending = cancelled.run<string>(() => new Promise(() => {}), (reason) => reason);
    parent.abort();
    assert.equal(await pending, 'cancelled');
    assert.equal(cancelled.signal.aborted, true);
  } finally { cancelled.dispose(); }
}
// Claude's remaining adversarial cases: international identity, cross-series
// descriptions, conflicting group merge, and the actual canonical seed selector.
assert.equal(canonicalDetectiveAuthor('Мария Петрова'), 'мария петрова');
assert.equal(detectiveAuthorsCompatible('Мария Петрова', 'Anyone Else'), false);
assert.equal(detectiveAuthorsCompatible('', 'Anyone Else'), false);
assert.equal(detectiveAuthorsCompatible('Unknown author', 'Unknown author'), false);
assert.equal(detectiveAuthorsCompatible('王小明', '王小明'), true);
assert.equal(detectiveAuthorsCompatible('王小明', '李小明'), false);
assert.equal(detectiveAuthorsCompatible('Zoë Reader', 'Zoe Reader'), true);
assert.equal(detectiveAuthorsCompatible('مُحَمَّد', 'Different Author'), false);
assert.equal(inferKnownDetectiveSeriesFromDescription('Book 2 of the Other Saga. A tense standoff for fans of the Sample Series novels.', 'Sample Series'), null);
assert.equal(inferKnownDetectiveSeriesFromDescription('Bestselling Willing Trenton author. A thriller.', 'Will Trent'), null);

const seedClaimsAnchor = pipelineRecord('hardcover', 'Anchor Novel', 'A. Reader', 'Fixture Saga', 1, 'fixture-series');
const seedClaimsOther = pipelineRecord('penguin-random-house', 'Anchor Novel', 'A. Reader', 'Fixture Saga', 1);
assert.equal(selectDetectiveBookMembership([seedClaimsAnchor], pipelineOwned), null);
assert.equal(selectDetectiveBookMembership([{ ...seedClaimsAnchor, membershipClaims: [] }, { ...seedClaimsOther, membershipClaims: [] }], pipelineOwned), null);
assert.equal(selectDetectiveBookMembership([seedClaimsAnchor, { ...seedClaimsOther, membershipClaims: [] }], pipelineOwned), null);
assert.equal(selectDetectiveBookMembership([seedClaimsAnchor, seedClaimsOther], pipelineOwned)?.position, 1);
assert.equal(selectDetectiveBookMembership([seedClaimsAnchor, { ...seedClaimsOther, membershipClaims: membershipClaim('penguin-random-house', 'other', 'Fixture Saga') }], pipelineOwned)?.position, null);
const seedClaimsConflict = pipelineRecord('open-library', 'Anchor Novel', 'A. Reader', 'Other Saga', 1);
assert.equal(selectDetectiveBookMembership([seedClaimsAnchor, seedClaimsOther, seedClaimsConflict], pipelineOwned), null);
const seedClaimsUnrelated = pipelineRecord('open-library', 'Different Novel', 'A. Reader', 'Fixture Saga', 1);
assert.equal(selectDetectiveBookMembership([seedClaimsAnchor, seedClaimsUnrelated], pipelineOwned), null);
const mergedConflictGroups = mergeDetectiveCandidates([seedClaimsConflict, seedClaimsAnchor, seedClaimsOther]);
assert.equal(mergedConflictGroups.length, 2);
assert.deepEqual(mergedConflictGroups.find((candidate) => candidate.seriesName === 'Fixture Saga')?.providerSources?.sort(), ['hardcover', 'penguin-random-house']);
assert.equal(assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [seedClaimsConflict, seedClaimsAnchor, seedClaimsOther], [pipelineOwned]).candidates.find((candidate) => candidate.work.title === 'Anchor Novel')?.verification, 'verified');

// Non-Latin titles and author identities must distinguish separate works.
const unicodeOwnedRecord = pipelineRecord('hardcover', '星の物語', '王小明', '星のシリーズ', 1, 'unicode-series');
const unicodeMissingRecord = pipelineRecord('hardcover', '月の物語', '王小明', '星のシリーズ', 2, 'unicode-series');
const unicodeOwned: UserBookRecord = {
  ...pipelineOwned, id: 'unicode-owned',
  work: { ...pipelineOwned.work, title: '星の物語', author: '王小明', seriesName: '星のシリーズ', seriesOrder: 1, externalWorkId: unicodeOwnedRecord.work.key },
};
const unicodeRoster = classifySeriesCandidates('星のシリーズ', assembleDetectiveCandidates('星のシリーズ', '王小明', [
  unicodeOwnedRecord, unicodeMissingRecord,
], [unicodeOwned]).candidates, [unicodeOwned]);
assert.equal(unicodeRoster.owned.length, 1);
assert.equal(unicodeRoster.missing.length, 1);
assert.equal(unicodeRoster.missing[0].work.title, '月の物語');
assert.equal(unicodeRoster.missing[0].verification, 'review');

await verifyDetectiveRequestBudget();


// Preserve provider identity across merges even if the reader saved a different
// provider key and an alternate display title. Do not invent title equivalence.
const identityLeft = pipelineRecord('hardcover', 'Second Novel', 'A. Reader', 'Fixture Saga', 2);
const identityRight = pipelineRecord('open-library', 'Second Novel', 'A. Reader', 'Fixture Saga', 2);
const identityMerged = mergeDetectiveCandidates([identityLeft, identityRight])[0];
assert.deepEqual(identityMerged.work.observedWorkKeys, [identityLeft.work.key, identityRight.work.key]);
const identityCandidate = { ...pipelineVerified.missing[0], work: identityMerged.work, edition: identityMerged.edition };
const alternateSaved: UserBookRecord = { ...pipelineOwned, id: 'alternate-saved',
  work: { ...pipelineOwned.work, title: 'Regional Title', externalWorkId: identityRight.work.key, seriesOrder: 2 },
  editions: [{ ...pipelineOwned.editions[0], isbn: undefined, isbn10: undefined, isbn13: undefined }] };
assert.equal(findLibraryBookForCandidate(identityCandidate, [alternateSaved])?.id, alternateSaved.id);
const reverseIdentity = mergeDetectiveCandidates([identityRight, identityLeft])[0];
assert.equal(findLibraryBookForCandidate({ ...identityCandidate, work: reverseIdentity.work }, [alternateSaved])?.id, alternateSaved.id);
const { resolveDetectiveOwnership } = await import('../src/features/series/seriesDetectiveDiscovery');
assert.deepEqual(resolveDetectiveOwnership(identityCandidate, [{ ...alternateSaved, work: { ...alternateSaved.work, author: 'B. Writer' } }]),
  { status: 'review', reason: 'conflicting-identifiers' });
assert.deepEqual(resolveDetectiveOwnership(identityCandidate, [alternateSaved, { ...alternateSaved, id: 'another-copy' }]),
  { status: 'review', reason: 'multiple-library-matches' });
const possibleAlternate = { ...alternateSaved, work: { ...alternateSaved.work, externalWorkId: undefined } };
assert.deepEqual(resolveDetectiveOwnership(identityCandidate, [possibleAlternate]),
  { status: 'review', reason: 'possible-alternate-title' });
assert.equal(findLibraryBookForCandidate(identityCandidate, [possibleAlternate]), null);
const ownershipReviewResult = classifySeriesCandidates('Fixture Saga', [identityCandidate], [possibleAlternate]);
assert.equal(ownershipReviewResult.owned.length, 0);
assert.equal(ownershipReviewResult.missing[0].verification, 'review');
assert.equal(ownershipReviewResult.missing[0].ownershipReview, 'possible-alternate-title');
assert.equal(canPersistDetectiveMembership(ownershipReviewResult.missing[0]), false);
assert.equal(canPersistDetectiveMembership({ ...ownershipReviewResult.missing[0], verification: 'verified' }), false);
assert.equal(summarizeSeriesRoster(buildSeriesRoster(ownershipReviewResult, [possibleAlternate], () => ({ name: 'Fixture Saga', position: 2 }))).missing, 0);
assert.equal(classifySeriesCandidates('Fixture Saga', ownershipReviewResult.candidates, []).missing[0].verification, 'verified');
assert.deepEqual(resolveDetectiveOwnership(identityCandidate, [{ ...possibleAlternate, work: { ...possibleAlternate.work, seriesName: 'Different Saga' } }]), { status: 'unmatched' });
const manualIdentityOverride = { manual: { id: 'manual', name: 'Fixture Saga', author: 'A. Reader',
  books: [{ bookId: possibleAlternate.id, position: 2 }], createdAt: '2025-01-01', updatedAt: '2025-01-01' } };
assert.deepEqual(resolveDetectiveOwnership(identityCandidate, [{ ...possibleAlternate, work: { ...possibleAlternate.work, seriesName: 'Different Saga' } }], manualIdentityOverride),
  { status: 'review', reason: 'possible-alternate-title' });
console.log('Detective observed work identity and conservative ownership reconciliation regressions passed.');


// A catalog can explicitly attest multiple memberships on one record.
// Positions are verified only within the requested series, not across orders.
const dualHardcover = { ...pipelineSibling, membershipClaims: [
  ...membershipClaim('hardcover', pipelineSibling.edition.externalEditionId, 'Fixture Saga', 2, 'fixture-series'),
  ...membershipClaim('hardcover', pipelineSibling.edition.externalEditionId, 'Combined Reading Order', 4, 'combined-series'),
] };
const dualOther = { ...pipelineCorroborated, membershipClaims: [
  ...membershipClaim('open-library', pipelineCorroborated.edition.externalEditionId, 'Fixture Saga', 2, 'other-original-id'),
  ...membershipClaim('open-library', pipelineCorroborated.edition.externalEditionId, 'Combined Reading Order', 4, 'other-combined-id'),
] };
const dualClaims = [...dualHardcover.membershipClaims, ...dualOther.membershipClaims];
assert.equal(assessDetectiveClaims('Fixture Saga', dualClaims).membershipVerified, true);
assert.equal(assessDetectiveClaims('Fixture Saga', dualClaims).position, 2);
assert.equal(assessDetectiveClaims('Combined Reading Order', dualClaims).position, 4);
assert.equal(assessDetectiveClaims('Fixture Saga', dualHardcover.membershipClaims).membershipVerified, false);
assert.equal(assessDetectiveClaims('Fixture Saga', dualClaims, true).membershipVerified, false);
const dualRoster = assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [dualHardcover, dualOther], [pipelineOwned]).candidates;
assert.equal(dualRoster.length, 1);
assert.equal(dualRoster[0].verification, 'verified');
assert.equal(dualRoster[0].position, 2);
assert.equal(canPersistDetectiveMembership(dualRoster[0]), true);
assert.equal(verifiedDetectiveWritePosition(dualRoster[0]), 2);
const otherPrimary = { ...dualOther, seriesName: 'Combined Reading Order', position: 4 };
const dualPrimaryRoster = assembleDetectiveCandidates('Fixture Saga', 'A. Reader', [dualHardcover, otherPrimary], [pipelineOwned]).candidates;
assert.equal(dualPrimaryRoster[0].verification, 'verified');
assert.equal(dualPrimaryRoster[0].position, 2);
const differentRecord = [...dualClaims, ...membershipClaim('hardcover', 'unpaired-record', 'Combined Reading Order', 4, 'combined-series')];
assert.equal(assessDetectiveClaims('Fixture Saga', differentRecord).membershipVerified, true);
const conflictingIds = [...dualClaims, ...membershipClaim('hardcover', 'second-record', 'Fixture Saga', 2, 'different-id')];
assert.equal(assessDetectiveClaims('Fixture Saga', conflictingIds).membershipVerified, false);
const conflictingPosition = [...dualClaims, ...membershipClaim('hardcover', 'second-record', 'Fixture Saga', 3, 'fixture-series')];
assert.equal(assessDetectiveClaims('Fixture Saga', conflictingPosition).positionConflict, true);
assert.equal(canPersistDetectiveMembership({ ...dualRoster[0], membershipClaims: conflictingPosition }), false);
// Unscoped seed detection must not choose one of several memberships for a reader.
assert.equal(selectDetectiveBookMembership([dualHardcover, dualOther], { ...pipelineOwned,
  work: { ...pipelineOwned.work, title: 'Second Novel' } }), null);
console.log('Detective series-scoped co-membership and position evidence regressions passed.');

const sameExternalSeries = [...dualClaims, ...membershipClaim('hardcover', pipelineSibling.edition.externalEditionId, 'Different Label', 2, 'fixture-series')];
assert.equal(assessDetectiveClaims('Fixture Saga', sameExternalSeries).membershipVerified, false);


// Existing-book Detective mutations use the same ownership and membership
// rules as discovery, and preserve manual corrections and recorded order.
const { planDetectiveSeriesUpdates } = await import('../src/features/series/seriesDetectiveMutations');
const emptySeriesBook: UserBookRecord = { ...pipelineOwned, work: { ...pipelineOwned.work,
  seriesName: undefined, seriesOrder: undefined } };
const seedMatch = selectDetectiveBookMembership([seedClaimsAnchor, seedClaimsOther], emptySeriesBook);
assert.ok(seedMatch?.writeCandidate);
const seedWrite = seedMatch.writeCandidate;
const applyRequest = { bookId: emptySeriesBook.id, candidate: seedWrite };
const emptySeriesBefore = JSON.stringify(emptySeriesBook);
const appliedPlan = planDetectiveSeriesUpdates([emptySeriesBook], [applyRequest]);
assert.equal(appliedPlan.updated, 1);
assert.equal(appliedPlan.books[0].work.seriesName, 'Fixture Saga');
assert.equal(appliedPlan.books[0].work.seriesOrder, 1);
assert.equal(appliedPlan.books[0].editions, emptySeriesBook.editions);
assert.equal(JSON.stringify(emptySeriesBook), emptySeriesBefore);
const noEvidence = [emptySeriesBook];
assert.equal(planDetectiveSeriesUpdates(noEvidence, [{ bookId: emptySeriesBook.id, seriesName: 'Fixture Saga', position: 1 }]).books, noEvidence);
assert.equal(planDetectiveSeriesUpdates(noEvidence, [{ ...applyRequest, candidate: { ...seedWrite, membershipClaims: [] } }]).updated, 0);
assert.equal(planDetectiveSeriesUpdates(noEvidence, [{ ...applyRequest, candidate: { ...seedWrite, verification: 'review' } }]).updated, 0);
assert.equal(planDetectiveSeriesUpdates(noEvidence, [{ ...applyRequest, candidate: { ...seedWrite, evidenceDisputed: true } }]).updated, 0);
assert.equal(planDetectiveSeriesUpdates(noEvidence, [{ ...applyRequest, candidate: { ...seedWrite, work: null } }]).updated, 0);
assert.equal(planDetectiveSeriesUpdates(noEvidence, [applyRequest, applyRequest]).updated, 0);
const wrongTarget = { ...emptySeriesBook, work: { ...emptySeriesBook.work, title: 'Unrelated Book', externalWorkId: undefined, author: 'Different Author' } };
assert.equal(planDetectiveSeriesUpdates([wrongTarget], [applyRequest]).updated, 0);
assert.equal(planDetectiveSeriesUpdates([emptySeriesBook, { ...emptySeriesBook, id: 'duplicate-library-book' }], [applyRequest]).updated, 0);
const manualSeedOverride = { manual: { id: 'manual', name: 'Reader Order', author: 'A. Reader',
  books: [{ bookId: emptySeriesBook.id, position: 7 }], createdAt: '2025-01-01', updatedAt: '2025-01-01' } };
assert.equal(planDetectiveSeriesUpdates(noEvidence, [applyRequest], manualSeedOverride).books, noEvidence);
const existingDifferentSeries = { ...emptySeriesBook, work: { ...emptySeriesBook.work, seriesName: 'Reader Order', seriesOrder: 7 } };
assert.equal(planDetectiveSeriesUpdates([existingDifferentSeries], [applyRequest]).updated, 0);
const existingOrder = { ...emptySeriesBook, work: { ...emptySeriesBook.work, seriesName: 'Fixture Saga', seriesOrder: 7 } };
assert.equal(planDetectiveSeriesUpdates([existingOrder], [applyRequest]).updated, 0);
const orphanOrder = { ...emptySeriesBook, work: { ...emptySeriesBook.work, seriesOrder: 7 } };
assert.equal(planDetectiveSeriesUpdates([orphanOrder], [applyRequest]).updated, 0);
const unnumberedSeed = { ...seedWrite, position: 1, membershipClaims: [
  ...membershipClaim('hardcover', 'seed-one', 'Fixture Saga', 1),
  ...membershipClaim('open-library', 'seed-two', 'Fixture Saga'),
] };
const unnumberedPlan = planDetectiveSeriesUpdates(noEvidence, [{ ...applyRequest, candidate: unnumberedSeed }]);
assert.equal(unnumberedPlan.updated, 1);
assert.equal(unnumberedPlan.books[0].work.seriesOrder, undefined);
const existingNameOnly = { ...emptySeriesBook, work: { ...emptySeriesBook.work, seriesName: 'Fixture Saga' } };
assert.equal(planDetectiveSeriesUpdates([existingNameOnly], [applyRequest]).books[0].work.seriesOrder, 1);
console.log('Detective existing-book mutation evidence and manual correction safeguards passed.');

await import('./series-detective-claim-semantics-regressions');
await import('./series-detective-open-library-evidence-regressions');
await import('./series-detective-candidate-reference-regressions');
await import('./series-detective-event-boundary-regressions');
await import('./series-detective-server-scope-regressions');
console.log('Inkbound Series Detective recovery regressions passed.');
