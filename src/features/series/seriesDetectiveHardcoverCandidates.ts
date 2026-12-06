import type { SeriesDetectiveEdition, SeriesDetectiveWorkGroup } from './seriesDetectiveCatalogTypes';
import type { DetectiveMergeCandidate } from './seriesDetectiveMerge';
import { membershipClaim } from './seriesDetectiveClaims';
import {
  detectiveSeriesNamesCompatible,
  detectiveTitleSeriesHints,
  inferDetectiveSeriesFromDescription,
  plausibleDetectiveSeriesSubtitle,
  selectDetectiveExplicitSeries,
} from './seriesDetectiveEvidence';

const safeDetectiveTrim = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

const knownSeriesMetadataFromCatalogWork = (
  work: SeriesDetectiveWorkGroup,
  edition: SeriesDetectiveEdition,
  wantedSeriesName: string,
): { name: string; position: number | null } | null => {
  const explicit = (edition.seriesMemberships ?? []).flatMap((membership) =>
    membership.name?.trim() ? [{ name: membership.name, position: membership.position ?? null }] : []);
  if (edition.seriesName?.trim()) explicit.push({
    name: edition.seriesName, position: typeof edition.seriesOrder === 'number' ? edition.seriesOrder : null,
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

/** Keep the provider's claims intact until the roster or seed selector can
 * assess them against every owned anchor. A custom collection may contain
 * several authors; the entry-point author is not a limit on its evidence. */
export const hardcoverContextCandidates = (
  groups: SeriesDetectiveWorkGroup[],
  wantedSeriesName: string,
): DetectiveMergeCandidate[] => groups.flatMap((work) =>
  work.editions.map((edition) => {
    const metadata = wantedSeriesName
      ? knownSeriesMetadataFromCatalogWork(work, edition, wantedSeriesName)
      : safeDetectiveTrim(edition.seriesName)
        ? {
            name: safeDetectiveTrim(edition.seriesName),
            position: typeof edition.seriesOrder === 'number' && Number.isFinite(edition.seriesOrder)
              ? edition.seriesOrder
              : null,
          }
        : null;
    const structuredSeriesMatch = Boolean(
      wantedSeriesName && (edition.seriesMemberships?.some((membership) =>
        detectiveSeriesNamesCompatible(membership.name, wantedSeriesName))
        || (edition.seriesName && detectiveSeriesNamesCompatible(edition.seriesName, wantedSeriesName))),
    );
    return {
      work,
      edition,
      seriesName: metadata?.name,
      position: metadata?.position ?? null,
      provider: 'hardcover' as const,
      seriesProvider: metadata ? 'hardcover' as const : undefined,
      membershipClaims: edition.seriesMemberships?.length
        ? edition.seriesMemberships.flatMap((claim) => membershipClaim('hardcover', edition.externalEditionId, claim.name, claim.position, claim.externalSeriesId))
        : membershipClaim('hardcover', edition.externalEditionId, edition.seriesName, edition.seriesOrder),
      seriesStructured: structuredSeriesMatch || Boolean(!wantedSeriesName && (edition.seriesName || edition.seriesMemberships?.length)),
    };
  }),
);
