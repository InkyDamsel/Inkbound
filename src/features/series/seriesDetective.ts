import type { Format, UserBookRecord } from '../../types';
import type { SeriesDetectiveEdition, SeriesDetectiveWorkGroup, SeriesDetectiveCatalogResponse } from './seriesDetectiveCatalogTypes';
import { searchSeriesDetectiveHardcover } from './seriesDetectiveHardcoverApi';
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
  inferKnownDetectiveSeriesFromText,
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
  type DetectiveOpenLibraryCandidate,
  type DetectiveOpenLibraryContextCandidate,
} from './seriesDetectiveOpenLibraryApi';
import {
  type DetectiveMergeCandidate,
} from './seriesDetectiveMerge';
import { selectDetectiveBookMembership, membershipClaim, type DetectiveMembershipClaim } from './seriesDetectiveClaims';
import { mapWithConcurrency, planQuickDetectiveQueries } from './seriesDetectiveQueryPlan';
import { createDetectiveRequestScope, type DetectiveRequestFailure } from './seriesDetectiveRequestScope';
import { hasExplicitDetectiveSeriesBrand } from './seriesDetectiveBranding';
import { assembleDetectiveCandidates, classifySeriesCandidates } from './seriesDetectiveDiscovery';
export { classifySeriesCandidates, findLibraryBookForCandidate, resolveDetectiveOwnership } from './seriesDetectiveDiscovery';

type DetectiveSeriesAwareEdition = SeriesDetectiveEdition & {
  seriesName?: string;
  seriesOrder?: number;
};


const knownSeriesMetadataFromCatalogWork = (
  work: SeriesDetectiveWorkGroup,
  edition: SeriesDetectiveEdition,
  wantedSeriesName: string,
): SeriesDetectiveMatch | null => {
  const seriesAware = edition as DetectiveSeriesAwareEdition;
  const explicit = (edition.seriesMemberships ?? []).flatMap((membership) =>
    membership.name?.trim() ? [{ name: membership.name, position: membership.position ?? null }] : []);
  if (seriesAware.seriesName?.trim()) explicit.push({
    name: seriesAware.seriesName, position: typeof seriesAware.seriesOrder === 'number' ? seriesAware.seriesOrder : null,
  });
  const catalogMembership = selectDetectiveExplicitSeries(explicit, wantedSeriesName);
  if (catalogMembership) return catalogMembership;
  const titleMembership = selectDetectiveExplicitSeries(
    detectiveTitleSeriesHints(edition.title, work.title, edition.subtitle, work.subtitle), wantedSeriesName);
  if (titleMembership) return titleMembership;
  // Marketing descriptions can mention other works. Only a direct numbered
  // bibliographic phrase is a useful review hint, not a token co-occurrence.
  for (const description of [edition.publisherSummary, work.publisherSummary]) {
    const inferred = inferDetectiveSeriesFromDescription(description);
    if (inferred && detectiveSeriesNamesCompatible(inferred.name, wantedSeriesName)) return inferred;
  }
  for (const subtitle of [edition.subtitle, work.subtitle]) {
    const candidate = plausibleDetectiveSeriesSubtitle(subtitle);
    if (candidate && detectiveSeriesNamesCompatible(candidate, wantedSeriesName)) return { name: candidate, position: null };
  }
  return null;
};



const safeDetectiveTrim = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

const hardcoverContextCandidates = (
  groups: SeriesDetectiveWorkGroup[],
  wantedSeriesName: string,
  wantedAuthor: string,
): DetectiveMergeCandidate[] => {
  const wanted = canonicalDetectiveAuthor(wantedAuthor);
  return groups.flatMap((work) => {
    const exactAuthor = !wanted || work.authors.some((author) => detectiveAuthorsCompatible(wantedAuthor, author));

    return work.editions.flatMap((edition) => {
      const seriesAware = edition as DetectiveSeriesAwareEdition;
      const metadata = wantedSeriesName
        ? knownSeriesMetadataFromCatalogWork(work, edition, wantedSeriesName)
        : safeDetectiveTrim(seriesAware.seriesName)
          ? {
              name: safeDetectiveTrim(seriesAware.seriesName),
              position: typeof seriesAware.seriesOrder === 'number' && Number.isFinite(seriesAware.seriesOrder)
                ? seriesAware.seriesOrder
                : null,
            }
          : null;
      const structuredSeriesMatch = Boolean(
        wantedSeriesName && (edition.seriesMemberships?.some((membership) =>
          detectiveSeriesNamesCompatible(membership.name, wantedSeriesName))
          || (seriesAware.seriesName && detectiveSeriesNamesCompatible(seriesAware.seriesName, wantedSeriesName))),
      );
      if (!exactAuthor && !structuredSeriesMatch) return [];
      return [{
        work,
        edition,
        seriesName: metadata?.name,
        position: metadata?.position ?? null,
        provider: 'hardcover' as const,
        seriesProvider: metadata ? 'hardcover' as const : undefined,
        membershipClaims: edition.seriesMemberships?.length
          ? edition.seriesMemberships.flatMap((claim) => membershipClaim('hardcover', edition.externalEditionId, claim.name, claim.position, claim.externalSeriesId))
          : membershipClaim('hardcover', edition.externalEditionId, seriesAware.seriesName, seriesAware.seriesOrder),
        seriesStructured: structuredSeriesMatch || Boolean(!wantedSeriesName && (seriesAware.seriesName || edition.seriesMemberships?.length)),
      }];
    });
  });
};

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

const openLibrarySeriesHasBibliographicContext = (
  candidate: DetectiveOpenLibraryCandidate | DetectiveOpenLibraryContextCandidate,
): boolean => {
  const seriesName = candidate.seriesName?.trim();
  if (!seriesName) return false;

  return [
    candidate.work.title,
    candidate.work.subtitle,
    candidate.edition.title,
    candidate.edition.subtitle,
  ]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .some((value) => {
      const inferred = inferKnownDetectiveSeriesFromText(value, seriesName)
        ?? inferDetectiveSeriesFromTitle(value);
      return Boolean(inferred && detectiveSeriesNamesCompatible(inferred.name, seriesName));
    });
};

export interface SeriesDetectiveMatch {
  name: string;
  position: number | null;
  discoveryAuthor?: string;
  /** Evidence from verified seed detection; absent for provisional hints. */
  writeCandidate?: SeriesDetectiveCandidate;
}

export interface SeriesDetectiveCandidate {
  work: SeriesDetectiveWorkGroup;
  edition: SeriesDetectiveEdition;
  seriesName: string;
  position: number | null;
  verification?: 'verified' | 'review';
  membershipClaims?: DetectiveMembershipClaim[];
  evidenceDisputed?: boolean;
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
  /** Skip the short-lived in-memory catalog cache (used by explicit Retry). */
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
): Promise<SeriesDetectiveMatch | null> {
  const { workQuery, identifiers } = buildSeriesDetectionQueries(book);
  const scope = createDetectiveRequestScope(signal);
  const emptyGoogle = (): DetectiveGoogleCatalog => ({ items: [], seriesTitlesById: {} });
  const emptyCatalog = (): SeriesDetectiveCatalogResponse => ({ groups: [], totalItems: 0, providerStatus: 'unavailable' });
  const emptyOpenLibrary = (): [] => [];
  const [
    catalogs, openLibraryExact, openLibraryAuthor, openLibraryContext,
    hardcoverExact, hardcoverAuthor, prhExact, prhAuthor,
  ] = await Promise.all([
    Promise.all([workQuery, ...identifiers.slice(0, 2)].filter(Boolean).map((query) =>
      scope.run((requestSignal) => safeDetectiveSearch(query, requestSignal), emptyGoogle))),
    scope.run((requestSignal) => searchDetectiveOpenLibraryBook(book.work.title, book.work.author, requestSignal), emptyOpenLibrary),
    scope.run((requestSignal) => searchDetectiveOpenLibraryAuthor(book.work.author, requestSignal, undefined, true), emptyOpenLibrary),
    scope.run((requestSignal) => searchDetectiveOpenLibraryContext(book.work.title, book.work.author, requestSignal, false, undefined, true), emptyOpenLibrary),
    scope.run(() => searchSeriesDetectiveHardcover(workQuery, false, { exactTitle: book.work.title }), emptyCatalog),
    scope.run(() => searchSeriesDetectiveHardcover(book.work.author), emptyCatalog),
    scope.run(() => searchSeriesDetectivePenguinRandomHouse(workQuery, false, { exactTitle: book.work.title }), emptyCatalog),
    scope.run(() => searchSeriesDetectivePenguinRandomHouse(book.work.author), emptyCatalog),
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

  openLibraryCandidates.forEach((candidate) => {
    providerCandidates.push({
      work: candidate.work,
      edition: candidate.edition,
      seriesName: candidate.seriesName,
      position: candidate.position,
      provider: 'open-library',
      seriesProvider: 'open-library',
      membershipClaims: membershipClaim('open-library', candidate.edition.externalEditionId, candidate.seriesName, candidate.position),
      seriesStructured: candidate.seriesStructured === true,
    });
  });

  openLibraryContext.forEach((candidate) => {
    providerCandidates.push({
      work: candidate.work,
      edition: candidate.edition,
      seriesName: candidate.seriesName,
      position: candidate.position,
      provider: 'open-library',
      seriesProvider: candidate.seriesName ? 'open-library' : undefined,
      membershipClaims: membershipClaim('open-library', candidate.edition.externalEditionId, candidate.seriesName, candidate.position),
      seriesStructured: openLibrarySeriesHasBibliographicContext(candidate),
    });
  });

  providerCandidates.push(...hardcoverContextCandidates(
    [...hardcoverExact.groups, ...hardcoverAuthor.groups],
    '',
    book.work.author,
  ));
  providerCandidates.push(...prhContextCandidates(
    [...prhExact.groups, ...prhAuthor.groups],
    '',
    book.work.author,
  ));

  return selectDetectiveBookMembership(providerCandidates, book);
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
  const overrides = options.overrides ?? {};
  const scopedSeriesBookIds = new Set(seriesBookIds ?? []);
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
      scope.run(() => searchSeriesDetectiveHardcover(author), catalogFallback),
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

    openLibraryCandidates.forEach((candidate: DetectiveOpenLibraryCandidate) => {
      providerCandidates.push({
        work: candidate.work,
        edition: candidate.edition,
        seriesName: candidate.seriesName,
        position: candidate.position,
        provider: 'open-library',
        seriesProvider: candidate.seriesName ? 'open-library' : undefined,
        membershipClaims: membershipClaim('open-library', candidate.edition.externalEditionId, candidate.seriesName, candidate.position),
        // Search hits are not structured series evidence unless the provider
        // supplied actual membership, rather than a query-text association.
        seriesStructured: candidate.seriesStructured === true,
      });
    });

    openLibraryCrossAuthorContext.forEach((candidate) => {
      providerCandidates.push({
        work: candidate.work,
        edition: candidate.edition,
        seriesName: candidate.seriesName,
        position: candidate.position,
        provider: 'open-library',
        seriesProvider: candidate.seriesName ? 'open-library' : undefined,
        membershipClaims: membershipClaim('open-library', candidate.edition.externalEditionId, candidate.seriesName, candidate.position),
        seriesStructured: candidate.seriesStructured === true,
      });
    });

    providerCandidates.push(...hardcoverContextCandidates(
      [
        ...hardcoverSeriesAndAuthor.groups,
        ...hardcoverAuthor.groups,
      ],
      seriesName,
      author,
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
    const assembled = assembleDetectiveCandidates(seriesName, author, providerCandidates, seriesBooks, overrides);
    if (import.meta.env.DEV) {
      console.info('[Series Detective] discovery diagnostics', { seriesName, ...assembled.diagnostics });
    }
    return assembled.candidates;
  };

  // Do not cache discovery until every provider exposes reliable health and
  // pagination/completeness signals. Ownership is classified against the live
  // library for each request.
  const candidates = await discoverCandidates().finally(() => scope.dispose());
  const result = classifySeriesCandidates(seriesName, candidates, libraryBooks, overrides);
  result.providerReports = providerReports;
  result.completeness = providerReports.every((report) => report.status === 'unavailable' || report.status === 'timed-out' || report.status === 'rate-limited')
    ? 'unavailable' : 'partial';
  return result;
}
