import type { SeriesDetectiveMatch } from './seriesDetective';
import type { UserBookRecord } from '../../types';
import type { DetectiveMergeCandidate } from './seriesDetectiveMerge';
import type { SeriesDetectiveSource } from './seriesDetectiveCatalogTypes';
import { detectiveSeriesNamesCompatible, canonicalDetectiveSeries, comparableDetectiveTitle, detectiveEditionIsbns, detectiveIsbnsOverlap, detectiveKnownAuthorsCompatible } from './seriesDetectiveEvidence';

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

/** A separate membership is not a contradiction when the same provider
 * explicitly asserts both memberships on the same catalog record.
 * Mere work overlap, title similarity or a second provider is not enough.
 */
const isExplicitCoMembership = (
  claim: DetectiveMembershipClaim, matching: readonly DetectiveMembershipClaim[],
): boolean => matching.some((target) => target.provider === claim.provider && target.recordId === claim.recordId
  && !(claim.externalSeriesId && target.externalSeriesId && claim.externalSeriesId === target.externalSeriesId));

export const hasExplicitDetectiveCoMembership = (
  requested: string, other: string, claims: readonly DetectiveMembershipClaim[] = [],
): boolean => {
  const matching = claims.filter((claim) => detectiveSeriesNamesCompatible(claim.seriesName, requested));
  const alternate = claims.filter((claim) => detectiveSeriesNamesCompatible(claim.seriesName, other)
    && !detectiveSeriesNamesCompatible(claim.seriesName, requested));
  return alternate.length > 0 && alternate.every((claim) => isExplicitCoMembership(claim, matching));
};

export const assessDetectiveClaims = (seriesName: string, claims: readonly DetectiveMembershipClaim[] = [], disputed = false) => {
  const valid = Array.isArray(claims) ? claims.filter((claim) => claim &&
    ['google-books', 'open-library', 'hardcover', 'penguin-random-house'].includes(claim.provider)
    && typeof claim.recordId === 'string' && claim.recordId.trim()
    && typeof claim.seriesName === 'string' && claim.seriesName.trim()) : [];
  const matching = valid.filter((claim) => detectiveSeriesNamesCompatible(claim.seriesName, seriesName));
  // Identical labels can refer to different provider-scoped series IDs.
  // Cross-provider IDs are never compared directly.
  const idsByProvider = new Map<SeriesDetectiveSource, Set<string>>();
  for (const claim of matching) {
    if (typeof claim.externalSeriesId !== 'string' || !claim.externalSeriesId.trim()) continue;
    const ids = idsByProvider.get(claim.provider) ?? new Set<string>();
    ids.add(claim.externalSeriesId.trim());
    idsByProvider.set(claim.provider, ids);
  }
  const conflictingSeriesIds = [...idsByProvider.values()].some((ids) => ids.size > 1);
  const conflicting = disputed || !Array.isArray(claims) || valid.length !== claims.length || conflictingSeriesIds
    || valid.some((claim) => !detectiveSeriesNamesCompatible(claim.seriesName, seriesName)
      && !isExplicitCoMembership(claim, matching));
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

/** Canonical read-only seed identification. Neither scraped labels nor
 * repeated work hits create membership assertions. Positions use exactly
 * the same independent claim assessment as the missing-book roster. */
export function selectDetectiveBookMembership(candidates: readonly DetectiveMergeCandidate[], book: UserBookRecord): SeriesDetectiveMatch | null {
  const title = comparableDetectiveTitle(book.work.title);
  const isbns = detectiveEditionIsbns(book.editions);
  const exact = candidates.filter((candidate) =>
    candidate.work.authors.some((author) => detectiveKnownAuthorsCompatible(book.work.author, author))
    && (Boolean(title && (comparableDetectiveTitle(candidate.work.title) === title
      || comparableDetectiveTitle(candidate.edition.title) === title))
      || detectiveIsbnsOverlap(isbns, detectiveEditionIsbns([candidate.edition, ...candidate.work.editions]))));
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
