import type { SeriesDetectiveMatch } from './seriesDetective';
import type { UserBookRecord } from '../../types';
import type { DetectiveMergeCandidate } from './seriesDetectiveMerge';
import type { SeriesDetectiveSource } from './seriesDetectiveCatalogTypes';
import { detectiveSeriesNamesCompatible, canonicalDetectiveSeries, comparableDetectiveTitle, comparableDetectiveIdentityTitle, detectiveEditionIsbns, detectiveIsbnsOverlap, detectiveKnownAuthorsCompatible, detectiveTitleSeriesHints } from './seriesDetectiveEvidence';

/** Raw provider assertions. Work-source overlap is deliberately not evidence here. */
export interface DetectiveMembershipClaim {
  provider: SeriesDetectiveSource;
  seriesName: string;
  position: number | null;
  recordId: string;
  externalSeriesId?: string;
}

export const membershipClaim = (provider: SeriesDetectiveSource, recordId: string, seriesName?: string, position?: number | null, externalSeriesId?: string): DetectiveMembershipClaim[] =>
  seriesName?.trim() && recordId.trim()
    ? [{ provider, recordId, seriesName: seriesName.trim(), externalSeriesId: externalSeriesId?.trim() || undefined, position: typeof position === 'number' && Number.isFinite(position) && position >= 0 ? position : null }]
    : [];

export const assessDetectiveClaims = (seriesName: string, claims: readonly DetectiveMembershipClaim[] = [], disputed = false) => {
  const valid = Array.isArray(claims) ? claims.filter((claim) => claim &&
    ['google-books', 'open-library', 'hardcover', 'penguin-random-house'].includes(claim.provider)
    && typeof claim.recordId === 'string' && claim.recordId.trim()
    && typeof claim.seriesName === 'string' && claim.seriesName.trim()
    && (claim.externalSeriesId === undefined || typeof claim.externalSeriesId === 'string')) : [];
  const matching = valid.filter((claim) => detectiveSeriesNamesCompatible(claim.seriesName, seriesName));
  // Identical labels can refer to different provider-scoped series IDs.
  // Without canonical alias evidence, that requested identity stays ambiguous.
  // Cross-provider IDs are never compared directly.
  const idsByProvider = new Map<SeriesDetectiveSource, Set<string>>();
  for (const claim of matching) {
    if (typeof claim.externalSeriesId !== 'string' || !claim.externalSeriesId.trim()) continue;
    const ids = idsByProvider.get(claim.provider) ?? new Set<string>();
    ids.add(claim.externalSeriesId.trim());
    idsByProvider.set(claim.provider, ids);
  }
  const conflictingSeriesIds = [...idsByProvider.values()].some((ids) => ids.size > 1);
  // A positive membership in another series does not negate this membership,
  // even on a different provider record. An incompatible label for the same
  // provider-scoped series entity is a real identity conflict, however.
  const conflictingSeriesIdentity = valid.some((claim) =>
    !detectiveSeriesNamesCompatible(claim.seriesName, seriesName)
    && typeof claim.externalSeriesId === 'string' && Boolean(claim.externalSeriesId.trim())
    && idsByProvider.get(claim.provider)?.has(claim.externalSeriesId.trim()));
  const conflicting = disputed || !Array.isArray(claims) || valid.length !== claims.length || conflictingSeriesIds
    || conflictingSeriesIdentity;
  const membershipProviders = new Set(matching.map((claim) => claim.provider));
  const membershipVerified = !conflicting && membershipProviders.size >= 2;
  const numbers = matching.filter((claim) => typeof claim.position === 'number' && Number.isFinite(claim.position) && claim.position >= 0);
  const positions = new Set(numbers.map((claim) => claim.position));
  const positionVerified = membershipVerified && positions.size === 1 && new Set(numbers.map((claim) => claim.provider)).size >= 2;
  return { membershipVerified, position: positionVerified ? numbers[0].position : null, conflicting, positionConflict: positions.size > 1 };
};

export interface DetectiveWriteEvidence {
  seriesName: string;
  position: number | null;
  verification?: 'verified' | 'review';
  membershipClaims?: DetectiveMembershipClaim[];
  evidenceDisputed?: boolean;
  ownershipReview?: string;
}

export const canPersistDetectiveMembership = (candidate: DetectiveWriteEvidence): boolean => {
  if (candidate?.verification !== 'verified' || candidate.ownershipReview || typeof candidate.seriesName !== 'string' || !candidate.seriesName.trim()) return false;
  const evidence = assessDetectiveClaims(candidate.seriesName, candidate.membershipClaims, candidate.evidenceDisputed);
  return evidence.membershipVerified && !evidence.positionConflict;
};

export const verifiedDetectiveWritePosition = (candidate: DetectiveWriteEvidence): number | undefined => {
  if (!canPersistDetectiveMembership(candidate)) return undefined;
  const verified = assessDetectiveClaims(candidate.seriesName, candidate.membershipClaims, candidate.evidenceDisputed).position;
  return verified !== null && candidate.position === verified ? verified : undefined;
};

/** Shared exact-record selector; diagnostics must inspect the same evidence
 * as the canonical decision, rather than reconstructing a different match. */
const selectDetectiveExactRecords = (candidates: readonly DetectiveMergeCandidate[], book: UserBookRecord) => {
  const title = comparableDetectiveTitle(book.work.title);
  const isbns = detectiveEditionIsbns(book.editions);
  return candidates.filter((candidate) =>
    candidate.work.authors.some((author) => detectiveKnownAuthorsCompatible(book.work.author, author))
    && (Boolean(title && (comparableDetectiveTitle(candidate.work.title) === title
      || comparableDetectiveTitle(candidate.edition.title) === title))
      || detectiveIsbnsOverlap(isbns, detectiveEditionIsbns([candidate.edition, ...candidate.work.editions]))));
};

/** Bounded diagnostic projection only. Does not issue a candidate or pick
 * between competing memberships. Preserve original claim assessments. */
export function describeDetectiveSeedEvidence(candidates: readonly DetectiveMergeCandidate[], book: UserBookRecord) {
  const exact = selectDetectiveExactRecords(candidates, book);
  const titleExact = selectDetectiveSeedEvidence(candidates, book);
  const summarize = (records: DetectiveMergeCandidate[]) => {
    const claims = records.flatMap((record) => record.membershipClaims ?? []);
    const names = new Map<string, string>();
    for (const claim of claims) {
      const key = canonicalDetectiveSeries(claim.seriesName);
      if (key && !names.has(key)) names.set(key, claim.seriesName);
    }
    return {
      records: records.length,
      claimCount: claims.length,
      distinctSeries: names.size,
      series: [...names.values()].slice(0, 20).map((name) => {
        const matching = claims.filter((claim) => detectiveSeriesNamesCompatible(claim.seriesName, name));
        return {
          name,
          providers: [...new Set(matching.map((claim) => claim.provider))],
          positions: [...new Set(matching.map((claim) => claim.position))],
          assessment: assessDetectiveClaims(name, claims, records.some((record) => record.evidenceDisputed)),
        };
      }),
    };
  };
  return {
    exact: summarize(exact),
    titleExact: summarize(titleExact),
    exactTitles: [...new Set(exact.map((record) => JSON.stringify({
      provider: record.provider, title: record.work.title, editionTitle: record.edition.title,
      series: [...new Set((record.membershipClaims ?? []).map((claim) => claim.seriesName))],
    })))].slice(0, 24).map((row) => JSON.parse(row)),
    providerCounts: Object.fromEntries(['hardcover', 'google-books', 'open-library', 'penguin-random-house'].map((provider) =>
      [provider, { candidates: candidates.filter((record) => record.provider === provider).length,
        exact: exact.filter((record) => record.provider === provider).length,
        titleExact: titleExact.filter((record) => record.provider === provider).length }])),
  };
}

/** Canonical read-only seed identification. Neither scraped labels nor
 * repeated work hits create membership assertions. Positions use exactly
 * the same independent claim assessment as the missing-book roster. */
export function selectDetectiveBookMembership(candidates: readonly DetectiveMergeCandidate[], book: UserBookRecord): SeriesDetectiveMatch | null {
  const exact = selectDetectiveExactRecords(candidates, book);
  const claims = exact.flatMap((candidate) => candidate.membershipClaims ?? []);
  const names = new Map<string, string>();
  for (const claim of claims) {
    const key = canonicalDetectiveSeries(claim.seriesName);
    if (key && !names.has(key)) names.set(key, claim.seriesName);
  }
  if (names.size !== 1) return null;
  const name = [...names.values()][0];
  const confidence = assessDetectiveClaims(name, claims, exact.some((candidate) => candidate.evidenceDisputed));
  if (!confidence.membershipVerified || confidence.positionConflict) return null;
  // Retain actual catalog identity and assertions for the mutation boundary.
  // A naked name/position from a UI event is not sufficient write evidence.
  return { name, position: confidence.position, discoveryAuthor: book.work.author,
    writeCandidate: { work: exact[0].work, edition: exact[0].edition, seriesName: name,
      position: confidence.position, verification: 'verified', membershipClaims: claims } };
}

/** Carry only exact work-title/known-author records into the roster. This
 * retains original evidence, including disputes, rather than copying a
 * previously verified decision or transferring ISBN-only alternate titles. */
export function selectDetectiveSeedEvidence(candidates: readonly DetectiveMergeCandidate[], book: UserBookRecord): DetectiveMergeCandidate[] {
  const title = comparableDetectiveTitle(book.work.title);
  return title ? candidates.filter((candidate) =>
    candidate.work.authors.some((author) => detectiveKnownAuthorsCompatible(book.work.author, author))
    && comparableDetectiveTitle(candidate.work.title) === title) : [];
}

/** Discovery-only fallback: a single explicit catalog claim can guide a
 * lookup, but can never issue a write candidate or verify a reading order.
 * Require exact known title/author identity and an unambiguous series name. */
export function selectReportedDetectiveBookMembership(candidates: readonly DetectiveMergeCandidate[], book: UserBookRecord): SeriesDetectiveMatch | null {
  const exact = selectDetectiveSeedEvidence(candidates, book);
  const claims = exact.flatMap((candidate) => candidate.membershipClaims ?? []);
  const names = new Map<string, string>();
  for (const claim of claims) {
    const key = canonicalDetectiveSeries(claim.seriesName);
    if (key && !names.has(key)) names.set(key, claim.seriesName);
  }
  if (names.size !== 1) return null;
  const name = [...names.values()][0];
  const confidence = assessDetectiveClaims(name, claims, exact.some((candidate) => candidate.evidenceDisputed));
  if (confidence.conflicting) return null;
  const reportedBy = [...new Set(claims.map((claim) => claim.provider))];
  const positions = [...new Set(claims.flatMap((claim) =>
    typeof claim.position === 'number' && Number.isFinite(claim.position) && claim.position >= 0 ? [claim.position] : []))];
  return { name, position: null, discoveryAuthor: book.work.author, reportedBy,
    reportedPosition: !confidence.positionConflict && positions.length === 1 ? positions[0] : undefined };
}

/** Separate discovery choices for exact-title/known-author records. Multiple
 * names never make the existing single-match selectors writable. Do not
 * collapse IDs, infer aliases or treat repeated claims as corroboration. */
export function selectDetectiveSeriesAlternatives(candidates: readonly DetectiveMergeCandidate[], book: UserBookRecord): SeriesDetectiveMatch[] {
  const exact = selectDetectiveSeedEvidence(candidates, book);
  const claims = exact.flatMap((record) => record.membershipClaims ?? []);
  const names = new Map<string, string>();
  for (const claim of claims) {
    const key = canonicalDetectiveSeries(claim.seriesName);
    if (key && !names.has(key)) names.set(key, claim.seriesName);
  }
  if (names.size < 2) return [];
  const alternatives: SeriesDetectiveMatch[] = [];
  for (const name of names.values()) {
    const confidence = assessDetectiveClaims(name, claims, exact.some((record) => record.evidenceDisputed));
    if (confidence.conflicting) continue;
    const matching = exact.flatMap((record) => (record.membershipClaims ?? []).filter((claim) =>
      claim.provider === record.provider && detectiveSeriesNamesCompatible(claim.seriesName, name)));
    const reportedBy = [...new Set(matching.map((claim) => claim.provider))].sort();
    if (!reportedBy.length) continue;
    const positions = [...new Set(matching.flatMap((claim) =>
      typeof claim.position === 'number' && Number.isFinite(claim.position) && claim.position >= 0 ? [claim.position] : []))];
    alternatives.push({ name, position: null, discoveryAuthor: book.work.author, reportedBy,
      reportedPosition: !confidence.positionConflict && positions.length === 1 ? positions[0] : undefined });
  }
  // Never silently choose the remaining label if other identities conflict.
  return alternatives.length > 1 ? alternatives.sort((a, b) => a.name.localeCompare(b.name)) : [];
}

/** Read-only presentation. Never promote a reported number to candidate.position.
 * Conflicting structured assertions are not replaced by a title hint. */
export function reportedDetectiveOrder(candidate: import('./seriesDetective').SeriesDetectiveCandidate): {
  position: number; source: string;
} | null {
  if (candidate.evidenceDisputed) return null;
  const claims = candidate.membershipClaims ?? [];
  const assessment = assessDetectiveClaims(candidate.seriesName, claims);
  if (assessment.conflicting || assessment.positionConflict) return null;
  const matching = claims.filter((claim) => detectiveSeriesNamesCompatible(claim.seriesName, candidate.seriesName));
  const numbered = matching.filter((claim) => typeof claim.position === 'number' && Number.isFinite(claim.position) && claim.position >= 0);
  const positions = [...new Set(numbered.map((claim) => claim.position))];
  const titlePositions = [...new Set(detectiveTitleSeriesHints(candidate.edition.title, candidate.edition.subtitle)
    .filter((hint) => detectiveSeriesNamesCompatible(hint.name, candidate.seriesName) && hint.position !== null)
    .map((hint) => hint.position as number))];
  if (positions.length === 1 && positions[0] !== null
    && titlePositions.every((position) => position === positions[0])) {
    return { position: positions[0], source: [...new Set(numbered.map((claim) => claim.provider))].join(', ') };
  }
  if (!positions.length && titlePositions.length === 1) {
    return { position: titlePositions[0], source: candidate.edition.source + ' title metadata' };
  }
  return null;
}

/** Normalize only explicit bibliographic qualifiers for a read-only hint.
 * A colon subtitle is not generally interchangeable with the base title.
 * Recognize a named series novella/novel suffix, not arbitrary subtitles. */
export const detectiveDiscoveryTitle = (title: string, series: string): string => {
  const colon = title.indexOf(':');
  if (colon > 0) {
    const suffix = title.slice(colon + 1).trim();
    const label = suffix.match(/^(?:a|an)\s+(.+?)\s+(?:novella|novel|short story)(?:\s*\(([^()]+)\))?\s*$/i);
    if (label && detectiveSeriesNamesCompatible(label[1], series)
      && (!label[2] || detectiveSeriesNamesCompatible(label[2], series))) {
      return comparableDetectiveIdentityTitle(title.slice(0, colon), series);
    }
  }
  return comparableDetectiveIdentityTitle(title, series);
};

/** Evidence is taken from unmerged records naming this exact literary work,
 * not from a shared ISBN, work ID or a related translated/placeholder title.
 * A conflict in the full retained claims still blocks this order hint.
 * This projection is strictly for display; it cannot clear a dispute. */
export function directDetectiveDiscoveryOrder(
  candidate: import('./seriesDetective').SeriesDetectiveCandidate,
  raw: readonly DetectiveMergeCandidate[],
): { position: number; source: string } | undefined {
  const title = detectiveDiscoveryTitle(candidate.work.title, candidate.seriesName);
  if (!title) return undefined;
  const all = assessDetectiveClaims(candidate.seriesName, candidate.membershipClaims);
  if (all.conflicting || all.positionConflict) return undefined;
  const matching = raw.filter((record) => !record.evidenceDisputed
    && detectiveDiscoveryTitle(record.work.title, candidate.seriesName) === title
    && record.work.authors.some((author) => candidate.work.authors.some((name) => detectiveKnownAuthorsCompatible(author, name))))
    .flatMap((record) => (record.membershipClaims ?? []).filter((claim) =>
      claim.provider === record.provider && detectiveSeriesNamesCompatible(claim.seriesName, candidate.seriesName)));
  const confidence = assessDetectiveClaims(candidate.seriesName, matching);
  if (confidence.conflicting || confidence.positionConflict) return undefined;
  const numbered = matching.filter((claim) => typeof claim.position === 'number' && Number.isFinite(claim.position) && claim.position >= 0);
  const positions = [...new Set(numbered.map((claim) => claim.position))];
  if (positions.length !== 1 || positions[0] === null) return undefined;
  // Do not display a direct hint if the selected row's explicit numbered
  // title or any retained structured position contradicts it.
  const otherPositions = [
    ...(candidate.membershipClaims ?? []).filter((claim) => detectiveSeriesNamesCompatible(claim.seriesName, candidate.seriesName)).map((claim) => claim.position),
    ...detectiveTitleSeriesHints(candidate.work.title, candidate.edition.title, candidate.edition.subtitle)
      .filter((hint) => detectiveSeriesNamesCompatible(hint.name, candidate.seriesName)).map((hint) => hint.position),
  ];
  if (otherPositions.some((position) => position !== null && position !== positions[0])) return undefined;
  return { position: positions[0], source: [...new Set(numbered.map((claim) => claim.provider))].join(', ') };
}
