import type { DetectiveMergeCandidate } from './seriesDetectiveMerge';
import { canonicalDetectiveSeries, canonicalDetectiveAuthor, normalizeDetectiveText, comparableDetectiveTitle, detectiveSeriesNamesCompatible, detectiveKnownAuthorsCompatible } from './seriesDetectiveEvidence';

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
  anchoredSeriesIdentity: boolean;
  anchoredAlias: boolean;
  structured: boolean;
  independentlyCorroborated: boolean;
}): 'verified' | 'review' | null => {
  // A provider-scoped series ID tied to an owned installment can suggest a
  // cross-author work. Until multi-author identity is explicit, never bulk-add.
  if (!evidence.matchingAuthor) return evidence.anchoredSeriesIdentity ? 'review' : null;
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

// Explicit product form, not page count or release date. A novel can be short
// or forthcoming and still be a legitimate installment.
const DERIVATIVE_PRODUCT = /\b(?:box(?:ed)?\s+set|books?\s+set|collection\s+set|series\s+sampler|sampler|colo[u]?ring\s+book|art of colo[u]?ring|omnibus|anthology|bind[- ]up|slipcase|complete\s+.*\s+set|\d+[- ]books?\s+(?:box\s+)?set|\d+[- ]books?\s+collection)\b/i;
const ADAPTATION_PRODUCT = /\b(?:manga|graphic novel)\s+adaptation\b|\(\s*(?:the\s+)?(?:manga|graphic novel)\s*\)|(?:^|:\s*)(?:the\s+)?(?:manga|graphic novel)(?:\s*,?\s*vol(?:ume)?\.?\s*\d+)?\s*$/i;

export const isDetectiveRosterNoise = (candidate: DetectiveMergeCandidate, seriesName: string): boolean => {
  const titles = [candidate.work.title, candidate.edition.title];
  const values = [...titles, candidate.work.subtitle, candidate.edition.subtitle, candidate.edition.editionName, candidate.edition.binding]
    .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()));
  if (values.some((value) => DERIVATIVE_PRODUCT.test(value) || ADAPTATION_PRODUCT.test(value))) return true;
  // Explicit counted/ranged product labels seen in multi-volume catalogs.
  // A single 'Book 5', a short story, and a title merely containing the word
  // 'collection' are not sufficient to exclude a literary work.
  if (values.some((value) => /\b\d+\s*[- ]\s*books?\s+(?:bundle|bundel|coffret|sammelband)\b/i.test(value)
    || /\bbooks\s+\d+\s*[-–—]\s*\d+\s*:\s*[^:]*\bcollection\b/i.test(value)
    || /^(?:\d+\s+books\s+)(?:[^,]+,\s*){2,}[^,]+\s*$/i.test(value))) return true;
  if (titles.some((title) => {
    const bundle = title.match(/^(.*?)\s*[-–—:]?\s*(?:bundle|bundel|coffret|sammelband)\s*$/i);
    return Boolean(bundle && detectiveSeriesNamesCompatible(bundle[1], seriesName));
  })) return true;
  if (titles.some((title) => {
    const collection = title.match(/^\s*\d+[- ]books?\s+(.+?)\s+collection(?:\s*[:;,–—-].*|\s*)$/i);
    return Boolean(collection && detectiveSeriesNamesCompatible(collection[1], seriesName));
  })) return true;
  // Named collection followed by an explicit list of constituent titles.
  // Do not exclude a novel merely because its title contains "collection"
  // or a slash. This is a product label plus a multi-item contents list.
  if (titles.some((title) => {
    const collection = title.match(/^\s*(.+?)\s+collection\s*:\s*(.+)$/i);
    return Boolean(collection && detectiveSeriesNamesCompatible(collection[1], seriesName)
      && collection[2].split(/\s+\/\s+/).filter((part) => part.trim()).length >= 2);
  })) return true;
  if (titles.some((title) => /\bcollection\s*$/i.test(title.trim())
    && (detectiveSeriesNamesCompatible(title, seriesName) || /\b(?:classic|series|complete)\s+collection\s*$/i.test(title)))) return true;
  return titles.some((title) => {
    const bare = title.trim().replace(/\s*\([^()]+\)\s*\.?$/, '').trim();
    const generated = bare.match(/^(.+?)\s+(?:book\s+#?\d+|untitled(?:\s+book\s+#?\d+)?)\s*\.?$/i);
    if (generated && (candidate.work.authors.some((author) =>
      canonicalDetectiveAuthor(author) === canonicalDetectiveAuthor(generated[1]))
      || detectiveSeriesNamesCompatible(generated[1], seriesName))) return true;
    // Bare Untitled is only a placeholder when no edition identifier supports it.
    return /^untitled(?:\s+book\s+#?\d+)?$/i.test(bare)
      && !candidate.edition.isbn10 && !candidate.edition.isbn13 && !candidate.edition.asin;
  });
};

 // Eponymous novels may have no series metadata at all. An exact title and
 // author may be shown for review, never taken as proof of series membership.
export const isDetectiveSeriesTitleCandidate = (
  candidate: DetectiveMergeCandidate, seriesName: string, matchingAuthor: boolean,
): boolean => Boolean(matchingAuthor && !candidate.seriesName
  && comparableDetectiveTitle(seriesName)
  && comparableDetectiveTitle(candidate.work.title) === comparableDetectiveTitle(seriesName));

/** A slash is not inherently a collection. Exclude a combined catalog title
 * only when every component is separately present as a named, explicitly
 * claimed installment of this series by a compatible author. */
export function isDetectiveCombinedTitle(candidate: DetectiveMergeCandidate, seriesName: string, records: readonly DetectiveMergeCandidate[]): boolean {
  return [candidate.work.title, candidate.edition.title].some((title) => {
    const parts = title.split(/\s+\/\s+/).map((part) => comparableDetectiveTitle(part, seriesName));
    if (parts.length < 2 || parts.length > 5 || parts.some((part) => !part) || new Set(parts).size !== parts.length) return false;
    return parts.every((part) => records.some((record) => record !== candidate
      && !record.evidenceDisputed && !isDetectiveRosterNoise(record, seriesName)
      && comparableDetectiveTitle(record.work.title, seriesName) === part
      && record.work.authors.some((name) => candidate.work.authors.some((author) => detectiveKnownAuthorsCompatible(name, author)))
      && record.membershipClaims?.some((claim) => claim.provider === record.provider
        && detectiveSeriesNamesCompatible(claim.seriesName, seriesName))));
  });
}
