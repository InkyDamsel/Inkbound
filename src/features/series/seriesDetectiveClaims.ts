import type { SeriesDetectiveSource } from './seriesDetectiveCatalogTypes';
import { detectiveSeriesNamesCompatible } from './seriesDetectiveEvidence';

/** Raw provider assertions. Work-source overlap is deliberately not evidence here. */
export interface DetectiveMembershipClaim {
  provider: SeriesDetectiveSource;
  seriesName: string;
  position: number | null;
  recordId: string;
}

export const membershipClaim = (provider: SeriesDetectiveSource, recordId: string, seriesName?: string, position?: number | null): DetectiveMembershipClaim[] =>
  seriesName?.trim() && recordId.trim()
    ? [{ provider, recordId, seriesName: seriesName.trim(), position: typeof position === 'number' && Number.isFinite(position) && position >= 0 ? position : null }]
    : [];

export const assessDetectiveClaims = (seriesName: string, claims: readonly DetectiveMembershipClaim[] = [], disputed = false) => {
  const matching = claims.filter((claim) => detectiveSeriesNamesCompatible(claim.seriesName, seriesName));
  const conflicting = disputed || claims.some((claim) => !detectiveSeriesNamesCompatible(claim.seriesName, seriesName));
  const membershipProviders = new Set(matching.map((claim) => claim.provider));
  const membershipVerified = !conflicting && membershipProviders.size >= 2;
  const numbers = matching.filter((claim) => claim.position !== null && Number.isFinite(claim.position) && claim.position >= 0);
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

export const canPersistDetectiveMembership = (candidate: DetectiveWriteEvidence): boolean =>
  candidate.verification === 'verified'
  && assessDetectiveClaims(candidate.seriesName, candidate.membershipClaims, candidate.evidenceDisputed).membershipVerified;

export const verifiedDetectiveWritePosition = (candidate: DetectiveWriteEvidence): number | undefined => {
  if (!canPersistDetectiveMembership(candidate)) return undefined;
  const verified = assessDetectiveClaims(candidate.seriesName, candidate.membershipClaims, candidate.evidenceDisputed).position;
  return verified !== null && candidate.position === verified ? verified : undefined;
};
