import type { UserBookRecord } from '../../types';
import type { SeriesDetectiveCandidate, SeriesDetectiveOwnedEntry, SeriesDetectiveResult, SeriesDetectiveMatch } from './seriesDetective';
import type { SeriesOverrides } from './seriesOverrides';
import { resolveEffectiveSeriesMetadata } from './seriesLibrary';
import { canonicalDetectiveAuthor, canonicalDetectiveSeries, detectiveEditionIsbns, detectiveObservedWorkKeys, detectiveIsbnsOverlap, comparableDetectiveTitle, comparableDetectiveIdentityTitle, detectiveKnownAuthorsCompatible, detectiveSeriesNamesCompatible, detectiveTitleSeriesHints } from './seriesDetectiveEvidence';
import { mergeDetectiveCandidates, detectiveCandidatesAreSameWork, type DetectiveMergeCandidate } from './seriesDetectiveMerge';
import { assessDetectiveClaims, directDetectiveDiscoveryOrder, reportedDetectiveOrder, type DetectiveMembershipClaim } from './seriesDetectiveClaims';
import { hasExplicitDetectiveSeriesBrand, classifyDetectiveSeriesAdmission, isDetectiveRosterNoise, isDetectiveCombinedTitle, isDetectiveSeriesTitleCandidate } from './seriesDetectiveBranding';

const safeDetectiveTrim = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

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
export type DetectiveOwnership =
  | { status: 'owned'; book: UserBookRecord }
  | { status: 'review'; reason: NonNullable<SeriesDetectiveCandidate['ownershipReview']> }
  | { status: 'unmatched' };

export const resolveDetectiveOwnership = (
  candidate: SeriesDetectiveCandidate,
  libraryBooks: UserBookRecord[],
  overrides: SeriesOverrides = {},
): DetectiveOwnership => {
  const title = comparableDetectiveTitle(candidate.work.title, candidate.seriesName);
  const keys = detectiveObservedWorkKeys(candidate.work);
  const isbns = detectiveEditionIsbns([candidate.edition, ...candidate.work.editions]);
  const matches = new Map<string, UserBookRecord>();
  let conflictingIdentifiers = false;
  let possibleAlternateTitle = false;
  const positions = new Set([candidate.position, ...(candidate.membershipClaims ?? [])
    .filter((claim) => detectiveSeriesNamesCompatible(claim.seriesName, candidate.seriesName))
    .map((claim) => claim.position)].filter((position): position is number =>
      typeof position === 'number' && Number.isFinite(position) && position >= 0));

  for (const book of libraryBooks) {
    const authorMatches = candidate.work.authors.some((author) =>
      detectiveKnownAuthorsCompatible(author, book.work.author));
    const keyMatches = keys.includes(safeDetectiveTrim(book.work.externalWorkId));
    const isbnMatches = detectiveIsbnsOverlap(isbns, detectiveEditionIsbns(book.editions));
    const titleMatches = Boolean(title && comparableDetectiveTitle(book.work.title, candidate.seriesName) === title);
    if ((keyMatches || isbnMatches) && !authorMatches) {
      conflictingIdentifiers = true;
      continue;
    }
    if (authorMatches && (keyMatches || isbnMatches || titleMatches)) {
      matches.set(book.id, book);
      continue;
    }
    // Matching numbered slots are only a reason to investigate, never identity.
    const metadata = resolveEffectiveSeriesMetadata(book, overrides);
    if (authorMatches && metadata && metadata.position !== null
      && detectiveSeriesNamesCompatible(metadata.name, candidate.seriesName)
      && positions.has(metadata.position)) possibleAlternateTitle = true;
  }
  if (conflictingIdentifiers) return { status: 'review', reason: 'conflicting-identifiers' };
  if (matches.size > 1) return { status: 'review', reason: 'multiple-library-matches' };
  if (matches.size === 1) return { status: 'owned', book: [...matches.values()][0] };
  if (possibleAlternateTitle) return { status: 'review', reason: 'possible-alternate-title' };
  return { status: 'unmatched' };
};

export const findLibraryBookForCandidate = (
  candidate: SeriesDetectiveCandidate,
  libraryBooks: UserBookRecord[],
  overrides: SeriesOverrides = {},
): UserBookRecord | null => {
  const match = resolveDetectiveOwnership(candidate, libraryBooks, overrides);
  return match.status === 'owned' ? match.book : null;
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
  overrides: SeriesOverrides = {},
): SeriesDetectiveResult => {
  const owned: SeriesDetectiveOwnedEntry[] = [];
  const missing: SeriesDetectiveCandidate[] = [];
  candidates.forEach((candidate) => {
    const match = resolveDetectiveOwnership(candidate, libraryBooks, overrides);
    if (match.status === 'owned') owned.push({ candidate, book: match.book });
    else if (match.status === 'review') missing.push({ ...candidate, verification: 'review', ownershipReview: match.reason });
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
  seriesBooks: UserBookRecord[], overrides: SeriesOverrides = {}, strictCatalogChoice = false,
) {
  const seen = new Map<string, SeriesDetectiveCandidate>();
  const titleDisputes: Array<{ stage: string; left: string; right: string; leftSource: string; rightSource: string }> = [];
  const noteTitleDispute = (stage: string, left: { work: { title: string }; edition: { source: string } },
    right: { work: { title: string }; edition: { source: string } }) => {
    const row = { stage, left: left.work.title, right: right.work.title,
      leftSource: left.edition.source, rightSource: right.edition.source };
    if (titleDisputes.length < 24 && !titleDisputes.some((entry) => JSON.stringify(entry) === JSON.stringify(row))) {
      titleDisputes.push(row);
    }
  };
  const noteMergeDispute = (left: DetectiveMergeCandidate, right: DetectiveMergeCandidate) =>
    noteTitleDispute('merge', left, right);
  // Position is ordering metadata, never work identity. Providers frequently
  // omit or misreport it, so pruning to one candidate per position can delete
  // legitimate sibling works. Merge/dedupe by work identity and ISBN only.
  // Filter obvious products before merging so an adaptation cannot lend its
  // series number or publisher to a different novel.
  const isNoise = (candidate: DetectiveMergeCandidate) =>
    isDetectiveRosterNoise(candidate, seriesName) || isDetectiveCombinedTitle(candidate, seriesName, providerCandidates);
  const isOwnedAnchor = (candidate: DetectiveMergeCandidate) => seriesBooks.some((book) =>
    comparableDetectiveTitle(book.work.title, seriesName) === comparableDetectiveTitle(candidate.work.title, seriesName)
    && candidate.work.authors.some((name) => detectiveKnownAuthorsCompatible(book.work.author, name)));
  // Preserve owned catalog evidence independently of the missing-work filter.
  // Do not allow boxed sets or adaptations to strengthen unrelated novels.
  const ownedAnchorRecords = providerCandidates.filter(isOwnedAnchor);
  const eligibleProviderCandidates = providerCandidates.filter((candidate) => !isNoise(candidate));
  const mergedProviderCandidates = mergeDetectiveCandidates(eligibleProviderCandidates, noteMergeDispute)
    .filter((candidate) => !isNoise(candidate));

  const addCandidate = (candidate: SeriesDetectiveCandidate) => {
    const titleKey = comparableDetectiveTitle(candidate.work.title, candidate.seriesName);
    const authorKey = canonicalDetectiveAuthor(candidate.work.authors[0]);
    const candidateIsbns = detectiveEditionIsbns([candidate.edition, ...candidate.work.editions]);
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
      detectiveIsbnsOverlap(detectiveEditionIsbns([existing.edition, ...existing.work.editions]), candidateIsbns)
      && existing.work.authors.some((existingAuthor) =>
        candidate.work.authors.some((incomingAuthor) =>
          detectiveKnownAuthorsCompatible(existingAuthor, incomingAuthor)))) : undefined;
    const targetKey = isbnMatch?.[0] ?? key;
    const current = seen.get(targetKey);
    const conflictingTitles = Boolean(current
      && comparableDetectiveIdentityTitle(current.work.title, current.seriesName)
        !== comparableDetectiveIdentityTitle(candidate.work.title, candidate.seriesName));
    if (current && conflictingTitles) noteTitleDispute('roster-dedup', current, candidate);
    const proposed = conflictingTitles ? { ...candidate, verification: 'review' as const } : candidate;
    if (!current || (current.verification !== 'verified' && proposed.verification === 'verified')
      || (current.verification === proposed.verification && !current.edition.coverUrl && proposed.edition.coverUrl)) {
      seen.set(targetKey, proposed);
    }
    if (current) {
      const selected = seen.get(targetKey);
      if (selected) seen.set(targetKey, { ...selected, work: { ...selected.work,
        observedWorkKeys: [...new Set([...detectiveObservedWorkKeys(current.work), ...detectiveObservedWorkKeys(candidate.work)])] } });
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
    titleDisputes,
    providerCounts: Object.fromEntries(
      ['google-books', 'open-library', 'hardcover', 'penguin-random-house']
        .map((provider) => [provider, providerCandidates.filter((candidate) => candidate.provider === provider).length]),
    ),
  };

  // Only raw membership assertions on an exact owned work can anchor aliases.
  // Provider-scoped IDs are never inferred from a publisher or a series label.
  const anchorClaims = ownedAnchorRecords.flatMap((candidate) => candidate.membershipClaims ?? []);
  // An owned work may have a reader-defined label different from its catalog
  // series. Recover explicit title/scraped labels as review-only aliases, but
  // never expand unrelated aliases when the requested series is itself anchored.
  const anchorHints = ownedAnchorRecords.flatMap((candidate) => [
    ...(candidate.membershipClaims ?? []).map((claim) => claim.seriesName),
    ...detectiveTitleSeriesHints(candidate.work.title, candidate.edition.title, candidate.work.subtitle, candidate.edition.subtitle).map((hint) => hint.name),
    ...(candidate.seriesStructured && candidate.seriesName ? [candidate.seriesName] : []),
  ]);
  const hasRequestedAnchor = anchorHints.some((name) => detectiveSeriesNamesCompatible(name, seriesName));
  const anchoredSeriesAliases = new Set(strictCatalogChoice
    ? [canonicalDetectiveSeries(seriesName)]
    : anchorHints.filter((name) =>
      !hasRequestedAnchor || detectiveSeriesNamesCompatible(name, seriesName)).map(canonicalDetectiveSeries));
  const sharesAnchoredSeriesId = (claims: readonly DetectiveMembershipClaim[], name: string) =>
    claims.some((claim) => Boolean(claim.externalSeriesId)
      && detectiveSeriesNamesCompatible(claim.seriesName, name)
      && anchorClaims.some((anchor) => anchor.provider === claim.provider
        && anchor.externalSeriesId === claim.externalSeriesId
        && detectiveSeriesNamesCompatible(anchor.seriesName, claim.seriesName)));
  const ownedAuthors = seriesBooks.map((book) => book.work.author).filter(Boolean);
  const matchesOwnedAuthor = (candidate: DetectiveMergeCandidate) =>
    candidate.work.authors.some((name) =>
      detectiveKnownAuthorsCompatible(author, name)
      || ownedAuthors.some((ownedAuthor) => detectiveKnownAuthorsCompatible(ownedAuthor, name)));

  // Collected editions that the reader owns remain visible with their own
  // catalog metadata, but are never offered as missing installments.
  for (const candidate of mergeDetectiveCandidates(ownedAnchorRecords.filter((candidate) => isNoise(candidate) && (!strictCatalogChoice
    || candidate.membershipClaims?.some((claim) => detectiveSeriesNamesCompatible(claim.seriesName, seriesName)))), noteMergeDispute)) {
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
    const primarySeriesName = candidate.seriesName ?? (contextual ? seriesName : undefined);
    const primaryIsRelevant = Boolean(primarySeriesName
      && (detectiveSeriesNamesCompatible(primarySeriesName, seriesName)
        || anchoredSeriesAliases.has(canonicalDetectiveSeries(primarySeriesName))));
    // Catalog membership order is not evidence priority. A retained claim
    // can connect this work to an owned anchor even when an unrelated
    // reading order is listed first. Keep every original claim unchanged.
    const resolvedSeriesName = primaryIsRelevant ? primarySeriesName
      : (candidate.membershipClaims ?? []).find((claim) =>
        anchoredSeriesAliases.has(canonicalDetectiveSeries(claim.seriesName)))?.seriesName ?? primarySeriesName;
    // For an explicitly selected catalog membership, weaker branding or a
    // claim about another reading order cannot admit a row. Keep all raw
    // claims intact for conflict assessment and other membership previews.
    if (strictCatalogChoice && !(candidate.membershipClaims ?? []).some((claim) =>
      detectiveSeriesNamesCompatible(claim.seriesName, seriesName))) {
      diagnostics.rejectedEvidence += 1;
      return;
    }
    const titleHints = detectiveTitleSeriesHints(candidate.work.title, candidate.edition.title, candidate.work.subtitle, candidate.edition.subtitle);
    const anchoredMembership = Boolean(resolvedSeriesName
      && ((candidate.membershipClaims ?? []).some((claim) => detectiveSeriesNamesCompatible(claim.seriesName, resolvedSeriesName))
        || candidate.seriesStructured || titleHints.some((hint) => detectiveSeriesNamesCompatible(hint.name, resolvedSeriesName)))
      && anchoredSeriesAliases.has(canonicalDetectiveSeries(resolvedSeriesName)));
    const anchoredAlias = anchoredMembership && !detectiveSeriesNamesCompatible(resolvedSeriesName!, seriesName);
    if (!resolvedSeriesName || (!detectiveSeriesNamesCompatible(resolvedSeriesName, seriesName) && !anchoredAlias)) {
      diagnostics.rejectedSeries += 1;
      return;
    }
    // An explicit competing title label cannot be admitted merely because a
    // description or other weak hint mentions the requested series.
    if (titleHints.length && !titleHints.some((hint) => detectiveSeriesNamesCompatible(hint.name, resolvedSeriesName))
      && !(candidate.membershipClaims ?? []).some((claim) => detectiveSeriesNamesCompatible(claim.seriesName, resolvedSeriesName))) {
      diagnostics.rejectedSeries += 1;
      return;
    }
    // Gather evidence for the same work even when its memberships remain in
    // separate groups. Another series label alone is not an identity dispute.
    const candidateIdentifiers = detectiveEditionIsbns([candidate.edition, ...candidate.work.editions]);
    const candidateWorkKeys = detectiveObservedWorkKeys(candidate.work);
    const sameKnownAuthor = (other: DetectiveMergeCandidate) =>
      candidate.work.authors.some((author) => other.work.authors.some((name) => detectiveKnownAuthorsCompatible(author, name)));
    const sharedEdition = (other: DetectiveMergeCandidate) =>
      sameKnownAuthor(other)
      && detectiveIsbnsOverlap(candidateIdentifiers, detectiveEditionIsbns([other.edition, ...other.work.editions]));
    const sharedWorkIdentity = (other: DetectiveMergeCandidate) =>
      sameKnownAuthor(other) && detectiveObservedWorkKeys(other.work).some((key) => candidateWorkKeys.includes(key));
    const related = mergedProviderCandidates.filter((other) =>
      other === candidate || detectiveCandidatesAreSameWork(candidate, other) || sharedEdition(other) || sharedWorkIdentity(other));
    const membershipClaims = related.flatMap((other) => other.membershipClaims ?? []);
    // Group separation must not conceal different titles attached to an
    // identical edition or observed provider work ID. Keep those conflicts
    // distinct from harmless membership in another series or reading order.
    const identityConflicts = related.filter((other) =>
      (sharedEdition(other) || sharedWorkIdentity(other))
      && comparableDetectiveIdentityTitle(other.work.title, seriesName)
        !== comparableDetectiveIdentityTitle(candidate.work.title, seriesName));
    identityConflicts.forEach((other) => noteTitleDispute('shared-identifier', candidate, other));
    const evidenceDisputed = related.some((other) => other.evidenceDisputed) || identityConflicts.length > 0;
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
    // An identity dispute intentionally clears the merged structured flag.
    // Preserve the work for review if its own original records explicitly
    // claimed this series. Do not mistake evidence disagreement for absence,
    // or borrow a membership claim from a merely related candidate.
    const hasOwnMembershipClaim = (candidate.membershipClaims ?? []).some((claim) =>
      detectiveSeriesNamesCompatible(claim.seriesName, resolvedSeriesName));
    if (!candidate.seriesStructured && !independentlyCorroborated && !explicitBrand && !exactSeriesTitle && !hasOwnMembershipClaim && !anchoredAlias) {
      diagnostics.rejectedEvidence += 1;
      return;
    }
    diagnostics.admitted += 1;
    // Provider overlap alone is not proof of series membership: two search
    // providers may repeat the same title/description branding. Require
    // explicit structured series evidence as well as corroboration before
    // offering bulk addition. Brand-only discoveries remain reviewable, and
    // an unrelated title/subtitle label cannot veto those actual assertions.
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
        && !findLibraryBookForCandidate(candidate, [book], overrides)))
      ? { ...candidate, verification: 'review' as const, position: null, evidenceDisputed: true }
      : candidate).sort((a, b) => {
    if (a.position !== null && b.position !== null) return a.position - b.position;
    if (a.position !== null) return -1;
    if (b.position !== null) return 1;
    return a.work.title.localeCompare(b.work.title);
  });
  // The preview can show a source-attributed direct order even when the
  // merged work is disputed. Never change candidate.position or verification.
  const discoveryCandidates = candidates.map((candidate) => {
    if (!candidate.evidenceDisputed || candidate.position !== null) return candidate;
    const discoveryOrder = directDetectiveDiscoveryOrder(candidate, eligibleProviderCandidates);
    return discoveryOrder ? { ...candidate, discoveryOrder } : candidate;
  });
  return { candidates: discoveryCandidates, diagnostics: { ...diagnostics, uniqueWorks: candidates.length } };
}

/** Compare the already retrieved seed catalog, not guessed aliases or new
 * provider requests. Preview rows are catalog candidates, not an exhaustive
 * work list. Matching names/positions do not establish series equivalence.
 * No candidate objects or mutation references leave this projection. */
export function describeDetectiveMembershipPreviews(
  alternatives: readonly SeriesDetectiveMatch[],
  records: DetectiveMergeCandidate[],
  book: UserBookRecord,
): SeriesDetectiveMatch[] {
  const comparisonLimit = 6;
  const rowLimit = 12;
  return alternatives.map((alternative, index) => {
    // Copy only the public read-only membership summary, even if a caller
    // accidentally supplies a verified seed match.
    const { name, discoveryAuthor, reportedBy, reportedPosition } = alternative;
    const choice: SeriesDetectiveMatch = { name, discoveryAuthor, reportedBy, reportedPosition, position: null };
    if (index >= comparisonLimit) return choice;
    const assembled = assembleDetectiveCandidates(name, book.work.author, records, [book], {}, true);
    const rows = assembled.candidates.filter((candidate) =>
      candidate.membershipClaims?.some((claim) => detectiveSeriesNamesCompatible(claim.seriesName, name)))
      .map((candidate) => {
        const reported = candidate.evidenceDisputed ? candidate.discoveryOrder : reportedDetectiveOrder(candidate);
        return {
          title: candidate.work.title,
          position: candidate.position ?? reported?.position ?? null,
          source: reported?.source ?? [...new Set((candidate.membershipClaims ?? [])
            .filter((claim) => detectiveSeriesNamesCompatible(claim.seriesName, name))
            .map((claim) => claim.provider))].sort().join(', '),
          disputed: Boolean(candidate.evidenceDisputed),
          verifiedOrder: candidate.position !== null,
        };
      }).sort((left, right) => {
        if (left.position !== null && right.position !== null && left.position !== right.position) return left.position - right.position;
        if (left.position !== null && right.position === null) return -1;
        if (left.position === null && right.position !== null) return 1;
        return left.title.localeCompare(right.title);
      });
    return { ...choice, preview: { candidateCount: rows.length, rows: rows.slice(0, rowLimit) } };
  });
}
