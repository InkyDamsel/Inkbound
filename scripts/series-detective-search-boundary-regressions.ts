import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

const detectiveFiles = [
  'src/features/series/seriesDetective.ts',
  'src/features/series/seriesDetectiveEvidence.ts',
  'src/features/series/seriesDetectiveGoogleApi.ts',
  'src/features/series/seriesDetectiveHardcoverApi.ts',
  'src/features/series/seriesDetectiveHardcoverCandidates.ts',
  'src/features/series/seriesDetectiveMerge.ts',
  'src/features/series/seriesDetectiveDiscovery.ts',
  'src/features/series/seriesDetectiveCandidateRegistry.ts',
  'src/features/series/seriesDetectiveRequestScope.ts',
  'src/features/series/seriesDetectiveOpenLibraryApi.ts',
  'src/features/series/seriesDetectiveOpenLibraryCandidates.ts',
  'src/features/series/seriesDetectiveCatalogTypes.ts',
  'src/features/series/seriesDetectiveToLibrary.ts',
  'src/components/library/SeriesLibraryPanel.tsx',
];

for (const relative of detectiveFiles) {
  const content = fs.readFileSync(path.join(ROOT, relative), 'utf8');
  assert.equal(
    /features\/book-search|\.\.\/book-search|book-search\//.test(content),
    false,
    `Series Detective boundary violation: ${relative} imports from protected book-search code.`,
  );
  assert.equal(
    /searchHardcoverBooks/.test(content),
    false,
    `Series Detective boundary violation: ${relative} calls the shared Search Hardcover gateway.`,
  );
  if (relative.includes('SeriesLibraryPanel')) {
    assert.equal(
      /appendCanonicalBook/.test(content),
      false,
      'Series Detective boundary violation: SeriesLibraryPanel must use the App-owned add path.',
    );
  }
}

const sharedSearchFiles = [
  'functions/src/bookSearch.ts',
  'src/features/book-search/model/bookSearch.ts',
  'src/features/book-search/data/googleBooksApi.ts',
  'src/features/book-search/data/openLibraryApi.ts',
  'src/features/book-search/data/hardcoverApi.ts',
  'src/features/book-search/mapping/bookSearchMapper.ts',
  'src/features/book-search/catalogHardening.ts',
];

for (const relative of sharedSearchFiles) {
  const content = fs.readFileSync(path.join(ROOT, relative), 'utf8');
  assert.equal(
    /seriesDetective|SeriesDetective/.test(content),
    false,
    `Protected Search file contains Series Detective logic: ${relative}`,
  );
}

console.log('Inkbound Series Detective/Search boundary regressions passed.');


const searchMapper = fs.readFileSync(
  path.join(ROOT, 'src/features/book-search/mapping/bookSearchMapper.ts'),
  'utf8',
);
assert.match(
  searchMapper,
  /hardenCatalogGroups/,
  'Canonical Search mapper must harden the work before persistence.',
);
assert.match(
  searchMapper,
  /enrichSelectedCatalogEdition/,
  'Canonical Search mapper must enrich the selected edition before persistence.',
);
assert.match(
  searchMapper,
  /seriesName/,
  'Canonical Search mapper must persist seriesName.',
);
assert.match(
  searchMapper,
  /seriesOrder/,
  'Canonical Search mapper must persist seriesOrder.',
);

const detectiveMapper = fs.readFileSync(
  path.join(ROOT, 'src/features/series/seriesDetectiveToLibrary.ts'),
  'utf8',
);
assert.match(
  detectiveMapper,
  /seriesName/,
  'Series Detective candidate mapper must persist seriesName.',
);
assert.match(
  detectiveMapper,
  /seriesOrder/,
  'Series Detective candidate mapper must persist seriesOrder.',
);

const appSource = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
assert.match(appSource, /const addDetectiveBooks = \(event: Event\) =>/,
  'Detective bulk writes must remain App-owned.');
assert.match(appSource, /candidate\?\.verification !== 'verified'/,
  'App must reject unverified Detective candidates at the mutation boundary.');
assert.match(appSource, /resolveDetectiveOwnership\(candidate, \[\.\.\.current, \.\.\.pendingWorks\], readSeriesOverrides\(\)\)\.status !== 'unmatched'/,
  'Detective bulk writes must deduplicate against existing and pending works.');
assert.match(appSource, /commitCanonicalBooks\(next\)/,
  'Detective writes must use the canonical library commit path.');
assert.match(appSource, /isSeriesDetectiveAvailable\(\)/,
  'Detective event handlers must remain web-gated.');
console.log('Inkbound canonical Detective mutation boundary guards passed.');

const detectiveCatalogServer = fs.readFileSync(
  path.join(ROOT, 'functions/src/seriesDetectiveCatalog.ts'),
  'utf8',
);
assert.match(
  detectiveCatalogServer,
  /explicit\?: boolean/,
  'Detective bibliographic evidence must carry an explicit/weak confidence marker.',
);
assert.match(
  detectiveCatalogServer,
  /return \{ name: line, explicit: false \}/,
  'Detective must preserve plain bibliographic series labels as weak evidence.',
);

const detectiveEngineSource = fs.readFileSync(
  path.join(ROOT, 'src/features/series/seriesDetective.ts'),
  'utf8',
);
assert.match(
  detectiveEngineSource,
  /weakBibliographicSeriesMatch && !exactAuthor/,
  'Weak bibliographic series evidence must never override an author mismatch.',
);

assert.match(appSource, /!canPersistDetectiveMembership\(candidate\)/, 'Detective save must recheck membership-specific corroboration.');
assert.match(appSource, /verifiedDetectiveWritePosition\(candidate\)/, 'Detective save must not persist single-source numbers.');


// Live Phase 0 response shape (public, synthetic IDs; no production payload).
const {
  decodeHardcoverSearch,
  selectAnchoredHardcoverSeries,
  HARDCOVER_ROSTER_QUERY,
} = await import('../functions/src/seriesDetectiveHardcoverRetrieval.js');
const hit = { document: { id: 101, title: 'Anchor Novel' } };
for (const payload of [[hit], { hits: [hit] }, JSON.stringify({ hits: [hit] })]) {
  assert.deepEqual(decodeHardcoverSearch(payload), { recognized: true, documents: [hit.document] });
}
assert.deepEqual(decodeHardcoverSearch({ hits: [] }), { recognized: true, documents: [] });
assert.equal(decodeHardcoverSearch({ unexpected: [] }).recognized, false);
assert.equal(decodeHardcoverSearch('not json').recognized, false);
const anchor = { title: 'Anchor Novel', author: 'A. Reader' };
const anchorBook = {
  id: 101, canonical_id: null, title: 'Anchor Novel',
  contributions: [{ author: { name: 'A. Reader' } }],
  book_series: [
    { position: 2, series: { id: 11, name: 'Fixture Saga' } },
    { position: 3, series: { id: 12, name: 'Fixture Reading Order' } },
  ],
};
const unrelated = { ...anchorBook, id: 102, contributions: [{ author: { name: 'Other Author' } }],
  book_series: [{ series: { id: 99, name: 'Fixture Saga' } }] };
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook, unrelated], [anchor], 'Fixture Saga'), { ids: [11], partial: false });
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook], [anchor], 'Fixture Reading Order'), { ids: [12], partial: false });
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook], [anchor]), { ids: [11, 12], partial: false });
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook, { ...anchorBook, id: 103 }], [anchor], 'Fixture Saga'), { ids: [], partial: true });
assert.deepEqual(selectAnchoredHardcoverSeries([{ ...anchorBook, canonical_id: 200 }], [anchor], 'Fixture Saga'), { ids: [], partial: true });
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook], [{ title: 'Anchor Novel', author: 'Wrong Author' }], 'Fixture Saga'), { ids: [], partial: true });
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook], [], 'Fixture Saga'), { ids: [], partial: true });
const unicodeAnchor = { title: 'Книга', author: 'Автор' };
const unicodeBook = { ...anchorBook, title: unicodeAnchor.title, contributions: [{ author: { name: unicodeAnchor.author } }] };
assert.deepEqual(selectAnchoredHardcoverSeries([unicodeBook], [unicodeAnchor], 'Fixture Saga'), { ids: [11], partial: false });

// A reader's label is not a catalog identity. Resolve real owned anchors first,
// then retain their distinct catalog series as bounded, partial review evidence.
const renamedLabel = 'My Shelf Reading Order';
const secondRetrievalAnchor = { title: 'Other Anchor Novel', author: 'B. Reader' };
const secondRetrievalBook = {
  id: 201, canonical_id: null, title: secondRetrievalAnchor.title,
  contributions: [{ author: { name: secondRetrievalAnchor.author } }],
  book_series: [{ position: 8, series: { id: 21, name: 'Other Catalog Series' } }],
};
const retrievalInputsBefore = JSON.stringify([anchorBook, secondRetrievalBook, anchor, secondRetrievalAnchor]);
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook], [anchor], renamedLabel), {
  ids: [11, 12], partial: true,
});
for (const label of ['📚', '---']) {
  assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook], [anchor], label), {
    ids: [11, 12], partial: true,
  });
}
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook], [anchor], '   '), {
  ids: [11, 12], partial: false,
});
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook, secondRetrievalBook],
  [anchor, secondRetrievalAnchor], renamedLabel), { ids: [11, 21, 12], partial: true });
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook, secondRetrievalBook],
  [anchor, secondRetrievalAnchor]), { ids: [11, 21, 12], partial: false });
assert.equal(JSON.stringify([anchorBook, secondRetrievalBook, anchor, secondRetrievalAnchor]), retrievalInputsBefore,
  'Retrieval must not rewrite provider series names, positions, or reader anchor inputs.');
assert.equal([anchorBook, secondRetrievalBook].some((book) =>
  book.book_series.some((membership) => membership.series.name === renamedLabel)), false);

// A genuine requested catalog label takes precedence globally. An unrelated
// resolved anchor must not cause its other series to be expanded in that mode.
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook, secondRetrievalBook],
  [secondRetrievalAnchor, anchor], 'Fixture Saga'), { ids: [11], partial: true });

// Share the three-series budget across anchors rather than spending every slot
// on the first book's memberships. Duplicates do not consume a slot or a turn.
const thirdRetrievalAnchor = { title: 'Third Anchor Novel', author: 'C. Reader' };
const thirdRetrievalBook = {
  id: 301, canonical_id: null, title: thirdRetrievalAnchor.title,
  contributions: [{ author: { name: thirdRetrievalAnchor.author } }],
  book_series: [{ position: 5, series: { id: 31, name: 'Third Catalog Series' } }],
};
for (const label of [renamedLabel, undefined]) {
  assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook, secondRetrievalBook, thirdRetrievalBook],
    [anchor, secondRetrievalAnchor, thirdRetrievalAnchor], label), { ids: [11, 21, 31], partial: true });
}
const sharedMembershipBook = { ...secondRetrievalBook,
  book_series: [anchorBook.book_series[0], ...secondRetrievalBook.book_series],
};
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook, sharedMembershipBook],
  [anchor, secondRetrievalAnchor]), { ids: [11, 21, 12], partial: false });
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook, { ...secondRetrievalBook,
  book_series: [anchorBook.book_series[0], anchorBook.book_series[0]],
}], [anchor, secondRetrievalAnchor], 'Fixture Saga'), { ids: [11], partial: false });

// Invalid series evidence cannot activate direct-name mode or authorize an
// unrelated name search. Valid memberships survive alongside malformed ones.
const invalidRetrievalMemberships = [
  ...[0, -1, 2.5, NaN, Infinity, '', 'not-an-id'].map((id) => ({ series: { id, name: renamedLabel } })),
  { series: { id: 40, name: '   ' } },
];
assert.deepEqual(selectAnchoredHardcoverSeries([{ ...anchorBook,
  book_series: [...invalidRetrievalMemberships, anchorBook.book_series[0]],
}], [anchor], renamedLabel), { ids: [11], partial: true });
assert.deepEqual(selectAnchoredHardcoverSeries([{ ...anchorBook,
  book_series: invalidRetrievalMemberships,
}], [anchor], renamedLabel), { ids: [], partial: true });

// A renamed label does not relax canonical work identity or author checks.
for (const rejectedBooks of [
  [anchorBook, { ...anchorBook, id: 103 }],
  [{ ...anchorBook, canonical_id: 200 }],
  [{ ...anchorBook, canonical_id: undefined }],
  [unrelated],
]) {
  assert.deepEqual(selectAnchoredHardcoverSeries(rejectedBooks, [anchor], renamedLabel), { ids: [], partial: true });
}
for (const rejectedAnchors of [
  [], [{ ...anchor, title: '' }], [{ ...anchor, author: '' }],
  [{ ...anchor, title: 'Different Novel' }], [{ ...anchor, author: 'Wrong Author' }],
]) {
  assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook], rejectedAnchors, renamedLabel), { ids: [], partial: true });
}
assert.deepEqual(selectAnchoredHardcoverSeries([anchorBook, unrelated],
  [anchor, secondRetrievalAnchor], renamedLabel), { ids: [11, 12], partial: true });
console.log('Detective renamed and combined anchor roster selection regressions passed.');

assert.match(HARDCOVER_ROSTER_QUERY, /id:\s*\{_eq:\s*\$id\}/);
assert.match(HARDCOVER_ROSTER_QUERY, /offset:\s*\$offset/);
assert.doesNotMatch(detectiveCatalogServer, /_ilike\b/);
assert.match(detectiveCatalogServer, /decodeHardcoverSearch\(searchData\.search\?\.results\)/);
assert.match(detectiveCatalogServer, /selectAnchoredHardcoverSeries\(books, anchors, options\.seriesName\)/);
assert.match(detectiveEngineSource, /anchorBooks: seriesBooks\.map/);
console.log('Detective Hardcover live-response and anchored retrieval guards passed.');

const { createHardcoverCooldown, hardcoverRetryAt, hardcoverFailureCode, hardcoverResultStatus, HardcoverRateLimitError } = await import('../functions/src/seriesDetectiveHardcoverDiagnostics.js');
let now = 1_000_000;
const cooldown = createHardcoverCooldown(() => now);
assert.doesNotThrow(() => cooldown.assertAvailable());
assert.equal(hardcoverRetryAt(null, now), now + 60_000);
assert.equal(hardcoverRetryAt('invalid', now), now + 60_000);
assert.equal(hardcoverRetryAt('10', now), now + 60_000);
assert.equal(hardcoverRetryAt('120', now), now + 120_000);
assert.equal(hardcoverRetryAt(new Date(now + 180_000).toUTCString(), now), now + 180_000);
assert.equal(hardcoverRetryAt(new Date(now - 60_000).toUTCString(), now), now + 60_000);
const limited = cooldown.recordRateLimit('120');
assert.equal(hardcoverFailureCode(limited), 'rate-limited');
assert.equal(hardcoverFailureCode(new Error('Hardcover returned 403.')), 'access-denied');
assert.equal(hardcoverFailureCode(new Error('network error')), 'upstream-failure');
assert.throws(() => cooldown.assertAvailable(), HardcoverRateLimitError);
now += 60_000;
cooldown.recordRateLimit(null);
assert.throws(() => cooldown.assertAvailable(), HardcoverRateLimitError);
now += 60_000;
assert.doesNotThrow(() => cooldown.assertAvailable());
assert.deepEqual(hardcoverResultStatus([], 0), { providerStatus: 'ok', providerErrorCode: undefined });
assert.deepEqual(hardcoverResultStatus(['initial-edition-limit'], 2), { providerStatus: 'partial', providerErrorCode: 'initial-edition-limit' });
assert.deepEqual(hardcoverResultStatus(['rate-limited'], 0), { providerStatus: 'rate-limited', providerErrorCode: 'rate-limited' });
assert.deepEqual(hardcoverResultStatus(['initial-edition-limit', 'rate-limited'], 2), { providerStatus: 'partial', providerErrorCode: 'rate-limited' });
assert.match(detectiveCatalogServer, /hardcoverCooldown\.assertAvailable\(\)/);
assert.match(detectiveCatalogServer, /recordRateLimit\(response\.headers\.get\('Retry-After'\)\)/);
assert.match(detectiveCatalogServer, /editionReasons\.add\('initial-edition-limit'\)/);
assert.match(detectiveCatalogServer, /editionReasons\.add\('expanded-edition-limit'\)/);
assert.match(detectiveCatalogServer, /hardcoverResultStatus\(reasons, groups\.length\)/);
console.log('Detective Hardcover diagnostics and warm-instance cooldown guards passed.');

// Expanded lookup must establish work/roster assertions before edition hydration.
// Non-expanded Detective and ordinary Search retain their existing contracts.
const workFirst = detectiveCatalogServer.indexOf('query SeriesDetectiveWorkDetails(');
const anchorSelection = detectiveCatalogServer.indexOf('selectAnchoredHardcoverSeries(books, anchors, options.seriesName)');
const rosterLookup = detectiveCatalogServer.indexOf('token, HARDCOVER_ROSTER_QUERY', anchorSelection);
const initialHydration = detectiveCatalogServer.indexOf('query SeriesDetectiveInitialEditions(');
const expandedHydration = detectiveCatalogServer.indexOf('query SeriesDetectiveExpandedEditions(');
assert.ok(workFirst >= 0 && workFirst < anchorSelection && anchorSelection < rosterLookup
  && rosterLookup < initialHydration && initialHydration < expandedHydration);
const workQuery = detectiveCatalogServer.slice(workFirst, detectiveCatalogServer.indexOf('{ ids },', workFirst));
assert.doesNotMatch(workQuery, /editions\s*\(/);
assert.match(workQuery, /canonical_id/);
assert.match(workQuery, /book_series/);
assert.match(detectiveCatalogServer, /if \(ids.length && !stopExpansion\)/);
assert.match(detectiveCatalogServer, /if \(unhydratedIds.length && !stopExpansion\)/);
assert.match(detectiveCatalogServer, /editionReasons.add\('edition-hydration-skipped'\)/);
assert.match(detectiveCatalogServer, /workStatus: partialReasons.size/);
assert.match(detectiveCatalogServer, /editionStatus: editionReasons.size/);
assert.match(detectiveCatalogServer, /new Set\(\[\.\.\.partialReasons, \.\.\.editionReasons\]\)/);
console.log('Detective Hardcover work-first retrieval and independent phase guards passed.');

const { hardcoverIsbnForms, planHardcoverOwnedIsbns, isRequestedHardcoverEdition, HARDCOVER_OWNED_ISBN_LIMIT } = await import('../functions/src/seriesDetectiveHardcoverIsbns.js');
assert.deepEqual(hardcoverIsbnForms('0-306-40615-2'), ['0306406152', '9780306406157']);
assert.deepEqual(hardcoverIsbnForms('9780306406157'), ['9780306406157', '0306406152']);
assert.deepEqual(hardcoverIsbnForms('080442957x'), ['080442957X', '9780804429573']);
assert.deepEqual(hardcoverIsbnForms('9791234567896'), ['9791234567896']);
assert.deepEqual(hardcoverIsbnForms('0306406153'), ['0306406153']);
assert.deepEqual(hardcoverIsbnForms('not an ISBN'), []);
assert.deepEqual(hardcoverIsbnForms(null), []);
assert.deepEqual(planHardcoverOwnedIsbns(['0306406152', '9780306406157', null]), { isbns: ['0306406152', '9780306406157'], truncated: false });
assert.deepEqual(planHardcoverOwnedIsbns(undefined), { isbns: [], truncated: false });
const cappedIsbns = planHardcoverOwnedIsbns(Array.from({ length: 120 }, (_, i) => String(9790000000000 + i)));
assert.equal(cappedIsbns.isbns.length, HARDCOVER_OWNED_ISBN_LIMIT);
assert.equal(cappedIsbns.truncated, true);
const wantedIsbns = new Set(['0306406152']);
assert.equal(isRequestedHardcoverEdition({ book_id: 101, isbn_13: '9780306406157' }, new Set([101]), wantedIsbns), true);
assert.equal(isRequestedHardcoverEdition({ book_id: 102, isbn_13: '9780306406157' }, new Set([101]), wantedIsbns), false);
assert.equal(isRequestedHardcoverEdition({ book_id: 101, isbn_13: '9791234567896' }, new Set([101]), wantedIsbns), false);
assert.equal(isRequestedHardcoverEdition({ book_id: 101 }, new Set([101]), wantedIsbns), false);
assert.match(detectiveCatalogServer, /query SeriesDetectiveOwnedIsbnEditions/);
assert.match(detectiveCatalogServer, /book_id: \{ _in: \$ids \}, _or: \[\{ isbn_10: \{ _in: \$isbns \} \}, \{ isbn_13: \{ _in: \$isbns \} \}\]/);
assert.match(detectiveCatalogServer, /isRequestedHardcoverEdition\(edition, workIds, requested\)/);
assert.match(detectiveCatalogServer, /editionReasons.add\('owned-isbn-lookup-skipped'\)/);
assert.match(detectiveCatalogServer, /editionReasons.add\('owned-isbn-lookup-failed'\)/);
assert.match(detectiveEngineSource, /const relevantOwnedBooks = \[\.\.\.seriesBooks/);
assert.match(detectiveEngineSource, /ownedIsbns,/);
console.log('Detective Hardcover scoped exact ISBN evidence guards passed.');

const { allowHardcoverSample, planHardcoverSampleWorks, collectHardcoverSample, HARDCOVER_SAMPLE_WORK_LIMIT } = await import('../functions/src/seriesDetectiveHardcoverSample.js');
assert.equal(allowHardcoverSample(true, 'true', 'demo-inkbound'), true);
assert.equal(allowHardcoverSample(true, undefined, 'demo-inkbound'), false);
assert.equal(allowHardcoverSample(true, 'true', 'inkbound-app'), false);
assert.equal(allowHardcoverSample(false, 'true', 'demo-inkbound'), false);
assert.equal(allowHardcoverSample('true', 'true', 'demo-inkbound'), false);
assert.deepEqual(planHardcoverSampleWorks([4, 2, 4], [1, 2, 3, -1, NaN]), { ids: [4, 2, 1, 3], truncated: false });
const boundedSamplePlan = planHardcoverSampleWorks([999], Array.from({ length: 150 }, (_, i) => i + 1));
assert.equal(boundedSamplePlan.ids.length, HARDCOVER_SAMPLE_WORK_LIMIT);
assert.equal(boundedSamplePlan.ids[0], 999);
assert.equal(boundedSamplePlan.truncated, true);
const validSample = collectHardcoverSample([{ id: 4, editions: [{ id: 10, book_id: 4 }] }, { id: 2, editions: [] }], [4, 2]);
assert.deepEqual(validSample.editions, [{ id: 10, book_id: 4 }]);
assert.deepEqual(validSample.reasons, []);
assert.equal(validSample.sampledWorkCount, 2);
const invalidSample = collectHardcoverSample([
  { id: 4, editions: [{ id: 10, book_id: 4 }, { id: 11, book_id: 8 }, { id: 10, book_id: 4 }, { id: 12, book_id: 4 }] },
  { id: 7, editions: [{ id: 70, book_id: 7 }] },
  { id: 4, editions: [] },
], [4, 2]);
assert.deepEqual(invalidSample.editions, [{ id: 10, book_id: 4 }]);
assert.deepEqual(invalidSample.reasons, ['sample-edition-limit-exceeded', 'sample-unexpected-edition', 'sample-unexpected-work', 'sample-work-details-incomplete']);
assert.deepEqual(collectHardcoverSample(null, [4]).reasons, ['sample-response-shape', 'sample-work-details-incomplete']);
assert.match(detectiveCatalogServer, /if \(representativeMode\) \{/);
assert.match(detectiveCatalogServer, /editionReasons.add\('representative-editions-only'\)/);
assert.match(detectiveCatalogServer, /editions\(limit: \$editionLimit, order_by: \{ id: asc \}\)/);
assert.match(detectiveCatalogServer, /if \(representativeEditionExperiment && \(!expandSeries \|\| !allowHardcoverSample/);
assert.match(detectiveCatalogServer, /recoveredOwnedIsbnEditions \+= 1/);
assert.doesNotMatch(detectiveEngineSource, /representativeEditionExperiment/);
console.log('Detective Hardcover emulator-only representative edition experiment guards passed.');

const detectiveMutationSource = fs.readFileSync(path.join(ROOT, 'src/features/series/seriesDetectiveMutations.ts'), 'utf8');
const detectiveLookupSource = fs.readFileSync(path.join(ROOT, 'src/components/library/SeriesDetectiveBookLookup.tsx'), 'utf8');
const detectiveRosterSource = fs.readFileSync(path.join(ROOT, 'src/components/library/SeriesDetectiveRoster.tsx'), 'utf8');
assert.match(appSource, /planDetectiveSeriesUpdates\(booksRef.current, requests, readSeriesOverrides\(\)\)/);
assert.match(appSource, /commitCanonicalBooks\(plan.books\)/);
assert.match(detectiveMutationSource, /!canPersistDetectiveMembership\(candidate\)/);
assert.match(detectiveMutationSource, /resolveDetectiveOwnership\(candidate, books, overrides\)/);
assert.match(detectiveMutationSource, /existing\?\.source === 'manual'/);
assert.match(detectiveMutationSource, /verifiedDetectiveWritePosition\(candidate\)/);
assert.match(detectiveLookupSource, /const seriesBookIds = \[\.\.\.new Set\(\[currentBook\.id, \.\.\.scopedBooks\.map\(\(candidate\) => candidate\.id\)\]\)\]/);
assert.match(detectiveLookupSource, /findMissingSeriesBooks\([\s\S]*?controller\.signal,\s*seriesBookIds,/);
assert.match(detectiveEngineSource, /scopedSeriesBookIds\.has\(book\.id\)/);
assert.match(detectiveEngineSource, /authorReuse\.remember\(signal, book\.work\.author, match\.name, book\.id, \{[\s\S]*?authorCatalog: hardcoverAuthor,[\s\S]*?seedRecords: selectDetectiveSeedEvidence\(providerCandidates, book\)/);
assert.match(detectiveEngineSource, /assembleDetectiveCandidates\(seriesName, author, \[\.\.\.providerCandidates, \.\.\.seedRecords\], seriesBooks, overrides\)/);
assert.match(detectiveEngineSource, /hardcoverAuthorReuse\.take\(signal, author, seriesName, seriesBookIds \?\? \[\]\)/);
assert.match(detectiveEngineSource, /reusedHardcoverAuthor !== undefined\s*\? Promise\.resolve\(reusedHardcoverAuthor\)\s*:\s*searchSeriesDetectiveHardcover\(author\)/);
assert.match(detectiveLookupSource, /detail: \{ bookId: book.id, candidateRef: match.writeCandidate.candidateRef \}/);
assert.match(detectiveRosterSource, /candidateRef: entry.candidate!.candidateRef!/);
assert.match(detectiveRosterSource, /detail: \{ candidateRefs \}/);
assert.doesNotMatch(detectiveLookupSource, /candidate: match.writeCandidate/);
assert.doesNotMatch(detectiveRosterSource, /detail: \{ candidates \}|candidate: entry.candidate!/);
assert.match(appSource, /const candidates = resolveDetectiveAddReferences\(references\)/);
assert.match(appSource, /const requests = resolveDetectiveUpdateReferences\(referenceRequests\)/);
assert.doesNotMatch(appSource, /CustomEvent<\{ candidates: SeriesDetectiveCandidate\[\] \}>/);
assert.match(appSource, /clearDetectiveCandidateReferences\(\);[\s\S]*\}, \[ownerUid, isAuthReady\]\)/);
assert.match(detectiveEngineSource, /const detectiveCandidateRegistry = createDetectiveCandidateRegistry\(\)/);
assert.doesNotMatch(detectiveEngineSource, /export (?:const|let|var) detectiveCandidateRegistry/);
assert.match(detectiveEngineSource, /retainedCandidates.retain\(match.writeCandidate, book.id\)/);
// Keep the engine-to-registry wiring check; behavioral issuance tests in
// candidate-reference regressions exercise both sides of this projection.
assert.match(detectiveEngineSource, /projectDetectiveRosterCandidates\(discovered, retainedCandidates\.retain, choice\.kind === 'selected'\)/);
console.log('Detective existing-book mutation boundary guards passed.');


// Separate credentials for operational isolation, not additional account quota.
const ordinaryHardcoverServer = fs.readFileSync(path.join(ROOT, 'functions/src/bookSearch.ts'), 'utf8');
assert.match(detectiveCatalogServer, /defineSecret\('HARDCOVER_SERIES_DETECTIVE_API_TOKEN'\)/);
assert.match(detectiveCatalogServer, /const token = HARDCOVER_SERIES_DETECTIVE_API_TOKEN\.value\(\);/);
assert.match(detectiveCatalogServer, /secrets: \[HARDCOVER_SERIES_DETECTIVE_API_TOKEN\]/);
assert.doesNotMatch(detectiveCatalogServer, /\bHARDCOVER_API_TOKEN\b/);
assert.match(ordinaryHardcoverServer, /defineSecret\('HARDCOVER_API_TOKEN'\)/);
assert.doesNotMatch(ordinaryHardcoverServer, /HARDCOVER_SERIES_DETECTIVE_API_TOKEN/);
console.log('Detective dedicated Hardcover credential isolation guards passed.');


// Shared budget policy is deterministic and network-free. No production
// Firestore access or live Hardcover traffic in these regressions.
const { HardcoverQuotaError, hardcoverQuotaExperimentEnabled, hardcoverQuotaLocalHost,
  hardcoverOperationCost, reserveHardcoverQuotaState, readHardcoverQuotaState,
  recordHardcoverQuotaCooldown } = await import('../functions/src/hardcoverQuotaPolicy.js');
const quotaEnv = { HARDCOVER_QUOTA_EXPERIMENT: 'true', FUNCTIONS_EMULATOR: 'true', GCLOUD_PROJECT: 'demo-inkbound' };
assert.equal(hardcoverQuotaExperimentEnabled(quotaEnv), true);
assert.equal(hardcoverQuotaExperimentEnabled({ ...quotaEnv, GCLOUD_PROJECT: 'inkbound-app' }), false);
assert.equal(hardcoverQuotaExperimentEnabled({ ...quotaEnv, FUNCTIONS_EMULATOR: undefined }), false);
assert.equal(hardcoverQuotaExperimentEnabled({ ...quotaEnv, HARDCOVER_QUOTA_EXPERIMENT: undefined }), false);
assert.equal(hardcoverQuotaLocalHost('127.0.0.1:8080'), true);
assert.equal(hardcoverQuotaLocalHost('localhost:8080'), true);
assert.equal(hardcoverQuotaLocalHost('0.0.0.0:8080'), false);
assert.equal(hardcoverQuotaLocalHost(undefined), false);
assert.equal(hardcoverQuotaLocalHost('localhost.example:8080'), false);
const budgetDenied = { code: 'local-quota-exhausted' };
const budgetUnavailable = { code: 'quota-unavailable' };
const quotaNow = 200_000_000;
let quota = reserveHardcoverQuotaState(undefined, quotaNow, 'detective', 2);
quota = reserveHardcoverQuotaState(quota, quotaNow, 'detective', 2);
assert.throws(() => reserveHardcoverQuotaState(quota, quotaNow, 'detective', 1), budgetDenied);
quota = reserveHardcoverQuotaState(quota, quotaNow, 'search', 2);
assert.equal(quota.events.reduce((total, event) => total + event.cost, 0), 6);
assert.throws(() => reserveHardcoverQuotaState(quota, quotaNow, 'search', 1), budgetDenied);
assert.throws(() => reserveHardcoverQuotaState(quota, quotaNow + 1000, 'search', 1), budgetDenied);
assert.equal(reserveHardcoverQuotaState(quota, quotaNow + 2000, 'search', 1).events.length, 4);
const minuteFixture = { ...readHardcoverQuotaState(undefined, quotaNow), events: Array.from({ length: 10 }, (_, i) => ({ at: quotaNow - (i + 1) * 2000, lane: 'detective', cost: 2 })) };
assert.throws(() => reserveHardcoverQuotaState(minuteFixture, quotaNow, 'detective', 1), budgetDenied);
assert.equal(reserveHardcoverQuotaState(minuteFixture, quotaNow, 'search', 2).events.length, 11);
const totalMinuteFixture = { ...minuteFixture, events: Array.from({ length: 45 }, () => ({ at: quotaNow - 2000, lane: 'search', cost: 1 })) };
assert.throws(() => reserveHardcoverQuotaState(totalMinuteFixture, quotaNow, 'search', 1), budgetDenied);
const dailyFixture = { ...minuteFixture, events: Array.from({ length: 1000 }, () => ({ at: quotaNow - 120_000, lane: 'detective', cost: 1 })) };
assert.throws(() => reserveHardcoverQuotaState(dailyFixture, quotaNow, 'detective', 1), budgetDenied);
assert.equal(reserveHardcoverQuotaState(dailyFixture, quotaNow, 'search', 1).events.length, 1001);
const totalDailyFixture = { ...minuteFixture, events: Array.from({ length: 4000 }, () => ({ at: quotaNow - 120_000, lane: 'search', cost: 1 })) };
assert.throws(() => reserveHardcoverQuotaState(totalDailyFixture, quotaNow, 'search', 1), budgetDenied);
assert.equal(reserveHardcoverQuotaState(totalDailyFixture, quotaNow + 86_400_000, 'search', 1).events.length, 1);
assert.throws(() => reserveHardcoverQuotaState({}, quotaNow, 'search', 1), budgetUnavailable);
assert.throws(() => reserveHardcoverQuotaState(null, quotaNow, 'search', 1), budgetUnavailable);
assert.throws(() => reserveHardcoverQuotaState(quota, quotaNow - 1, 'search', 1), budgetUnavailable);
assert.throws(() => reserveHardcoverQuotaState(quota, quotaNow, 'search', 0), budgetUnavailable);
const sharedCooldown = recordHardcoverQuotaCooldown(quota, quotaNow, quotaNow + 120_000);
assert.throws(() => reserveHardcoverQuotaState(sharedCooldown, quotaNow + 60_000, 'search', 1), budgetDenied);
assert.throws(() => reserveHardcoverQuotaState(sharedCooldown, quotaNow + 60_000, 'detective', 1), budgetDenied);
assert.equal(recordHardcoverQuotaCooldown(sharedCooldown, quotaNow + 1000, quotaNow + 10_000).cooldownUntil, quotaNow + 120_000);
assert.equal(reserveHardcoverQuotaState(sharedCooldown, quotaNow + 120_000, 'detective', 1).events.length, 4);
assert.equal(hardcoverFailureCode(new HardcoverQuotaError('local-quota-exhausted')), 'local-quota-exhausted');
assert.equal(hardcoverFailureCode(new HardcoverQuotaError('quota-unavailable')), 'quota-unavailable');
assert.deepEqual(hardcoverResultStatus(['initial-edition-limit', 'local-quota-exhausted'], 3), { providerStatus: 'partial', providerErrorCode: 'local-quota-exhausted' });
assert.deepEqual(hardcoverResultStatus(['local-quota-exhausted'], 0), { providerStatus: 'rate-limited', providerErrorCode: 'local-quota-exhausted' });
assert.deepEqual(hardcoverResultStatus(['quota-unavailable'], 0), { providerStatus: 'unavailable', providerErrorCode: 'quota-unavailable' });

// The current named templates all select object-valued root fields. Count
// root selection blocks (ignore argument input objects) to audit the fixed
// operation cost table. This is not a general GraphQL parser.
const rootBlocks = (query: string) => {
  let braces = 0, parens = 0, roots = 0;
  for (const char of query) {
    if (char === '(') parens++;
    else if (char === ')') parens--;
    else if (!parens && char === '{') { if (braces === 1) roots++; braces++; }
    else if (!parens && char === '}') braces--;
  }
  return roots;
};
const quotaTemplates = (source: string) => [...source.matchAll(/`(query\s+[A-Za-z_][A-Za-z_0-9]*\s*\([\s\S]*?)`/g)].map((match) => match[1]);
const searchTemplates = quotaTemplates(ordinaryHardcoverServer);
const detectiveTemplates = [...quotaTemplates(detectiveCatalogServer), HARDCOVER_ROSTER_QUERY];
assert.equal(searchTemplates.length, 5);
assert.equal(detectiveTemplates.length, 8);
for (const query of searchTemplates) assert.equal(hardcoverOperationCost('search', query), rootBlocks(query));
for (const query of detectiveTemplates) assert.equal(hardcoverOperationCost('detective', query), rootBlocks(query));
assert.throws(() => hardcoverOperationCost('search', 'query Unknown($id: Int!) { books { id } }'), budgetUnavailable);
assert.throws(() => hardcoverOperationCost('search', HARDCOVER_ROSTER_QUERY), budgetUnavailable);
const quotaAdapter = fs.readFileSync(path.join(ROOT, 'functions/src/hardcoverQuotaExperiment.ts'), 'utf8');
assert.match(quotaAdapter, /if \(!hardcoverQuotaExperimentEnabled\(process.env\)\) return;/);
assert.match(quotaAdapter, /hardcoverQuotaLocalHost\(process.env.FIRESTORE_EMULATOR_HOST\)/);
assert.match(quotaAdapter, /runTransaction\(async \(transaction\) =>/);
assert.doesNotMatch(quotaAdapter, /\bfetch\(/);
assert.doesNotMatch(ordinaryHardcoverServer, /hardcoverQuotaExperiment|reserveHardcoverBudget|recordSharedHardcoverCooldown/,
  'Protected ordinary Search must not import or invoke Detective quota infrastructure.');
assert.match(ordinaryHardcoverServer, /if \(response\.status === 429\) hardcoverRateLimitUntil = Date\.now\(\) \+ HARDCOVER_RATE_LIMIT_COOLDOWN_MS/);
assert.match(detectiveCatalogServer, /scope\.assertOpen\(\);\s*if \(scope\.requestCount >= DETECTIVE_SERVER_REQUEST_LIMITS\.hardcover\) \{\s*throw new DetectiveServerScopeError\('request-limit-exceeded'\);\s*\}\s*await reserveHardcoverBudget\('detective', query\);\s*scope\.assertOpen\(\);\s*const response = await scope\.fetch\(HARDCOVER_ENDPOINT/);
assert.match(detectiveCatalogServer, /await recordSharedHardcoverCooldown\(limited.retryAt\)/);
console.log('Hardcover emulator-only shared quota policy and reservation boundary guards passed.');


// Publication years must come from provider evidence, never the current date.
// Keep the established numeric unknown sentinel rather than changing the
// protected catalog or persisted library schema.
const { detectiveKnownPublicationYear } = await import('../functions/src/seriesDetectivePublicationYear.js');
assert.equal(detectiveKnownPublicationYear(), 0);
assert.equal(detectiveKnownPublicationYear(undefined, null, NaN, 0), 0);
assert.equal(detectiveKnownPublicationYear(-1, Infinity, 2020.5, 10000, '2020'), 0);
assert.equal(detectiveKnownPublicationYear(NaN, 1998, 2002), 1998);
assert.equal(detectiveKnownPublicationYear(2024, 1998), 2024);
assert.equal(detectiveKnownPublicationYear(Number('2018-04-12'.slice(0, 4))), 2018);
assert.equal((detectiveCatalogServer.match(/publicationYear: detectiveKnownPublicationYear\(/g) ?? []).length, 7);
assert.doesNotMatch(detectiveCatalogServer, /new Date\(\)\.getFullYear\(\)/);
assert.match(appSource, /const created = createBookFromSearchEdition\(/);

// Exercise the same canonical book-creation mapper used by App's bulk-add
// handler, rather than relying on the unused Detective-specific mapper.
const { createBookFromSearchEdition } = await import('../src/features/book-search/mapping/bookSearchMapper.js');
for (const source of ['hardcover', 'penguin-random-house'] as const) {
  for (const providerYear of [undefined, 1998]) {
    const edition = {
      source, externalEditionId: 'date-fixture', title: 'Fixture Novel',
      authors: ['Fixture Author'], genres: [], format: 'paperback' as const,
      specialFeatures: [], publicationYear: detectiveKnownPublicationYear(providerYear),
      publicationDate: providerYear === undefined ? undefined : '1998-05-10',
    };
    const work = { key: source + ':date-fixture', title: edition.title,
      authors: edition.authors, genres: [], editions: [edition] };
    const saved = createBookFromSearchEdition({ work, edition, status: 'tbr' });
    assert.equal(saved.work.publicationYear, providerYear ?? 0);
    assert.equal(saved.editions[0].publicationDate, edition.publicationDate);
    assert.equal(JSON.parse(JSON.stringify(saved)).work.publicationYear, providerYear ?? 0);
  }
}
console.log('Detective unknown publication year and canonical save-mapper regressions passed.');


// Server-side provider calls must stop independently of the client callable
// deadline. Every external request in the Detective backend uses the scope.
const serverCatalogSource = fs.readFileSync(path.join(ROOT, 'functions/src/seriesDetectiveCatalog.ts'), 'utf8');
const serverScopeSource = fs.readFileSync(path.join(ROOT, 'functions/src/seriesDetectiveServerScope.ts'), 'utf8');
const clientScopeSource = fs.readFileSync(path.join(ROOT, 'src/features/series/seriesDetectiveRequestScope.ts'), 'utf8');
assert.doesNotMatch(serverCatalogSource, /(?<![\w.])fetch\s*\(/,
  'Detective server catalog contains an upstream fetch outside the bounded request scope.');
assert.equal((serverCatalogSource.match(/scope\.fetch\(/g) ?? []).length, 5);
assert.doesNotMatch(serverCatalogSource, /Promise\.all\(records\.map/,
  'PRH work detail enrichment must remain concurrency-bounded.');
assert.equal((serverCatalogSource.match(/timeoutSeconds: DETECTIVE_SERVER_CALLABLE_TIMEOUT_SECONDS/g) ?? []).length, 3);
assert.match(serverCatalogSource, /scope\.assertOpen\(\);\s*if \(scope\.requestCount >= DETECTIVE_SERVER_REQUEST_LIMITS\.hardcover\)/);
assert.match(serverCatalogSource, /scope\.fetch\(HARDCOVER_ENDPOINT/);
assert.match(serverCatalogSource, /scope\.fetch\([^)]*GOOGLE_BOOKS_ENDPOINT/);
assert.match(serverCatalogSource, /scope\.fetch\(url\)/);
assert.match(serverCatalogSource, /mapDetectiveWithConcurrency\(rawItems, 4/);
assert.match(serverCatalogSource, /mapDetectiveWithConcurrency\(records, 2/);
assert.match(serverCatalogSource, /prioritizedRecords\.values\(\)\]\.slice\(0, 16\)/);
assert.match(serverCatalogSource, /seriesWorkRecords\.set\(key, record\)/);
assert.match(serverCatalogSource, /rows: 100, returnEmptyLists: true/);
assert.match(serverCatalogSource, /const titles = allTitles\.slice\(0, 100\)/);
assert.match(serverCatalogSource, /await scope\.sleep\(200 \* \(attempt \+ 1\)\)/);
assert.match(serverScopeSource, /DETECTIVE_SERVER_DEADLINE_MS = 9_000/);
assert.match(serverScopeSource, /DETECTIVE_UPSTREAM_REQUEST_TIMEOUT_MS = 3_500/);
assert.match(serverScopeSource, /DETECTIVE_SERVER_CALLABLE_TIMEOUT_SECONDS = 15/);
assert.match(serverScopeSource, /request-limit-exceeded/);
assert.match(serverScopeSource, /controller\.abort\(\)/);
assert.match(clientScopeSource, /DETECTIVE_DISCOVERY_DEADLINE_MS = 12000/);
assert.match(clientScopeSource, /Firebase callable requests may continue remotely after the client\s*(?:\*\s*)?stops waiting/);
console.log('Detective server deadlines, upstream cancellation, request budgets and bounded fan-out boundary guards passed.');
