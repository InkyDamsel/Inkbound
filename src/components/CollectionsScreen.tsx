import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, CheckSquare, FolderHeart, Pencil, Plus, Search, Trash2, Undo2, X } from 'lucide-react';
import type { UserBookRecord } from '../types';
import { createCollectionDefinition, type CollectionDefinition, type CollectionKind } from '../features/collections/collectionDefinitions';
import { usePersistentState } from '../hooks/usePersistentState';
import { tagIdentity } from '../features/library/privateTags';
import { CUSTOM_READING_STATUSES_KEY, type CustomReadingStatus } from '../features/reading/customReadingStatuses';
import { CUSTOM_OWNERSHIP_CATEGORIES_KEY, type CustomOwnershipCategory } from '../features/ownership/customOwnershipCategories';
import { ResponsiveGrid } from '../layout/responsive';
import {
  FORMAT_OPTIONS,
  PRIORITY_OPTIONS,
} from '../domain/libraryTaxonomy';
import { replaceCanonicalLibrary } from '../features/library/libraryMutations';
import { LIBRARY_SECTION_SORT_OPTIONS, compareLibraryLabels, type LibrarySectionSortMode } from '../features/library/librarySectionSort';
import { getActiveEdition, getAverageBookProgress, getBookReadingState } from '../features/reading/bookReadingState';
import { ACCOUNT_DATA_STORAGE_KEYS, DEVICE_STORAGE_KEYS } from '../features/sync/storageKeys';
import {
  SMART_COLLECTION_FIELD_OPTIONS,
  createSmartCollectionRule,
  defaultSmartCollectionOperator,
  migrateLegacySmartCollectionRule,
  smartCollectionMatches,
  smartCollectionOperatorOptions,
  smartCollectionOwnershipOptions,
  smartCollectionStatusMatches,
  smartCollectionStatusOptions,
  type SmartCollectionField,
  type SmartCollectionMatchMode,
  type SmartCollectionRule,
} from '../features/collections/smartCollectionRules';
import { BookCover } from './BookCover';
import { ReferenceCatalogPanel } from './ReferenceCatalogPanel';
import type { AddReferenceToLibrary } from '../features/collections/referenceToLibrary';
import { CollectionBannerAdjuster } from './CollectionBannerAdjuster';
import { PaginationControls } from './PaginationControls';

type SortMode = 'title' | 'author' | 'rating' | 'progress' | 'recent';
type CollectionSortMode = LibrarySectionSortMode | 'custom';

interface CollectionsScreenProps {
  books: UserBookRecord[];
  onAddReferenceToLibrary: AddReferenceToLibrary;
  onUpdateBook: (book: UserBookRecord) => void;
  onSelectBook: (book: UserBookRecord) => void;
}

const COLLECTIONS_STORAGE_KEY = ACCOUNT_DATA_STORAGE_KEYS.collectionDefinitions;
// Device-only view preference. Collection definitions/membership remain account-owned.
const COLLECTION_VIEW_STORAGE_KEY = 'inkbound_collection_view';
const COLLECTION_SORT_STORAGE_KEY = DEVICE_STORAGE_KEYS.collectionSort;
const COLLECTION_DELETE_UNDO_MS = 7000;
const COLLECTION_SHELF_PAGE_SIZE = 24;
const COLLECTION_MANAGER_PAGE_SIZE = 24;
const starterCollections: CollectionDefinition[] = [
  {
    id: 'comfort-reads',
    name: 'Comfort Reads',
    description: 'Stories worth returning to whenever you need somewhere familiar.',
    accent: 'from-[#76586a] to-[#382b40]',
    createdAt: new Date().toISOString(),
    kind: 'manual',
  },
  {
    id: 'spooky-season',
    name: 'Spooky Season',
    description: 'Atmospheric, unsettling, and perfect for long autumn nights.',
    accent: 'from-[#694a58] to-[#251b2a]',
    createdAt: new Date().toISOString(),
    kind: 'manual',
  },
];

const makeCollectionId = () => `collection-${crypto.randomUUID()}`;
const normalized = (value?: string) => value?.trim().toLowerCase() ?? '';
const compareCollectionsByName = (a: CollectionDefinition, b: CollectionDefinition) =>
  compareLibraryLabels(a.name, b.name);

const sortCollectionsForView = (items: CollectionDefinition[], mode: CollectionSortMode) => {
  const sorted = [...items];
  if (mode === 'za') return sorted.sort((a, b) => compareCollectionsByName(b, a));
  if (mode === 'newest') return sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || compareCollectionsByName(a, b));
  if (mode === 'oldest') return sorted.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || compareCollectionsByName(a, b));
  if (mode === 'custom') {
    return sorted.sort((a, b) => {
      const aOrder = typeof a.sortOrder === 'number' ? a.sortOrder : Number.MAX_SAFE_INTEGER;
      const bOrder = typeof b.sortOrder === 'number' ? b.sortOrder : Number.MAX_SAFE_INTEGER;
      return aOrder - bOrder || a.createdAt.localeCompare(b.createdAt) || compareCollectionsByName(a, b);
    });
  }
  return sorted.sort(compareCollectionsByName);
};

const collectionRules = (collection: CollectionDefinition): SmartCollectionRule[] =>
  collection.rules?.length ? collection.rules : migrateLegacySmartCollectionRule(collection.rule);

const booksForCollection = (collection: CollectionDefinition, books: UserBookRecord[]) =>
  (collection.kind ?? 'manual') === 'smart'
    ? books.filter((book) => smartCollectionMatches(
        book,
        collectionRules(collection),
        collection.matchMode ?? 'all',
      ))
    : books.filter((book) => book.collections.includes(collection.name));

export const CollectionsScreen: React.FC<CollectionsScreenProps> = ({ books, onSelectBook, onAddReferenceToLibrary }) => {
  const [collections, setCollections] = usePersistentState<CollectionDefinition[]>(
    COLLECTIONS_STORAGE_KEY,
    starterCollections,
  );
  const [selectedCollectionId, setSelectedCollectionId] = usePersistentState<string | null>(
    COLLECTION_VIEW_STORAGE_KEY,
    null,
  );
  // Reference browsing is ephemeral UI state, not personal shelf membership.
  const [selectedReferenceCollectionId, setSelectedReferenceCollectionId] = useState<string | null>(null);
  const [collectionSortMode, setCollectionSortMode] = usePersistentState<CollectionSortMode>(
    COLLECTION_SORT_STORAGE_KEY,
    'az',
  );
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftCollectionId, setDraftCollectionId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [bannerUrl, setBannerUrl] = useState('');
  const [bannerBusy, setBannerBusy] = useState(false);
  const [kind, setKind] = useState<CollectionKind>('manual');
  const [smartMatchMode, setSmartMatchMode] = useState<SmartCollectionMatchMode>('all');
  const [smartRules, setSmartRules] = useState<SmartCollectionRule[]>([
    createSmartCollectionRule('title'),
  ]);
  const [coverBookId, setCoverBookId] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('title');
  const [statusFilter, setStatusFilter] = useState('all');
  const [customStatuses] = usePersistentState<CustomReadingStatus[]>(CUSTOM_READING_STATUSES_KEY, []);
  const statusOptions = useMemo(() => smartCollectionStatusOptions(customStatuses), [customStatuses]);
  const [customOwnershipCategories] = usePersistentState<CustomOwnershipCategory[]>(CUSTOM_OWNERSHIP_CATEGORIES_KEY, []);
  const ownershipOptions = useMemo(() => smartCollectionOwnershipOptions(customOwnershipCategories), [customOwnershipCategories]);
  const [selectedBookIds, setSelectedBookIds] = useState<string[]>([]);
  const [collectionShelfPage, setCollectionShelfPage] = useState(1);
  const [manageBooksPage, setManageBooksPage] = useState(1);
  const [pendingDelete, setPendingDelete] = useState<CollectionDefinition | null>(null);
  const pendingDeleteRef = useRef<CollectionDefinition | null>(null);
  const deleteTimerRef = useRef<number | null>(null);
  const booksRef = useRef(books);

  useEffect(() => {
    booksRef.current = books;
  }, [books]);

  const clearDeleteTimer = () => {
    if (deleteTimerRef.current === null) return;
    window.clearTimeout(deleteTimerRef.current);
    deleteTimerRef.current = null;
  };

  const removeManualMembershipEverywhere = (collectionName: string) => {
    const currentBooks = booksRef.current;
    const nextBooks = currentBooks.map((book) =>
      book.collections.includes(collectionName)
        ? { ...book, collections: book.collections.filter((item) => item !== collectionName) }
        : book,
    );
    if (nextBooks.some((book, index) => book !== currentBooks[index])) replaceCanonicalLibrary(nextBooks);
  };

  const commitCollectionDelete = (collection = pendingDeleteRef.current) => {
    if (!collection) return;
    clearDeleteTimer();
    pendingDeleteRef.current = null;
    setPendingDelete(null);
    setCollections((current) => current.filter((item) => item.id !== collection.id));
    if ((collection.kind ?? 'manual') === 'manual') removeManualMembershipEverywhere(collection.name);
    setSelectedCollectionId((current) => current === collection.id ? null : current);
  };

  const requestCollectionDelete = (collection: CollectionDefinition) => {
    if (pendingDeleteRef.current) commitCollectionDelete();
    pendingDeleteRef.current = collection;
    setPendingDelete(collection);
    if (selectedCollectionId === collection.id) setSelectedCollectionId(null);
    deleteTimerRef.current = window.setTimeout(
      () => commitCollectionDelete(collection),
      COLLECTION_DELETE_UNDO_MS,
    );
  };

  const undoCollectionDelete = () => {
    clearDeleteTimer();
    const collection = pendingDeleteRef.current;
    pendingDeleteRef.current = null;
    setPendingDelete(null);
    if (collection) setSelectedCollectionId(collection.id);
  };

  useEffect(
    () => () => {
      const collection = pendingDeleteRef.current;
      clearDeleteTimer();
      pendingDeleteRef.current = null;
      if (!collection) return;
      setCollections((current) => current.filter((item) => item.id !== collection.id));
      if ((collection.kind ?? 'manual') === 'manual') removeManualMembershipEverywhere(collection.name);
    },
    [setCollections],
  );

  const visibleCollections = useMemo(
    () => sortCollectionsForView(
      collections.filter((collection) => !collection.referenceOnly && collection.id !== pendingDelete?.id),
      collectionSortMode,
    ),
    [collections, pendingDelete, collectionSortMode],
  );
  const selectedCollection = visibleCollections.find((collection) => collection.id === selectedCollectionId);
  const selectedBooks = selectedCollection ? booksForCollection(selectedCollection, books) : [];
  const finishedCount = selectedBooks.filter((book) => getBookReadingState(book).isFinished).length;
  const averageProgress = getAverageBookProgress(selectedBooks);
  const totalCollectionShelfPages = Math.max(1, Math.ceil(selectedBooks.length / COLLECTION_SHELF_PAGE_SIZE));
  const safeCollectionShelfPage = Math.min(collectionShelfPage, totalCollectionShelfPages);
  const paginatedSelectedBooks = selectedBooks.slice(
    (safeCollectionShelfPage - 1) * COLLECTION_SHELF_PAGE_SIZE,
    safeCollectionShelfPage * COLLECTION_SHELF_PAGE_SIZE,
  );

  useEffect(() => {
    setCollectionShelfPage(1);
    setManageBooksPage(1);
  }, [selectedCollectionId]);

  useEffect(() => {
    if (collectionShelfPage > totalCollectionShelfPages) setCollectionShelfPage(totalCollectionShelfPages);
  }, [collectionShelfPage, totalCollectionShelfPages]);

  const visibleBooks = useMemo(() => {
    const query = normalized(searchQuery);
    const source = selectedCollection && (selectedCollection.kind ?? 'manual') === 'smart'
      ? selectedBooks
      : books;
    return source
      .filter((book) => statusFilter === 'all' || smartCollectionStatusMatches(book, statusFilter))
      .filter((book) => !query
        || normalized(book.work.title).includes(query)
        || normalized(book.work.author).includes(query)
        || (book.privateTags ?? []).some((tag) => tagIdentity(tag).includes(tagIdentity(searchQuery))))
      .sort((a, b) => {
        if (sortMode === 'author') return a.work.author.localeCompare(b.work.author);
        if (sortMode === 'rating') return (b.rating ?? 0) - (a.rating ?? 0);
        if (sortMode === 'progress') {
          return getBookReadingState(b).progressPercentage - getBookReadingState(a).progressPercentage;
        }
        if (sortMode === 'recent') return (b.lastSessionDate ?? b.dateAdded).localeCompare(a.lastSessionDate ?? a.dateAdded);
        return a.work.title.localeCompare(b.work.title);
      });
  }, [books, searchQuery, selectedBooks, selectedCollection, sortMode, statusFilter]);

  const totalManageBooksPages = Math.max(1, Math.ceil(visibleBooks.length / COLLECTION_MANAGER_PAGE_SIZE));
  const safeManageBooksPage = Math.min(manageBooksPage, totalManageBooksPages);
  const paginatedVisibleBooks = visibleBooks.slice(
    (safeManageBooksPage - 1) * COLLECTION_MANAGER_PAGE_SIZE,
    safeManageBooksPage * COLLECTION_MANAGER_PAGE_SIZE,
  );

  useEffect(() => {
    setManageBooksPage(1);
  }, [searchQuery, sortMode, statusFilter]);

  useEffect(() => {
    if (manageBooksPage > totalManageBooksPages) setManageBooksPage(totalManageBooksPages);
  }, [manageBooksPage, totalManageBooksPages]);

  const defaultSmartValueForField = (field: SmartCollectionField): string => {
    if (field === 'status') return statusOptions[0].value;
    if (field === 'format') return FORMAT_OPTIONS[0].value;
    if (field === 'ownership') return ownershipOptions[0].value;
    if (field === 'priority') return PRIORITY_OPTIONS[0].value;
    return '';
  };

  const updateSmartRule = (ruleId: string, changes: Partial<SmartCollectionRule>) => {
    setSmartRules((current) => current.map((rule) => rule.id === ruleId ? { ...rule, ...changes } : rule));
  };

  const changeSmartRuleField = (ruleId: string, field: SmartCollectionField) => {
    updateSmartRule(ruleId, {
      field,
      operator: defaultSmartCollectionOperator(field),
      value: defaultSmartValueForField(field),
    });
  };

  const addSmartRule = () => {
    setSmartRules((current) => [...current, createSmartCollectionRule('title')]);
  };

  const removeSmartRule = (ruleId: string) => {
    setSmartRules((current) => current.length === 1
      ? [createSmartCollectionRule('title')]
      : current.filter((rule) => rule.id !== ruleId));
  };

  const openNewCollection = () => {
    const id = makeCollectionId();
    setEditingId(null);
    setDraftCollectionId(id);
    setName('');
    setDescription('');
    setBannerUrl('');
    setKind('manual');
    setSmartMatchMode('all');
    setSmartRules([createSmartCollectionRule('title')]);
    setCoverBookId('');
    setIsEditorOpen(true);
  };

  const openEditCollection = (collection: CollectionDefinition) => {
    setEditingId(collection.id);
    setDraftCollectionId(collection.id);
    setName(collection.name);
    setDescription(collection.description);
    setBannerUrl(collection.bannerUrl ?? '');
    setKind(collection.kind ?? 'manual');
    setSmartMatchMode(collection.matchMode ?? 'all');
    const existingRules = collectionRules(collection);
    setSmartRules(existingRules.length ? existingRules : [createSmartCollectionRule('title')]);
    setCoverBookId(collection.coverBookId ?? '');
    setIsEditorOpen(true);
  };

  const saveCollection = () => {
    const trimmedName = name.trim();
    if (!trimmedName) return;
    if (visibleCollections.some(
      (collection) => normalized(collection.name) === normalized(trimmedName) && collection.id !== editingId,
    )) return;

    const now = new Date().toISOString();
    const nextRules = kind === 'smart'
      ? smartRules
          .map((rule) => ({ ...rule, value: rule.value.trim() }))
          .filter((rule) => rule.value)
      : undefined;
    if (editingId) {
      const previous = visibleCollections.find((collection) => collection.id === editingId);
      setCollections((current) => current.map((collection) => collection.id === editingId
        ? {
            ...collection,
            name: trimmedName,
            description: description.trim(),
            bannerUrl: bannerUrl || undefined,
            kind,
            rule: undefined,
            rules: nextRules,
            matchMode: kind === 'smart' ? smartMatchMode : undefined,
            coverBookId: coverBookId || undefined,
            updatedAt: now,
          }
        : collection));
      if (previous && previous.name !== trimmedName && (previous.kind ?? 'manual') === 'manual') {
        const nextBooks = books.map((book) => book.collections.includes(previous.name)
          ? {
              ...book,
              collections: [...new Set(book.collections.map((item) => item === previous.name ? trimmedName : item))],
            }
          : book);
        replaceCanonicalLibrary(nextBooks);
      }
    } else {
      const newCollection: CollectionDefinition = {
        ...createCollectionDefinition({ id: draftCollectionId || makeCollectionId(), name: trimmedName, description, now }),
        bannerUrl: bannerUrl || undefined,
        kind,
        rule: undefined,
        rules: nextRules,
        matchMode: kind === 'smart' ? smartMatchMode : undefined,
        coverBookId: coverBookId || undefined,
        ...(collectionSortMode === 'custom'
          ? { sortOrder: Math.max(-1, ...collections.map((item) => typeof item.sortOrder === 'number' ? item.sortOrder : -1)) + 1 }
          : {}),
      };
      setCollections((current) => [...current, newCollection]);
      setSelectedCollectionId(newCollection.id);
    }
    setIsEditorOpen(false);
  };

  const toggleBook = (book: UserBookRecord) => {
    if (!selectedCollection || (selectedCollection.kind ?? 'manual') === 'smart') return;
    const collectionName = selectedCollection.name;
    replaceCanonicalLibrary(books.map((current) => {
      if (current.id !== book.id) return current;
      const included = current.collections.includes(collectionName);
      return {
        ...current,
        collections: included
          ? current.collections.filter((item) => item !== collectionName)
          : [...new Set([...current.collections, collectionName])],
      };
    }));
  };

  const bulkMembership = (mode: 'add' | 'remove') => {
    if (!selectedCollection || (selectedCollection.kind ?? 'manual') === 'smart' || selectedBookIds.length === 0) return;
    const selectedIds = new Set(selectedBookIds);
    const collectionName = selectedCollection.name;
    replaceCanonicalLibrary(books.map((book) => {
      if (!selectedIds.has(book.id)) return book;
      const has = book.collections.includes(collectionName);
      if (mode === 'add' && !has) return { ...book, collections: [...new Set([...book.collections, collectionName])] };
      if (mode === 'remove' && has) return { ...book, collections: book.collections.filter((item) => item !== collectionName) };
      return book;
    }));
    setSelectedBookIds([]);
  };

  const handleCollectionSortModeChange = (nextMode: CollectionSortMode) => {
    if (nextMode === 'custom') {
      const currentOrder = sortCollectionsForView(
        pendingDelete ? collections.filter((collection) => collection.id !== pendingDelete.id) : collections,
        collectionSortMode,
      );
      const orderById = new Map(currentOrder.map((collection, index) => [collection.id, index]));
      setCollections((current) => current.map((collection) => ({
        ...collection,
        sortOrder: orderById.get(collection.id) ?? current.length,
      })));
    }
    setCollectionSortMode(nextMode);
  };

  const moveCollection = (collectionId: string, direction: -1 | 1) => {
    const ordered = sortCollectionsForView(collections.filter((collection) => !collection.referenceOnly), 'custom');
    const index = ordered.findIndex((collection) => collection.id === collectionId);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= ordered.length) return;
    const nextOrder = [...ordered];
    [nextOrder[index], nextOrder[nextIndex]] = [nextOrder[nextIndex], nextOrder[index]];
    const orderById = new Map(nextOrder.map((collection, order) => [collection.id, order]));
    setCollections((current) => current.map((collection) => ({
      ...collection,
      sortOrder: orderById.get(collection.id) ?? collection.sortOrder,
    })));
  };

  const setCollectionCover = (bookId: string) => {
    if (!selectedCollection) return;
    setCollections((current) => current.map((collection) => collection.id === selectedCollection.id
      ? { ...collection, coverBookId: bookId || undefined, updatedAt: new Date().toISOString() }
      : collection));
  };

  const renderSmartRuleValueControl = (rule: SmartCollectionRule) => {
    const inputClass = "min-h-11 w-full rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] px-3 text-sm text-[var(--ink-ivory)]";

    if (rule.field === 'status') {
      return (
        <select value={rule.value} onChange={(event) => updateSmartRule(rule.id, { value: event.target.value })} className={inputClass}>
          {!statusOptions.some((option) => option.value === rule.value) && rule.value && <option value={rule.value}>Saved status (unavailable)</option>}
          {statusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      );
    }
    if (rule.field === 'format') {
      return (
        <select value={rule.value} onChange={(event) => updateSmartRule(rule.id, { value: event.target.value })} className={inputClass}>
          {FORMAT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      );
    }
    if (rule.field === 'ownership') {
      return (
        <select value={rule.value} onChange={(event) => updateSmartRule(rule.id, { value: event.target.value })} className={inputClass}>
          {!ownershipOptions.some((option) => option.value === rule.value) && rule.value && <option value={rule.value}>Saved ownership (unavailable)</option>}
          {ownershipOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      );
    }
    if (rule.field === 'priority') {
      return (
        <select value={rule.value} onChange={(event) => updateSmartRule(rule.id, { value: event.target.value })} className={inputClass}>
          {PRIORITY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      );
    }

    const numeric = ['rating', 'year', 'page-count', 'progress'].includes(rule.field);
    return (
      <input
        type={numeric ? 'number' : 'text'}
        min={rule.field === 'rating' ? 0 : rule.field === 'progress' ? 0 : undefined}
        max={rule.field === 'rating' ? 5 : rule.field === 'progress' ? 100 : undefined}
        step={rule.field === 'rating' ? 0.5 : 1}
        value={rule.value}
        onChange={(event) => updateSmartRule(rule.id, { value: event.target.value })}
        placeholder={rule.field === 'title' ? 'e.g. dark' : undefined}
        className={inputClass}
      />
    );
  };

  return (
    <div className="space-y-7 pb-24">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="inkbound-kicker">Personal Shelves</p>
          <h1 className="font-serif text-3xl font-bold text-[var(--ink-ivory)]">Collections</h1>
          <p className="mt-2 max-w-2xl text-sm text-[var(--ink-muted)]">
            Build manual shelves or smart collections that update themselves as your library changes.
          </p>
          <div className="mt-3">
            <span className="rounded-full border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] px-3 py-1 text-xs font-semibold text-[var(--ink-muted)]">
              {visibleCollections.length.toLocaleString()} collections · Unlimited
            </span>
          </div>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          <label className="flex items-center gap-3 text-sm font-medium text-[var(--ink-muted)]">
            Sort
            <select
              value={collectionSortMode}
              onChange={(event) => handleCollectionSortModeChange(event.target.value as CollectionSortMode)}
              className="inkbound-select min-h-11 min-w-[150px]"
              aria-label="Sort collections"
            >
              {LIBRARY_SECTION_SORT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              <option value="custom">Custom</option>
            </select>
          </label>
          <button type="button" onClick={openNewCollection} className="quiet-shelf-primary-action w-full justify-center px-5 sm:w-auto">
            <Plus className="h-4 w-4" /> New Collection
          </button>
        </div>
      </header>

      <ResponsiveGrid minItemWidth={240} maxColumns={3} gap={16}>
        {visibleCollections.map((collection) => {
          const collectionBooks = booksForCollection(collection, books);
          const coverBook = collection.coverBookId
            ? books.find((book) => book.id === collection.coverBookId)
            : collectionBooks[0];
          const fallbackCoverUrl = coverBook ? getActiveEdition(coverBook)?.coverUrl : undefined;
          return (
            <article key={collection.id} className="inkbound-panel min-w-0 overflow-hidden rounded-3xl">
              <button
                type="button"
                onClick={() => {
                  setSelectedReferenceCollectionId(null);
                  setSelectedCollectionId(collection.id);
                  setSelectedBookIds([]);
                  setSearchQuery('');
                  setCollectionShelfPage(1);
                  setManageBooksPage(1);
                }}
                className={`relative block h-32 w-full overflow-hidden bg-gradient-to-br ${collection.accent} text-left`}
              >
                {collection.bannerUrl ? (
                  <img src={collection.bannerUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
                ) : fallbackCoverUrl ? (
                  <img src={fallbackCoverUrl} alt="" className="absolute inset-0 h-full w-full object-cover opacity-35" />
                ) : null}
                <span className="absolute bottom-3 right-3 rounded-full bg-black/55 px-2 py-1 text-[10px] font-bold uppercase text-white">
                  {(collection.kind ?? 'manual') === 'smart' ? 'Smart' : 'Manual'}
                </span>
              </button>
              <div className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="break-words font-serif text-xl font-bold text-[var(--ink-ivory)]">{collection.name}</h2>
                    <p className="mt-1 text-xs text-[var(--ink-muted)]">{collectionBooks.length} {collectionBooks.length === 1 ? 'personal book' : 'personal books'}</p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {collectionSortMode === 'custom' && (
                      <>
                        <button type="button" onClick={() => moveCollection(collection.id, -1)} className="quiet-shelf-icon-button" aria-label={`Move ${collection.name} up`}><ArrowUp className="h-4 w-4" /></button>
                        <button type="button" onClick={() => moveCollection(collection.id, 1)} className="quiet-shelf-icon-button" aria-label={`Move ${collection.name} down`}><ArrowDown className="h-4 w-4" /></button>
                      </>
                    )}
                    <button type="button" onClick={() => openEditCollection(collection)} className="quiet-shelf-icon-button" aria-label={`Edit ${collection.name}`}><Pencil className="h-4 w-4" /></button>
                    <button type="button" onClick={() => requestCollectionDelete(collection)} className="quiet-shelf-icon-button" aria-label={`Delete ${collection.name}`}><Trash2 className="h-4 w-4" /></button>
                  </div>
                </div>
                <p className="mt-3 line-clamp-2 text-sm text-[var(--ink-muted)]">{collection.description || 'A private Inkbound collection.'}</p>
              </div>
            </article>
          );
        })}
      </ResponsiveGrid>

      <ReferenceCatalogPanel collections={collections.filter((collection) => collection.id !== pendingDelete?.id)} selectedCollectionId={selectedReferenceCollectionId} mode="browse" books={books} onViewBook={onSelectBook} onAddReferenceToLibrary={onAddReferenceToLibrary}
        onSelectReferenceCollection={(id) => { setSelectedReferenceCollectionId(id); if (id) setSelectedCollectionId(null); }} />

      {selectedCollection && (
        <section className="inkbound-panel rounded-3xl p-5 sm:p-7">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <p className="inkbound-kicker">Open Collection</p>
              <h2 className="break-words font-serif text-2xl font-bold text-[var(--ink-ivory)]">{selectedCollection.name}</h2>
              <p className="mt-1 text-sm text-[var(--ink-muted)]">
                {(selectedCollection.kind ?? 'manual') === 'smart' ? 'This shelf updates automatically from its rules.' : 'All books in this collection are shown below.'}
              </p>
            </div>
            <button type="button" onClick={() => setSelectedCollectionId(null)} className="quiet-shelf-secondary-action w-full justify-center lg:w-auto">Close</button>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] p-4"><p className="text-xl font-bold text-[var(--ink-ivory)]">{selectedBooks.length}</p><p className="text-xs text-[var(--ink-muted)]">Books</p></div>
            <div className="rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] p-4"><p className="text-xl font-bold text-[var(--ink-ivory)]">{finishedCount}</p><p className="text-xs text-[var(--ink-muted)]">Finished</p></div>
            <div className="rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] p-4"><p className="text-xl font-bold text-[var(--ink-ivory)]">{averageProgress}%</p><p className="text-xs text-[var(--ink-muted)]">Average progress</p></div>
          </div>
          {selectedBooks.length > 0 && (
            <div className="mt-6">
              <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">Collection Books</p>
                {(selectedCollection.kind ?? 'manual') === 'manual' && (
                  <label className="text-xs text-[var(--ink-muted)]">
                    Cover book
                    <select value={selectedCollection.coverBookId ?? ''} onChange={(event) => setCollectionCover(event.target.value)} className="ml-2 min-h-10 rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] px-3 text-[var(--ink-ivory)]">
                      <option value="">Automatic</option>
                      {selectedBooks.map((book) => <option key={book.id} value={book.id}>{book.work.title}</option>)}
                    </select>
                  </label>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {paginatedSelectedBooks.map((book) => {
                  const readingState = getBookReadingState(book);
                  return (
                    <button key={book.id} type="button" onClick={() => onSelectBook(book)} className="rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] p-3 text-left">
                      <div className="flex gap-3">
                        <BookCover work={book.work} edition={readingState.activeEdition} progressPercentage={readingState.progressPercentage} isFinished={readingState.isFinished} rating={book.rating} className="h-20 w-14 shrink-0" />
                        <div className="min-w-0"><p className="line-clamp-2 font-serif text-sm font-bold text-[var(--ink-ivory)]">{book.work.title}</p><p className="mt-1 truncate text-[11px] text-[var(--ink-muted)]">{book.work.author}</p></div>
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="mt-4">
                <PaginationControls
                  page={safeCollectionShelfPage}
                  totalItems={selectedBooks.length}
                  pageSize={COLLECTION_SHELF_PAGE_SIZE}
                  onPageChange={setCollectionShelfPage}
                  itemLabel="books"
                />
              </div>
            </div>
          )}
        </section>
      )}

      {selectedCollection && (
        <section className="inkbound-panel rounded-3xl p-5 sm:p-7">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
            <div>
              <p className="inkbound-kicker">Manage Books</p>
              <h2 className="font-serif text-2xl font-bold text-[var(--ink-ivory)]">{(selectedCollection.kind ?? 'manual') === 'smart' ? 'Matching books' : 'Add or remove books'}</h2>
              <p className="mt-2 text-xs text-[var(--ink-muted)]">
                Showing {visibleBooks.length === 0 ? 0 : ((safeManageBooksPage - 1) * COLLECTION_MANAGER_PAGE_SIZE) + 1}–{Math.min(safeManageBooksPage * COLLECTION_MANAGER_PAGE_SIZE, visibleBooks.length)} of {visibleBooks.length.toLocaleString()}
              </p>
            </div>
            <div className="grid w-full gap-2 sm:grid-cols-2 xl:w-auto xl:grid-cols-[minmax(240px,1fr)_180px_180px]">
              <label className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]" /><input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search title, author, or tag" className="min-h-11 w-full rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] pl-10 pr-3 text-sm text-[var(--ink-ivory)]" /></label>
              <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="min-h-11 rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] px-3 text-sm text-[var(--ink-ivory)]">
                <option value="all">All statuses</option>
                {statusFilter !== 'all' && !statusOptions.some((option) => option.value === statusFilter) && <option value={statusFilter}>Saved status (unavailable)</option>}
                {statusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
              <select value={sortMode} onChange={(event) => setSortMode(event.target.value as SortMode)} className="min-h-11 rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] px-3 text-sm text-[var(--ink-ivory)]">
                <option value="title">Sort: Title</option><option value="author">Sort: Author</option><option value="rating">Sort: Rating</option><option value="progress">Sort: Progress</option><option value="recent">Sort: Recent</option>
              </select>
            </div>
          </div>
          {selectedBookIds.length > 0 && (selectedCollection.kind ?? 'manual') === 'manual' && (
            <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] p-3">
              <span className="text-xs font-semibold text-[var(--ink-ivory)]">{selectedBookIds.length} selected</span>
              <button type="button" onClick={() => bulkMembership('add')} className="quiet-shelf-secondary-action"><CheckSquare className="h-4 w-4" /> Add selected</button>
              <button type="button" onClick={() => bulkMembership('remove')} className="quiet-shelf-secondary-action"><X className="h-4 w-4" /> Remove selected</button>
            </div>
          )}
          <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {paginatedVisibleBooks.map((book) => {
              const inCollection = selectedBooks.some((item) => item.id === book.id);
              const selected = selectedBookIds.includes(book.id);
              const readingState = getBookReadingState(book);
              return (
                <article key={book.id} className="rounded-2xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] p-4">
                  <div className="flex gap-3">
                    <button type="button" onClick={() => onSelectBook(book)} className="shrink-0"><BookCover work={book.work} edition={readingState.activeEdition} progressPercentage={readingState.progressPercentage} isFinished={readingState.isFinished} rating={book.rating} className="h-24 w-16" /></button>
                    <div className="min-w-0 flex-1"><button type="button" onClick={() => onSelectBook(book)} className="text-left"><p className="line-clamp-2 font-serif font-bold text-[var(--ink-ivory)]">{book.work.title}</p><p className="truncate text-xs text-[var(--ink-muted)]">{book.work.author}</p></button><p className="mt-2 text-[11px] text-[var(--ink-muted)]">{statusOptions.find((option) => smartCollectionStatusMatches(book, option.value))?.label ?? readingState.status.replaceAll('-', ' ')} · {readingState.progressPercentage}%</p></div>
                  </div>
                  {(selectedCollection.kind ?? 'manual') === 'smart' ? (
                    <p className="mt-3 text-xs font-semibold text-[var(--ink-gold-bright)]">Matches this smart collection</p>
                  ) : (
                    <div className="mt-3 flex items-center gap-2">
                      <label className="inline-flex min-h-10 flex-1 cursor-pointer items-center gap-2 rounded-xl border border-[var(--ink-border)] px-3 text-xs text-[var(--ink-muted)]"><input type="checkbox" checked={selected} onChange={() => setSelectedBookIds((current) => current.includes(book.id) ? current.filter((id) => id !== book.id) : [...current, book.id])} /> Select</label>
                      <button type="button" onClick={() => toggleBook(book)} className={`min-h-10 rounded-xl border px-3 text-xs font-semibold ${inCollection ? 'border-[var(--ink-border-strong)] text-[var(--ink-gold-bright)]' : 'border-[var(--ink-border)] text-[var(--ink-muted)]'}`}>{inCollection ? 'Remove' : 'Add'}</button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
          <div className="mt-5">
            <PaginationControls
              page={safeManageBooksPage}
              totalItems={visibleBooks.length}
              pageSize={COLLECTION_MANAGER_PAGE_SIZE}
              onPageChange={setManageBooksPage}
              itemLabel="books"
            />
          </div>
        </section>
      )}

      {isEditorOpen && typeof document !== 'undefined' && createPortal(
<div
          className="fixed inset-0 z-[2147483647] grid overflow-y-auto bg-black/70 px-2 sm:px-4"
          style={{
            alignItems: 'safe center',
            justifyItems: 'center',
            paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
            paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))',
          }}
        >
          <div
            className="inkbound-panel flex w-full max-w-xl flex-col overflow-hidden rounded-3xl"
            style={{
              maxHeight: 'calc(100dvh - max(1.5rem, env(safe-area-inset-top)) - max(1.5rem, env(safe-area-inset-bottom)))',
              WebkitOverflowScrolling: 'touch',
              overscrollBehavior: 'contain',
            }}
            role="dialog"
            aria-modal="true"
            aria-label={editingId ? 'Edit collection' : 'New collection'}
          >
            <div className="flex shrink-0 items-start justify-between gap-4 px-5 pt-5 sm:px-6 sm:pt-6"><div><p className="inkbound-kicker">Collection Builder</p><h2 className="font-serif text-2xl font-bold text-[var(--ink-ivory)]">{editingId ? 'Edit collection' : 'New collection'}</h2></div><button type="button" onClick={() => setIsEditorOpen(false)} className="quiet-shelf-icon-button" aria-label="Close"><X className="h-5 w-5" /></button></div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-5 sm:px-6 sm:pb-6">
              <div className="grid gap-4">
              <label className="text-xs font-semibold text-[var(--ink-muted)]">Name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} className="mt-2 min-h-11 w-full rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] px-3 text-sm text-[var(--ink-ivory)]" /></label>
              <label className="text-xs font-semibold text-[var(--ink-muted)]">Description<textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={240} rows={3} className="mt-2 w-full rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] p-3 text-sm text-[var(--ink-ivory)]" /></label>
              <CollectionBannerAdjuster collectionId={draftCollectionId || editingId || 'collection-draft'} bannerUrl={bannerUrl} onChange={setBannerUrl} onBusyChange={setBannerBusy} />
              <label className="text-xs font-semibold text-[var(--ink-muted)]">Type<select value={kind} onChange={(event) => setKind(event.target.value as CollectionKind)} className="mt-2 min-h-11 w-full rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] px-3 text-sm text-[var(--ink-ivory)]"><option value="manual">Manual</option><option value="smart">Smart</option></select></label>
              {kind === 'smart' && (
                <div className="grid gap-3 rounded-2xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] p-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-sm font-semibold text-[var(--ink-ivory)]">Smart rules</p>
                      <p className="text-xs text-[var(--ink-muted)]">Build a shelf that updates itself as your library changes.</p>
                    </div>
                    <label className="text-xs font-semibold text-[var(--ink-muted)]">
                      Match
                      <select value={smartMatchMode} onChange={(event) => setSmartMatchMode(event.target.value as SmartCollectionMatchMode)} className="ml-2 min-h-10 rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-raised)] px-3 text-sm text-[var(--ink-ivory)]">
                        <option value="all">ALL rules</option>
                        <option value="any">ANY rule</option>
                      </select>
                    </label>
                  </div>

                  <div className="grid gap-3">
                    {smartRules.map((rule, index) => (
                      <div key={rule.id} className="grid gap-2 rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-raised)] p-3">
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">Rule {index + 1}</span>
                          <button type="button" onClick={() => removeSmartRule(rule.id)} className="quiet-shelf-icon-button" aria-label={`Remove rule ${index + 1}`}><Trash2 className="h-4 w-4" /></button>
                        </div>
                        <div className="grid gap-2 sm:grid-cols-[1.1fr_1fr_1.25fr]">
                          <select value={rule.field} onChange={(event) => changeSmartRuleField(rule.id, event.target.value as SmartCollectionField)} className="min-h-11 rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] px-3 text-sm text-[var(--ink-ivory)]">
                            {SMART_COLLECTION_FIELD_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                          </select>
                          <select value={rule.operator} onChange={(event) => updateSmartRule(rule.id, { operator: event.target.value as SmartCollectionRule['operator'] })} className="min-h-11 rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] px-3 text-sm text-[var(--ink-ivory)]">
                            {smartCollectionOperatorOptions(rule.field).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                          </select>
                          {renderSmartRuleValueControl(rule)}
                        </div>
                      </div>
                    ))}
                  </div>

                  <button type="button" onClick={addSmartRule} className="quiet-shelf-secondary-action w-full justify-center sm:w-fit">
                    <Plus className="h-4 w-4" /> Add rule
                  </button>
                </div>
              )}
              <label className="text-xs font-semibold text-[var(--ink-muted)]">Cover book<select value={coverBookId} onChange={(event) => setCoverBookId(event.target.value)} className="mt-2 min-h-11 w-full rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] px-3 text-sm text-[var(--ink-ivory)]"><option value="">Automatic</option>{books.map((book) => <option key={book.id} value={book.id}>{book.work.title}</option>)}</select></label>
              </div>
            </div>
            <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-[var(--ink-border)] px-5 py-4 sm:flex-row sm:justify-end sm:px-6"><button type="button" onClick={() => setIsEditorOpen(false)} className="quiet-shelf-secondary-action justify-center">Cancel</button><button type="button" onClick={saveCollection} disabled={!name.trim() || bannerBusy || (kind === 'smart' && !smartRules.some((rule) => rule.value.trim()))} className="quiet-shelf-primary-action justify-center disabled:opacity-40"><FolderHeart className="h-4 w-4" /> Save collection</button></div>
          </div>
        </div>
      
        , document.body
      )}

      {pendingDelete && (
        <div className="fixed bottom-24 left-1/2 z-[190] flex w-[min(92vw,520px)] -translate-x-1/2 items-center gap-3 rounded-2xl border border-[var(--ink-border-strong)] bg-[var(--ink-surface-raised)] p-4 shadow-2xl">
          <Trash2 className="h-5 w-5 text-[var(--ink-gold)]" />
          <div className="min-w-0 flex-1"><p className="text-sm font-semibold text-[var(--ink-ivory)]">Collection removed</p><p className="truncate text-xs text-[var(--ink-muted)]">{pendingDelete.name}</p></div>
          <button type="button" onClick={undoCollectionDelete} className="quiet-shelf-secondary-action"><Undo2 className="h-4 w-4" /> Undo</button>
        </div>
      )}
    </div>
  );
};
