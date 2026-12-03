import type { UserBookRecord } from '../../types';
import type { SeriesDetectiveCandidate, SeriesDetectiveOwnedEntry, SeriesDetectiveResult } from './seriesDetective';
import type { SeriesOverrides } from './seriesOverrides';
import { resolveEffectiveSeriesMetadata } from './seriesLibrary';
import { canonicalDetectiveAuthor, canonicalDetectiveSeries, compactDetectiveIsbn, comparableDetectiveTitle, detectiveAuthorsCompatible, detectiveSeriesNamesCompatible } from './seriesDetectiveEvidence';
import { mergeDetectiveCandidates, detectiveCandidatesAreSameWork, type DetectiveMergeCandidate } from './seriesDetectiveMerge';
import { assessDetectiveClaims, type DetectiveMembershipClaim } from './seriesDetectiveClaims';
import { hasExplicitDetectiveSeriesBrand, classifyDetectiveSeriesAdmission, isDetectiveRosterNoise, isDetectiveSeriesTitleCandidate } from './seriesDetectiveBranding';

const safeDetectiveTrim = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

const DERIVATIVE_SERIES_PRODUCT_PATTERN =
  /\b(?:box(?:ed)?\s+set|collection\s+set|series\s+sampler|sampler|coloring\s+book|colouring\s+book|omnibus|anthology|complete\s+.*\s+set|\d+[- ]book\s+(?:box\s+)?set|\d+[- ]book\s+collection)\b/i;

const isDerivativeSeriesProduct = (candidate: DetectiveMergeCandidate): boolean => {
  const values = [
    candidate.work.title,
    candidate.work.subtitle,
    candidate.edition.title,
    candidate.edition.subtitle,
    candidate.edition.editionName,
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  return values.some((value) => DERIVATIVE_SERIES_PRODUCT_PATTERN.test(value));
};

// A catalog entry naming the series itself is not evidence of a distinct book.
// Restrict this guard to exact series-name metadata labels; never infer from
// position or fuzzy title similarity, and leave ambiguous works reviewable.
const isSeriesMetadataRecord = (candidate: DetectiveMergeCandidate, seriesName: string): boolean => {
  const title = candidate.work.title.trim();
  const normalized = canonicalDetectiveSeries(title);
  const wanted = canonicalDetectiveSeries(seriesName);
  if (!normalized || !wanted) return false;
  if (!/\b(?:series|saga|books)\s*$/i.test(title)) return false;
  return normalized === wanted;
};

const hasMergedKnownSeriesContext = (
  candidate: DetectiveMergeCandidate,
  wantedSeriesName: string,
): boolean => {
  if ((candidate.providerSources?.length ?? 1) < 2) return false;

  const wanted = canonicalDetectiveSeries(wantedSeriesName);
  if (!wanted) return false;

  const workTitle = canonicalDetectiveSeries(candidate.work.title);
  const wantedWords = wanted.split(' ').filter(Boolean).length;
  const workTitleWords = workTitle.split(' ').filter(Boolean).length;
  const brandOnlyWorkTitle = workTitle === wanted
    || (workTitle.endsWith(` ${wanted}`) && workTitleWords <= wantedWords + 1);
  if (brandOnlyWorkTitle) return false;

  return [
    candidate.work.title,
    candidate.work.subtitle,
    candidate.edition.title,
    candidate.edition.subtitle,
  ]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .some((value) => {
      const normalized = canonicalDetectiveSeries(value);
      return Boolean(
        normalized
        && (normalized.includes(wanted) || detectiveSeriesNamesCompatible(value, wantedSeriesName)),
      );
    });
};

/**
 * The single rule for "is this catalog candidate already in the library".
 * Used for both `missing` and `owned` so the two can never disagree.
 * Matching is by exact comparable title, stored external work key, or ISBN.
 */
export const findLibraryBookForCandidate = (
  candidate: SeriesDetectiveCandidate,
  libraryBooks: UserBookRecord[],
): UserBookRecord | null => {
  const candidateTitle = comparableDetectiveTitle(candidate.work.title, candidate.seriesName);
  const candidateIsbns = [candidate.edition.isbn13, candidate.edition.isbn10]
    .map(compactDetectiveIsbn)
    .filter(Boolean);

  return libraryBooks.find((book) => {
    // A shared title is not a work identity: different authors can publish
    // books with the same title. Preserve exact external identifiers, and
    // require compatible authors for title-based ownership reconciliation.
    if (candidate.work.key && safeDetectiveTrim(book.work.externalWorkId) === candidate.work.key) return true;
    if (
      candidateTitle
      && comparableDetectiveTitle(book.work.title, candidate.seriesName) === candidateTitle
      && candidate.work.authors.some((author) =>
        Boolean(canonicalDetectiveAuthor(author))
        && detectiveAuthorsCompatible(author, book.work.author))
    ) return true;
    if (!candidateIsbns.length) return false;
    return book.editions.some((edition) =>
      [edition.isbn13, edition.isbn10, edition.isbn]
        .map(compactDetectiveIsbn)
        .filter(Boolean)
        .some((isbn) => candidateIsbns.includes(isbn)),
    );
  }) ?? null;
};

/**
 * Splits catalog candidates into owned / missing against the CURRENT library.
 * UI calls this again whenever the library changes (for example right after
 * "Add Book") so a just-added book moves out of Missing without a new network
 * lookup.
 */
export const classifySeriesCandidates = (
  seriesName: string,
  candidates: SeriesDetectiveCandidate[],
  libraryBooks: UserBookRecord[],
): SeriesDetectiveResult => {
  const owned: SeriesDetectiveOwnedEntry[] = [];
  const missing: SeriesDetectiveCandidate[] = [];
  candidates.forEach((candidate) => {
    const book = findLibraryBookForCandidate(candidate, libraryBooks);
    if (book) owned.push({ candidate, book });
    else missing.push(candidate);
  });
  // No provider in this pipeline supplies a trusted complete-series total.
  // A nonempty roster is partial, never automatically complete.
  return { seriesName, candidates, missing, owned, completeness: candidates.length ? 'partial' : 'unavailable' };
};

/** Network-free production roster assembly. Provider adapters supply raw records,
 * not trusted candidates; this is also the entry point for fixture tests. */
export function assembleDetectiveCandidates(
  seriesName: string, author: string, providerCandidates: DetectiveMergeCandidate[],
  seriesBooks: UserBookRecord[], overrides: SeriesOverrides = {},
) {
  const seen = new Map<string, SeriesDetectiveCandidate>();
  // Position is ordering metadata, never work identity. Providers frequently
  // omit or misreport it, so pruning to one candidate per position can delete
  // legitimate sibling works. Merge/dedupe by work identity and ISBN only.
  // Filter obvious products before merging so an adaptation cannot lend its
  // series number or publisher to a different novel.
  const isNoise = (candidate: DetectiveMergeCandidate) =>
    isDerivativeSeriesProduct(candidate) || isDetectiveRosterNoise(candidate, seriesName);
  const isOwnedAnchor = (candidate: DetectiveMergeCandidate) => seriesBooks.some((book) =>
    comparableDetectiveTitle(book.work.title, seriesName) === comparableDetectiveTitle(candidate.work.title, seriesName)
    && Boolean(canonicalDetectiveAuthor(book.work.author))
    && candidate.work.authors.some((name) => detectiveAuthorsCompatible(book.work.author, name)));
  // Preserve owned catalog evidence independently of the missing-work filter.
  // Do not allow boxed sets or adaptations to strengthen unrelated novels.
  const ownedAnchorRecords = providerCandidates.filter(isOwnedAnchor);
  const eligibleProviderCandidates = providerCandidates.filter((candidate) => !isNoise(candidate));
  const mergedProviderCandidates = mergeDetectiveCandidates(eligibleProviderCandidates)
    .filter((candidate) => !isDerivativeSeriesProduct(candidate) && !isDetectiveRosterNoise(candidate, seriesName));

  const addCandidate = (candidate: SeriesDetectiveCandidate) => {
    const titleKey = comparableDetectiveTitle(candidate.work.title, candidate.seriesName);
    const authorKey = canonicalDetectiveAuthor(candidate.work.authors[0]);
    const candidateIsbns = [candidate.edition.isbn13, candidate.edition.isbn10]
      .map(compactDetectiveIsbn).filter(Boolean);
    const isbnKey = candidateIsbns[0];
    // Series position is ordering metadata, not work identity. Two catalog
    // records claiming the same slot must not cause one distinct work to be
    // silently discarded.
    // An ISBN identifies an edition, not a distinct literary work. Keep
    // editions within the same work rather than offering duplicates as
    // separate missing books. Only use ISBN when title/author are unavailable.
    const key = titleKey && authorKey
      ? `work:${titleKey}::${authorKey}`
      : isbnKey ? `isbn:${isbnKey}` : `unidentified:${seen.size}`;
    // A shared ISBN is edition-level evidence that two differently titled
    // provider records refer to the same edition. Do not merge merely on
    // series position, and require compatible authors to guard bad metadata.
    const isbnMatch = candidateIsbns.length ? [...seen.entries()].find(([, existing]) =>
      [existing.edition.isbn13, existing.edition.isbn10]
        .map(compactDetectiveIsbn).filter(Boolean)
        .some((isbn) => candidateIsbns.includes(isbn))
      && existing.work.authors.some((existingAuthor) =>
        candidate.work.authors.some((incomingAuthor) =>
          detectiveAuthorsCompatible(existingAuthor, incomingAuthor)))) : undefined;
    const targetKey = isbnMatch?.[0] ?? key;
    const current = seen.get(targetKey);
    const conflictingTitles = Boolean(current
      && comparableDetectiveTitle(current.work.title, current.seriesName) !== titleKey);
    const proposed = conflictingTitles ? { ...candidate, verification: 'review' as const } : candidate;
    if (!current || (current.verification !== 'verified' && proposed.verification === 'verified')
      || (current.verification === proposed.verification && !current.edition.coverUrl && proposed.edition.coverUrl)) {
      seen.set(targetKey, proposed);
    }
    // Disagreement about the title of an identical ISBN must never be
    // silently promoted to verified bulk-add eligibility.
    if (conflictingTitles || current?.evidenceDisputed || candidate.evidenceDisputed
      || (current && current.position !== null && candidate.position !== null && current.position !== candidate.position)) {
      const selected = seen.get(targetKey);
      if (selected) seen.set(targetKey, { ...selected, verification: 'review', position: null, evidenceDisputed: true });
    }
  };

  const diagnostics = {
    discovered: providerCandidates.length,
    merged: mergedProviderCandidates.length,
    rejectedSeries: 0,
    rejectedAuthor: 0,
    rejectedEvidence: 0,
    admitted: 0,
    providerCounts: Object.fromEntries(
      ['google-books', 'open-library', 'hardcover', 'penguin-random-house']
        .map((provider) => [provider, providerCandidates.filter((candidate) => candidate.provider === provider).length]),
    ),
  };

  // Only raw membership assertions on an exact owned work can anchor aliases.
  // Provider-scoped IDs are never inferred from a publisher or a series label.
  const anchorClaims = ownedAnchorRecords.flatMap((candidate) => candidate.membershipClaims ?? []);
  const anchoredSeriesAliases = new Set(anchorClaims.map((claim) => canonicalDetectiveSeries(claim.seriesName)));
  const sharesAnchoredSeriesId = (claims: readonly DetectiveMembershipClaim[], name: string) =>
    claims.some((claim) => Boolean(claim.externalSeriesId)
      && detectiveSeriesNamesCompatible(claim.seriesName, name)
      && anchorClaims.some((anchor) => anchor.provider === claim.provider
        && anchor.externalSeriesId === claim.externalSeriesId
        && detectiveSeriesNamesCompatible(anchor.seriesName, claim.seriesName)));
  const ownedAuthors = seriesBooks.map((book) => book.work.author).filter(Boolean);
  const matchesOwnedAuthor = (candidate: DetectiveMergeCandidate) =>
    candidate.work.authors.some((name) =>
      (Boolean(canonicalDetectiveAuthor(author)) && detectiveAuthorsCompatible(author, name))
      || ownedAuthors.some((ownedAuthor) => detectiveAuthorsCompatible(ownedAuthor, name)));

  // Collected editions that the reader owns remain visible with their own
  // catalog metadata, but are never offered as missing installments.
  for (const candidate of mergeDetectiveCandidates(ownedAnchorRecords.filter(isNoise))) {
    addCandidate({
      work: candidate.work, edition: candidate.edition, seriesName, position: null,
      verification: 'review', membershipClaims: candidate.membershipClaims,
    });
  }

  mergedProviderCandidates.forEach((candidate) => {
    if (isSeriesMetadataRecord(candidate, seriesName)) {
      diagnostics.rejectedEvidence += 1;
      return;
    }
    // Fail closed at the final actionable-roster boundary. A matching series
    // phrase in a title, subtitle, or description is not proof of membership.
    // The catalog must supply structured membership or independent provider
    // corroboration. This applies equally to single- and multi-author series.
    const explicitBrand = hasExplicitDetectiveSeriesBrand(candidate, seriesName);
    const matchingAuthor = matchesOwnedAuthor(candidate);
    const exactSeriesTitle = isDetectiveSeriesTitleCandidate(candidate, seriesName, matchingAuthor);
    const contextual = !candidate.seriesName
      && (hasMergedKnownSeriesContext(candidate, seriesName)
        || explicitBrand || exactSeriesTitle);
    const resolvedSeriesName = candidate.seriesName ?? (contextual ? seriesName : undefined);
    const anchoredMembership = Boolean(resolvedSeriesName
      && (candidate.membershipClaims ?? []).some((claim) => detectiveSeriesNamesCompatible(claim.seriesName, resolvedSeriesName))
      && anchoredSeriesAliases.has(canonicalDetectiveSeries(resolvedSeriesName)));
    const anchoredAlias = anchoredMembership && !detectiveSeriesNamesCompatible(resolvedSeriesName!, seriesName);
    if (!resolvedSeriesName || (!detectiveSeriesNamesCompatible(resolvedSeriesName, seriesName) && !anchoredAlias)) {
      diagnostics.rejectedSeries += 1;
      return;
    }
    // Collect contradictory claims even if the merge intentionally kept
    // incompatible series records apart. A work-only hit contributes no claim.
    const related = mergedProviderCandidates.filter((other) =>
      other === candidate || detectiveCandidatesAreSameWork(candidate, other));
    const membershipClaims = related.flatMap((other) => other.membershipClaims ?? []);
    const evidenceDisputed = related.some((other) => other.evidenceDisputed
      || Boolean(other.seriesName && !detectiveSeriesNamesCompatible(other.seriesName, resolvedSeriesName)));
    const confidence = assessDetectiveClaims(resolvedSeriesName, membershipClaims, evidenceDisputed);
    const independentlyCorroborated = confidence.membershipVerified;
    const anchoredSeriesIdentity = sharesAnchoredSeriesId(membershipClaims, resolvedSeriesName);
    const admission = classifyDetectiveSeriesAdmission({
      matchingAuthor,
      anchoredSeriesIdentity,
      anchoredAlias,
      structured: Boolean(candidate.seriesStructured),
      independentlyCorroborated,
    });
    if (!admission) {
      diagnostics.rejectedAuthor += 1;
      return;
    }
    if (!candidate.seriesStructured && !independentlyCorroborated && !explicitBrand && !exactSeriesTitle) {
      diagnostics.rejectedEvidence += 1;
      return;
    }
    diagnostics.admitted += 1;
    // Provider overlap alone is not proof of series membership: two search
    // providers may repeat the same title/description branding. Require
    // explicit structured series evidence as well as corroboration before
    // offering bulk addition. Brand-only discoveries remain reviewable.
    const verification = admission === 'verified' && confidence.membershipVerified && !confidence.positionConflict
      ? 'verified' : 'review';
    const position = verification === 'verified' && !anchoredAlias ? confidence.position : null;

    addCandidate({
      work: candidate.work,
      edition: candidate.edition,
      // Present results under the reader's collection without modifying
      // the original catalog evidence or saved reading order.
      seriesName: anchoredAlias ? seriesName : resolvedSeriesName,
      position,
      verification,
      membershipClaims,
      evidenceDisputed,
    });
  });

  // Conflicting claims to the same numbered slot are not proof of identical
  // works. Preserve both records but require individual review of each.
  const byPosition = new Map<number, SeriesDetectiveCandidate[]>();
  for (const candidate of seen.values()) {
    if (candidate.position === null) continue;
    const siblings = byPosition.get(candidate.position) ?? [];
    siblings.push(candidate);
    byPosition.set(candidate.position, siblings);
  }
  const conflictedPositions = new Set([...byPosition.entries()]
    .filter(([, siblings]) => new Set(siblings.map((candidate) =>
      `${comparableDetectiveTitle(candidate.work.title, candidate.seriesName)}::${canonicalDetectiveAuthor(candidate.work.authors[0])}`)).size > 1)
    .map(([position]) => position));
  const candidates = [...seen.values()].map((candidate) =>
    candidate.position !== null && (conflictedPositions.has(candidate.position)
      || seriesBooks.some((book) => resolveEffectiveSeriesMetadata(book, overrides)?.position === candidate.position
        && !findLibraryBookForCandidate(candidate, [book])))
      ? { ...candidate, verification: 'review' as const, position: null, evidenceDisputed: true }
      : candidate).sort((a, b) => {
    if (a.position !== null && b.position !== null) return a.position - b.position;
    if (a.position !== null) return -1;
    if (b.position !== null) return 1;
    return a.work.title.localeCompare(b.work.title);
  });
  return { candidates, diagnostics: { ...diagnostics, uniqueWorks: candidates.length } };
}
