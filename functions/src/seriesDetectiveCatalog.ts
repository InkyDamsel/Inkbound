import { defineSecret } from 'firebase-functions/params';
import { createDetectiveServerScope, DETECTIVE_SERVER_CALLABLE_TIMEOUT_SECONDS, DETECTIVE_SERVER_REQUEST_LIMITS, DetectiveServerScopeError, detectiveServerScopeErrorCode, mapDetectiveWithConcurrency, type DetectiveServerScope } from './seriesDetectiveServerScope.js';
import { detectiveKnownPublicationYear } from './seriesDetectivePublicationYear.js';
import { reserveHardcoverBudget, recordSharedHardcoverCooldown } from './hardcoverQuotaExperiment.js';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { decodeHardcoverSearch, normalizeHardcoverSeries, selectAnchoredHardcoverSeries, HARDCOVER_ANCHOR_LIMIT, HARDCOVER_ROSTER_PAGE_SIZE, HARDCOVER_ROSTER_PAGE_LIMIT, HARDCOVER_ROSTER_QUERY, type HardcoverAnchor } from './seriesDetectiveHardcoverRetrieval.js';

import { createHardcoverCooldown, hardcoverFailureCode, hardcoverResultStatus, hardcoverShouldStop, hardcoverIsRateLimit } from './seriesDetectiveHardcoverDiagnostics.js';

import { planHardcoverOwnedIsbns, isRequestedHardcoverEdition, HARDCOVER_OWNED_ISBN_RESULT_LIMIT } from './seriesDetectiveHardcoverIsbns.js';

import { allowHardcoverSample, planHardcoverSampleWorks, collectHardcoverSample, HARDCOVER_SAMPLE_EDITION_LIMIT, HARDCOVER_SAMPLE_WORK_LIMIT } from './seriesDetectiveHardcoverSample.js';

const hardcoverCooldown = createHardcoverCooldown();
const HARDCOVER_SERIES_DETECTIVE_API_TOKEN = defineSecret('HARDCOVER_SERIES_DETECTIVE_API_TOKEN');
const GOOGLE_BOOKS_API_KEY = defineSecret('GOOGLE_BOOKS_API_KEY');
const PENGUIN_RANDOM_HOUSE_API_KEY = defineSecret('PENGUIN_RANDOM_HOUSE_API_KEY');
const HARDCOVER_ENDPOINT = 'https://api.hardcover.app/v1/graphql';
const GOOGLE_BOOKS_ENDPOINT = 'https://www.googleapis.com/books/v1/volumes';
const PRH_ENDPOINT = 'https://api.penguinrandomhouse.com/resources/v2/title/domains/PRH.US';
const ENFORCE_APP_CHECK = process.env.FUNCTIONS_EMULATOR !== 'true';

interface GoogleBibliographicSeriesInfo {
  name: string;
  position?: number;
  explicit?: boolean;
}

const GOOGLE_DETECTIVE_DETAIL_LIMIT = 14;
const GOOGLE_BIBLIOGRAPHIC_SERIES_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const GOOGLE_BIBLIOGRAPHIC_SERIES_CACHE_MAX = 1000;
const googleBibliographicSeriesCache = new Map<
  string,
  { expiresAt: number; value: GoogleBibliographicSeriesInfo | null }
>();

const decodeGoogleBooksHtml = (value: string): string =>
  value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ');

const stripGoogleBooksHtml = (value: string): string =>
  decodeGoogleBooksHtml(value.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();

const readGoogleBibliographicSeriesCache = (
  volumeId: string,
): GoogleBibliographicSeriesInfo | null | undefined => {
  const cached = googleBibliographicSeriesCache.get(volumeId);
  if (!cached) return undefined;
  if (cached.expiresAt <= Date.now()) {
    googleBibliographicSeriesCache.delete(volumeId);
    return undefined;
  }
  return cached.value;
};

const writeGoogleBibliographicSeriesCache = (
  volumeId: string,
  value: GoogleBibliographicSeriesInfo | null,
) => {
  googleBibliographicSeriesCache.set(volumeId, {
    expiresAt: Date.now() + GOOGLE_BIBLIOGRAPHIC_SERIES_CACHE_TTL_MS,
    value,
  });
  while (googleBibliographicSeriesCache.size > GOOGLE_BIBLIOGRAPHIC_SERIES_CACHE_MAX) {
    const oldestKey = googleBibliographicSeriesCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    googleBibliographicSeriesCache.delete(oldestKey);
  }
};

const parseGoogleBooksBibliographicSeries = (
  html: string,
  authors: string[],
): GoogleBibliographicSeriesInfo | null => {
  const titleCell = html.match(/<td[^>]*>\s*Title\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i)?.[1];
  if (!titleCell) return null;

  const lines = stripGoogleBooksHtml(titleCell)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;

  const normalizedAuthors = authors
    .map((author) => author.trim().toLocaleLowerCase())
    .filter(Boolean);

  for (const rawLine of lines.slice(1)) {
    let line = rawLine.trim();
    const lower = line.toLocaleLowerCase();
    for (const author of normalizedAuthors) {
      const suffix = ', ' + author;
      if (lower.endsWith(suffix)) line = line.slice(0, -suffix.length).trim();
    }

    const numberedOfSeries = line.match(
      /^(?:Book|Volume|Vol\.?|Part)\s+(\d+(?:\.\d+)?)\s+of\s+(.+)$/i,
    );
    if (numberedOfSeries) {
      const position = Number(numberedOfSeries[1]);
      const name = numberedOfSeries[2].trim();
      if (name) return { name, ...(Number.isFinite(position) ? { position } : {}), explicit: true };
    }

    const seriesThenNumbered = line.match(
      /^(.+?)(?:,|\s+-)?\s*(?:Book|Volume|Vol\.?|Part)\s+(\d+(?:\.\d+)?)$/i,
    );
    if (seriesThenNumbered) {
      const name = seriesThenNumbered[1].trim();
      const position = Number(seriesThenNumbered[2]);
      if (name) return { name, ...(Number.isFinite(position) ? { position } : {}), explicit: true };
    }

    const seriesThenNumber = line.match(/^(.+?)\s+#\s*(\d+(?:\.\d+)?)$/i);
    if (seriesThenNumber) {
      const name = seriesThenNumber[1].trim();
      const position = Number(seriesThenNumber[2]);
      if (name) return { name, ...(Number.isFinite(position) ? { position } : {}), explicit: true };
    }

    // Preserve a plain bibliographic series label as weak evidence only.
    // The client admission gate must corroborate it against the requested
    // series and author before it can be surfaced.
    if (
      line.length >= 3
      && line.length <= 100
      && !/^(?:edition|volume|part|translated|illustrated|revised)\b/i.test(line)
    ) {
      return { name: line, explicit: false };
    }
  }

  return null;
};

async function fetchGoogleBooksBibliographicSeries(
  volumeId: string,
  authors: string[],
  scope: DetectiveServerScope,
  onFailure: (error: unknown) => void,
): Promise<GoogleBibliographicSeriesInfo | null> {
  const cached = readGoogleBibliographicSeriesCache(volumeId);
  if (cached !== undefined) return cached;

  try {
    const response = await scope.fetch(
      'https://books.google.com/books?id=' + encodeURIComponent(volumeId),
    );
    if (!response.ok) {
      onFailure(new Error(`Google Books bibliographic lookup returned ${response.status}.`));
      writeGoogleBibliographicSeriesCache(volumeId, null);
      return null;
    }
    const value = parseGoogleBooksBibliographicSeries(await response.text(), authors);
    writeGoogleBibliographicSeriesCache(volumeId, value);
    return value;
  } catch (error) {
    onFailure(error);
    console.warn('Series Detective Google bibliographic lookup unavailable.', { code: detectiveServerScopeErrorCode(error) ?? 'upstream-failure' });
    return null;
  }
}



interface SearchResult {
  id?: number | string;
  title?: string;
  subtitle?: string;
  author_names?: string[];
  authors?: Array<{ name?: string }> | string[];
  image?: { url?: string } | string;
  image_url?: string;
  pages?: number;
  release_year?: number;
  description?: string;
  slug?: string;
}

interface HardcoverSeriesMembership {
  position?: number;
  series?: { id?: number | string; name?: string };
  book?: HardcoverBook;
}

interface HardcoverBook {
  id?: number | string;
  canonical_id?: number | string | null;
  title?: string;
  subtitle?: string;
  description?: string;
  release_year?: number;
  image?: { url?: string };
  contributions?: Array<{ author?: { name?: string } }>;
  book_series?: HardcoverSeriesMembership[];
}

interface HardcoverSeries {
  id?: number | string;
  name?: string;
  book_series?: HardcoverSeriesMembership[];
}

interface HardcoverEdition {
  id?: number | string;
  book_id?: number | string;
  title?: string;
  pages?: number;
  isbn_10?: string;
  isbn_13?: string;
  release_date?: string;
  edition_format?: string;
  image?: { url?: string };
  publisher?: { name?: string };
  book?: HardcoverBook;
}

interface NormalizedHardcoverEdition {
  source: 'hardcover' | 'penguin-random-house';
  externalEditionId: string;
  title: string;
  subtitle?: string;
  authors: string[];
  publisherSummary?: string;
  genres: string[];
  publisher?: string;
  publicationDate?: string;
  publicationYear: number;
  language?: string;
  format: 'hardcover' | 'paperback' | 'ebook' | 'audiobook';
  isbn10?: string;
  isbn13?: string;
  asin?: string;
  pageCount?: number;
  coverUrl?: string;
  editionName?: string;
  binding?: string;
  specialFeatures: string[];
  seriesName?: string;
  seriesOrder?: number;
  seriesMemberships?: Array<{ name: string; position?: number; provider: 'hardcover'; externalSeriesId?: string }>;
}

interface NormalizedHardcoverGroup {
  key: string;
  title: string;
  subtitle?: string;
  authors: string[];
  publisherSummary?: string;
  genres: string[];
  editions: NormalizedHardcoverEdition[];
}

const normalizeFormat = (value?: string): 'hardcover' | 'paperback' | 'ebook' | 'audiobook' => {
  const normalized = value?.toLowerCase() ?? '';
  if (normalized.includes('audio')) return 'audiobook';
  if (normalized.includes('ebook') || normalized.includes('digital') || normalized.includes('kindle')) return 'ebook';
  if (normalized.includes('paper')) return 'paperback';
  return 'hardcover';
};

const imageUrl = (value?: SearchResult['image']): string | undefined =>
  typeof value === 'string' ? value : value?.url;

const authorNames = (result: SearchResult): string[] => {
  if (result.author_names?.length) return result.author_names.filter(Boolean);
  if (Array.isArray(result.authors)) {
    return result.authors
      .map((author) => typeof author === 'string' ? author : author?.name ?? '')
      .filter(Boolean);
  }
  return ['Unknown author'];
};

const hardcoverBookAuthors = (book?: HardcoverBook, fallback: string[] = []): string[] => {
  const authors = book?.contributions
    ?.map((contribution) => contribution.author?.name?.trim())
    .filter((name): name is string => Boolean(name)) ?? [];
  return authors.length ? authors : fallback.length ? fallback : ['Unknown author'];
};

async function hardcoverGraphql<T>(
  scope: DetectiveServerScope,
  token: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  hardcoverCooldown.assertAvailable();
  scope.assertOpen();
  if (scope.requestCount >= DETECTIVE_SERVER_REQUEST_LIMITS.hardcover) {
    throw new DetectiveServerScopeError('request-limit-exceeded');
  }
  await reserveHardcoverBudget('detective', query);
  scope.assertOpen();
  const response = await scope.fetch(HARDCOVER_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  });
  if (response.status === 429) {
    const limited = hardcoverCooldown.recordRateLimit(response.headers.get('Retry-After'));
    await recordSharedHardcoverCooldown(limited.retryAt);
    throw limited;
  }
  if (!response.ok) throw new Error(`Hardcover returned ${response.status}.`);
  const payload = await response.json() as { data?: T; errors?: Array<{ message?: string }> };
  if (payload.errors?.length) throw new Error(payload.errors[0]?.message || 'Hardcover Detective search failed.');
  if (!payload.data) throw new Error('Hardcover returned an empty Detective response.');
  return payload.data;
}

async function detectiveHardcoverCatalog(
  query: string,
  scope: DetectiveServerScope,
  expandSeries = false,
  options: {
    exactTitle?: string;
    seriesName?: string;
    anchorTitles?: string[];
    anchorAuthor?: string;
    anchorBooks?: HardcoverAnchor[];
    ownedIsbns?: unknown;
    representativeEditionExperiment?: boolean;
  } = {},
) {
  const token = HARDCOVER_SERIES_DETECTIVE_API_TOKEN.value();
  if (!token) throw new HttpsError('failed-precondition', 'Series Detective Hardcover search is not configured.');

  // Resolve actual owned anchors first; retain the ordinary query for seed
  // detection and author bibliography. Never expand an unanchored name hit.
  const suppliedAnchors = options.anchorBooks?.length
    ? options.anchorBooks
    : (options.anchorTitles ?? []).map((title) => ({ title, author: options.anchorAuthor ?? '' }));
  const anchors = suppliedAnchors.filter((anchor) => anchor.title.trim() && anchor.author.trim()).slice(0, HARDCOVER_ANCHOR_LIMIT);
  const queries = expandSeries && anchors.length
    ? [...new Set(anchors.map((anchor) => `${anchor.title} ${anchor.author}`.slice(0, 300)))]
    : [query];
  const partialReasons = new Set<string>();
  const searchResults: SearchResult[] = [];
  const seenSearchIds = new Set<number>();
  for (const q of queries) {
    try {
      const searchData = await hardcoverGraphql<{ search?: { results?: unknown } }>(
        scope,
        token,
        `query SeriesDetectiveSearch($q: String!) {
          search(query: $q, query_type: "Book", per_page: 40, page: 1) { results }
        }`,
        { q },
      );
      const decoded = decodeHardcoverSearch(searchData.search?.results);
      if (!decoded.recognized) partialReasons.add('search-response-shape');
      for (const raw of decoded.documents) {
        const result = raw as SearchResult;
        const id = Number(result.id);
        if (!result.title || !Number.isSafeInteger(id) || id <= 0) { partialReasons.add('invalid-search-hit'); continue; }
        if (seenSearchIds.has(id)) continue;
        seenSearchIds.add(id);
        searchResults.push(result);
      }
    } catch (error) {
      const code = hardcoverFailureCode(error);
      console.warn('Series Detective Hardcover anchor search unavailable.', { code });
      partialReasons.add(code);
      if (hardcoverShouldStop(code)) throw error;
    }
  }
  const ids = [...seenSearchIds];
  let editions: HardcoverEdition[] = [];
  const books: HardcoverBook[] = [];
  const editionReasons = new Set<string>();
  const ownedIsbnPlan = planHardcoverOwnedIsbns(expandSeries ? options.ownedIsbns : undefined);
  let matchedOwnedIsbnEditions = 0;
  let recoveredOwnedIsbnEditions = 0;
  let sampledWorkCount = 0;
  let sampledEditionCount = 0;
  const representativeMode = expandSeries && allowHardcoverSample(options.representativeEditionExperiment,
    process.env.FUNCTIONS_EMULATOR, process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT);
  if (ownedIsbnPlan.truncated) editionReasons.add('owned-isbn-input-limit');
  const expandedIds = new Set<number>();
  let stopExpansion = false;
  if (ids.length > 0 && expandSeries) {
    const workData = await hardcoverGraphql<{ books?: HardcoverBook[] }>(
      scope,
      token,
      `query SeriesDetectiveWorkDetails($ids: [Int!]!) {
        books(where: { id: { _in: $ids } }, limit: 160) {
          id title canonical_id subtitle description release_year image { url }
          contributions { author { name } }
          book_series { position series { id name } }
        }
      }`,
      { ids },
    );
    books.push(...(Array.isArray(workData.books) ? workData.books : []));
    if (!Array.isArray(workData.books)) partialReasons.add('work-response-shape');
    if (ids.some((id) => !books.some((book) => Number(book.id) === id))) partialReasons.add('work-details-incomplete');
  } else if (ids.length > 0) {
    const detailData = await hardcoverGraphql<{ editions?: HardcoverEdition[]; books?: HardcoverBook[] }>(
      scope,
      token,
      `query SeriesDetectiveDetails($ids: [Int!]!) {
        books(where: { id: { _in: $ids } }, limit: 160) {
          id title canonical_id subtitle description release_year image { url }
          contributions { author { name } }
          book_series { position series { id name } }
        }
        editions(where: { book_id: { _in: $ids } }, limit: 240) {
          id book_id title pages isbn_10 isbn_13 release_date edition_format
          image { url }
          publisher { name }
          book {
            id title subtitle description release_year image { url }
            contributions { author { name } }
            book_series { position series { id name } }
          }
        }
      }`,
      { ids },
    );
    editions = Array.isArray(detailData.editions) ? detailData.editions : [];
    books.push(...(Array.isArray(detailData.books) ? detailData.books : []));
    if (!Array.isArray(detailData.books)) partialReasons.add('work-response-shape');
    if (!Array.isArray(detailData.editions)) editionReasons.add('initial-edition-response-shape');
    if (editions.length >= 240) editionReasons.add('initial-edition-limit');
  }

  if (expandSeries) {
    const selected = selectAnchoredHardcoverSeries(books, anchors, options.seriesName);
    if (selected.partial || !anchors.length) partialReasons.add('anchor-unresolved-or-series-limit');
    if (suppliedAnchors.length > HARDCOVER_ANCHOR_LIMIT) partialReasons.add('anchor-limit');
    for (const id of selected.ids) {
      if (stopExpansion) break;
      for (let page = 0; page < HARDCOVER_ROSTER_PAGE_LIMIT; page++) {
        try {
          const data = await hardcoverGraphql<{ series?: HardcoverSeries[] }>(
            scope,
            token, HARDCOVER_ROSTER_QUERY,
            { id, offset: page * HARDCOVER_ROSTER_PAGE_SIZE, limit: HARDCOVER_ROSTER_PAGE_SIZE },
          );
          const series = data.series?.find((candidate) => Number(candidate.id) === id);
          if (!series?.name?.trim() || !Array.isArray(series.book_series)) { partialReasons.add('roster-response-shape'); break; }
          for (const membership of series.book_series) {
            const book = membership.book;
            const bookId = Number(book?.id);
            if (!book || !Number.isSafeInteger(bookId) || bookId <= 0) { partialReasons.add('invalid-roster-book'); continue; }
            expandedIds.add(bookId);
            const index = books.findIndex((candidate) => String(candidate.id) === String(book.id));
            const existing = index >= 0 ? books[index] : undefined;
            const nextMembership: HardcoverSeriesMembership = { position: typeof membership.position === 'number' && Number.isFinite(membership.position) ? membership.position : undefined, series: { id: series.id, name: series.name } };
            const memberships = [...(existing?.book_series ?? []), nextMembership];
            const distinct = memberships.filter((item, idx) => memberships.findIndex((other) =>
              String(other.series?.id ?? '') === String(item.series?.id ?? '')
              && other.series?.name === item.series?.name && other.position === item.position) === idx);
            const next = { ...existing, ...book, book_series: distinct };
            if (index >= 0) books[index] = next;
            else books.push(next);
          }
          if (series.book_series.length < HARDCOVER_ROSTER_PAGE_SIZE) break;
          if (page === HARDCOVER_ROSTER_PAGE_LIMIT - 1) partialReasons.add('roster-page-limit');
        } catch (error) {
          const code = hardcoverFailureCode(error);
          console.warn('Series Detective Hardcover anchored roster unavailable.', { code });
          partialReasons.add(code);
          if (hardcoverShouldStop(code)) stopExpansion = true;
          break;
        }
      }
    }
    // Only the local demo experiment may replace broad edition hydration.
    // Mark intentional sampling partial even when every requested work responds.
    if (representativeMode) {
      editionReasons.add('representative-editions-only');
      const plan = planHardcoverSampleWorks(expandedIds, books.map((book) => Number(book.id)));
      if (plan.truncated) editionReasons.add('sample-work-limit');
      if (plan.ids.length && !stopExpansion) {
        try {
          const data = await hardcoverGraphql<{ books?: unknown }>(
            scope,
            token,
            `query SeriesDetectiveRepresentativeEditions($ids: [Int!]!, $workLimit: Int!, $editionLimit: Int!) {
              books(where: { id: { _in: $ids } }, limit: $workLimit, order_by: { id: asc }) {
                id
                editions(limit: $editionLimit, order_by: { id: asc }) {
                  id book_id title pages isbn_10 isbn_13 release_date edition_format
                  image { url }
                  publisher { name }
                }
              }
            }`,
            { ids: plan.ids, workLimit: HARDCOVER_SAMPLE_WORK_LIMIT, editionLimit: HARDCOVER_SAMPLE_EDITION_LIMIT },
          );
          const sampled = collectHardcoverSample<HardcoverEdition>(data.books, plan.ids);
          editions = sampled.editions;
          sampledWorkCount = sampled.sampledWorkCount;
          sampledEditionCount = editions.length;
          sampled.reasons.forEach((reason) => editionReasons.add(reason));
        } catch (error) {
          const code = hardcoverFailureCode(error);
          console.warn('Series Detective Hardcover representative edition experiment unavailable.', { code });
          editionReasons.add(code);
          editionReasons.add('sample-lookup-failed');
          if (hardcoverShouldStop(code)) stopExpansion = true;
        }
      } else if (stopExpansion && plan.ids.length) {
        editionReasons.add('edition-hydration-skipped');
      }
    } else {
      // Roster discovery is independent of edition retrieval. Keep the existing
      // ISBN coverage and caps until targeted identity lookups are verified.
      // Do not discard work/roster assertions if an edition query fails.
      if (stopExpansion && (ids.length || expandedIds.size)) editionReasons.add('edition-hydration-skipped');
      if (ids.length && !stopExpansion) {
        try {
          const initialEditionData = await hardcoverGraphql<{ editions?: HardcoverEdition[] }>(
            scope,
            token,
            `query SeriesDetectiveInitialEditions($ids: [Int!]!) {
              editions(where: { book_id: { _in: $ids } }, limit: 240) {
                id book_id title pages isbn_10 isbn_13 release_date edition_format
                image { url }
                publisher { name }
                book {
                  id title subtitle description release_year image { url }
                  contributions { author { name } }
                  book_series { position series { id name } }
                }
              }
            }`,
            { ids },
          );
          editions = Array.isArray(initialEditionData.editions) ? initialEditionData.editions : [];
          if (!Array.isArray(initialEditionData.editions)) editionReasons.add('initial-edition-response-shape');
          if (editions.length >= 240) editionReasons.add('initial-edition-limit');
        } catch (error) {
          const code = hardcoverFailureCode(error);
          console.warn('Series Detective Hardcover initial edition hydration unavailable.', { code });
          editionReasons.add(code);
          if (hardcoverShouldStop(code)) stopExpansion = true;
        }
      }
      // Retain roster assertions even if optional edition enrichment fails.
      const unhydratedIds = [...expandedIds].filter((id) => !editions.some((edition) => Number(edition.book_id ?? edition.book?.id) === id));
      if (unhydratedIds.length && !stopExpansion) {
        try {
          const expandedEditionData = await hardcoverGraphql<{ editions?: HardcoverEdition[] }>(
            scope,
            token,
            `query SeriesDetectiveExpandedEditions($ids: [Int!]!) {
              editions(where: { book_id: { _in: $ids } }, limit: 600) {
                id book_id title pages isbn_10 isbn_13 release_date edition_format
                image { url }
                publisher { name }
                book { id title subtitle description release_year image { url } contributions { author { name } } }
              }
            }`,
            { ids: unhydratedIds },
          );
          const knownEditionIds = new Set(editions.map((edition) => String(edition.id ?? '')).filter(Boolean));
          for (const edition of Array.isArray(expandedEditionData.editions) ? expandedEditionData.editions : []) {
            const id = String(edition.id ?? '');
            if (id && knownEditionIds.has(id)) continue;
            editions.push(edition);
            if (id) knownEditionIds.add(id);
          }
          if (!Array.isArray(expandedEditionData.editions)) editionReasons.add('expanded-edition-response-shape');
          if ((expandedEditionData.editions?.length ?? 0) >= 600) editionReasons.add('expanded-edition-limit');
        } catch (error) {
          const code = hardcoverFailureCode(error);
          console.warn('Series Detective Hardcover roster edition enrichment unavailable.', { code });
          editionReasons.add(code);
          if (hardcoverShouldStop(code)) stopExpansion = true;
        }
      }
    }
    // Add exact owned-edition evidence independently of representative or broad
    // hydration. Only query identifiers within already discovered work records.
    const workIds = new Set(books.map((book) => Number(book.id)).filter((id) => Number.isSafeInteger(id) && id > 0));
    if (ownedIsbnPlan.isbns.length && workIds.size) {
      if (stopExpansion) {
        editionReasons.add('owned-isbn-lookup-skipped');
      } else {
        try {
          const data = await hardcoverGraphql<{ editions?: HardcoverEdition[] }>(
            scope,
            token,
            `query SeriesDetectiveOwnedIsbnEditions($ids: [Int!]!, $isbns: [String!]!, $limit: Int!) {
              editions(where: { book_id: { _in: $ids }, _or: [{ isbn_10: { _in: $isbns } }, { isbn_13: { _in: $isbns } }] }, limit: $limit) {
                id book_id title pages isbn_10 isbn_13 release_date edition_format
                image { url }
                publisher { name }
                book { id title subtitle description release_year image { url } contributions { author { name } } }
              }
            }`,
            { ids: [...workIds], isbns: ownedIsbnPlan.isbns, limit: HARDCOVER_OWNED_ISBN_RESULT_LIMIT },
          );
          const requested = new Set(ownedIsbnPlan.isbns);
          const knownEditionIds = new Set(editions.map((edition) => String(edition.id ?? '')).filter(Boolean));
          if (!Array.isArray(data.editions)) editionReasons.add('owned-isbn-response-shape');
          const returned = Array.isArray(data.editions) ? data.editions : [];
          if (returned.length >= HARDCOVER_OWNED_ISBN_RESULT_LIMIT) editionReasons.add('owned-isbn-result-limit');
          for (const edition of returned) {
            if (!edition || !isRequestedHardcoverEdition(edition, workIds, requested) || !edition.id) {
              editionReasons.add('owned-isbn-unexpected-edition');
              continue;
            }
            matchedOwnedIsbnEditions += 1;
            const id = String(edition.id);
            if (knownEditionIds.has(id)) continue;
            editions.push(edition);
            knownEditionIds.add(id);
            recoveredOwnedIsbnEditions += 1;
          }
        } catch (error) {
          const code = hardcoverFailureCode(error);
          console.warn('Series Detective Hardcover owned ISBN lookup unavailable.', { code });
          editionReasons.add(code);
          editionReasons.add('owned-isbn-lookup-failed');
        }
      }
    }
  }

  const booksById = new Map<string, HardcoverBook>();
  books.forEach((book) => {
    const key = String(book.id ?? '');
    if (key) booksById.set(key, book);
  });

  const editionsByBook = new Map<string, HardcoverEdition[]>();
  editions.forEach((edition) => {
    const key = String(edition.book_id ?? edition.book?.id ?? '');
    if (!key) return;
    editionsByBook.set(key, [...(editionsByBook.get(key) ?? []), edition]);
  });

  const groups: NormalizedHardcoverGroup[] = searchResults.map((result) => {
    const id = String(result.id ?? result.slug ?? result.title);
    const matchedEditions = editionsByBook.get(String(result.id ?? '')) ?? [];
    const matchedBook = booksById.get(String(result.id ?? ''));
    const authors = hardcoverBookAuthors(matchedBook, authorNames(result));
    const publisherSummary = matchedBook?.description
      ?? result.description
      ?? matchedEditions.map((edition) => edition.book?.description)
        .find((description): description is string => Boolean(description?.trim()));

    const requestedMembership = (memberships?: HardcoverSeriesMembership[]) =>
      memberships?.find((membership) => options.seriesName && normalizeHardcoverSeries(membership.series?.name) === normalizeHardcoverSeries(options.seriesName))
      ?? memberships?.find((membership) => membership.series?.name?.trim());
    const bookMembership = requestedMembership(matchedBook?.book_series);
    const allMemberships = (memberships?: HardcoverSeriesMembership[]) =>
      (memberships ?? []).filter((membership) => membership.series?.name?.trim()).map((membership) => ({
        name: membership.series!.name!.trim(),
        position: typeof membership.position === 'number' ? membership.position : undefined,
        provider: 'hardcover' as const,
        externalSeriesId: membership.series?.id == null ? undefined : String(membership.series.id),
      }));
    const normalizedEditions: NormalizedHardcoverEdition[] = matchedEditions.length > 0
      ? matchedEditions.map((edition) => {
          const membership = bookMembership ?? requestedMembership(edition.book?.book_series);
          return {
            source: 'hardcover' as const,
            externalEditionId: String(edition.id ?? `${id}-${edition.isbn_13 ?? edition.isbn_10 ?? edition.title ?? 'edition'}`),
            title: edition.title ?? edition.book?.title ?? matchedBook?.title ?? result.title ?? 'Untitled',
            subtitle: edition.book?.subtitle ?? matchedBook?.subtitle ?? result.subtitle,
            authors,
            publisherSummary: matchedBook?.description ?? edition.book?.description ?? publisherSummary,
            genres: [] as string[],
            publisher: edition.publisher?.name,
            publicationDate: edition.release_date,
            publicationYear: detectiveKnownPublicationYear(Number(edition.release_date?.slice(0, 4)), edition.book?.release_year, matchedBook?.release_year, result.release_year),
            format: normalizeFormat(edition.edition_format),
            isbn10: edition.isbn_10,
            isbn13: edition.isbn_13,
            pageCount: edition.pages ?? result.pages,
            coverUrl: edition.image?.url ?? edition.book?.image?.url ?? matchedBook?.image?.url ?? result.image_url ?? imageUrl(result.image),
            editionName: edition.title,
            binding: edition.edition_format,
            specialFeatures: [] as string[],
            seriesMemberships: allMemberships(matchedBook?.book_series ?? edition.book?.book_series),
            seriesName: membership?.series?.name?.trim(),
            seriesOrder: typeof membership?.position === 'number' ? membership.position : undefined,
          };
        })
      : [{
          source: 'hardcover' as const,
          externalEditionId: id,
          title: matchedBook?.title ?? result.title ?? 'Untitled',
          subtitle: matchedBook?.subtitle ?? result.subtitle,
          authors,
          publisherSummary,
          genres: [] as string[],
          publicationYear: detectiveKnownPublicationYear(matchedBook?.release_year, result.release_year),
          format: 'hardcover' as const,
          pageCount: result.pages,
          coverUrl: matchedBook?.image?.url ?? result.image_url ?? imageUrl(result.image),
          specialFeatures: [] as string[],
          seriesMemberships: allMemberships(matchedBook?.book_series),
          seriesName: bookMembership?.series?.name?.trim(),
          seriesOrder: typeof bookMembership?.position === 'number' ? bookMembership.position : undefined,
        }];

    return {
      key: `hardcover:${id}`,
      title: matchedBook?.title ?? result.title ?? 'Untitled',
      subtitle: matchedBook?.subtitle ?? result.subtitle,
      authors,
      publisherSummary,
      genres: [] as string[],
      editions: normalizedEditions,
    };
  });

  const searchResultBookIds = new Set(searchResults.map((result) => String(result.id ?? '')).filter(Boolean));
  books.forEach((book) => {
    const id = String(book.id ?? '');
    if (!id || searchResultBookIds.has(id)) return;

    const memberships = book.book_series ?? [];
    const membership = memberships.find((item) => options.seriesName && normalizeHardcoverSeries(item.series?.name) === normalizeHardcoverSeries(options.seriesName))
      ?? memberships.find((item) => item.series?.name?.trim());
    if (!membership?.series?.name?.trim()) return;

    const matchedEditions = editionsByBook.get(id) ?? [];
    const authors = hardcoverBookAuthors(book);
    const normalizedEditions: NormalizedHardcoverEdition[] = matchedEditions.length > 0
      ? matchedEditions.map((edition) => ({
          source: 'hardcover' as const,
          externalEditionId: String(edition.id ?? `${id}-${edition.isbn_13 ?? edition.isbn_10 ?? edition.title ?? 'edition'}`),
          title: edition.title ?? book.title ?? 'Untitled',
          subtitle: edition.book?.subtitle ?? book.subtitle,
          authors,
          publisherSummary: edition.book?.description ?? book.description,
          genres: [] as string[],
          publisher: edition.publisher?.name,
          publicationDate: edition.release_date,
          publicationYear: detectiveKnownPublicationYear(Number(edition.release_date?.slice(0, 4)), edition.book?.release_year, book.release_year),
          format: normalizeFormat(edition.edition_format),
          isbn10: edition.isbn_10,
          isbn13: edition.isbn_13,
          pageCount: edition.pages,
          coverUrl: edition.image?.url ?? edition.book?.image?.url ?? book.image?.url,
          editionName: edition.title,
          binding: edition.edition_format,
          specialFeatures: [] as string[],
          seriesMemberships: memberships.filter((item) => item.series?.name?.trim()).map((item) => ({
            name: item.series!.name!.trim(),
            position: item.position,
            provider: 'hardcover' as const,
            externalSeriesId: item.series?.id == null ? undefined : String(item.series.id),
          })),
          seriesName: membership.series?.name?.trim(),
          seriesOrder: typeof membership.position === 'number' ? membership.position : undefined,
        }))
      : [{
          source: 'hardcover' as const,
          externalEditionId: id,
          title: book.title ?? 'Untitled',
          subtitle: book.subtitle,
          authors,
          publisherSummary: book.description,
          genres: [] as string[],
          publicationYear: detectiveKnownPublicationYear(book.release_year),
          format: 'hardcover' as const,
          coverUrl: book.image?.url,
          specialFeatures: [] as string[],
          seriesMemberships: memberships.filter((item) => item.series?.name?.trim()).map((item) => ({
            name: item.series!.name!.trim(),
            position: item.position,
            provider: 'hardcover' as const,
            externalSeriesId: item.series?.id == null ? undefined : String(item.series.id),
          })),
          seriesName: membership.series?.name?.trim(),
          seriesOrder: typeof membership.position === 'number' ? membership.position : undefined,
        }];

    groups.push({
      key: `hardcover:${id}`,
      title: book.title ?? 'Untitled',
      subtitle: book.subtitle,
      authors,
      publisherSummary: book.description,
      genres: [] as string[],
      editions: normalizedEditions,
    });
  });

  const reasons = [...new Set([...partialReasons, ...editionReasons])];
  const providerDiagnostics = {
    workStatus: partialReasons.size ? 'partial' as const : 'ok' as const,
    editionStatus: editionReasons.size ? 'partial' as const : 'ok' as const,
    workReasons: [...partialReasons],
    editionReasons: [...editionReasons],
    ownedIsbnCount: ownedIsbnPlan.isbns.length,
    matchedOwnedIsbnEditions,
    recoveredOwnedIsbnEditions,
    editionMode: representativeMode ? 'representative-experiment' as const : 'broad' as const,
    ...(representativeMode ? { sampledWorkCount, sampledEditionCount } : {}),
  };
  if (reasons.length) console.warn('Series Detective Hardcover partial retrieval.', {
    reasons, ...providerDiagnostics, searchHits: searchResults.length, books: books.length, editions: editions.length, groups: groups.length,
  });
  return { groups, totalItems: groups.length, ...hardcoverResultStatus(reasons, groups.length), providerDiagnostics };
}

export const searchSeriesDetectiveHardcover = onCall(
  { secrets: [HARDCOVER_SERIES_DETECTIVE_API_TOKEN], enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: DETECTIVE_SERVER_CALLABLE_TIMEOUT_SECONDS },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to use Series Detective.');
    const query = typeof request.data?.query === 'string' ? request.data.query.trim() : '';
    const expandSeries = request.data?.expandSeries === true;
    const exactTitle = typeof request.data?.exactTitle === 'string' ? request.data.exactTitle.trim() : '';
    const seriesName = typeof request.data?.seriesName === 'string' ? request.data.seriesName.trim() : '';
    const anchorAuthor = typeof request.data?.anchorAuthor === 'string' ? request.data.anchorAuthor.trim().slice(0, 160) : '';
    const anchorBooks: HardcoverAnchor[] = Array.isArray(request.data?.anchorBooks)
      ? request.data.anchorBooks.flatMap((value: unknown) => {
          if (!value || typeof value !== 'object') return [];
          const anchor = value as Record<string, unknown>;
          const title = typeof anchor.title === 'string' ? anchor.title.trim().slice(0, 200) : '';
          const author = typeof anchor.author === 'string' ? anchor.author.trim().slice(0, 160) : '';
          return title && author ? [{ title, author }] : [];
        }).slice(0, HARDCOVER_ANCHOR_LIMIT)
      : [];
    const anchorTitles = Array.isArray(request.data?.anchorTitles)
      ? request.data.anchorTitles
        .filter((value: unknown): value is string => typeof value === 'string')
        .map((value: string) => value.trim())
        .filter(Boolean)
        .slice(0, 12)
      : [];
    if (!query || query.length > 300) throw new HttpsError('invalid-argument', 'A valid Series Detective query is required.');
    const representativeEditionExperiment = request.data?.representativeEditionExperiment === true;
    if (representativeEditionExperiment && (!expandSeries || !allowHardcoverSample(true,
      process.env.FUNCTIONS_EMULATOR, process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT))) {
      throw new HttpsError('failed-precondition', 'Representative edition experiment requires the local demo emulator and series expansion.');
    }

    const scope = createDetectiveServerScope('hardcover');
    try {
      return await detectiveHardcoverCatalog(query, scope, expandSeries, {
        exactTitle: exactTitle || undefined,
        seriesName: seriesName || undefined,
        anchorTitles,
        anchorAuthor: anchorAuthor || undefined,
        anchorBooks,
        ownedIsbns: request.data?.ownedIsbns,
        representativeEditionExperiment,
      });
    } catch (error) {
      const code = hardcoverFailureCode(error);
      console.warn('Series Detective Hardcover catalog unavailable.', { code });
      return { groups: [], totalItems: 0, providerStatus: hardcoverIsRateLimit(code) ? 'rate-limited' as const : 'unavailable' as const, providerErrorCode: code };
    } finally {
      logDetectiveServerScope(scope);
      scope.dispose();
    }
  },
);


function logDetectiveServerScope(scope: DetectiveServerScope) {
  console.info('Series Detective provider request summary.', {
    provider: scope.provider,
    requests: scope.requestCount,
    elapsedMs: scope.elapsedMs,
    stopReason: scope.stopReason ?? null,
  });
}

interface DetectiveGoogleVolume {
  id?: string;
  inkboundBibliographicSeries?: GoogleBibliographicSeriesInfo;
  volumeInfo?: {
    authors?: string[];
    seriesInfo?: {
      volumeSeries?: Array<{ seriesId?: string }>;
    };
  };
}

async function detectiveGoogleCatalog(
  query: string,
  startIndex: number,
  maxResults: number,
  scope: DetectiveServerScope,
) {
  const apiKey = GOOGLE_BOOKS_API_KEY.value();
  if (!apiKey) throw new HttpsError('failed-precondition', 'Series Detective Google Books is not configured.');

  const params = new URLSearchParams({
    q: query,
    printType: 'books',
    projection: 'full',
    orderBy: 'relevance',
    startIndex: String(Math.max(0, startIndex)),
    maxResults: String(Math.max(1, Math.min(40, maxResults))),
  });
  if (apiKey) params.set('key', apiKey);

  const runRequest = async (): Promise<Response> => {
    let response: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      response = await scope.fetch(`${GOOGLE_BOOKS_ENDPOINT}?${params.toString()}`);
      if (response.status !== 429 && response.status !== 503) break;
      if (attempt < 2) {
        await scope.sleep(200 * (attempt + 1));
      }
    }
    return response!;
  };

  let response = await runRequest();
  if (!response.ok && apiKey && [400, 401, 403].includes(response.status)) {
    params.delete('key');
    response = await runRequest();
  }
  if (!response.ok) throw new Error(`Google Books returned ${response.status} to Series Detective.`);
  const payload = await response.json() as { totalItems?: number; items?: DetectiveGoogleVolume[] };
  const rawItems = payload.items ?? [];
  let detailFailures = 0;
  const items = await mapDetectiveWithConcurrency(rawItems, 4, async (volume, index) => {
    const id = volume.id?.trim();
    if (!id || index >= GOOGLE_DETECTIVE_DETAIL_LIMIT) return volume;

    const authors = Array.isArray(volume.volumeInfo?.authors)
      ? volume.volumeInfo.authors.filter((author): author is string => typeof author === 'string')
      : [];
    const bibliographicSeries = await fetchGoogleBooksBibliographicSeries(id, authors, scope, () => { detailFailures += 1; });
    return bibliographicSeries
      ? { ...volume, inkboundBibliographicSeries: bibliographicSeries }
      : volume;
  });

  const seriesIds = [...new Set(items.flatMap((volume) =>
    volume.volumeInfo?.seriesInfo?.volumeSeries
      ?.map((membership) => membership.seriesId?.trim())
      .filter((value): value is string => Boolean(value)) ?? [],
  ))];
  const seriesMetadataById: Record<string, string> = {};

  if (seriesIds.length > 0 && !scope.stopReason) {
    try {
      const seriesParams = new URLSearchParams({ key: apiKey });
      seriesIds.forEach((id) => seriesParams.append('series_id', id));
      const seriesResponse = await scope.fetch(
        `https://www.googleapis.com/books/v1/series/get?${seriesParams.toString()}`,
      );
      if (seriesResponse.ok) {
        const seriesPayload = await seriesResponse.json() as {
          series?: Array<{ seriesId?: string; title?: string }>;
        };
        (seriesPayload.series ?? []).forEach((series) => {
          const id = series.seriesId?.trim();
          const title = series.title?.trim();
          if (id && title) seriesMetadataById[id] = title;
        });
      } else {
        detailFailures += 1;
      }
    } catch (error) {
      detailFailures += 1;
      console.warn('Series Detective Google series-title expansion unavailable.', { code: detectiveServerScopeErrorCode(error) ?? 'upstream-failure' });
    }
  }

  const providerErrorCode = scope.stopReason ?? (detailFailures ? 'detail-lookup-failed' : undefined);
  return {
    totalItems: typeof payload.totalItems === 'number' ? payload.totalItems : items.length,
    items,
    seriesMetadataById,
    providerStatus: providerErrorCode ? 'partial' as const : 'ok' as const,
    providerErrorCode,
  };
}


interface PrhSearchRecord {
  workId?: number | string;
  isbn?: number | string;
  title?: string;
  subtitle?: string;
  author?: string;
  coverUrl?: string;
  seriesCode?: string;
  seriesName?: string;
  seriesNumber?: number | string;
}

interface PrhTitleRecord extends PrhSearchRecord {
  isbnHyphenated?: string;
  onsale?: string;
  format?: { code?: string; description?: string };
  pages?: number;
  pageCount?: number;
  publisher?: string;
  imprint?: string | { name?: string };
  language?: string;
}

interface PrhSeriesRecord {
  seriesCode?: string;
  seriesName?: string;
}

const prhNormalize = (value?: string): string =>
  value?.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() ?? '';

const prhRecordArrays = (value: unknown): Record<string, unknown>[] => {
  if (!value || typeof value !== 'object') return [];
  const found: Record<string, unknown>[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) {
        if (item && typeof item === 'object') found.push(item as Record<string, unknown>);
      }
      return;
    }
    if (node && typeof node === 'object') {
      for (const child of Object.values(node as Record<string, unknown>)) visit(child);
    }
  };
  visit(value);
  return found;
};

const prhFetchJson = async (scope: DetectiveServerScope, path: string, params: Record<string, string | number | boolean | undefined> = {}) => {
  const apiKey = PENGUIN_RANDOM_HOUSE_API_KEY.value();
  if (!apiKey) throw new HttpsError('failed-precondition', 'Series Detective Penguin Random House is not configured.');
  const url = new URL(`${PRH_ENDPOINT}${path}`);
  url.searchParams.set('api_key', apiKey);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const response = await scope.fetch(url);
  if (!response.ok) throw new Error(`Penguin Random House returned ${response.status}.`);
  return response.json() as Promise<unknown>;
};

const prhFormat = (value?: string): 'hardcover' | 'paperback' | 'ebook' | 'audiobook' => {
  const normalized = value?.toLocaleLowerCase() ?? '';
  if (normalized.includes('audio')) return 'audiobook';
  if (normalized.includes('ebook') || normalized.includes('digital')) return 'ebook';
  if (normalized.includes('paper')) return 'paperback';
  return 'hardcover';
};

const prhAuthorList = (record: PrhSearchRecord): string[] =>
  record.author?.split(/\s*(?:;|\band\b)\s*/i).map((value) => value.trim()).filter(Boolean)
  ?? ['Unknown author'];

const prhExtractSearchRecords = (payload: unknown): PrhSearchRecord[] =>
  prhRecordArrays(payload).flatMap((record) => {
    const title = typeof record.title === 'string' ? record.title : undefined;
    const workId = typeof record.workId === 'string' || typeof record.workId === 'number' ? record.workId : undefined;
    const seriesCode = typeof record.seriesCode === 'string' ? record.seriesCode : undefined;
    const seriesName = typeof record.seriesName === 'string' ? record.seriesName : undefined;
    if (!title && !workId && !seriesCode && !seriesName) return [];
    return [{
      workId,
      isbn: typeof record.isbn === 'string' || typeof record.isbn === 'number' ? record.isbn : undefined,
      title,
      subtitle: typeof record.subtitle === 'string' ? record.subtitle : undefined,
      author: typeof record.author === 'string' ? record.author : undefined,
      coverUrl: typeof record.coverUrl === 'string' ? record.coverUrl : undefined,
      seriesCode,
      seriesName,
      seriesNumber: typeof record.seriesNumber === 'string' || typeof record.seriesNumber === 'number'
        ? record.seriesNumber
        : undefined,
    }];
  });

const prhExtractTitles = (payload: unknown): PrhTitleRecord[] =>
  prhRecordArrays(payload).flatMap((record) => {
    const isbn = typeof record.isbn === 'string' || typeof record.isbn === 'number' ? record.isbn : undefined;
    const title = typeof record.title === 'string' ? record.title : undefined;
    if (!isbn || !title) return [];
    const formatObject = record.format && typeof record.format === 'object'
      ? record.format as Record<string, unknown>
      : undefined;
    const imprintObject = record.imprint && typeof record.imprint === 'object'
      ? record.imprint as Record<string, unknown>
      : undefined;
    return [{
      workId: typeof record.workId === 'string' || typeof record.workId === 'number' ? record.workId : undefined,
      isbn,
      title,
      subtitle: typeof record.subtitle === 'string' ? record.subtitle : undefined,
      author: typeof record.author === 'string' ? record.author : undefined,
      coverUrl: typeof record.coverUrl === 'string' ? record.coverUrl : undefined,
      onsale: typeof record.onsale === 'string' ? record.onsale : undefined,
      format: formatObject ? {
        code: typeof formatObject.code === 'string' ? formatObject.code : undefined,
        description: typeof formatObject.description === 'string' ? formatObject.description : undefined,
      } : undefined,
      pages: typeof record.pages === 'number' ? record.pages : undefined,
      pageCount: typeof record.pageCount === 'number' ? record.pageCount : undefined,
      publisher: typeof record.publisher === 'string' ? record.publisher : undefined,
      imprint: typeof record.imprint === 'string'
        ? record.imprint
        : imprintObject && typeof imprintObject.name === 'string' ? { name: imprintObject.name } : undefined,
      language: typeof record.language === 'string' ? record.language : undefined,
      seriesCode: typeof record.seriesCode === 'string' ? record.seriesCode : undefined,
      seriesName: typeof record.seriesName === 'string' ? record.seriesName : undefined,
      seriesNumber: typeof record.seriesNumber === 'string' || typeof record.seriesNumber === 'number'
        ? record.seriesNumber
        : undefined,
    }];
  });

const prhExtractSeries = (payload: unknown): PrhSeriesRecord[] =>
  prhRecordArrays(payload).flatMap((record) => {
    const seriesCode = typeof record.seriesCode === 'string' ? record.seriesCode : undefined;
    const seriesName = typeof record.seriesName === 'string' ? record.seriesName : undefined;
    return seriesCode || seriesName ? [{ seriesCode, seriesName }] : [];
  });

const prhSeriesPosition = (value: unknown): number | undefined => {
  const parsed = typeof value === 'number' ? value : Number(String(value ?? '').match(/\d+(?:\.\d+)?/)?.[0]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

async function detectivePrhCatalog(
  query: string,
  scope: DetectiveServerScope,
  expandSeries = false,
  options: {
    exactTitle?: string;
    seriesName?: string;
    anchorTitles?: string[];
  } = {},
) {
  let providerPartial = false;
  let providerErrorCode: string | undefined;
  const compactIsbn = query.replace(/[^0-9X]/gi, '').toUpperCase();
  if (/^(?:978|979)\d{10}$/.test(compactIsbn)) {
    try {
      const titlePayload = await prhFetchJson(scope, `/titles/${encodeURIComponent(compactIsbn)}`);
      const exactTitles = [
        ...prhExtractTitles(titlePayload),
        ...prhExtractTitles([titlePayload]),
      ].filter((title, index, all) =>
        String(title.isbn ?? '').replace(/[^0-9X]/gi, '').toUpperCase() === compactIsbn
        && all.findIndex((candidate) =>
          String(candidate.isbn ?? '').replace(/[^0-9X]/gi, '').toUpperCase() === compactIsbn
          && candidate.title === title.title
        ) === index);
      if (exactTitles.length > 0) {
        const title = exactTitles[0];
        const isbn = String(title.isbn ?? '').replace(/[^0-9X]/gi, '');
        const publicationYear = Number(title.onsale?.slice(0, 4));
        const imprint = typeof title.imprint === 'string' ? title.imprint : title.imprint?.name;
        const authors = prhAuthorList(title);
        return {
          groups: [{
            key: `penguin-random-house:${isbn}`,
            title: title.title ?? 'Untitled',
            subtitle: title.subtitle,
            authors,
            genres: [] as string[],
            editions: [{
              source: 'penguin-random-house' as const,
              externalEditionId: isbn,
              title: title.title ?? 'Untitled',
              subtitle: title.subtitle,
              authors,
              genres: [] as string[],
              publisher: title.publisher ?? imprint,
              publicationDate: title.onsale,
              publicationYear: detectiveKnownPublicationYear(publicationYear),
              language: title.language,
              format: prhFormat(title.format?.description ?? title.format?.code),
              isbn13: isbn.length === 13 ? isbn : undefined,
              isbn10: isbn.length === 10 ? isbn : undefined,
              pageCount: title.pageCount ?? title.pages,
              coverUrl: title.coverUrl ?? (isbn ? `https://images.randomhouse.com/cover/${isbn}` : undefined),
              editionName: title.format?.description,
              binding: title.format?.description,
              specialFeatures: [] as string[],
              seriesName: title.seriesName?.trim(),
              seriesOrder: prhSeriesPosition(title.seriesNumber),
            }],
          }],
          totalItems: 1,
        };
      }
    } catch (error) {
      console.warn('Penguin Random House exact-ISBN lookup unavailable; falling back to work search.', { code: detectiveServerScopeErrorCode(error) ?? 'upstream-failure' });
      providerPartial = true;
      providerErrorCode ??= detectiveServerScopeErrorCode(error) ?? 'isbn-lookup-failed';
      if (scope.stopReason) return { groups: [], totalItems: 0, providerStatus: 'unavailable' as const, providerErrorCode: scope.stopReason };
    }
  }

  const searchPayload = await prhFetchJson(scope, '/search/views/search-display', {
    q: query,
    docType: 'work',
    rows: 40,
  });
  const searchRecords = prhExtractSearchRecords(searchPayload);
  const workRecords = new Map<string, PrhSearchRecord>();
  const seriesWorkRecords = new Map<string, PrhSearchRecord>();
  for (const record of searchRecords) {
    const key = String(record.workId ?? record.isbn ?? record.title ?? '');
    if (key) workRecords.set(key, record);
  }

  if (expandSeries && options.seriesName?.trim()) {
    try {
      const seriesPayload = await prhFetchJson(scope, '/search/views/search-display', {
        q: options.seriesName.trim(),
        docType: 'series',
        rows: 20,
      });
      const wanted = prhNormalize(options.seriesName);
      const seriesMatches = prhExtractSeries(seriesPayload)
        .filter((series) => series.seriesCode && prhNormalize(series.seriesName) === wanted)
        .slice(0, 3);

      for (const series of seriesMatches) {
        if (scope.stopReason) break;
        const worksPayload = await prhFetchJson(scope, 
          `/series/${encodeURIComponent(series.seriesCode!)}/works`,
          { sort: 'seriesNumber', rows: 100 },
        );
        for (const record of prhExtractSearchRecords(worksPayload)) {
          if (!record.seriesName) record.seriesName = series.seriesName;
          if (!record.seriesCode) record.seriesCode = series.seriesCode;
          const key = String(record.workId ?? record.isbn ?? record.title ?? '');
          if (key) {
            seriesWorkRecords.set(key, record);
            workRecords.set(key, record);
          }
        }
      }
    } catch (error) {
      console.warn('Series Detective PRH series expansion unavailable.', { code: detectiveServerScopeErrorCode(error) ?? 'upstream-failure' });
      providerPartial = true;
      providerErrorCode ??= detectiveServerScopeErrorCode(error) ?? 'series-expansion-failed';
    }
  }

  const prioritizedRecords = new Map<string, PrhSearchRecord>(seriesWorkRecords);
  for (const [key, record] of workRecords) if (!prioritizedRecords.has(key)) prioritizedRecords.set(key, record);
  const records = [...prioritizedRecords.values()].slice(0, 16);
  if (prioritizedRecords.size > records.length) {
    providerPartial = true;
    providerErrorCode ??= 'work-detail-limit';
  }
  const groups = await mapDetectiveWithConcurrency(records, 2, async (record, index) => {
    const workId = String(record.workId ?? '');
    let titles: PrhTitleRecord[] = [];
    let linkedSeries: PrhSeriesRecord[] = [];
    if (workId && !scope.stopReason) {
      const [titlesResult, seriesResult] = await Promise.allSettled([
        prhFetchJson(scope, `/works/${encodeURIComponent(workId)}/titles`, { rows: 30 }),
        prhFetchJson(scope, `/works/${encodeURIComponent(workId)}/series`, { rows: 20 }),
      ]);
      if (titlesResult.status === 'fulfilled') titles = prhExtractTitles(titlesResult.value);
      else { providerPartial = true; providerErrorCode ??= detectiveServerScopeErrorCode(titlesResult.reason) ?? 'work-title-lookup-failed'; }
      if (seriesResult.status === 'fulfilled') linkedSeries = prhExtractSeries(seriesResult.value);
      else { providerPartial = true; providerErrorCode ??= detectiveServerScopeErrorCode(seriesResult.reason) ?? 'work-series-lookup-failed'; }
    }

    const authors = prhAuthorList(record);
    const primarySeries = linkedSeries.find((series) => series.seriesName?.trim())
      ?? (record.seriesName ? { seriesName: record.seriesName, seriesCode: record.seriesCode } : undefined);
    const normalizedEditions: NormalizedHardcoverEdition[] = (titles.length ? titles : [{
      isbn: record.isbn,
      title: record.title ?? 'Untitled',
      subtitle: record.subtitle,
      author: record.author,
      coverUrl: record.coverUrl,
      seriesCode: record.seriesCode,
      seriesName: record.seriesName,
      seriesNumber: record.seriesNumber,
    }]).map((title, titleIndex) => {
      const isbn = String(title.isbn ?? '').replace(/[^0-9X]/gi, '');
      const position = prhSeriesPosition(title.seriesNumber ?? record.seriesNumber);
      const seriesName = title.seriesName?.trim() ?? primarySeries?.seriesName?.trim();
      const publicationYear = Number(title.onsale?.slice(0, 4));
      const imprint = typeof title.imprint === 'string' ? title.imprint : title.imprint?.name;
      return {
        source: 'penguin-random-house' as const,
        externalEditionId: String(title.isbn ?? `prh-${workId || index}-${titleIndex}`),
        title: title.title ?? record.title ?? 'Untitled',
        subtitle: title.subtitle ?? record.subtitle,
        authors: title.author ? prhAuthorList(title) : authors,
        genres: [] as string[],
        publisher: title.publisher ?? imprint,
        publicationDate: title.onsale,
        publicationYear: detectiveKnownPublicationYear(publicationYear),
        language: title.language,
        format: prhFormat(title.format?.description ?? title.format?.code),
        isbn10: isbn.length === 10 ? isbn : undefined,
        isbn13: isbn.length === 13 ? isbn : undefined,
        pageCount: title.pageCount ?? title.pages,
        coverUrl: title.coverUrl ?? record.coverUrl ?? (isbn ? `https://images.randomhouse.com/cover/${isbn}` : undefined),
        editionName: title.format?.description,
        binding: title.format?.description,
        specialFeatures: [] as string[],
        seriesName,
        seriesOrder: position,
      };
    });

    return {
      key: `penguin-random-house:${workId || record.isbn || index}`,
      title: record.title ?? normalizedEditions[0]?.title ?? 'Untitled',
      subtitle: record.subtitle ?? normalizedEditions[0]?.subtitle,
      authors: normalizedEditions[0]?.authors ?? authors,
      genres: [] as string[],
      editions: normalizedEditions,
    };
  });

  if (scope.stopReason) providerPartial = true;
  return { groups, totalItems: groups.length, providerStatus: providerPartial ? 'partial' as const : 'ok' as const, providerErrorCode: scope.stopReason ?? providerErrorCode ?? (providerPartial ? 'expansion-failed' : undefined) };
}


const prhExtractAuthorCandidates = (payload: unknown): Array<{ authorId: string; name: string }> =>
  prhRecordArrays(payload).flatMap((record) => {
    const rawId = record.authorId ?? record.authorID ?? record.author_id ?? record.id ?? record.ID;
    const rawName = record.author ?? record.authorName ?? record.authorDisplay ?? record.displayName
      ?? record.name ?? record.Name ?? record.fullName ?? record.full_name;
    if ((typeof rawId !== 'string' && typeof rawId !== 'number') || typeof rawName !== 'string') return [];
    return [{ authorId: String(rawId), name: rawName.trim() }];
  });

async function detectivePrhAuthorCatalog(authorName: string, scope: DetectiveServerScope) {
  const searchPayload = await prhFetchJson(scope, '/search', {
    q: authorName,
    docType: 'author',
    rows: 100,
    exactMatchWeighting: 20,
  });
  const wanted = prhNormalize(authorName);
  const author = prhExtractAuthorCandidates(searchPayload)
    .find((candidate) => prhNormalize(candidate.name) === wanted);
  if (!author) return { groups: [], totalItems: 0 };

  const titlesPayload = await prhFetchJson(scope, 
    `/authors/${encodeURIComponent(author.authorId)}/titles`,
    { rows: 100, returnEmptyLists: true },
  );
  const allTitles = prhExtractTitles(titlesPayload);
  const truncated = allTitles.length >= 100;
  const titles = allTitles.slice(0, 100);
  const byWork = new Map<string, PrhTitleRecord[]>();
  titles.forEach((title, index) => {
    const key = String(title.workId ?? title.title ?? title.isbn ?? index);
    byWork.set(key, [...(byWork.get(key) ?? []), title]);
  });

  const groups = [...byWork.entries()].flatMap(([workKey, workTitles]) => {
    const first = workTitles[0];
    if (!first?.title) return [];
    const editions = workTitles.map((title, index) => {
      const isbn = String(title.isbn ?? '').replace(/[^0-9X]/gi, '');
      const publicationYear = Number(title.onsale?.slice(0, 4));
      const imprint = typeof title.imprint === 'string' ? title.imprint : title.imprint?.name;
      return {
        source: 'penguin-random-house' as const,
        externalEditionId: String(title.isbn ?? `${workKey}-${index}`),
        title: title.title ?? first.title!,
        subtitle: title.subtitle,
        authors: [author.name],
        genres: [] as string[],
        publisher: title.publisher ?? imprint,
        publicationDate: title.onsale,
        publicationYear: detectiveKnownPublicationYear(publicationYear),
        language: title.language,
        format: prhFormat(title.format?.description ?? title.format?.code),
        isbn10: isbn.length === 10 ? isbn : undefined,
        isbn13: isbn.length === 13 ? isbn : undefined,
        pageCount: title.pageCount ?? title.pages,
        coverUrl: title.coverUrl ?? (isbn ? `https://images.randomhouse.com/cover/${isbn}` : undefined),
        editionName: title.format?.description,
        binding: title.format?.description,
        specialFeatures: [] as string[],
        seriesName: title.seriesName?.trim(),
        seriesOrder: prhSeriesPosition(title.seriesNumber),
      };
    });
    return [{
      key: `penguin-random-house:author:${workKey}`,
      title: first.title,
      subtitle: first.subtitle,
      authors: [author.name],
      genres: [] as string[],
      editions,
    }];
  });

  return { groups, totalItems: groups.length, providerStatus: truncated ? 'partial' as const : 'ok' as const, providerErrorCode: truncated ? 'author-title-limit' : undefined };
}

export const searchSeriesDetectivePenguinRandomHouse = onCall(
  { secrets: [PENGUIN_RANDOM_HOUSE_API_KEY], enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: DETECTIVE_SERVER_CALLABLE_TIMEOUT_SECONDS },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to use Series Detective.');
    const query = typeof request.data?.query === 'string' ? request.data.query.trim() : '';
    const expandSeries = request.data?.expandSeries === true;
    const authorBibliography = request.data?.authorBibliography === true;
    const exactTitle = typeof request.data?.exactTitle === 'string' ? request.data.exactTitle.trim() : '';
    const seriesName = typeof request.data?.seriesName === 'string' ? request.data.seriesName.trim() : '';
    const anchorTitles = Array.isArray(request.data?.anchorTitles)
      ? request.data.anchorTitles
        .filter((value: unknown): value is string => typeof value === 'string')
        .map((value: string) => value.trim())
        .filter(Boolean)
        .slice(0, 12)
      : [];
    if (!query || query.length > 300) throw new HttpsError('invalid-argument', 'A valid Series Detective query is required.');

    const scope = createDetectiveServerScope('penguin-random-house');
    try {
      if (authorBibliography) return await detectivePrhAuthorCatalog(query, scope);
      return await detectivePrhCatalog(query, scope, expandSeries, {
        exactTitle: exactTitle || undefined,
        seriesName: seriesName || undefined,
        anchorTitles,
      });
    } catch (error) {
      console.warn('Series Detective Penguin Random House catalog unavailable.', { code: detectiveServerScopeErrorCode(error) ?? 'upstream-failure' });
      return { groups: [], totalItems: 0, providerStatus: 'unavailable' as const, providerErrorCode: detectiveServerScopeErrorCode(error) ?? 'upstream-failure' };
    } finally {
      logDetectiveServerScope(scope);
      scope.dispose();
    }
  },
);


export const searchSeriesDetectiveGoogleBooks = onCall(
  { secrets: [GOOGLE_BOOKS_API_KEY], enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: DETECTIVE_SERVER_CALLABLE_TIMEOUT_SECONDS },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to use Series Detective.');
    const query = typeof request.data?.query === 'string' ? request.data.query.trim() : '';
    const startIndex = Number(request.data?.startIndex ?? 0);
    const maxResults = Number(request.data?.maxResults ?? 40);
    if (!query || query.length > 300) throw new HttpsError('invalid-argument', 'A valid Series Detective query is required.');

    const scope = createDetectiveServerScope('google-books');
    try {
      return await detectiveGoogleCatalog(query, startIndex, maxResults, scope);
    } catch (error) {
      console.warn('Series Detective Google Books catalog unavailable.', { code: detectiveServerScopeErrorCode(error) ?? 'upstream-failure' });
      return { totalItems: 0, items: [], seriesMetadataById: {}, providerStatus: 'unavailable' as const, providerErrorCode: detectiveServerScopeErrorCode(error) ?? 'upstream-failure' };
    } finally {
      logDetectiveServerScope(scope);
      scope.dispose();
    }
  },
);
