import { isSeriesDetectiveAvailable } from '../../features/series/seriesDetectiveAvailability';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { UserBookRecord } from '../../types';
import { resolveEffectiveSeriesMetadata } from '../../features/series/seriesLibrary';
import { readSeriesOverrides } from '../../features/series/seriesOverrides';
import {
  classifySeriesCandidates,
  detectSeriesForBook,
  findMissingSeriesBooks,
  type SeriesDetectiveMatch,
  type SeriesDetectiveResult,
} from '../../features/series/seriesDetective';
import { detectiveSeriesNamesCompatible } from '../../features/series/seriesDetectiveEvidence';
import { buildSeriesRoster } from '../../features/series/seriesDetectiveRoster';
import { SeriesDetectiveRoster } from './SeriesDetectiveRoster';

interface Props { book: UserBookRecord; libraryBooks?: UserBookRecord[]; }

/** User-triggered, read-only discovery; never updates library metadata automatically. */
export const SeriesDetectiveBookLookup: React.FC<Props> = ({ book, libraryBooks }) => {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [match, setMatch] = useState<SeriesDetectiveMatch | null>(null);
  const [alternatives, setAlternatives] = useState<SeriesDetectiveMatch[]>([]);
  const chooseRef = useRef<((choice: SeriesDetectiveMatch) => void) | null>(null);
  const [result, setResult] = useState<SeriesDetectiveResult | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [applied, setApplied] = useState(false);

  // Canonical resolver: manual corrections first, explicit metadata second.
  const overrides = useMemo(() => readSeriesOverrides(), [book.id, open]);
  const savedSeries = resolveEffectiveSeriesMetadata(book, overrides);

  // A library refresh reclassifies the displayed candidates without revoking
  // their investigation. A different book identity retires the prior request.
  const contextKey = JSON.stringify([book.id, book.work.title, book.work.author]);
  const contextRef = useRef(contextKey);
  contextRef.current = contextKey;
  const controllerRef = useRef<AbortController | null>(null);
  const runCountRef = useRef(0);
  const bookRef = useRef(book);
  bookRef.current = book;
  const libraryRef = useRef(libraryBooks);
  libraryRef.current = libraryBooks;
  const savedSeriesRef = useRef(savedSeries);
  savedSeriesRef.current = savedSeries;
  const overridesRef = useRef(overrides);
  overridesRef.current = overrides;

  useEffect(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    runCountRef.current = 0;
    chooseRef.current = null; setAlternatives([]);
    setOpen(false); setMatch(null); setResult(null); setAttempted(false); setError(''); setApplied(false); setLoading(false);
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, [contextKey]);

  const startLookup = () => {
    // Retire both seed and roster references immediately on explicit retry.
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const requestContext = contextRef.current;
    const run = ++runCountRef.current;
    const currentBook = bookRef.current;
    const saved = savedSeriesRef.current;
    const library = libraryRef.current;
    const requestOverrides = overridesRef.current;
    const isCurrentRequest = () => controllerRef.current === controller
      && !controller.signal.aborted && contextRef.current === requestContext;
    chooseRef.current = null; setAlternatives([]);
    setLoading(true); setError(''); setMatch(null); setResult(null); setAttempted(true); setApplied(false);
    const loadRoster = async (seriesToInvestigate: { name: string } | null, explicitChoice = false) => {
      if (seriesToInvestigate && library) {
        const scopedBooks = library.filter((candidate) => {
          const metadata = resolveEffectiveSeriesMetadata(candidate, requestOverrides);
          return Boolean(metadata && detectiveSeriesNamesCompatible(metadata.name, seriesToInvestigate.name));
        });
        // The selected library book is the investigation anchor even before
        // its series metadata is saved. This is read-only lookup context,
        // not a membership assertion or permission to update the book.
        const seriesBookIds = [...new Set([currentBook.id, ...scopedBooks.map((candidate) => candidate.id)])];
        const seriesAuthors = [...new Set(scopedBooks.map((candidate) => candidate.work.author.trim()).filter(Boolean))];
        // Match the Series tab's "Various authors" convention for shared worlds.
        const author = explicitChoice ? currentBook.work.author : seriesAuthors.length > 1 ? '' : (seriesAuthors[0] || currentBook.work.author);
        const missing = await findMissingSeriesBooks(
          seriesToInvestigate.name,
          author,
          library,
          controller.signal,
          seriesBookIds,
          { forceRefresh: run > 1, overrides: requestOverrides },
        );
        if (isCurrentRequest()) setResult(missing);
      }
    };
    const finish = (request: Promise<void>) => {
      void request.catch((reason: unknown) => {
        if (isCurrentRequest()) setError(reason instanceof Error ? reason.message : 'Series discovery failed.');
      }).finally(() => { if (isCurrentRequest()) setLoading(false); });
    };
    finish((async () => {
      // Saved/manual series remain authoritative. Multiple catalog labels
      // are separate read-only choices, never automatically selected.
      let choices: SeriesDetectiveMatch[] = [];
      const found = saved ? null : await detectSeriesForBook(currentBook, controller.signal, (offered) => { choices = offered; });
      if (!isCurrentRequest()) return;
      setMatch(found);
      if (!saved && !found && choices.length > 1) {
        setAlternatives(choices);
        chooseRef.current = (choice) => {
          if (!isCurrentRequest() || savedSeriesRef.current || !choices.includes(choice)) return;
          chooseRef.current = null;
          setAlternatives([]); setMatch(choice); setResult(null); setError(''); setLoading(true);
          finish(loadRoster(choice, true));
        };
        return;
      }
      await loadRoster(saved ?? found);
    })());
  };

  // Re-classify against the live library so "Add Book" moves a row to
  // "In your library" right away, without another network lookup.
  const roster = useMemo(() => {
    if (!result || !libraryBooks) return null;
    const live = classifySeriesCandidates(result.seriesName, result.candidates, libraryBooks, overrides);
    const seriesBooks = libraryBooks.filter((candidate) => {
      const resolved = resolveEffectiveSeriesMetadata(candidate, overrides);
      return Boolean(resolved && detectiveSeriesNamesCompatible(resolved.name, result.seriesName));
    });
    return buildSeriesRoster(live, seriesBooks, (entry) => resolveEffectiveSeriesMetadata(entry, overrides));
  }, [result, libraryBooks, overrides]);

  if (!isSeriesDetectiveAvailable()) return null;

  return <div>
    <button type="button" className="inline-flex min-h-11 items-center rounded-full border border-[var(--ink-gold)]/35 bg-[#17101b]/85 px-4 py-2.5 text-xs font-semibold text-[#e5c158] shadow-lg transition hover:border-[var(--ink-gold)]/60 hover:text-[#f3dbad] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#e5c158]" aria-expanded={open} onClick={() => { setOpen((value) => !value); if (!open && !attempted) startLookup(); }}>
      Series Detective
    </button>
    {open && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section role="dialog" aria-modal="true" aria-label="Series Detective discovery" className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#c5a059]/40 bg-[#211128] p-6 text-sm text-[#f4efe6] shadow-2xl">
      <div className="mb-5 flex items-start justify-between gap-4"><div><h2 className="font-serif text-2xl text-[#f3dbad]">Series Detective</h2><p className="mt-1 text-sm text-stone-300">{book.work.title} · {book.work.author}</p></div><button type="button" aria-label="Close Series Detective" onClick={() => setOpen(false)} className="rounded-lg border border-white/20 px-3 py-2 text-sm text-stone-200 hover:bg-white/10">Close</button></div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-stone-400">Catalog discovery · Preview only · Your library stays unchanged</p>
        <button type="button" disabled={loading} onClick={startLookup} className="text-xs font-semibold text-[#e5c158] underline underline-offset-4 disabled:opacity-50">{loading ? 'Investigating…' : 'Retry discovery'}</button>
      </div>
      {loading && <p role="status" className="mt-3">Checking available catalog evidence…</p>}
      {error && <p role="alert" className="mt-3 text-rose-300">Discovery request failed: {error}</p>}
      {savedSeries && <p className="mt-3 text-sm">Saved series: <strong className="text-[#e5c158]">{savedSeries.name}</strong> · {savedSeries.position === null ? 'Order not recorded' : `Book ${savedSeries.position}`} <span className="text-xs text-stone-400">(from your library)</span></p>}
      {attempted && !loading && !error && !match && !savedSeries && !alternatives.length && <div className="mt-3 space-y-1"><p className="font-semibold">No verified series match returned</p><p className="text-xs text-stone-400">This does not mean the book is standalone. The catalog data may be missing, unavailable, or insufficient to verify a match. No book metadata was changed.</p></div>}
      {!loading && !error && !savedSeries && alternatives.length > 1 && <div className="mt-4 space-y-3">
        <p className="font-semibold">Catalogs report that this book belongs to a series</p>
        <p className="text-xs text-stone-300">More than one series name or reading order was found. Detective compared the available catalog records below. These may be alternate names or different reading orders; the primary series and their relationship are not yet confirmed. You do not need to know the series name to compare them.</p>
        {alternatives.map((choice) => <div key={choice.name}
          className="rounded-xl border border-[#c5a059]/40 bg-[#150d1b] p-3">
          <p className="font-serif text-base text-[#f3dbad]">{choice.name}</p>
          <p className="mt-1 text-xs text-stone-300">{choice.reportedPosition !== undefined ? `Your book: reported book ${choice.reportedPosition} · ` : 'Your book: order not confirmed · '}Reported by {choice.reportedBy?.join(', ')}</p>
          {choice.preview ? <div className="mt-3 space-y-1">
            <p className="text-xs font-semibold text-stone-200">Books reported under this name</p>
            {choice.preview.rows.length ? <ul className="space-y-1">
              {choice.preview.rows.map((row, index) => <li key={index} className="text-xs text-stone-300">
                <span className="font-semibold text-[#e5c158]">{row.position === null ? 'Order unknown' : row.verifiedOrder ? `Book ${row.position}` : `Reported book ${row.position}`}</span>
                {' · '}{row.title}
                {row.disputed && <span className="text-amber-200"> · edition identity needs review</span>}
                {row.source && <span className="text-stone-400"> · {row.source}</span>}
              </li>)}
            </ul> : <p className="text-xs text-stone-400">No other catalog candidates could be assembled from the initial lookup.</p>}
            <p className="text-xs text-stone-400">Initial catalog preview: {choice.preview.rows.length} of {choice.preview.candidateCount} candidate rows. May contain alternate editions; not a complete series.</p>
          </div> : <p className="mt-2 text-xs text-stone-400">Preview not compared within this lookup's limit.</p>}
          <button type="button" className="mt-3 rounded-lg border border-[#c5a059]/60 px-3 py-2 text-xs font-semibold text-[#e5c158] hover:bg-[#c5a059]/10"
            onClick={() => chooseRef.current?.(choice)}>Investigate this reading order further</button>
        </div>)}
        <p className="text-xs text-stone-400">Preview only. No series metadata will be saved from this investigation.</p>
      </div>}
      {attempted && !loading && !error && savedSeries && <p className="mt-2 text-xs text-stone-400">Discovery uses your saved series as its starting point. Your saved series information remains unchanged.</p>}
      {result?.providerReports && <div role="status" className="mt-3 rounded-xl border border-amber-400/30 p-3 text-xs text-amber-100"><p className="font-semibold">Catalog coverage is incomplete.</p><p className="mt-1">{result.providerReports.map((report) => `${report.provider}: ${report.status}${report.errorCode ? ` (${report.errorCode})` : ''}${report.workCount !== undefined ? ` — ${report.workCount} work records, ${report.membershipWorkCount ?? 0} with explicit membership` : ''}`).join(' · ')}</p></div>}
      {match && !savedSeries && <div className="mt-3 space-y-2">
        <p>{match.reportedBy ? 'Catalog-reported series: ' : 'Catalog match: '}<strong className="text-[#e5c158]">{match.name}</strong> · {match.position !== null ? `Book ${match.position}` : match.reportedPosition !== undefined ? `Reported book ${match.reportedPosition}` : 'Order not confirmed'}</p>
        {match.reportedBy && <p className="text-xs text-stone-300">Reported by {match.reportedBy.join(', ')}. Explore the series below; independent verification is pending and no series metadata can be saved from this match.</p>}
        {match.writeCandidate?.candidateRef && (!savedSeries || (savedSeries.name === match.name && savedSeries.position === null && match.position !== null)) && !applied && <button type="button"
          className="rounded-lg border border-[#c5a059] bg-[#c5a059]/15 px-3 py-2 text-sm font-semibold text-[#f3dbad]"
          onClick={() => {
            if (!window.confirm(`Save “${match.name}”${match.position === null ? '' : ` (Book ${match.position})`} to this book? Existing series information will be preserved.`)) return;
            window.dispatchEvent(new CustomEvent('inkbound:series-detective-apply', { detail: { bookId: book.id, candidateRef: match.writeCandidate.candidateRef } }));
            setApplied(true);
          }}>Use this series</button>}
        {applied && <p role="status" className="text-xs text-[#e5c158]">Series update requested. Check Book Details for the saved metadata.</p>}
      </div>}
      {roster && <SeriesDetectiveRoster entries={roster} />}
      </section>
    </div>}
  </div>;
};
