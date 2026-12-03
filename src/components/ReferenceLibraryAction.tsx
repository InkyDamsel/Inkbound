import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Plus, X } from 'lucide-react';
import type { UserBookRecord } from '../types';
import type { ReferenceEntry } from '../features/collections/referenceCatalog';
import type { AddReferenceToLibrary, ReferenceLibrarySelection } from '../features/collections/referenceToLibrary';
import { FORMAT_OPTIONS, OWNERSHIP_OPTIONS, READING_STATUS_OPTIONS } from '../domain/libraryTaxonomy';
import { readCustomReadingStatuses } from '../features/reading/customReadingStatuses';
import { readCustomOwnershipCategories } from '../features/ownership/customOwnershipCategories';

interface Props {
  uid: string;
  entryId: string;
  entry: ReferenceEntry;
  matches: UserBookRecord[];
  onAdd: AddReferenceToLibrary;
  onView: (book: UserBookRecord) => void;
}

export function ReferenceLibraryAction({ uid, entryId, entry, matches, onAdd, onView }: Props) {
  const [selection, setSelection] = useState<ReferenceLibrarySelection | null>(null);
  const [error, setError] = useState(false);
  // Presence is derived from canonical books, never from a second saved flag.
  if (matches.length) return <div className="mt-2 space-y-1">
    <p className="flex items-center gap-1 text-xs font-semibold text-[#e5c158]"><Check className="h-3.5 w-3.5" /> In your library</p>
    {matches.map((book, i) => <button key={book.id} type="button" onClick={() => onView(book)} className="inline-flex min-h-11 items-center rounded-lg border border-[#c5a059]/30 px-3 text-xs font-bold text-[#e5c158]">View Book{matches.length > 1 ? ' ' + (i + 1) : ''}</button>)}
  </div>;
  const statuses = selection ? readCustomReadingStatuses() : [];
  const ownerships = selection ? readCustomOwnershipCategories() : [];
  return <>
    <button type="button" onClick={() => { setError(false); setSelection({ format: entry.format ?? '', status: 'tbr', ownership: 'borrowed-person' }); }} className="mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[#c5a059]/30 px-3 text-xs font-bold text-[#e5c158]"><Plus className="h-4 w-4" /> Add to My Library</button>
    {selection && createPortal(
      <div className="fixed inset-0 z-[260] grid place-items-center overflow-y-auto bg-black/70 p-3" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelection(null); }}>
        <section role="dialog" aria-modal="true" aria-labelledby={'reference-add-' + entryId} className="inkbound-modal-surface max-h-[calc(100dvh-24px)] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl border border-[#c5a059]/35 bg-[#17101b] p-5">
          <div className="flex items-start justify-between gap-2"><div><p className="inkbound-kicker">Add to My Library</p><h2 id={'reference-add-' + entryId} className="mt-1 font-serif text-xl font-bold">{entry.title}</h2><p className="text-sm text-[var(--ink-muted)]">{entry.author}</p></div><button type="button" aria-label="Close" onClick={() => setSelection(null)} className="grid h-11 w-11 shrink-0 place-items-center"><X className="h-5 w-5" /></button></div>
          <p className="text-sm text-[var(--ink-muted)]">Make a personal library record for this book. The reference catalog stays exactly as it is.</p>
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (onAdd(uid, entryId, selection)) setSelection(null); else setError(true); }}>
            <label className="block text-sm">Format<select required disabled={Boolean(entry.format)} value={selection.format} onChange={(event) => setSelection({ ...selection, format: event.target.value as ReferenceLibrarySelection['format'] })} className="inkbound-select mt-1 min-h-11 w-full"><option value="">Choose format</option>{FORMAT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            {!entry.format && <p className="text-xs text-[var(--ink-muted)]">The reference catalog does not specify a format. Choose the one you will read.</p>}
            <label className="block text-sm">Reading status<select value={selection.status} onChange={(event) => setSelection({ ...selection, status: event.target.value })} className="inkbound-select mt-1 min-h-11 w-full">{READING_STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}{statuses.map((status) => <option key={status.id} value={'custom:' + status.id}>{status.name}</option>)}</select></label>
            {selection.status === 'finished' && <p className="text-xs text-[var(--ink-muted)]">Read records a completion today. You can correct the date in Book Details.</p>}
            <label className="block text-sm">Ownership<select value={selection.ownership} onChange={(event) => setSelection({ ...selection, ownership: event.target.value })} className="inkbound-select mt-1 min-h-11 w-full">{OWNERSHIP_OPTIONS.filter((option) => option.value !== 'custom').map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}{ownerships.map((category) => <option key={category.id} value={'custom:' + category.id}>{category.name}</option>)}</select></label>
            {error && <p role="alert" className="text-sm text-rose-300">The book could not be added. Check your library or the message above and try again.</p>}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={() => setSelection(null)} className="min-h-11 rounded-xl border border-[var(--ink-border)] px-4 text-sm font-semibold">Cancel</button><button type="submit" disabled={!selection.format} className="min-h-11 rounded-xl bg-[#79566f] px-4 text-sm font-semibold text-white disabled:opacity-50">Add to My Library</button></div>
          </form>
        </section>
      </div>, document.body)}
  </>;
}
