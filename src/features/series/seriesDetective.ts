import type { Format, UserBookRecord } from '../../types';
import type { SeriesDetectiveEdition, SeriesDetectiveWorkGroup, SeriesDetectiveCatalogResponse } from './seriesDetectiveCatalogTypes';
import { searchSeriesDetectiveHardcover } from './seriesDetectiveHardcoverApi';
import { hardcoverContextCandidates } from './seriesDetectiveHardcoverCandidates';
import { searchSeriesDetectivePenguinRandomHouse, searchDetectivePrhAuthor } from './seriesDetectivePenguinRandomHouseApi';
import { resolveEffectiveSeriesMetadata } from './seriesLibrary';
import type { SeriesOverrides } from './seriesOverrides';
import {
  buildSeriesDetectionQueries,
  canonicalDetectiveAuthor,
  canonicalDetectiveSeries,
  selectDetectiveExplicitSeries,
  detectiveTitleSeriesHints,
  detectiveAuthorsCompatible,
  detectiveKnownAuthorsCompatible,
  comparableDetectiveTitle,
  detectiveSeriesNamesCompatible,
  inferDetectiveSeriesFromDescription,
  inferDetectiveSeriesFromTitle,
  normalizeDetectiveText,
  plausibleDetectiveSeriesSubtitle,
} from './seriesDetectiveEvidence';
import {
  searchDetectiveGoogleBooks,
  type DetectiveGoogleCatalog,
  type DetectiveGoogleVolume,
} from './seriesDetectiveGoogleApi';
import {
  searchDetectiveOpenLibraryAuthor,
  searchDetectiveOpenLibraryBook,
  searchDetectiveOpenLibraryContext,
  searchDetectiveOpenLibrarySeries,
} from './seriesDetectiveOpenLibraryApi';
import { openLibraryContextCandidates } from './seriesDetectiveOpenLibraryCandidates';
import {
  type DetectiveMergeCandidate,
} from './seriesDetectiveMerge';
import { selectDetectiveBookMembership, selectReportedDetectiveBookMembership, selectDetectiveSeedEvidence, selectDetectiveSeriesAlternatives, describeDetectiveSeedEvidence, assessDetectiveClaims, membershipClaim, type DetectiveMembershipClaim } from './seriesDetectiveClaims';
import { mapWithConcurrency, planQuickDetectiveQueries } from './seriesDetectiveQueryPlan';
import { createDetectiveRequestScope, type DetectiveRequestFailure } from './seriesDetectiveRequestScope';
import { hasExplicitDetectiveSeriesBrand } from './seriesDetectiveBranding';
import { assembleDetectiveCandidates, classifySeriesCandidates, describeDetectiveMembershipPreviews } from './seriesDetectiveDiscovery';
import { createDetectiveCandidateRegistry, projectDetectiveRosterCandidates } from './seriesDetectiveCandidateRegistry';
import { createDetectiveAuthorReuse, createDetectiveChoiceHandoff } from './seriesDetectiveAuthorReuse';
export { classifySeriesCandidates, findLibraryBookForCandidate, resolveDetectiveOwnership } from './seriesDetectiveDiscovery';

// Only this engine can retain evidence in the live registry. UI events select
// opaque references; they cannot supply or register replacement evidence.
const detectiveCandidateRegistry = createDetectiveCandidateRegistry();
interface DetectiveSeedHandoff {
  authorCatalog: SeriesDetectiveCatalogResponse;
  seedRecords: DetectiveMergeCandidate[];
}
let hardcoverAuthorReuse = createDetectiveAuthorReuse<DetectiveSeedHandoff>();
const choiceHandoff = createDetectiveChoiceHandoff<DetectiveSeedHandoff>();
export const resolveDetectiveAddReferences = (references: unknown) =>
  detectiveCandidateRegistry.resolveAdds(references);
export const resolveDetectiveUpdateReferences = (requests: unknown) =>
  detectiveCandidateRegistry.resolveUpdates(requests);
export const clearDetectiveCandidateReferences = () => {
  detectiveCandidateRegistry.clear();
  choiceHandoff.clear();
  hardcoverAuthorReuse = createDetectiveAuthorReuse<DetectiveSeedHandoff>();
};

const safeDetectiveTrim = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

const prhContextCandidates = (
  groups: SeriesDetectiveWorkGroup[],
  wantedSeriesName: string,
  wantedAuthor: string,
): DetectiveMergeCandidate[] => groups.flatMap((work) =>
  work.editions.flatMap((edition) => {
    const exactAuthor = !canonicalDetectiveAuthor(wantedAuthor)
      || work.authors.some((author) => detectiveAuthorsCompatible(wantedAuthor, author));
    const seriesName = safeDetectiveTrim(edition.seriesName);
    const structuredSeriesMatch = Boolean(
      wantedSeriesName
      && seriesName
      && detectiveSeriesNamesCompatible(seriesName, wantedSeriesName),
    );
    if (!exactAuthor && !structuredSeriesMatch) return [];
    return [{
      work,
      edition,
      seriesName,
      position: typeof edition.seriesOrder === 'number' && Number.isFinite(edition.seriesOrder)
        ? edition.seriesOrder
        : null,
      provider: 'penguin-random-house' as const,
      seriesProvider: seriesName ? 'penguin-random-house' as const : undefined,
      membershipClaims: membershipClaim('penguin-random-house', edition.externalEditionId, seriesName, edition.seriesOrder),
      seriesStructured: Boolean(seriesName),
    }];
  }),
);

export interface SeriesDetectiveMatch {
  name: string;
  position: number | null;
  discoveryAuthor?: string;
  /** A catalog-reported series is a discovery hint, not write authority. */
  reportedBy?: import('./seriesDetectiveCatalogTypes').SeriesDetectiveSource[];
  reportedPosition?: number;
  /** Bounded, read-only comparison of catalog records already retrieved. */
  preview?: {
    candidateCount: number;
    rows: Array<{ title: string; position: number | null; source: string; disputed: boolean; verifiedOrder: boolean }>;
  };
  /** Display evidence from verified seed detection; saving requires its issued reference. */
  writeCandidate?: SeriesDetectiveCandidate;
}

export interface SeriesDetectiveCandidate {
  /** Issued by this engine for the current investigation; never persisted. */
  candidateRef?: string;
  work: SeriesDetectiveWorkGroup;
  edition: SeriesDetectiveEdition;
  seriesName: string;
  position: number | null;
  verification?: 'verified' | 'review';
  membershipClaims?: DetectiveMembershipClaim[];
  evidenceDisputed?: boolean;
  /** Direct, title-matched catalog order for discovery only, even if a
   * separate edition identity is disputed. Never canonical write evidence. */
  discoveryOrder?: { position: number; source: string };
  /** Read-only ownership review reason; never an assertion of nonownership. */
  ownershipReview?: 'conflicting-identifiers' | 'multiple-library-matches' | 'possible-alternate-title';
}

export interface SeriesDetectiveOwnedEntry {
  /** Catalog record that was recognised as already being in the library. */
  candidate: SeriesDetectiveCandidate;
  /** The library book it matched. Read-only reference; never mutated here. */
  book: UserBookRecord;
}

export interface SeriesDetectiveProviderReport {
  provider: 'google-books' | 'open-library' | 'hardcover' | 'penguin-random-house';
  status: 'ok' | 'partial' | 'unavailable' | 'rate-limited' | 'timed-out';
  errorCode?: string;
  retrievedAt: string;
  /** Distinct work keys and distinct works with an explicit requested-series assertion. */
  workCount?: number;
  membershipWorkCount?: number;
}

export interface SeriesDetectiveResult {
  seriesName: string;
  candidates: SeriesDetectiveCandidate[];
  missing: SeriesDetectiveCandidate[];
  /** Catalog candidates already in the library (additive; `missing` is unchanged). */
  owned: SeriesDetectiveOwnedEntry[];
  completeness?: 'complete' | 'partial' | 'unavailable' | 'conflict';
  providerReports?: SeriesDetectiveProviderReport[];
}

export interface FindMissingSeriesOptions {
  /** Explicit Retry marker; roster caching remains disabled. */
  forceRefresh?: boolean;
  /**
   * The reader's manual series corrections. The canonical resolver applies
   * these first, so gap/next-book planning must see them too.
   */
  overrides?: SeriesOverrides;
}

const identifier = (volume: DetectiveGoogleVolume, type: 'ISBN_10' | 'ISBN_13'): string | undefined =>
  volume.volumeInfo?.industryIdentifiers?.find((item) => item.type === type)?.identifier;

const seriesMetadata = (
  volume: DetectiveGoogleVolume,
  catalog: DetectiveGoogleCatalog,
): SeriesDetectiveMatch | null => {
  const info = volume.volumeInfo?.seriesInfo;
  const memberships = info?.volumeSeries ?? [];
  const named = memberships.find((membership) => {
    const id = safeDetectiveTrim(membership.seriesId);
    return Boolean(id && catalog.seriesTitlesById[id]);
  });
  const membership = named ?? memberships[0];
  const seriesId = safeDetectiveTrim(named?.seriesId);
  const name = seriesId ? catalog.seriesTitlesById[seriesId] : undefined;
  const positionCandidate = membership?.orderNumber
    ?? membership?.issue?.find((issue) => typeof issue.issueOrderNumber === 'number')?.issueOrderNumber;
  const displayPosition = Number(info?.bookDisplayNumber?.match(/\d+(?:\.\d+)?/)?.[0]);
  const position = typeof positionCandidate === 'number' && Number.isFinite(positionCandidate)
    ? positionCandidate
    : Number.isFinite(displayPosition) ? displayPosition : null;

  if (name) return { name, position };

  const bibliographic = volume.inkboundBibliographicSeries;
  if (safeDetectiveTrim(bibliographic?.name)) {
    return {
      name: safeDetectiveTrim(bibliographic.name),
      position: typeof bibliographic.position === 'number' && Number.isFinite(bibliographic.position)
        ? bibliographic.position
        : position,
    };
  }

  return inferDetectiveSeriesFromDescription(volume.volumeInfo?.description)
    ?? inferDetectiveSeriesFromTitle(volume.volumeInfo?.title)
    ?? inferDetectiveSeriesFromTitle(volume.volumeInfo?.subtitle)
    // A plausible bare subtitle is only candidate evidence. It
    // is not a membership assertion and cannot verify a series.
    ?? (() => {
      const subtitle = plausibleDetectiveSeriesSubtitle(volume.volumeInfo?.subtitle);
      return subtitle ? { name: subtitle, position: null } : null;
    })();
};

const googleNamedMemberships = (volume: DetectiveGoogleVolume, catalog: DetectiveGoogleCatalog) =>
  (volume.volumeInfo?.seriesInfo?.volumeSeries ?? []).flatMap((membership) => {
    const id = safeDetectiveTrim(membership.seriesId);
    const name = id ? catalog.seriesTitlesById[id] : undefined;
    if (!name) return [];
    const order = membership.orderNumber ?? membership.issue?.find((issue) => typeof issue.issueOrderNumber === 'number')?.issueOrderNumber;
    return [{ name, position: typeof order === 'number' && Number.isFinite(order) ? order : null, id }];
  });

const knownSeriesMetadata = (
  volume: DetectiveGoogleVolume,
  catalog: DetectiveGoogleCatalog,
  wantedSeriesName: string,
): SeriesDetectiveMatch | null => {
  const named = selectDetectiveExplicitSeries(googleNamedMemberships(volume, catalog), wantedSeriesName);
  if (named) return named;
  const titles = selectDetectiveExplicitSeries(
    detectiveTitleSeriesHints(volume.volumeInfo?.title, volume.volumeInfo?.subtitle), wantedSeriesName);
  if (titles) return titles;
  const bibliographic = volume.inkboundBibliographicSeries;
  if (bibliographic?.explicit && bibliographic.name?.trim()) {
    return { name: bibliographic.name, position: bibliographic.position ?? null };
  }
  if (bibliographic?.name && detectiveSeriesNamesCompatible(bibliographic.name, wantedSeriesName)) {
    return { name: bibliographic.name, position: bibliographic.position ?? null };
  }
  const described = inferDetectiveSeriesFromDescription(volume.volumeInfo?.description);
  if (described && detectiveSeriesNamesCompatible(described.name, wantedSeriesName)) return described;
  const subtitle = plausibleDetectiveSeriesSubtitle(volume.volumeInfo?.subtitle);
  return subtitle && detectiveSeriesNamesCompatible(subtitle, wantedSeriesName)
    ? { name: subtitle, position: null } : null;
};

const safeDetectiveSearch = async (
  query: string,
  signal?: AbortSignal,
  onFailure?: (error: unknown) => void,
): Promise<DetectiveGoogleCatalog> => {
  try {
    const catalog = await searchDetectiveGoogleBooks(query, signal);
    if (catalog.providerStatus && catalog.providerStatus !== 'ok') onFailure?.(new Error(`Google catalog ${catalog.providerStatus}: ${catalog.providerErrorCode ?? 'unknown'}`));
    return catalog;
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn('Series Detective catalog query failed.', error);
    onFailure?.(error);
    return { items: [], seriesTitlesById: {} };
  }
};

export async function detectSeriesForBook(
  book: UserBookRecord,
  signal?: AbortSignal,
  onAlternatives?: (choices: SeriesDetectiveMatch[]) => void,
): Promise<SeriesDetectiveMatch | null> {
  // Capture the registry generation before requests start, so an account
  // change cannot authorize an older request that happens to finish later.
  const retainedCandidates = detectiveCandidateRegistry.begin(signal);
  const authorReuse = hardcoverAuthorReuse;
  const rememberChoices = choiceHandoff.begin();
  authorReuse.forget(signal);
  const { workQuery, identifiers } = buildSeriesDetectionQueries(book);
  const scope = createDetectiveRequestScope(signal);
  const seedFailures: Array<{ query: string; reason: string }> = [];
  const fallback = <T>(query: string, value: T) => (reason: DetectiveRequestFailure): T => {
    seedFailures.push({ query, reason });
    return value;
  };
  const emptyGoogle = (reason: DetectiveRequestFailure): DetectiveGoogleCatalog => ({ items: [], seriesTitlesById: {},
    providerStatus: reason === 'timed-out' ? 'timed-out' : 'unavailable', providerErrorCode: reason });
  const emptyCatalog = (query: string) => (reason: DetectiveRequestFailure): SeriesDetectiveCatalogResponse =>
    fallback(query, { groups: [], totalItems: 0, providerStatus: reason === 'timed-out' ? 'timed-out' : 'unavailable', providerErrorCode: reason } as SeriesDetectiveCatalogResponse)(reason);
  const emptyOpenLibrary = (query: string) => fallback<[]>(query, []);
  const [
    catalogs, openLibraryExact, openLibraryAuthor, openLibraryContext,
    hardcoverExact, hardcoverAuthor, prhExact, prhAuthor,
  ] = await Promise.all([
    Promise.all([workQuery, ...identifiers.slice(0, 2)].filter(Boolean).map((query) =>
      scope.run((requestSignal) => safeDetectiveSearch(query, requestSignal, () => {
        seedFailures.push({ query: 'google-books', reason: 'provider-incomplete-or-failed' });
      }), emptyGoogle))),
    scope.run((requestSignal) => searchDetectiveOpenLibraryBook(book.work.title, book.work.author, requestSignal), emptyOpenLibrary('open-library-exact')),
    scope.run((requestSignal) => searchDetectiveOpenLibraryAuthor(book.work.author, requestSignal, undefined, true), emptyOpenLibrary('open-library-author')),
    scope.run((requestSignal) => searchDetectiveOpenLibraryContext(book.work.title, book.work.author, requestSignal, false, undefined, true), emptyOpenLibrary('open-library-context')),
    scope.run(() => searchSeriesDetectiveHardcover(workQuery, false, { exactTitle: book.work.title }), emptyCatalog('hardcover-exact')),
    scope.run(() => searchSeriesDetectiveHardcover(book.work.author), emptyCatalog('hardcover-author')),
    scope.run(() => searchSeriesDetectivePenguinRandomHouse(workQuery, false, { exactTitle: book.work.title }), emptyCatalog('prh-exact')),
    scope.run(() => searchSeriesDetectivePenguinRandomHouse(book.work.author), emptyCatalog('prh-author')),
  ]).finally(() => scope.dispose());
  if (signal?.aborted) throw new DOMException('Series Detective search aborted.', 'AbortError');

  const openLibraryCandidates = [...openLibraryExact, ...openLibraryAuthor];

  const providerCandidates: DetectiveMergeCandidate[] = [];

  catalogs.forEach((catalog) => {
    catalog.items.forEach((volume) => {
      const candidate = mergeCandidateFromGoogleVolume(volume, catalog, undefined, book.work.author);
      if (!candidate) return;

      providerCandidates.push(candidate);
    });
  });

  providerCandidates.push(...openLibraryContextCandidates(openLibraryCandidates));
  providerCandidates.push(...openLibraryContextCandidates(openLibraryContext));

  providerCandidates.push(...hardcoverContextCandidates(
    [...hardcoverExact.groups, ...hardcoverAuthor.groups],
    '',
  ));
  providerCandidates.push(...prhContextCandidates(
    [...prhExact.groups, ...prhAuthor.groups],
    '',
    book.work.author,
  ));

  const match = selectDetectiveBookMembership(providerCandidates, book)
    ?? selectReportedDetectiveBookMembership(providerCandidates, book);
  const alternatives = !match ? selectDetectiveSeriesAlternatives(providerCandidates, book) : [];
  const offered = alternatives.length > 1 && Boolean(onAlternatives) && rememberChoices(
    signal, book.work.author, book.id, alternatives.map((choice) => choice.name),
    { authorCatalog: hardcoverAuthor, seedRecords: selectDetectiveSeedEvidence(providerCandidates, book) },
  );
  if (offered) onAlternatives?.(describeDetectiveMembershipPreviews(alternatives, providerCandidates, book));
  if (import.meta.env.DEV) {
    const catalogStatus = (result: SeriesDetectiveCatalogResponse) => ({
      status: result.providerStatus ?? 'not-reported', errorCode: result.providerErrorCode, groups: result.groups.length,
    });
    console.info('[Series Detective] seed evidence', JSON.stringify({
      title: book.work.title,
      outcome: match?.writeCandidate ? 'verified' : match ? 'catalog-reported' : offered ? 'multiple-catalog-memberships' : 'no-match',
      alternatives: offered ? alternatives.map((choice) => choice.name) : [],
      series: match?.name,
      providerResults: {
        hardcoverExact: catalogStatus(hardcoverExact), hardcoverAuthor: catalogStatus(hardcoverAuthor),
        prhExact: catalogStatus(prhExact), prhAuthor: catalogStatus(prhAuthor),
        google: catalogs.map((catalog) => ({ status: catalog.providerStatus ?? 'not-reported',
          errorCode: catalog.providerErrorCode, items: catalog.items.length })),
        openLibrary: { exact: openLibraryExact.length, author: openLibraryAuthor.length, context: openLibraryContext.length },
      },
      failures: seedFailures,
      ...describeDetectiveSeedEvidence(providerCandidates, book),
    }));
  }
  if (match) authorReuse.remember(signal, book.work.author, match.name, book.id, {
    authorCatalog: hardcoverAuthor,
    seedRecords: selectDetectiveSeedEvidence(providerCandidates, book),
  });
  return match?.writeCandidate
    ? { ...match, writeCandidate: retainedCandidates.retain(match.writeCandidate, book.id) }
    : match;
}

const detectiveCoverUrl = (volume: DetectiveGoogleVolume): string | undefined => {
  const links = volume.volumeInfo?.imageLinks;
  const source = links?.extraLarge ?? links?.large ?? links?.medium ?? links?.small ?? links?.thumbnail ?? links?.smallThumbnail;
  return (typeof source === 'string' ? source : undefined)?.replace(/^http:/, 'https:').replace('&edge=curl', '').replace('zoom=1', 'zoom=2');
};

const detectivePublicationYear = (value?: string): number => {
  const match = (typeof value === 'string' ? value : '').match(/\b(1[0-9]{3}|20[0-9]{2}|21[0-9]{2})\b/);
  return match ? Number(match[0]) : 0;
};

const mergeCandidateFromGoogleVolume = (
  volume: DetectiveGoogleVolume,
  catalog: DetectiveGoogleCatalog,
  wantedSeriesName: string | undefined,
  wantedAuthor: string,
): DetectiveMergeCandidate | null => {
  const metadata = wantedSeriesName
    ? knownSeriesMetadata(volume, catalog, wantedSeriesName)
    : seriesMetadata(volume, catalog);
  const info = volume.volumeInfo;
  const title = safeDetectiveTrim(info?.title);
  if (!title) return null;

  const format: Format = volume.saleInfo?.isEbook ? 'ebook' : 'hardcover';
  const authors = info?.authors?.length ? info.authors : ['Unknown author'];
  const canonicalWantedAuthor = canonicalDetectiveAuthor(wantedAuthor);
  const authorIsUsable = canonicalWantedAuthor && canonicalWantedAuthor !== 'unknown author';
  const exactAuthor = !authorIsUsable || authors.some((name) => detectiveAuthorsCompatible(wantedAuthor, name));
  const hasStructuredSeries = Boolean(
    (info?.seriesInfo?.volumeSeries ?? []).some((membership) => {
      const id = safeDetectiveTrim(membership.seriesId);
      return Boolean(id && catalog.seriesTitlesById[id]);
    }),
  );

  const bibliographicSeriesMatchesRequested = Boolean(
    wantedSeriesName
    && volume.inkboundBibliographicSeries?.name
    && detectiveSeriesNamesCompatible(volume.inkboundBibliographicSeries.name, wantedSeriesName),
  );
  const explicitBibliographicSeriesMatch = Boolean(
    bibliographicSeriesMatchesRequested
    && volume.inkboundBibliographicSeries?.explicit === true,
  );
  const weakBibliographicSeriesMatch = Boolean(
    bibliographicSeriesMatchesRequested
    && volume.inkboundBibliographicSeries?.explicit === false,
  );

  // A verified match to the requested series is stronger than an author-string
  // mismatch. This matters for shared-world/multi-author series and for harmless
  // catalog spelling differences (for example transposed letters in an author
  // name). Metadata-thin records still require an author match.
  const explicitCompatibleSeries = Boolean(
    metadata?.name
    && wantedSeriesName
    && detectiveSeriesNamesCompatible(metadata.name, wantedSeriesName),
  );
  const explicitTitleBrand = Boolean(wantedSeriesName && hasExplicitDetectiveSeriesBrand({
    work: { title, subtitle: info?.subtitle, authors } as SeriesDetectiveWorkGroup,
    edition: { title, subtitle: info?.subtitle } as SeriesDetectiveEdition,
    provider: 'google-books',
    position: null,
  }, wantedSeriesName));
  if (
    !hasStructuredSeries
    && !explicitBibliographicSeriesMatch
    && !explicitCompatibleSeries
    && !explicitTitleBrand
    && !exactAuthor
  ) return null;

  // Plain bibliographic series labels are useful discovery evidence, but they
  // are not strong enough to override an author mismatch. This preserves later
  // books in a same-author series without re-admitting unrelated Hades /
  // Persephone retellings from other authors.
  if (weakBibliographicSeriesMatch && !exactAuthor) return null;

  const edition: SeriesDetectiveEdition = {
    source: 'google-books',
    externalEditionId: volume.id,
    title,
    subtitle: info?.subtitle,
    authors,
    publisherSummary: info?.description,
    genres: info?.categories ?? [],
    publisher: info?.publisher,
    publicationDate: info?.publishedDate,
    publicationYear: detectivePublicationYear(info?.publishedDate),
    language: info?.language,
    format,
    isbn10: identifier(volume, 'ISBN_10'),
    isbn13: identifier(volume, 'ISBN_13'),
    pageCount: info?.pageCount,
    coverUrl: detectiveCoverUrl(volume),
    binding: volume.saleInfo?.isEbook ? 'Digital' : undefined,
    specialFeatures: [],
  };
  const work: SeriesDetectiveWorkGroup = {
    key: `google-books:${normalizeDetectiveText(title)}::${canonicalDetectiveAuthor(authors[0])}`,
    title,
    subtitle: info?.subtitle,
    authors,
    publisherSummary: info?.description,
    genres: info?.categories ?? [],
    editions: [edition],
  };

  return {
    work,
    edition,
    seriesName: metadata?.name,
    position: metadata?.position ?? null,
    provider: 'google-books',
    seriesProvider: metadata ? 'google-books' : undefined,
    membershipClaims: (info?.seriesInfo?.volumeSeries ?? []).flatMap((membership) => {
      const id = safeDetectiveTrim(membership.seriesId);
      return membershipClaim('google-books', volume.id, id ? catalog.seriesTitlesById[id] : undefined,
        membership.orderNumber ?? membership.issue?.find((issue) => typeof issue.issueOrderNumber === 'number')?.issueOrderNumber, id);
    }),
    seriesStructured: metadata
      ? Boolean(
          googleNamedMemberships(volume, catalog).some((membership) => detectiveSeriesNamesCompatible(membership.name, metadata.name))
          || (volume.inkboundBibliographicSeries?.explicit === true
            && detectiveSeriesNamesCompatible(volume.inkboundBibliographicSeries.name, metadata.name))
        )
      : undefined,
  };
};

export async function findMissingSeriesBooks(
  seriesName: string,
  author: string,
  libraryBooks: UserBookRecord[],
  signal?: AbortSignal,
  seriesBookIds?: string[],
  options: FindMissingSeriesOptions = {},
): Promise<SeriesDetectiveResult> {
  const retainedCandidates = detectiveCandidateRegistry.begin(signal);
  const overrides = options.overrides ?? {};
  const scopedSeriesBookIds = new Set(seriesBookIds ?? []);
  // Reuse only the exact author query already completed in this same
  // investigation; a new retry/controller always issues its own lookup.
  const choice = choiceHandoff.take(signal, author, seriesName, seriesBookIds ?? []);
  if (choice.kind === 'invalid') throw new DOMException('Series choice expired. Retry discovery.', 'AbortError');
  const ordinaryHandoff = hardcoverAuthorReuse.take(signal, author, seriesName, seriesBookIds ?? []);
  const seedHandoff = choice.kind === 'selected' ? choice.result : ordinaryHandoff;
  const reusedHardcoverAuthor = seedHandoff?.authorCatalog;
  // An entry point is a hint, not a limit on discovery. Include every owned
  // installment carrying the same verified series identity as additional
  // anchors, even when the library grouped authors into separate clusters.
  const seriesBooks = libraryBooks.filter((book) => {
    const resolved = resolveEffectiveSeriesMetadata(book, overrides);
    return scopedSeriesBookIds.has(book.id)
      || Boolean(resolved && detectiveSeriesNamesCompatible(resolved.name, seriesName));
  });
  // Keep the identifier lookup relevant to this investigation, not the entire library.
  const relevantOwnedBooks = [...seriesBooks, ...libraryBooks.filter((book) => !seriesBooks.includes(book)
    && (detectiveKnownAuthorsCompatible(book.work.author, author)
      || seriesBooks.some((anchor) => detectiveKnownAuthorsCompatible(book.work.author, anchor.work.author))))];
  const ownedIsbns = [...new Set(relevantOwnedBooks.flatMap((book) => buildSeriesDetectionQueries(book).identifiers))];
  const queries = planQuickDetectiveQueries({
    seriesName, author, knownPositions: [], anchorTitles: seriesBooks.map((book) => book.work.title),
  });
  const scope = createDetectiveRequestScope(signal);
  // Discovery does not yet carry reliable availability/completeness signals
  // from every provider. Until it does, do not reuse a roster that may have
  // silently omitted Google Books or Open Library results.
  const providerReports: SeriesDetectiveProviderReport[] = [];
  const googleFailures: unknown[] = [];
  const openLibraryFailures: unknown[] = [];
  const recordOpenLibraryFailure = (error: unknown) => { openLibraryFailures.push(error); };
  const discoverCandidates = async (): Promise<SeriesDetectiveCandidate[]> => {
    const googleFallback = (reason: DetectiveRequestFailure): DetectiveGoogleCatalog => {
      googleFailures.push(reason);
      return { items: [], seriesTitlesById: {}, providerStatus: reason === 'timed-out' ? 'timed-out' : 'unavailable', providerErrorCode: reason };
    };
    const olFallback = (reason: DetectiveRequestFailure): [] => {
      openLibraryFailures.push(reason);
      return [];
    };
    const catalogFallback = (reason: DetectiveRequestFailure): SeriesDetectiveCatalogResponse => ({
      groups: [], totalItems: 0, providerStatus: reason === 'timed-out' ? 'timed-out' : 'unavailable', providerErrorCode: reason,
    });
    const [
      queryCatalogs, googleAuthorCatalog,
      openLibrarySeriesCandidates, openLibraryAuthorCandidates, openLibraryCrossAuthorContext,
      hardcoverSeriesAndAuthor, hardcoverAuthor,
      prhSeriesAndAuthor, prhAuthor,
    ] = await Promise.all([
      mapWithConcurrency(queries, 2, (query) =>
        scope.run((requestSignal) => safeDetectiveSearch(query, requestSignal, (error) => googleFailures.push(error)), googleFallback)),
      // A single author page is supplemental, not an unbounded bibliography.
      author.trim() ? scope.run((requestSignal) => safeDetectiveSearch(
        `inauthor:"${author.replace(/"/g, '')}"`, requestSignal, (error) => googleFailures.push(error)), googleFallback)
        : Promise.resolve<DetectiveGoogleCatalog>({ items: [], seriesTitlesById: {} }),
      scope.run((requestSignal) => searchDetectiveOpenLibrarySeries(seriesName, author, requestSignal, recordOpenLibraryFailure, true), olFallback),
      scope.run((requestSignal) => searchDetectiveOpenLibraryAuthor(author, requestSignal, recordOpenLibraryFailure, true), olFallback),
      scope.run((requestSignal) => searchDetectiveOpenLibraryContext(seriesName, author, requestSignal, true, recordOpenLibraryFailure, true), olFallback),
      scope.run(() => searchSeriesDetectiveHardcover(`${seriesName} ${author}`, true, {
        seriesName, anchorTitles: seriesBooks.map((book) => book.work.title), anchorAuthor: author,
        anchorBooks: seriesBooks.map((book) => ({ title: book.work.title, author: book.work.author })),
        ownedIsbns,
      }), catalogFallback),
      scope.run(() => reusedHardcoverAuthor !== undefined
        ? Promise.resolve(reusedHardcoverAuthor)
        : searchSeriesDetectiveHardcover(author), catalogFallback),
      scope.run(() => searchSeriesDetectivePenguinRandomHouse(`${seriesName} ${author}`, true, {
        seriesName, anchorTitles: seriesBooks.map((book) => book.work.title),
      }), catalogFallback),
      scope.run((requestSignal) => searchDetectivePrhAuthor(author, requestSignal), catalogFallback),
    ]);
    if (signal?.aborted) throw new DOMException('Series Detective search aborted.', 'AbortError');
    const googleAuthorCatalogs = [googleAuthorCatalog];
    const retrievedAt = new Date().toISOString();
    const summarizeProvider = (
      provider: SeriesDetectiveProviderReport['provider'],
      results: Array<{ providerStatus?: SeriesDetectiveProviderReport['status']; providerErrorCode?: string }>,
    ) => {
      const failed = results.filter((result) => result.providerStatus !== 'ok');
      providerReports.push({
        provider,
        status: failed.length ? (results.every((result) => result.providerStatus === 'rate-limited') ? 'rate-limited' : results.every((result) => result.providerStatus === 'timed-out') ? 'timed-out' : results.every((result) => result.providerStatus === 'unavailable' || result.providerStatus === 'rate-limited' || result.providerStatus === 'timed-out') ? 'unavailable' : 'partial') : 'ok',
        errorCode: failed.some((result) => result.providerErrorCode === 'rate-limited') ? 'rate-limited' : failed.map((result) => result.providerErrorCode).find(Boolean),
        retrievedAt,
      });
    };
    summarizeProvider('hardcover', [hardcoverSeriesAndAuthor, hardcoverAuthor]);
    summarizeProvider('penguin-random-house', [prhSeriesAndAuthor, prhAuthor]);
    // Google and Open Library currently swallow some individual lookup errors.
    // Never advertise them as healthy until all failure paths are instrumented.
    providerReports.push({
      provider: 'google-books',
      status: googleFailures.length >= queries.length + (author.trim() ? 1 : 0)
        && ![...queryCatalogs, ...googleAuthorCatalogs].some((catalog) => catalog.items.length) ? 'unavailable' : 'partial',
      errorCode: googleFailures.includes('timed-out') ? 'deadline-reached' : googleFailures.length ? 'query-failed' : 'bounded-first-pass',
      retrievedAt,
    });
    providerReports.push({ provider: 'open-library', status: openLibraryFailures.length >= 3 && !openLibrarySeriesCandidates.length && !openLibraryAuthorCandidates.length && !openLibraryCrossAuthorContext.length ? 'unavailable' : 'partial', errorCode: openLibraryFailures.includes('timed-out') ? 'deadline-reached' : openLibraryFailures.length ? 'query-failed' : 'bounded-first-pass', retrievedAt });
    const catalogs = [...queryCatalogs, ...googleAuthorCatalogs];
    const openLibraryCandidates = [...openLibrarySeriesCandidates, ...openLibraryAuthorCandidates];

    const providerCandidates: DetectiveMergeCandidate[] = [];

    // Resolve named provider IDs across pages only from the provider's own
    // ID-to-name response. An owned book or a keyword hit cannot relabel an
    // unrelated (or unresolved) provider series ID as the reader's series.
    const googleSeriesTitles = Object.assign({}, ...catalogs.map((catalog) => catalog.seriesTitlesById));
    catalogs.forEach((catalog) => {
      const namedCatalog = { ...catalog, seriesTitlesById: googleSeriesTitles };
      catalog.items.forEach((volume) => {
        const candidate = mergeCandidateFromGoogleVolume(volume, namedCatalog, seriesName, author);
        if (candidate) providerCandidates.push(candidate);
      });
    });

    providerCandidates.push(...openLibraryContextCandidates(openLibraryCandidates));
    providerCandidates.push(...openLibraryContextCandidates(openLibraryCrossAuthorContext));

    providerCandidates.push(...hardcoverContextCandidates(
      [
        ...hardcoverSeriesAndAuthor.groups,
        ...hardcoverAuthor.groups,
      ],
      seriesName,
    ));
    providerCandidates.push(...prhContextCandidates(
      [
        ...prhSeriesAndAuthor.groups,
        ...prhAuthor.groups,
      ],
      seriesName,
      author,
    ));

    // Successful transport is not evidence of successful series retrieval.
    // Count distinct work keys rather than repeated queries or editions.
    for (const report of providerReports) {
      const records = providerCandidates.filter((candidate) => candidate.provider === report.provider);
      report.workCount = new Set(records.map((candidate) => candidate.work.key)).size;
      report.membershipWorkCount = new Set(records.filter((candidate) =>
        candidate.membershipClaims?.some((claim) => detectiveSeriesNamesCompatible(claim.seriesName, seriesName)))
        .map((candidate) => candidate.work.key)).size;
    }
    // Re-evaluate raw seed evidence alongside fresh roster evidence. Never
    // copy the seed's verification decision or opaque write reference.
    // Provider counts above describe roster retrieval, not this handoff.
    const seedRecords = seedHandoff?.seedRecords ?? [];
    // Explicit catalog choices must never fall back to the custom/renamed
    // collection alias expansion when the selected label is missing upstream.
    const assembled = choice.kind === 'selected'
      ? assembleDetectiveCandidates(seriesName, author, [...providerCandidates, ...seedRecords], seriesBooks, overrides, true)
      : assembleDetectiveCandidates(seriesName, author, [...providerCandidates, ...seedRecords], seriesBooks, overrides);
    if (import.meta.env.DEV) {
      console.info('[Series Detective] discovery diagnostics', { seriesName, ...assembled.diagnostics });
      // Bounded catalog-only evidence summary; no credentials, reader IDs,
      // library state, raw descriptions, or mutation references.
      console.info('[Series Detective] roster evidence', JSON.stringify({
        seedRecords: seedRecords.length,
        titleDisputes: assembled.diagnostics.titleDisputes,
        rows: assembled.candidates.slice(0, 20).map((candidate) => {
          const claims = candidate.membershipClaims ?? [];
          const assessment = assessDetectiveClaims(candidate.seriesName, claims, candidate.evidenceDisputed);
          // Group repeated assertions for diagnostics only; the full original
          // evidence is retained and evaluated above. Keep distinct series IDs
          // distinct without exposing external record identifiers.
          const grouped = new Map<string, { provider: string; seriesName: string; position: number | null; count: number }>();
          for (const claim of claims) {
            const key = JSON.stringify([claim.provider, claim.seriesName, claim.position, claim.externalSeriesId ?? null]);
            const existing = grouped.get(key);
            if (existing) existing.count++;
            else grouped.set(key, { provider: claim.provider, seriesName: claim.seriesName, position: claim.position, count: 1 });
          }
          return {
            title: candidate.work.title,
            editionTitle: candidate.edition.title,
            editionSource: candidate.edition.source,
            verification: candidate.verification,
            position: candidate.position,
            evidenceDisputed: Boolean(candidate.evidenceDisputed),
            assessment,
            claims: [...grouped.values()].slice(0, 24),
            distinctClaimGroups: grouped.size,
            claimCount: claims.length,
          };
        }),
      }));
    }
    return assembled.candidates;
  };

  // Do not cache discovery until every provider exposes reliable health and
  // pagination/completeness signals. Ownership is classified against the live
  // library for each request.
  const discovered = await discoverCandidates().finally(() => scope.dispose());
  if (choice.kind === 'selected' && !choice.isCurrent()) throw new DOMException('Series choice expired. Retry discovery.', 'AbortError');
  // An ambiguous seed is an exploration, not permission to write. Even
  // independently corroborated roster rows issue no opaque save reference.
  const candidates = projectDetectiveRosterCandidates(discovered, retainedCandidates.retain, choice.kind === 'selected');
  const result = classifySeriesCandidates(seriesName, candidates, libraryBooks, overrides);
  result.providerReports = providerReports;
  result.completeness = providerReports.every((report) => report.status === 'unavailable' || report.status === 'timed-out' || report.status === 'rate-limited')
    ? 'unavailable' : 'partial';
  return result;
}
