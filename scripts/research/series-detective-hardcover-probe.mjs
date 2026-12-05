// Isolated read-only research harness. Not imported by the application.
// Node 20+. Set HARDCOVER_API_TOKEN in the local process environment.
// No secrets, personal records, response headers, or raw error text are emitted.
// Benchmark examples are test inputs only, never runtime matching exceptions.
import assert from 'node:assert/strict';

const endpoint = 'https://api.hardcover.app/v1/graphql';
const benchmark = [
  { series: 'Dream Harbor', title: 'The Christmas Tree Farm', author: 'Laurie Gilmore' },
  { series: 'A Twisted Tale', title: "Conceal, Don't Feel", author: 'Jen Calonita' },
  { series: 'Wellard Asylum', title: 'Sour', author: 'Ab Cynthe' },
  { series: 'Hades x Persephone', title: 'A Touch of Ruin', author: 'Scarlett St. Clair' },
  { series: 'Grant County', title: 'Kisscut', author: 'Karin Slaughter' },
  { series: 'Will Trent', title: 'Triptych', author: 'Karin Slaughter' },
  { series: 'The Shining', title: 'The Shining', author: 'Stephen King' },
];
const queries = {
  oldTitle: 'query ProbeOldTitle($value: String!) { books(where: {title: {_ilike: $value}}, limit: 1) { id } }',
  oldSeries: 'query ProbeOldSeries($value: String!) { series(where: {name: {_ilike: $value}}, limit: 1) { id } }',
  search: 'query ProbeSearch($q: String!) { search(query: $q, query_type: "Book", per_page: 40, page: 1) { results } }',
  details: 'query ProbeDetails($ids: [Int!]!) { books(where: {id: {_in: $ids}}, limit: 40) { id title canonical_id contributions { author { name } } book_series { position series { id name } } } }',
  roster: 'query ProbeRoster($id: Int!, $offset: Int!, $limit: Int!) { series(where: {id: {_eq: $id}}, limit: 1) { id name books_count book_series(limit: $limit, offset: $offset, order_by: [{position: asc_nulls_last}, {book: {id: asc}}], where: {book: {canonical_id: {_is_null: true}, is_partial_book: {_eq: false}}, compilation: {_eq: false}}) { position book { id title contributions { author { name } } } } } }',
};
const maxRequests = 65;
const pageSize = 100;
const maxPages = 3;
const maxSeriesPerAnchor = 3;
function normalize(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

// Match the supported response shapes in functions/src/bookSearch.ts.
// Record only shape/count diagnostics and public catalog IDs, not raw payloads.
function parseSearch(value) {
  const shape = [];
  if (typeof value === 'string') {
    shape.push('json-string');
    try { value = JSON.parse(value); } catch { return { documents: [], shape: [...shape, 'invalid-json'], recognized: false }; }
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.hits)) {
    shape.push('hits-object');
    value = value.hits;
  }
  if (!Array.isArray(value)) return { documents: [], shape: [...shape, value === null ? 'null' : typeof value], recognized: false };
  shape.push('array');
  return { documents: value.map(x => x?.document ?? x).filter(x => x && typeof x === 'object'), shape, recognized: true, rawCount: value.length };
}

function authors(book) {
  return (book?.contributions ?? []).map(x => x?.author?.name).filter(x => typeof x === 'string');
}

function cleanBook(book) {
  return { id: book.id, title: book.title, authors: authors(book), canonicalId: book.canonical_id ?? null };
}

async function probeCase(input, call) {
  const result = { input, status: 'unknown', seedCandidates: [], rosters: [] };
  const search = await call('search', { q: `${input.title} ${input.author}` });
  if (!search.ok) return { ...result, status: 'search-failed' };
  const decoded = parseSearch(search.data?.search?.results);
  const ids = [...new Set(decoded.documents.map(x => Number(x.id)).filter(x => Number.isSafeInteger(x) && x > 0))].slice(0, 40);
  result.searchDecode = { shape: decoded.shape, recognized: decoded.recognized, rawCount: decoded.rawCount ?? null, documentCount: decoded.documents.length, validIdCount: ids.length };
  result.searchIds = ids;
  if (!decoded.recognized) return { ...result, status: 'unrecognized-search-shape' };
  if (!ids.length) return { ...result, status: decoded.rawCount === 0 ? 'empty-search-results' : 'no-search-ids' };
  const detail = await call('details', { ids });
  if (!detail.ok || !Array.isArray(detail.data?.books)) return { ...result, status: 'details-failed' };
  const seeds = detail.data.books.filter(b => b.canonical_id == null && normalize(b.title) === normalize(input.title) && authors(b).some(a => normalize(a) === normalize(input.author)));
  result.seedCandidates = seeds.map(b => ({ ...cleanBook(b), memberships: (b.book_series ?? []).map(m => ({ seriesId: m.series?.id, seriesName: m.series?.name, position: m.position ?? null })) }));
  if (seeds.length !== 1) return { ...result, status: seeds.length ? 'ambiguous-seed' : 'seed-not-resolved' };
  const memberships = seeds[0].book_series ?? [];
  const seriesIds = [...new Set(memberships.map(m => Number(m.series?.id)).filter(x => Number.isSafeInteger(x) && x > 0))];
  result.unqueriedSeriesIds = seriesIds.slice(maxSeriesPerAnchor);
  if (!seriesIds.length) return { ...result, status: 'no-explicit-membership' };
  for (const id of seriesIds.slice(0, maxSeriesPerAnchor)) {
    const roster = { seriesId: id, status: 'unknown', members: [], pages: 0, completeness: 'unknown' };
    const seen = new Set();
    for (let page = 0; page < maxPages; page++) {
      const response = await call('roster', { id, offset: page * pageSize, limit: pageSize });
      const series = response.data?.series?.find(s => Number(s.id) === id);
      if (!response.ok || !series || !Array.isArray(series.book_series)) { roster.status = 'failed-or-partial'; break; }
      roster.seriesName = series.name;
      roster.providerReportedBooksCount = series.books_count;
      roster.pages++;
      for (const m of series.book_series) {
        if (!m.book?.id) continue;
        const key = String(m.book.id) + ':' + String(m.position ?? '');
        if (seen.has(key)) { roster.duplicateRows = (roster.duplicateRows ?? 0) + 1; continue; }
        seen.add(key);
        roster.members.push({ ...cleanBook(m.book), position: m.position ?? null });
      }
      if (series.book_series.length < pageSize) { roster.status = 'pages-exhausted'; break; }
      roster.status = 'page-cap-reached';
    }
    roster.anchorPresent = roster.members.some(m => Number(m.id) === Number(seeds[0].id));
    result.rosters.push(roster);
  }
  return { ...result, status: 'roster-probes-returned' };
}

async function selfTest() {
  const seed = { id: 1, title: 'Test Book', contributions: [{ author: { name: 'Test Author' } }], book_series: [{ position: 1, series: { id: 5, name: 'A' } }, { position: 7, series: { id: 6, name: 'B' } }] };
  const input = { series: 'A', title: 'Test Book', author: 'Test Author' };
  const calls = [];
  const mock = async (op, vars) => {
    calls.push({ op, vars });
    if (op === 'search') return { ok: true, data: { search: { results: JSON.stringify([{ document: { id: 1 } }]) } } };
    if (op === 'details') return { ok: true, data: { books: [seed] } };
    return { ok: true, data: { series: [{ id: vars.id, name: vars.id === 5 ? 'A' : 'B', book_series: [{ book: seed, position: vars.id === 5 ? 1 : 7 }] }] } };
  };
  const good = await probeCase(input, mock);
  assert.equal(good.rosters.length, 2);
  assert.equal(good.rosters[0].completeness, 'unknown');
  assert.equal(good.rosters[1].members[0].position, 7);
  assert.equal(good.rosters[0].anchorPresent, true);
  assert.equal(good.rosters[0].status, 'pages-exhausted');
  const ambiguous = await probeCase(input, async (op, v) => op === 'details' ? { ok: true, data: { books: [seed, { ...seed, id: 2 }] } } : mock(op, v));
  assert.equal(ambiguous.status, 'ambiguous-seed');
  assert.equal(ambiguous.rosters.length, 0);
  const failed = await probeCase(input, async (op, v) => op === 'roster' ? { ok: false } : mock(op, v));
  assert.equal(failed.rosters[0].status, 'failed-or-partial');
  assert.equal(failed.rosters[0].completeness, 'unknown');
  const paged = await probeCase(input, async (op, v) => op === 'roster' ? { ok: true, data: { series: [{ id: v.id, book_series: v.offset === 0 ? Array.from({length: pageSize}, (_,i) => ({book:{...seed,id:i+1},position:i+1})) : [{book:{...seed,id:101},position:101}] }] } } : mock(op,v));
  assert.equal(paged.rosters[0].pages, 2);
  assert.equal(paged.rosters[0].members.length, 101);
  assert.equal(paged.rosters[0].completeness, 'unknown');
  const wrapped = await probeCase(input, async (op, v) => op === 'search' ? { ok: true, data: { search: { results: JSON.stringify({ hits: [{ document: { id: 1 } }] }) } } } : mock(op,v));
  assert.deepEqual(wrapped.searchIds, [1]);
  assert.deepEqual(wrapped.searchDecode.shape, ['json-string', 'hits-object', 'array']);
  assert.equal(wrapped.rosters.length, 2);
  assert.equal(parseSearch({ hits: [{ document: { id: 2 } }] }).documents[0].id, 2);
  const unknown = await probeCase(input, async () => ({ ok: true, data: { search: { results: { unexpected: [] } } } }));
  assert.equal(unknown.status, 'unrecognized-search-shape');
  const empty = await probeCase(input, async () => ({ ok: true, data: { search: { results: { hits: [] } } } }));
  assert.equal(empty.status, 'empty-search-results');
  return '18 assertions passed';
}

async function main() {
  if (process.argv.includes('--self-test')) {
    console.log(await selfTest());
    return;
  }
  const token = process.env.HARDCOVER_API_TOKEN?.trim();
  if (!token) { console.error('HARDCOVER_API_TOKEN is missing; no requests sent.'); process.exitCode = 1; return; }
  const requestLog = [];
  let lastStart = 0;
  let stopReason = null;
  const call = async (op, variables) => {
    if (requestLog.length >= maxRequests && !stopReason) stopReason = 'request-cap';
    if (stopReason) return { ok: false, status: stopReason };
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 1100 - (Date.now() - lastStart))));
    lastStart = Date.now();
    const started = lastStart;
    let record;
    let data;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: /^Bearer /i.test(token) ? token : 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: queries[op], variables }),
        signal: AbortSignal.timeout(30000),
        redirect: 'error',
      });
      const payload = await response.json().catch(() => null);
      const errors = Array.isArray(payload?.errors) ? payload.errors : [];
      const operatorRejected = errors.some(e => /_ilike/i.test(String(e?.message ?? '')));
      record = { op, http: response.status, ok: response.ok && errors.length === 0 && !!payload?.data, graphqlErrors: errors.length, operatorRejected };
      if ([401, 403, 429].includes(response.status)) stopReason = 'auth-or-rate-limit';
      if (record.ok) data = payload.data;
    } catch (error) {
      record = { op, ok: false, category: error?.name === 'TimeoutError' ? 'timeout' : 'transport-failure' };
    }
    record.elapsedMs = Date.now() - started;
    record.variables = variables; // Public benchmark terms, IDs and page offsets only.
    requestLog.push(record);
    return { ...record, data };
  };
  // Legacy queries were investigated separately; do not repeat forbidden operations.
  const legacyQueries = { status: 'skipped', reason: 'Legacy query returned HTTP 403; supported search independently returned HTTP 200.' };
  const cases = [];
  for (const input of benchmark) {
    if (stopReason) break;
    cases.push(await probeCase(input, call));
  }
  console.log(JSON.stringify({ schema: 1, retrievedAt: new Date().toISOString(), provider: 'Hardcover', baseline: 'e656a896aeca23e891d9cc59883dc757e7a7be46', limits: {maxRequests, pageSize, maxPages, maxSeriesPerAnchor}, legacyQueries, cases, requestLog, stopReason, note: 'Read-only catalog assertions, not verified work identities, complete series, or library missing-book decisions. No reader data queried.' }, null, 2));
  if (stopReason) process.exitCode = 2;
}
main().catch(() => { console.error('Probe failed unexpectedly; no raw exception or credentials emitted.'); process.exitCode = 1; });
