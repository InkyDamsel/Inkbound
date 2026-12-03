import type { SeriesDetectiveSource } from './seriesDetectiveCatalogTypes';
import { detectiveSeriesNamesCompatible } from './seriesDetectiveEvidence';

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
    && typeof claim.seriesName === 'string' && claim.seriesName.trim()) : [];
  const matching = valid.filter((claim) => detectiveSeriesNamesCompatible(claim.seriesName, seriesName));
  const conflicting = disputed || !Array.isArray(claims) || valid.length !== claims.length || valid.some((claim) => !detectiveSeriesNamesCompatible(claim.seriesName, seriesName));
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
}

export const canPersistDetectiveMembership = (candidate: DetectiveWriteEvidence): boolean => {
  if (candidate?.verification !== 'verified' || typeof candidate.seriesName !== 'string' || !candidate.seriesName.trim()) return false;
  const evidence = assessDetectiveClaims(candidate.seriesName, candidate.membershipClaims, candidate.evidenceDisputed);
  return evidence.membershipVerified && !evidence.positionConflict;
};

export const verifiedDetectiveWritePosition = (candidate: DetectiveWriteEvidence): number | undefined => {
  if (!canPersistDetectiveMembership(candidate)) return undefined;
  const verified = assessDetectiveClaims(candidate.seriesName, candidate.membershipClaims, candidate.evidenceDisputed).position;
  return verified !== null && candidate.position === verified ? verified : undefined;
};
