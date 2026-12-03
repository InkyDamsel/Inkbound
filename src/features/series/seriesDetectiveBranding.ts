import type { DetectiveMergeCandidate } from './seriesDetectiveMerge';
import { canonicalDetectiveSeries, canonicalDetectiveAuthor, normalizeDetectiveText, comparableDetectiveTitle, detectiveSeriesNamesCompatible } from './seriesDetectiveEvidence';

// Only explicit bibliographic branding qualifies for a cross-author roster.
// A topical subtitle such as "A Hades and Persephone Romance" is not branding.
export const hasExplicitDetectiveSeriesBrand = (
  candidate: DetectiveMergeCandidate,
  wantedSeriesName: string,
): boolean => {
  const wanted = canonicalDetectiveSeries(wantedSeriesName);
  if (!wanted) return false;
  return [candidate.work.title, candidate.edition.title, candidate.work.subtitle, candidate.edition.subtitle]
    .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    .some((value) => {
      const suffix = value.split(/[:(\[]/).slice(1).join(' ').replace(/[)\]]/g, ' ').trim();
      const branded = suffix.match(/^(.+?)\s+(?:series|saga)(?:\s+(?:book\s*)?#?\d+)?$/i);
      const numbered = suffix.match(/^(.+?)\s*(?:#|book\s*#?)\s*\d+$/i);
      const label = branded?.[1] ?? numbered?.[1];
      // Publishers also use a bare exact series subtitle, e.g.
      // "Conceal, Don't Feel: A Twisted Tale". Exact equality is required:
      // "A Hades and Persephone Romance" must never qualify.
      const exactSuffixBrand = Boolean(suffix && canonicalDetectiveSeries(suffix) === wanted);
      // Some catalog records store "Wellard Asylum Series" as the entire
      // subtitle rather than a colon-delimited suffix. Require the explicit
      // bibliographic "Series"/"Saga" designation, never a thematic phrase.
      const fullSubtitleBrand = /\b(?:series|saga)\s*$/i.test(value)
        && canonicalDetectiveSeries(value) === wanted;
      const bareSubtitleBrand = (value === candidate.work.subtitle || value === candidate.edition.subtitle)
        && canonicalDetectiveSeries(value) === wanted;
      return Boolean((label && canonicalDetectiveSeries(label) === wanted) || fullSubtitleBrand || exactSuffixBrand || bareSubtitleBrand);
    });
};



/** Separate catalog membership from custom reading-order aliases. Cross-author
 * discoveries are suggestions only, even when a provider claims membership. */
export const classifyDetectiveSeriesAdmission = (evidence: {
  matchingAuthor: boolean;
  matchingPublisher: boolean;
  anchoredMembership: boolean;
  anchoredAlias: boolean;
  structured: boolean;
  independentlyCorroborated: boolean;
  explicitBrand: boolean;
  multiAuthorBrand: boolean;
  hasSeriesAnchor: boolean;
}): 'verified' | 'review' | null => {
  if (!evidence.matchingAuthor) {
    if (!evidence.matchingPublisher) return null;
    return evidence.anchoredMembership || (
      evidence.hasSeriesAnchor && evidence.multiAuthorBrand && evidence.explicitBrand
    ) ? 'review' : null;
  }
  return evidence.structured && evidence.independentlyCorroborated && !evidence.anchoredAlias
    ? 'verified' : 'review';
};


// Publisher names are compared exactly after normalizing punctuation/case.
 // Do not assume that two different imprints belong to the same publisher.
export const detectiveCandidatePublishers = (candidate: DetectiveMergeCandidate): string[] =>
  [...new Set([candidate.edition, ...candidate.work.editions]
    .map((edition) => normalizeDetectiveText(edition.publisher))
    .filter((publisher) => publisher && !/^(?:unknown|unknown publisher|independently published|self published)$/.test(publisher)
      && !candidate.work.authors.some((author) => canonicalDetectiveAuthor(author) === publisher)))];

 // Only explicit product labels and author-number placeholders, not page
 // counts, language, missing covers, publication year, or series positions.
export const isDetectiveRosterNoise = (candidate: DetectiveMergeCandidate, seriesName: string): boolean => {
  const titles = [candidate.work.title, candidate.edition.title];
  const subtitles = [candidate.work.subtitle, candidate.edition.subtitle];
  const values = [...titles, ...subtitles, candidate.edition.editionName].filter((value): value is string => Boolean(value));
  if (values.some((value) => /\bart of colo[u]?ring\b|\b(?:manga|graphic novel)\s+adaptation\b|\(\s*the manga\s*\)/i.test(value))) return true;
  if (titles.some((title) => /\bcollection\s*$/i.test(title.trim())
    && (detectiveSeriesNamesCompatible(title, seriesName) || /\b(?:classic|series|complete)\s+collection\s*$/i.test(title)))) return true;
  return titles.some((title) => {
    const placeholder = title.trim().match(/^(.+?)\s+book\s+#?\d+(?:\s*\([^()]+\))?\s*\.?$/i);
    return Boolean(placeholder && candidate.work.authors.some((author) =>
      canonicalDetectiveAuthor(author) === canonicalDetectiveAuthor(placeholder[1])));
  });
};

 // Eponymous novels may have no series metadata at all. An exact title and
 // author may be shown for review, never taken as proof of series membership.
export const isDetectiveSeriesTitleCandidate = (
  candidate: DetectiveMergeCandidate, seriesName: string, matchingAuthor: boolean,
): boolean => Boolean(matchingAuthor && !candidate.seriesName
  && comparableDetectiveTitle(seriesName)
  && comparableDetectiveTitle(candidate.work.title) === comparableDetectiveTitle(seriesName));
