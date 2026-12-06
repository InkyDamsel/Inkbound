import type { DetectiveOpenLibraryCandidate, DetectiveOpenLibraryContextCandidate } from './seriesDetectiveOpenLibraryApi';
import type { DetectiveMergeCandidate } from './seriesDetectiveMerge';
import { membershipClaim } from './seriesDetectiveClaims';
import { detectiveSeriesNamesCompatible } from './seriesDetectiveEvidence';

/** The API mapper retains only explicit numbered edition/work assertions in
 * seriesMemberships. Plain labels, subjects and title hints stay review context
 * and cannot supply a second provider or contradict catalog evidence. */
export const openLibraryContextCandidates = (
  candidates: readonly (DetectiveOpenLibraryCandidate | DetectiveOpenLibraryContextCandidate)[],
): DetectiveMergeCandidate[] => candidates.map((candidate) => {
  const membershipClaims = (candidate.edition.seriesMemberships ?? []).flatMap((membership) =>
    membership.provider === 'open-library'
      && typeof membership.position === 'number' && Number.isFinite(membership.position) && membership.position >= 0
      ? membershipClaim('open-library', candidate.edition.externalEditionId, membership.name, membership.position)
      : []);
  return {
    work: candidate.work,
    edition: candidate.edition,
    seriesName: candidate.seriesName,
    position: candidate.position,
    provider: 'open-library',
    seriesProvider: candidate.seriesName ? 'open-library' : undefined,
    membershipClaims,
    seriesStructured: candidate.seriesStructured === true && membershipClaims.some((claim) =>
      detectiveSeriesNamesCompatible(claim.seriesName, candidate.seriesName)),
  };
});
