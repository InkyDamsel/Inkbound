import { isSeriesDetectiveAvailable } from '../../features/series/seriesDetectiveAvailability';
import React, { useEffect, useMemo, useState } from 'react';
import type { UserBookRecord } from '../../types';
import {
  classifySeriesCandidates,
  findMissingSeriesBooks,
  type SeriesDetectiveResult,
} from '../../features/series/seriesDetective';
import { resolveEffectiveSeriesMetadata } from '../../features/series/seriesLibrary';
import type { SeriesOverrides } from '../../features/series/seriesOverrides';
import { buildSeriesRoster } from '../../features/series/seriesDetectiveRoster';
import { SeriesDetectiveRoster } from './SeriesDetectiveRoster';

interface Props {
  seriesName: string;
  author: string;
  books: UserBookRecord[];
  seriesBookIds: string[];
  overrides?: SeriesOverrides;
  onSelectBook?: (book: UserBookRecord) => void;
}

/** Read-only integration preview: never mutates the user's library. */
export const SeriesDetectivePreview: React.FC<Props> = ({ seriesName, author, books, seriesBookIds, overrides, onSelectBook }) => {
  const [result, setResult] = useState<SeriesDetectiveResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // A library refresh can change the anchor IDs after Add or Connect. Keep the
  // current investigation and reclassify it; use fresh anchors on the next click.
  const contextKey = JSON.stringify([seriesName, author]);
  const contextRef = React.useRef(contextKey);
  contextRef.current = contextKey;
  const controllerRef = React.useRef<AbortController | null>(null);
  const runCountRef = React.useRef(0);
  const booksRef = React.useRef(books);
  booksRef.current = books;
  const seriesBookIdsRef = React.useRef(seriesBookIds);
  seriesBookIdsRef.current = seriesBookIds;
  const overridesRef = React.useRef(overrides);
  overridesRef.current = overrides;

  useEffect(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    runCountRef.current = 0;
    setResult(null);
    setError('');
    setLoading(false);
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, [contextKey]);

  const startLookup = () => {
    // Retire old candidate references before beginning a fresh investigation.
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const requestContext = contextRef.current;
    const run = ++runCountRef.current;
    const isCurrentRequest = () => controllerRef.current === controller
      && !controller.signal.aborted && contextRef.current === requestContext;
    setLoading(true);
    setError('');
    setResult(null);
    void findMissingSeriesBooks(
      seriesName,
      author === 'Various authors' ? '' : author,
      booksRef.current,
      controller.signal,
      seriesBookIdsRef.current,
      // Every explicit lookup refreshes discovery; no roster cache is active.
      { forceRefresh: run > 1, overrides: overridesRef.current },
    )
      .then((next) => { if (isCurrentRequest()) setResult(next); })
      .catch((reason: unknown) => {
        if (isCurrentRequest()) setError(reason instanceof Error ? reason.message : 'Series lookup failed.');
      })
      .finally(() => { if (isCurrentRequest()) setLoading(false); });
  };

  // Re-classify against the live library so a book added from this list leaves
  // "missing" immediately, with no new network call.
  const roster = useMemo(() => {
    if (!result) return null;
    const live = classifySeriesCandidates(result.seriesName, result.candidates, books, overrides ?? {});
    const scoped = new Set(seriesBookIds);
    const seriesBooks = books.filter((book) => scoped.has(book.id));
    return buildSeriesRoster(live, seriesBooks, (book) => resolveEffectiveSeriesMetadata(book, overrides ?? {}));
  }, [result, books, seriesBookIds, overrides]);

  if (!isSeriesDetectiveAvailable()) return null;

  return (
    <section className="mb-4 rounded-2xl border border-[var(--ink-gold)]/30 bg-[var(--ink-surface-soft)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="font-semibold text-[var(--ink-ivory)]">Series Detective</h4>
          <p className="text-xs text-[var(--ink-muted)]">Read-only preview. Nothing will be added, deleted, or changed.</p>
        </div>
        <button type="button" disabled={loading} onClick={startLookup} className="quiet-shelf-secondary-action">
          {loading ? 'Investigating…' : result ? 'Search again' : 'Find missing books'}
        </button>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
      {result?.providerReports && (
        <div role="status" className="mt-3 rounded-xl border border-amber-400/30 p-3 text-xs text-amber-100">
          <p className="font-semibold">Catalog coverage is incomplete. Missing entries are not proof that a book does not exist.</p>
          <p className="mt-1">{result.providerReports.map((report) =>
            `${report.provider}: ${report.status}${report.errorCode ? ` (${report.errorCode})` : ''}${report.workCount !== undefined ? ` — ${report.workCount} work records, ${report.membershipWorkCount ?? 0} with explicit membership` : ''}`).join(' · ')}</p>
        </div>
      )}
      {roster && (
        <SeriesDetectiveRoster
          entries={roster}
          onOpenBook={onSelectBook ? (entry) => { if (entry.book) onSelectBook(entry.book); } : undefined}
        />
      )}
    </section>
  );
};
