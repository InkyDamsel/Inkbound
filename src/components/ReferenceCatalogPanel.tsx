import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, FileSpreadsheet, FolderHeart, Loader2, Pencil, Plus, ShieldCheck, Upload, X } from 'lucide-react';
import { useAccountSync } from '../context/AccountSyncContext';
import { usePersistentState } from '../hooks/usePersistentState';
import { ACCOUNT_DATA_STORAGE_KEYS, referenceCatalogStorageKey } from '../features/sync/storageKeys';
import { mergeReferenceCatalogs, planReferenceCsv, referenceCollectionChoices, referenceCollectionSummaries, referenceCoverUrl, referenceMatches, type ReferenceCatalog, type ReferenceCatalogView } from '../features/collections/referenceCatalog';
import { createReferenceDestination, readReferenceCatalog, referenceAccountReady, saveReferenceAppearance, saveReferenceImport } from '../features/collections/referenceCatalogStorage';
import type { CollectionDefinition, ReferenceAppearance } from '../features/collections/collectionDefinitions';
import { PaginationControls } from './PaginationControls';
import { BookCover } from './BookCover';
import { CollectionBannerAdjuster } from './CollectionBannerAdjuster';
import { ResponsiveGrid } from '../layout/responsive';
import { ReferenceLibraryAction } from './ReferenceLibraryAction';
import type { AddReferenceToLibrary } from '../features/collections/referenceToLibrary';
import { findReferenceLibraryMatches, indexSearchLibrary } from '../features/library/searchLibraryPresence';
import type { UserBookRecord } from '../types';

const PAGE_SIZE = 24;
type Preview = Awaited<ReturnType<typeof planReferenceCsv>> & { uid: string; collectionId: string; fileName: string };

type Props = { collections: CollectionDefinition[]; selectedCollectionId: string | null; mode: ReferenceCatalogView; books?: UserBookRecord[]; onViewBook?: (book: UserBookRecord) => void; onAddReferenceToLibrary?: AddReferenceToLibrary; onSelectReferenceCollection?: (id: string | null) => void };

/** The import center reads the same saved definitions as Collections. Never
 * promote a presentation-only starter shelf into a persisted destination. */
export function ReferenceCatalogImport() {
  const [collections] = usePersistentState<CollectionDefinition[]>(ACCOUNT_DATA_STORAGE_KEYS.collectionDefinitions, []);
  return <ReferenceCatalogPanel collections={collections} selectedCollectionId={null} mode="import" />;
}

export function ReferenceCatalogPanel(props: Props) {
  const { user, isAuthReady } = useAccountSync();
  if (!isAuthReady || !user || !referenceAccountReady(user.uid)) {
    return <section className="inkbound-panel rounded-3xl p-5"><h2 className="font-serif text-xl font-bold">Reference Collections</h2><p className="mt-2 text-sm text-[var(--ink-muted)]">Sign in and let your account finish opening to access reference catalogs.</p></section>;
  }
  // A change of account remounts the catalog rather than retaining another
  // account's hook state while storage hydration catches up.
  return <ReferenceCatalogPanelContent key={user.uid} {...props} uid={user.uid} />;
}

function ReferenceCatalogPanelContent({ collections, selectedCollectionId, mode, uid, books, onViewBook, onAddReferenceToLibrary, onSelectReferenceCollection }: Props & { uid: string }) {
  const libraryIndex = useMemo(() => indexSearchLibrary(books ?? []), [books]);
  const [stored] = usePersistentState<ReferenceCatalog>(referenceCatalogStorageKey(uid), {});
  const [destination, setDestination] = useState(selectedCollectionId ?? '');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [createError, setCreateError] = useState('');
  const [creatingBusy, setCreatingBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState('');
  const [editingAppearance, setEditingAppearance] = useState<(ReferenceAppearance & { id: string }) | null>(null);
  const [appearanceBusy, setAppearanceBusy] = useState(false);
  const [appearanceSaving, setAppearanceSaving] = useState(false);
  const [appearanceError, setAppearanceError] = useState('');
  const saveAppearance = async () => {
    if (!editingAppearance || appearanceBusy || appearanceSaving || !ready) return;
    setAppearanceSaving(true); setAppearanceError('');
    try {
      const { id, ...appearance } = editingAppearance;
      await saveReferenceAppearance(uid, id, appearance);
      setEditingAppearance(null);
    } catch (error) { setAppearanceError(error instanceof Error ? error.message : String(error)); }
    finally { setAppearanceSaving(false); }
  };
  const ready = referenceAccountReady(uid);
  const catalog = useMemo(() => {
    try { return mergeReferenceCatalogs(stored); } catch { return null; }
  }, [stored]);
  const entries = useMemo(() => ready && catalog ? Object.entries(catalog) : [], [catalog, ready]);
  const choices = useMemo(() => referenceCollectionChoices(collections, ready ? catalog ?? {} : {}, mode), [collections, catalog, mode, ready]);
  useEffect(() => {
    setDestination(selectedCollectionId ?? '');
    setQuery(''); setPage(1); setPreview(null); setMessage('');
  }, [selectedCollectionId, uid]);
  const requestedDestination = mode === 'browse' ? selectedCollectionId ?? '' : destination;
  const activeDestination = choices.has(requestedDestination) ? requestedDestination : '';
  const summaries = useMemo(() => mode === 'browse' && ready && catalog ? referenceCollectionSummaries(collections, catalog) : [], [collections, catalog, mode, ready]);
  const selected = choices.get(activeDestination);
  const selectedEntries = useMemo(() => entries.filter(([, entry]) => entry.collectionId === activeDestination), [entries, activeDestination]);
  const filtered = useMemo(() => selectedEntries.filter(([, entry]) => referenceMatches(entry, query))
    .sort(([, a], [, b]) => a.title.localeCompare(b.title) || a.author.localeCompare(b.author)), [selectedEntries, query]);
  const safePage = Math.min(page, Math.max(1, Math.ceil(filtered.length / PAGE_SIZE)));
  const createDestination = async () => {
    if (mode !== 'import' || !ready || busy || creatingBusy || !newName.trim()) return;
    setCreatingBusy(true); setCreateError('');
    try {
      const collection = await createReferenceDestination(uid, newName, newDescription);
      setDestination(collection.id); setPreview(null); setMessage('');
      setCreating(false); setNewName(''); setNewDescription('');
    } catch (error) { setCreateError(error instanceof Error ? error.message : String(error)); }
    finally { setCreatingBusy(false); }
  };
  const load = async (file: File) => {
    if (mode !== 'import' || !ready || !selected?.available || busy) return;
    if (!/\.csv$/i.test(file.name)) {
      setMessage('Choose a CSV catalog export. Your saved references have not changed.');
      return;
    }
    const collectionId = destination;
    setBusy(true); setMessage(''); setPreview(null);
    try {
      const plan = await planReferenceCsv(await file.text(), { id: collectionId, name: selected.name });
      if (!referenceAccountReady(uid)) throw new Error('Account changed. Choose the file again.');
      // Read the current durable catalog; do not silently replace an unreadable value.
      readReferenceCatalog(uid);
      setPreview({ ...plan, collectionId, uid, fileName: file.name });
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    if (mode !== 'import' || !preview || preview.collectionId !== destination || preview.uid !== uid) return;
    setBusy(true); setMessage('');
    try {
      const added = await saveReferenceImport(preview.uid, preview.collectionId, preview.catalog);
      setPreview(null);
      setMessage(added.toLocaleString() + ' new reference entries saved on this device. Find them in Library → Collections → Reference Collections. Account sync follows separately.');
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const activePreview = preview?.collectionId === destination && preview.uid === uid ? preview : null;
  const newCount = activePreview ? Object.keys(activePreview.catalog).filter((id) => !catalog?.[id]).length : 0;
  const repeatCount = activePreview ? activePreview.repeated + Object.keys(activePreview.catalog).length - newCount : 0;
  if (mode === 'browse') {
    return (
      <section className="space-y-4" aria-label="Reference Collections">
        <header>
          <p className="inkbound-kicker">Catalog only</p>
          <h2 className="font-serif text-2xl font-bold text-[var(--ink-ivory)]">Reference Collections</h2>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">Browse other bookshelves without mixing them into your personal library.</p>
        </header>
        {!ready ? <p className="text-sm text-[var(--ink-muted)]">Sign in and let your account finish opening to access reference catalogs.</p>
          : catalog === null ? <p role="alert" className="text-sm text-[var(--ink-muted)]">Saved reference catalog could not be read. Existing references are preserved.</p>
          : summaries.length === 0 ? <p className="text-sm text-[var(--ink-muted)]">No reference catalogs yet. Open Import Center → Reference Catalog to import a CSV.</p>
          : <>
            <ResponsiveGrid minItemWidth={240} maxColumns={3} gap={16}>
              {summaries.map((summary) => {
                const definition = collections.find((collection) => collection.id === summary.id);
                const isOpen = activeDestination === summary.id;
                const appearance = definition?.referenceAppearance;
                const banner = appearance ? appearance.bannerUrl : definition?.bannerUrl;
                const image = banner || (!appearance ? summary.coverUrl : undefined);
                const accent = definition?.accent || 'from-[#76586a] to-[#382b40]';
                return (
                  <article key={summary.id} className={`inkbound-panel min-w-0 overflow-hidden rounded-3xl ${isOpen ? 'ring-1 ring-[#c5a059]/60' : ''}`}>
                    <button type="button" aria-expanded={isOpen} aria-label={`Open reference collection ${summary.name}`} onClick={() => onSelectReferenceCollection?.(isOpen ? null : summary.id)} className={`relative block h-32 w-full overflow-hidden bg-gradient-to-br ${accent} text-left`}>
                      {image ? <img src={image} alt="" loading="lazy" className={`absolute inset-0 h-full w-full object-cover ${banner ? '' : 'opacity-35'}`} /> : <FolderHeart className="absolute left-5 top-5 h-9 w-9 text-white/60" aria-hidden="true" />}
                      <span className="absolute bottom-3 right-3 rounded-full bg-black/55 px-2 py-1 text-[10px] font-bold uppercase text-white">Catalog only</span>
                    </button>
                    <div className="p-5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="break-words font-serif text-xl font-bold text-[var(--ink-ivory)]">{summary.name}</h3>
                          <p className="mt-1 text-xs text-[var(--ink-muted)]">{summary.count.toLocaleString()} {summary.count === 1 ? 'reference entry' : 'reference entries'}</p>
                        </div>
                        <button type="button" onClick={() => { setAppearanceError(''); setAppearanceBusy(false); setEditingAppearance({ id: summary.id, name: summary.name, description: appearance?.description ?? definition?.description ?? '', bannerUrl: banner ?? '' }); }} className="quiet-shelf-icon-button shrink-0" aria-label={`Edit reference collection ${summary.name}`}><Pencil className="h-4 w-4" /></button>
                      </div>
                      <p className="mt-3 line-clamp-2 text-sm text-[var(--ink-muted)]">{appearance?.description ?? (definition?.description || 'A catalog of books kept separate from your personal library.')}</p>
                      <button type="button" aria-expanded={isOpen} onClick={() => onSelectReferenceCollection?.(isOpen ? null : summary.id)} className="mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-[var(--ink-border)] px-3 text-sm font-semibold text-[var(--ink-ivory)]">{isOpen ? 'Close Collection' : 'Open Collection'}</button>
                    </div>
                  </article>
                );
              })}
            </ResponsiveGrid>
            {selected && <section className="inkbound-panel space-y-4 rounded-3xl p-5 sm:p-7" aria-label={`Reference collection ${selected.name}`}>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0"><p className="inkbound-kicker">Open Reference Collection</p><h3 className="break-words font-serif text-2xl font-bold text-[var(--ink-ivory)]">{selected.name}</h3></div>
                <button type="button" onClick={() => onSelectReferenceCollection?.(null)} className="quiet-shelf-secondary-action justify-center">Close</button>
              </div>
          <p className="text-sm font-semibold">{selectedEntries.length.toLocaleString()} catalog entries (not physical-copy counts)</p>
          <input type="search" aria-label="Search reference catalog" placeholder="Search title, author or ISBN" className="inkbound-select min-h-11 w-full" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} />
          {!filtered.length && <p className="text-sm text-[var(--ink-muted)]">No matching reference entries.</p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE).map(([id, entry]) => <article key={id} className="flex min-w-0 items-start gap-3 rounded-xl border border-[var(--ink-border)] p-3">
              <BookCover work={entry} edition={{ format: entry.format, coverUrl: referenceCoverUrl(entry), coverGradient: 'from-[#5c3d62] via-[#35243f] to-[#171117]' }} size="sm" showFormatBadge={false} />
              <div className="min-w-0 flex-1 break-words">
                <h3 className="font-semibold">{entry.title}</h3><p className="text-sm text-[var(--ink-muted)]">{entry.author || 'Author not supplied'}</p>
                <p className="mt-1 text-xs text-[var(--ink-muted)]">{entry.format ?? 'Format not supplied'}{entry.isbn ? ' · ISBN ' + entry.isbn : ''}</p>
                {entry.series && <p className="text-xs">{entry.series}</p>}
                <p className="mt-1 text-xs font-medium text-[#c5a059]">In reference catalog: {selected.name}</p>
                {onAddReferenceToLibrary && onViewBook && <ReferenceLibraryAction uid={uid} entryId={id} entry={entry} matches={findReferenceLibraryMatches(libraryIndex, entry)} onAdd={onAddReferenceToLibrary} onView={onViewBook} />}
              </div>
            </article>)}
          </div>
          <PaginationControls page={safePage} totalItems={filtered.length} pageSize={PAGE_SIZE} onPageChange={setPage} itemLabel="references" />
            </section>}
          </>}
        {editingAppearance && createPortal(
          <div className="fixed inset-0 z-[2147483647] grid place-items-center overflow-y-auto bg-black/70 p-3">
            <section role="dialog" aria-modal="true" aria-labelledby="reference-appearance-title" className="inkbound-panel max-h-[calc(100dvh-24px)] w-full max-w-xl space-y-4 overflow-y-auto rounded-3xl p-5 sm:p-6">
              <div className="flex items-start justify-between gap-3"><div><p className="inkbound-kicker">Catalog only</p><h2 id="reference-appearance-title" className="font-serif text-2xl font-bold">Edit Reference Collection</h2><p className="mt-1 text-sm text-[var(--ink-muted)]">Customize this catalog without changing personal shelves or reference books.</p></div><button type="button" disabled={appearanceBusy || appearanceSaving} onClick={() => setEditingAppearance(null)} className="grid h-11 w-11 shrink-0 place-items-center" aria-label="Close"><X className="h-5 w-5" /></button></div>
              <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void saveAppearance(); }}>
                <label className="block text-sm">Name<input required maxLength={80} value={editingAppearance.name} disabled={appearanceSaving} onChange={(event) => setEditingAppearance((current) => current && ({ ...current, name: event.target.value }))} className="inkbound-select mt-1 min-h-11 w-full" /></label>
                <label className="block text-sm">Description<textarea maxLength={240} rows={3} value={editingAppearance.description} disabled={appearanceSaving} onChange={(event) => setEditingAppearance((current) => current && ({ ...current, description: event.target.value }))} className="inkbound-select mt-1 w-full" /></label>
                <CollectionBannerAdjuster collectionId={editingAppearance.id} bannerUrl={editingAppearance.bannerUrl} onChange={(url) => setEditingAppearance((current) => current && ({ ...current, bannerUrl: url }))} onBusyChange={setAppearanceBusy} />
                {appearanceError && <p role="alert" className="text-sm text-rose-300">{appearanceError}</p>}
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" disabled={appearanceBusy || appearanceSaving} onClick={() => setEditingAppearance(null)} className="quiet-shelf-secondary-action justify-center">Cancel</button><button type="submit" disabled={appearanceBusy || appearanceSaving || !editingAppearance.name.trim()} className="quiet-shelf-primary-action justify-center disabled:opacity-50">{appearanceSaving ? 'Saving…' : 'Save collection'}</button></div>
              </form>
            </section>
          </div>, document.body)}
      </section>
    );
  }
  return (
    <section className="inkbound-panel space-y-4 rounded-3xl p-5 sm:p-7">
      <header><p className="inkbound-kicker">Catalog only</p><h2 className="font-serif text-2xl font-bold text-[var(--ink-ivory)]">Import Reference Catalog</h2>
        <p className="mt-1 text-sm text-[var(--ink-muted)]">Choose any saved collection and import its catalog-only CSV. Personal books, smart rules, ownership, TBR and reading history stay unchanged.</p></header>
      {!ready ? <p className="text-sm text-[var(--ink-muted)]">Sign in and let your account finish opening to access reference catalogs.</p> : catalog === null ? <p role="alert">Saved reference catalog could not be read. Import is blocked to preserve it.</p> : <>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="block min-w-0 flex-1 text-sm">Collection
            <select aria-label="Reference collection" className="inkbound-select mt-1 min-h-11 w-full" value={activeDestination} disabled={busy || creating}
              onChange={(event) => { setDestination(event.target.value); setPreview(null); setQuery(''); setPage(1); setMessage(''); }}>
              <option value="">Choose a collection</option>
              {[...choices].map(([id, choice]) => <option key={id} value={id}>{choice.name}{choice.available ? '' : ' (saved reference catalog)'}</option>)}
            </select>
          </label>
          {mode === 'import' && <button type="button" disabled={busy || creating} onClick={() => { setCreating(true); setCreateError(''); }} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-[var(--ink-border)] px-4 py-2 text-sm font-semibold text-[var(--ink-ivory)] disabled:opacity-50"><Plus className="h-4 w-4" aria-hidden="true" /> New Collection</button>}
        </div>
        {mode === 'import' && creating && <form className="space-y-4 rounded-2xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] p-4 sm:p-6" onSubmit={(event) => { event.preventDefault(); void createDestination(); }}>
          <div className="flex items-center gap-2"><FolderHeart className="h-5 w-5 text-[#c5a059]" aria-hidden="true" /><h3 className="font-serif text-lg font-bold">New collection</h3></div>
          <p className="text-sm text-[var(--ink-muted)]">Create a manual collection for your reference catalog. You can customize it later in Collections.</p>
          <label className="block text-sm">Name<input autoFocus required value={newName} disabled={creatingBusy} onChange={(event) => setNewName(event.target.value)} placeholder="Collection name" className="inkbound-select mt-1 min-h-11 w-full" /></label>
          <label className="block text-sm">Description (optional)<textarea rows={2} value={newDescription} disabled={creatingBusy} onChange={(event) => setNewDescription(event.target.value)} className="inkbound-select mt-1 w-full" /></label>
          {createError && <p role="alert" className="text-sm text-rose-300">{createError}</p>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" disabled={creatingBusy} onClick={() => { setCreating(false); setNewName(''); setNewDescription(''); setCreateError(''); }} className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--ink-border)] px-4 py-2 text-sm font-semibold">Cancel</button>
            <button type="submit" disabled={creatingBusy || !newName.trim()} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#79566f] px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{creatingBusy ? 'Saving collection…' : 'Create collection'}</button>
          </div>
        </form>}
        {selected && !creating && <>
          {mode === 'import' && selected.available && <div className="space-y-4">
            {/* The native input is only a transport for the selected file. The
                reviewed preview owns the visible filename and import state. */}
            <input ref={fileInputRef} type="file" accept=".csv,text/csv" className="hidden" aria-label="Choose catalog CSV" disabled={busy} onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void load(file);
            }} />
            {selectedEntries.length > 0 && <p className="text-xs text-[var(--ink-muted)]">{selectedEntries.length.toLocaleString()} existing reference entries in this collection</p>}
            {!activePreview ? <div
              className="rounded-2xl border border-dashed border-[#c5a059]/60 bg-[#1c0f24]/60 p-6 text-center sm:p-10"
              onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = busy ? 'none' : 'copy'; }}
              onDrop={(event) => {
                event.preventDefault();
                if (busy) return;
                if (event.dataTransfer.files.length !== 1) { setMessage('Choose one CSV file at a time.'); return; }
                const file = event.dataTransfer.files[0];
                if (file) void load(file);
              }}
            >
              {busy ? <Loader2 className="mx-auto h-9 w-9 animate-spin text-[#c5a059]" aria-hidden="true" /> : <Upload className="mx-auto h-9 w-9 text-[#c5a059]" aria-hidden="true" />}
              <h3 className="mt-3 font-serif text-lg font-bold text-[var(--ink-ivory)]">{busy ? 'Reading catalog…' : 'Upload your catalog'}</h3>
              <p className="mt-1 text-sm text-[var(--ink-muted)]">Drag and drop a CSV file here, or choose one from your device.</p>
              <button type="button" className="mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#79566f] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#8b657f] disabled:opacity-50" disabled={busy} onClick={() => fileInputRef.current?.click()}>
                <FileSpreadsheet className="h-4 w-4 shrink-0" aria-hidden="true" /> Choose CSV File
              </button>
            </div> : <div className="space-y-5 rounded-2xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] p-4 sm:p-6" aria-label="Review reference import">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-emerald-500/25 bg-emerald-950/20 text-emerald-300"><FileSpreadsheet className="h-5 w-5" aria-hidden="true" /></div>
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300"><CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> Ready for review</p>
                    <h3 className="mt-1 break-all font-semibold text-[var(--ink-ivory)]">{activePreview.fileName}</h3>
                    <p className="mt-1 text-xs text-[var(--ink-muted)]">Destination: {selected.name}</p>
                  </div>
                </div>
                <button type="button" className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-[var(--ink-border)] px-4 py-2 text-sm font-semibold text-[var(--ink-ivory)] disabled:opacity-50" disabled={busy} onClick={() => fileInputRef.current?.click()}>Change file</button>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { label: 'Rows in file', value: activePreview.rows },
                  { label: 'New references', value: newCount, accent: true },
                  { label: 'Repeats skipped', value: repeatCount },
                  { label: 'Missing titles', value: activePreview.missingTitle },
                ].map(({ label, value, accent }) => <div key={label} className="min-w-0 rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface)] p-3">
                  <p className={`font-serif text-2xl font-bold tabular-nums ${accent ? 'text-emerald-300' : 'text-[var(--ink-ivory)]'}`}>{value.toLocaleString()}</p>
                  <p className="mt-1 text-xs text-[var(--ink-muted)]">{label}</p>
                </div>)}
              </div>
              <div className="flex items-start gap-3 rounded-xl border border-[#c5a059]/20 bg-[#c5a059]/5 p-3">
                <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#c5a059]" aria-hidden="true" />
                <div className="min-w-0"><p className="text-sm font-semibold text-[var(--ink-ivory)]">Catalog only — your reading data stays untouched</p>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ink-muted)]">Personal books, ratings, progress and reading dates will not change. Different works sharing an ISBN remain searchable.</p>
                </div>
              </div>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button type="button" className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--ink-border)] px-4 py-2 text-sm font-semibold text-[var(--ink-ivory)] disabled:opacity-50" disabled={busy} onClick={() => { setPreview(null); setMessage(''); }}>Cancel</button>
                <button type="button" className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#79566f] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#8b657f] disabled:opacity-50" disabled={busy || newCount === 0} onClick={() => void save()}>
                  {busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />}
                  {busy ? 'Saving references…' : `Save ${newCount.toLocaleString()} references`}
                </button>
              </div>
            </div>}
          </div>}
          {message && <p role="status" className="rounded-xl border border-[var(--ink-border)] p-3 text-sm">{message}</p>}

        </>}
      </>}
    </section>
  );
}
