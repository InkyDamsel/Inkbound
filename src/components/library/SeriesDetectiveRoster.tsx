import React, { useState } from 'react';
import type { SeriesRosterEntry } from '../../features/series/seriesDetectiveRoster';
import { summarizeSeriesRoster, rosterReportedOrder } from '../../features/series/seriesDetectiveRoster';
import { detectiveSeriesNamesCompatible } from '../../features/series/seriesDetectiveEvidence';
import { getCanonicalProgressPercentage } from '../../features/reading/bookReadingState';
import { readingStatusLabelForBook } from '../../features/reading/customReadingStatuses';
import { ownershipLabel } from '../../domain/libraryTaxonomy';

interface Props {
  entries: SeriesRosterEntry[];
  /** Opens an in-library book. Omit where no navigation is available. */
  onOpenBook?: (entry: SeriesRosterEntry) => void;
}

const orderLabel = (entry: SeriesRosterEntry): string => {
  if (entry.position !== null) return `Book ${entry.position}`;
  const reported = rosterReportedOrder(entry);
  return reported ? `${entry.candidate?.evidenceDisputed ? 'Suggested book' : 'Reported book'} ${reported.position}` : 'Order not confirmed';
};

const hasWriteReference = (entry: SeriesRosterEntry): boolean =>
  entry.candidate?.verification === 'verified' && Boolean(entry.candidate.candidateRef);

const addEvent = (entries: SeriesRosterEntry[]) => {
  const candidateRefs = entries.flatMap(({ candidate }) =>
    candidate?.verification === 'verified' && candidate.candidateRef ? [candidate.candidateRef] : []);
  if (!candidateRefs.length) return;
  // Detective never writes to the library. The canonical add path in App.tsx
  // resolves engine-retained candidates and owns validation and persistence.
  window.dispatchEvent(new CustomEvent('inkbound:series-detective-save', { detail: { candidateRefs } }));
};

const Facts: React.FC<{ entry: SeriesRosterEntry }> = ({ entry }) => {
  const facts = [
    entry.year ? String(entry.year) : null,
    entry.pageCount ? `${entry.pageCount} pages` : null,
    entry.publisher ?? null,
    entry.isbn ? `ISBN ${entry.isbn}` : null,
  ].filter(Boolean);
  return facts.length ? <p className="mt-1 text-[11px] text-stone-400">{facts.join(' · ')}</p> : null;
};

const RosterRow: React.FC<{ entry: SeriesRosterEntry; onOpenBook?: Props['onOpenBook'] }> = ({ entry, onOpenBook }) => {
  const [reviewOpen, setReviewOpen] = useState(false);
  const missing = entry.kind === 'missing';
  const reviewOnly = missing && !hasWriteReference(entry);
  const ownershipReview = entry.candidate?.ownershipReview;
  const candidate = entry.candidate;
  const reportedOrder = rosterReportedOrder(entry);
  const catalogMembership = candidate && !candidate.evidenceDisputed && candidate.membershipClaims?.some((claim) => detectiveSeriesNamesCompatible(claim.seriesName, candidate.seriesName));
  const book = entry.book;
  // Only a provider-supplied Amazon identifier may form a direct product URL.
  // ISBNs identify editions but cannot safely be assumed to be Amazon ASINs.
  const asin = entry.candidate?.edition.asin?.trim().toUpperCase();
  const directAmazonUrl = asin && /^[A-Z0-9]{10}$/.test(asin)
    ? `https://www.amazon.com/dp/${asin}`
    : null;
  const amazonSearchUrl = `https://www.amazon.com/s?k=${encodeURIComponent(entry.isbn || [entry.title, entry.authors].filter(Boolean).join(' '))}&i=stripbooks`;

  return (
    <li className={`rounded-xl border p-3 ${missing ? 'border-[#c5a059]/30 bg-[#150d1b]' : 'border-white/10 bg-white/[0.03]'}`}>
      <div className="flex items-start gap-3">
        {entry.coverUrl
          ? <img src={entry.coverUrl} alt="" loading="lazy" className="h-20 w-14 shrink-0 rounded-md object-cover shadow-lg" />
          : <div aria-hidden="true" className="flex h-20 w-14 shrink-0 items-center justify-center rounded-md bg-white/5 text-[10px] text-stone-500">No cover</div>}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#e5c158]">{orderLabel(entry)}</span>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${missing ? 'bg-[#c5a059]/20 text-[#f3dbad]' : 'bg-emerald-400/15 text-emerald-200'}`}>
              {missing ? (reviewOnly ? (ownershipReview ? 'Check library match' : candidate?.evidenceDisputed ? 'Check edition identity' : catalogMembership ? 'Catalog-reported member' : 'Possible series member') : 'Not in your library') : 'In your library'}
            </span>
          </div>
          <p className="mt-1 font-serif text-base text-[#f3dbad]">{entry.title}</p>
          {reportedOrder && <p className="text-[11px] text-stone-400">Order reported by {reportedOrder.source}; {candidate?.evidenceDisputed ? 'edition identity needs review' : 'not independently verified'}.</p>}
          {entry.subtitle && <p className="text-xs text-stone-300">{entry.subtitle}</p>}
          <p className="text-xs text-stone-400">{entry.authors || 'Author unverified'}</p>
          <Facts entry={entry} />
          {book && (
            <p className="mt-1 text-[11px] text-stone-300">
              {readingStatusLabelForBook(book)} · {ownershipLabel(book.ownership)} · {getCanonicalProgressPercentage(book)}% read
            </p>
          )}

        </div>
        <div className="flex shrink-0 flex-col gap-2">
          {reviewOnly && <button type="button" onClick={() => setReviewOpen(true)} className="rounded-xl border border-[#c5a059]/60 px-3 py-2 text-xs font-bold text-[#e5c158] hover:bg-[#c5a059]/10">Review</button>}
          {missing && !reviewOnly && (
            <button type="button" onClick={() => addEvent([entry])} className="rounded-xl bg-[#c5a059] px-3 py-2 text-xs font-bold text-[#211128] transition hover:bg-[#e4c47c]">Add Book</button>
          )}
          {book && onOpenBook && (
            <button type="button" onClick={() => onOpenBook(entry)} className="rounded-xl border border-white/20 px-3 py-2 text-xs font-semibold text-stone-100 hover:bg-white/10">View</button>
          )}
        </div>
      </div>
      {reviewOpen && entry.candidate && (
        <div role="dialog" aria-modal="true" aria-label={`Review series evidence for ${entry.title}`} className="mt-3 rounded-xl border border-[#c5a059]/50 bg-[#211628] p-4 text-sm text-stone-200">
          <p className="font-serif text-lg text-[#f3dbad]">Review series membership</p>
          <p className="mt-2 font-semibold">{entry.title}</p>
          <p>{entry.authors || 'Author unverified'}</p>
          <p className="mt-2">Proposed series: <strong>{entry.candidate.seriesName}</strong></p>
          <p>Order: {orderLabel(entry)}{reportedOrder ? ` (${reportedOrder.source}; ${candidate?.evidenceDisputed ? 'edition identity needs review' : 'not independently verified'})` : ''}</p>
          <p>Catalog source: {entry.candidate.edition.source}</p>
          {entry.isbn && <p>ISBN: {entry.isbn}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
            <a href={directAmazonUrl ?? amazonSearchUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-[#e5c158] underline underline-offset-2 hover:text-[#f3dbad]">{directAmazonUrl ? 'View on Amazon ↗' : 'Find on Amazon ↗'}</a>
          </div>
          <p className="mt-2 text-[11px] text-stone-400">Opens the Amazon product page when the catalog supplies an ASIN; otherwise searches by ISBN or title and author. Amazon listings are research aids, not independent series verification.</p>
          <p className="mt-3 text-amber-200">{ownershipReview ? 'This record may match a book already in your library, or its identifiers conflict. Check your existing books before adding another copy. No library match or series change has been assumed.' : entry.candidate.verification === 'verified' ? 'Search again to refresh this candidate before adding it, or continue to Add Book to select and save the correct edition.' : 'The catalog has not independently verified this membership. Check a trusted publisher or author source. Continue to the normal Add Book search to select and save the correct edition; this does not automatically approve series membership.'}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" onClick={() => setReviewOpen(false)} className="rounded-xl border border-white/20 px-3 py-2 text-xs font-semibold">Close / Reject</button>
            <button type="button" onClick={() => {
              if (!window.confirm(`Open Add Book to search for "${entry.title}"? You will choose the edition before saving; series membership is not automatically verified.`)) return;
              window.dispatchEvent(new CustomEvent('inkbound:series-detective-add', { detail: { title: entry.title, author: entry.candidate?.work.authors[0] ?? '' } }));
              setReviewOpen(false);
            }} className="rounded-xl bg-[#c5a059] px-3 py-2 text-xs font-bold text-[#211128]">Continue to Add Book</button>
          </div>
        </div>
      )}
    </li>
  );
};

/** Read-only roster: every book in the series, owned or missing, with its details. */
export const SeriesDetectiveRoster: React.FC<Props> = ({ entries, onOpenBook }) => {
  const summary = summarizeSeriesRoster(entries);
  const missingEntries = entries.filter((entry) => entry.kind === 'missing' && hasWriteReference(entry));
  const reviewCount = entries.filter((entry) => entry.kind === 'missing' && !hasWriteReference(entry)).length;
  const disconnectedEntries = entries.filter((entry) => entry.kind === 'owned' && entry.book && hasWriteReference(entry) && !entry.book.work.seriesName?.trim());

  if (!entries.length) {
    return <p className="mt-3 text-sm text-stone-300">No books verified by available catalog evidence.</p>;
  }

  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-stone-300">
          {summary.total} books or catalog candidates found: {summary.inLibrary} in your library, {missingEntries.length} verified missing, {reviewCount} additional candidates{summary.libraryOnly ? `, including ${summary.libraryOnly} library-only` : ''}.
        </p>
        {reviewCount > 0 && <p className="text-xs text-amber-200">You can explore the additional candidates even when membership or reading order is not independently confirmed. Review before adding.</p>}
        {disconnectedEntries.length > 0 && <button type="button" onClick={() => {
          const books = disconnectedEntries.map((entry) => ({
            bookId: entry.book!.id,
            candidateRef: entry.candidate!.candidateRef!,
          }));
          if (!window.confirm(`Connect ${books.length} existing book(s) to their verified series? Only empty series fields will be filled. No books will be added or removed.`)) return;
          window.dispatchEvent(new CustomEvent('inkbound:series-detective-connect', { detail: { books } }));
        }} className="rounded-xl border border-[#c5a059]/60 px-3 py-2 text-xs font-bold text-[#e5c158] hover:bg-[#c5a059]/10">Connect {disconnectedEntries.length} existing book(s) to series</button>}
        {missingEntries.length > 1 && (
          <button type="button" onClick={() => addEvent(missingEntries)} className="rounded-xl bg-[#c5a059] px-4 py-2 text-xs font-bold text-[#211128] hover:bg-[#e4c47c]">Add All Missing</button>
        )}
      </div>
      <ul className="space-y-2">
        {entries.map((entry) => <RosterRow key={entry.key} entry={entry} onOpenBook={onOpenBook} />)}
      </ul>
    </div>
  );
};
