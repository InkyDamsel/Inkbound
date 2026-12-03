import React, { useEffect, useMemo, useState } from 'react';
import { useAccountSync } from '../context/AccountSyncContext';
import { usePersistentState } from '../hooks/usePersistentState';
import { ACCOUNT_DATA_STORAGE_KEYS, referenceCatalogStorageKey } from '../features/sync/storageKeys';
import { mergeReferenceCatalogs, planReferenceCsv, referenceCollectionChoices, referenceMatches, type ReferenceCatalog, type ReferenceCatalogView } from '../features/collections/referenceCatalog';
import { readReferenceCatalog, referenceAccountReady, saveReferenceImport } from '../features/collections/referenceCatalogStorage';
import type { CollectionDefinition } from '../features/collections/collectionDefinitions';
import { PaginationControls } from './PaginationControls';

const PAGE_SIZE = 24;
type Preview = Awaited<ReturnType<typeof planReferenceCsv>> & { uid: string; collectionId: string; fileName: string };

type Props = { collections: CollectionDefinition[]; selectedCollectionId: string | null; mode: ReferenceCatalogView };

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

function ReferenceCatalogPanelContent({ collections, selectedCollectionId, mode, uid }: Props & { uid: string }) {
  const [stored] = usePersistentState<ReferenceCatalog>(referenceCatalogStorageKey(uid), {});
  const [destination, setDestination] = useState(selectedCollectionId ?? '');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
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
  const activeDestination = choices.has(destination) ? destination
    : mode === 'browse' && choices.size === 1 ? [...choices.keys()][0] : '';
  const selected = choices.get(activeDestination);
  const selectedEntries = useMemo(() => entries.filter(([, entry]) => entry.collectionId === activeDestination), [entries, activeDestination]);
  const filtered = useMemo(() => selectedEntries.filter(([, entry]) => referenceMatches(entry, query))
    .sort(([, a], [, b]) => a.title.localeCompare(b.title) || a.author.localeCompare(b.author)), [selectedEntries, query]);
  const safePage = Math.min(page, Math.max(1, Math.ceil(filtered.length / PAGE_SIZE)));
  const load = async (file: File) => {
    if (mode !== 'import' || !ready || !selected?.available) return;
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
  const newCount = preview ? Object.keys(preview.catalog).filter((id) => !catalog?.[id]).length : 0;
  return (
    <section className="inkbound-panel space-y-4 rounded-3xl p-5 sm:p-7">
      <header><p className="inkbound-kicker">Catalog only</p><h2 className="font-serif text-2xl font-bold text-[var(--ink-ivory)]">{mode === 'import' ? 'Import Reference Catalog' : 'Reference Collections'}</h2>
        <p className="mt-1 text-sm text-[var(--ink-muted)]">{mode === 'import' ? 'Choose any saved collection and import its catalog-only CSV. Personal books, smart rules, ownership, TBR and reading history stay unchanged.' : "Browse someone else's collection without adding to your personal library, TBR, ownership or reading history."}</p></header>
      {!ready ? <p className="text-sm text-[var(--ink-muted)]">Sign in and let your account finish opening to access reference catalogs.</p> : catalog === null ? <p role="alert">Saved reference catalog could not be read. Import is blocked to preserve it.</p> : <>
        {choices.size === 0 ? <p className="text-sm text-[var(--ink-muted)]">{mode === 'import' ? 'Create and save a collection in Library → Collections first, then return here to import its reference catalog.' : 'No reference catalogs yet. Open Import Center → Reference Catalog to import a CSV.'}</p> : <label className="block text-sm">Collection
          <select aria-label="Reference collection" className="inkbound-select mt-1 min-h-11 w-full" value={activeDestination} disabled={busy}
            onChange={(event) => { setDestination(event.target.value); setPreview(null); setQuery(''); setPage(1); setMessage(''); }}>
            <option value="">Choose a collection</option>
            {[...choices].map(([id, choice]) => <option key={id} value={id}>{choice.name}{choice.available ? '' : ' (saved reference catalog)'}</option>)}
          </select>
        </label>}
        {selected && <>
          <p className="text-sm font-semibold">{selectedEntries.length.toLocaleString()} catalog entries (not physical-copy counts)</p>
          {mode === 'import' && selected.available && <label className="block rounded-xl border border-[var(--ink-border)] p-3 text-sm">
            Import catalog-only CSV
            <input type="file" accept=".csv,text/csv" disabled={busy} className="mt-2 block w-full text-sm" onChange={(event) => {
              const file = event.target.files?.[0]; event.target.value = ''; if (file) void load(file);
            }} />
          </label>}
          {mode === 'import' && preview && preview.collectionId === destination && preview.uid === uid && <div className="space-y-2 rounded-xl border border-[var(--ink-border)] p-3">
            <p className="font-bold">{preview.fileName}</p>
            <p className="text-sm">{preview.rows} rows · {newCount} new references · {preview.repeated + Object.keys(preview.catalog).length - newCount} repeats · {preview.missingTitle} missing title</p>
            <p className="text-sm">Only catalog fields will be saved. No personal books, ratings, progress, or reading dates will be changed. Different works with a shared ISBN remain searchable.</p>
            <button type="button" className="quiet-shelf-primary-action min-h-11" disabled={busy || newCount === 0} onClick={() => void save()}>Save references to {selected.name}</button>
            <button type="button" className="quiet-shelf-secondary-action ml-2 min-h-11" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
          </div>}
          {busy && <p role="status">Processing reference catalog…</p>}
          {message && <p role="status" className="text-sm">{message}</p>}
          {mode === 'browse' && <>
          <input type="search" aria-label="Search reference catalog" placeholder="Search title, author or ISBN" className="inkbound-select min-h-11 w-full" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} />
          {!filtered.length && <p className="text-sm text-[var(--ink-muted)]">No matching reference entries.</p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE).map(([id, entry]) => <article key={id} className="min-w-0 break-words rounded-xl border border-[var(--ink-border)] p-3">
              <h3 className="font-semibold">{entry.title}</h3><p className="text-sm text-[var(--ink-muted)]">{entry.author || 'Author not supplied'}</p>
              <p className="mt-1 text-xs text-[var(--ink-muted)]">{entry.format ?? 'Format not supplied'}{entry.isbn ? ' · ISBN ' + entry.isbn : ''}</p>
              {entry.series && <p className="text-xs">{entry.series}</p>}
              <p className="mt-1 text-xs font-medium text-[#c5a059]">In reference catalog: {selected.name}</p>
            </article>)}
          </div>
          <PaginationControls page={safePage} totalItems={filtered.length} pageSize={PAGE_SIZE} onPageChange={setPage} itemLabel="references" />
          </>}
        </>}
      </>}
    </section>
  );
}
