import { getActiveEdition } from '../reading/bookReadingState';
import { resolveEffectiveSeriesMetadata } from '../series/seriesLibrary';
import type { SeriesOverrides } from '../series/seriesOverrides';
import { readCustomOwnershipCategories, type CustomOwnershipCategory } from '../ownership/customOwnershipCategories';
import type { CustomReadingStatus } from '../reading/customReadingStatuses';
import { validateReferenceCatalog, type ReferenceCatalog } from '../collections/referenceCatalog';
import type { CollectionDefinition } from '../collections/collectionDefinitions';
import type { CustomLibraryOrders } from '../library/customLibraryOrder';
import { ACCOUNT_DATA_STORAGE_KEYS, SYNC_STORAGE_KEYS, referenceCatalogStorageKey } from '../sync/storageKeys';
import { getRuntimeStorage } from '../../platform/runtimeStorage';
import type { ReadingSession, UserBookRecord } from '../../types';

const csvCell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;

/** Missing optional data is an older backup, but unreadable saved data is not empty. */
function readBackupValue<T>(key: string, fallback: T): T {
  const raw = getRuntimeStorage().getItem(key);
  if (raw === null) return fallback;
  try { return JSON.parse(raw) as T; } catch {
    throw new Error('Inkbound could not read saved organization data. The backup was not created; existing data was preserved.');
  }
}

export interface InkboundExportPreferences {
  annualGoal: string;
  dailyGoalMins: string;
  dailyGoalPages: string;
  theme: 'dark' | 'light';
}

export function buildInkboundBackup(
  books: UserBookRecord[],
  sessions: ReadingSession[],
  seriesOverrides: SeriesOverrides,
  preferences: InkboundExportPreferences,
) {
  const customOwnershipCategories = readBackupValue<CustomOwnershipCategory[]>(ACCOUNT_DATA_STORAGE_KEYS.customOwnershipCategories, []);
  const ownerUid = getRuntimeStorage().getItem(SYNC_STORAGE_KEYS.localOwnerUid);
  const referenceCatalog = ownerUid ? readBackupValue<ReferenceCatalog>(referenceCatalogStorageKey(ownerUid), {}) : {};
  validateReferenceCatalog(referenceCatalog);
  return {
    schemaVersion: 3 as const,
    ...(Object.keys(referenceCatalog).length ? { referenceCatalog } : {}),
    app: 'Inkbound' as const,
    exportDate: new Date().toISOString(),
    preferences,
    books,
    sessions,
    ownershipOrganization: {
      customCategories: customOwnershipCategories,
    },
    readingOrganization: {
      customStatuses: readBackupValue<CustomReadingStatus[]>(ACCOUNT_DATA_STORAGE_KEYS.customReadingStatuses, []),
    },
    collectionOrganization: {
      definitions: readBackupValue<CollectionDefinition[]>(ACCOUNT_DATA_STORAGE_KEYS.collectionDefinitions, []),
      customOrders: readBackupValue<CustomLibraryOrders>(ACCOUNT_DATA_STORAGE_KEYS.customLibraryOrders, {}),
    },
    seriesOrganization: {
      overrides: seriesOverrides,
      effectiveByBook: Object.fromEntries(books.map((book) => {
        const series = resolveEffectiveSeriesMetadata(book, seriesOverrides);
        return [book.id, series
          ? { name: series.name, number: series.position, label: series.label, source: series.source }
          : { name: '', number: null, label: '', source: 'none' as const }];
      })),
    },
  };
}

export function buildLibraryCsv(books: UserBookRecord[], seriesOverrides: SeriesOverrides): string {
  const customOwnershipCategories = readCustomOwnershipCategories();
  const ownershipNameById = new Map(customOwnershipCategories.map((category) => [category.id, category.name]));
  const headers = [
    'Title', 'Subtitle', 'Author', 'Reading Material Type', 'Series', 'Series Number', 'Series Label', 'Series Source',
    'Status', 'Ownership', 'Custom Ownership Category', 'Subscription Service', 'Borrowed Date', 'Library Due Date', 'Finish By Date', 'Rating', 'Spice Level', 'Format', 'ISBN', 'Page Count',
    'Pages Read', 'Minutes Listened', 'Progress Percent', 'Date Added', 'Date Started', 'Date Finished', 'Tags', 'Collections',
  ];

  const rows = books.map((book) => {
    const activeEdition = getActiveEdition(book);
    const series = resolveEffectiveSeriesMetadata(book, seriesOverrides);
    return [
      book.work.title,
      book.work.subtitle,
      book.work.author,
      book.work.materialType ?? 'book',
      series?.name ?? '',
      series?.position ?? null,
      series?.label ?? '',
      series?.source ?? 'none',
      book.status,
      book.ownership,
      book.ownership === 'custom' ? ownershipNameById.get(book.customOwnershipCategoryId ?? '') ?? '' : '',
      book.subscriptionService,
      book.libraryLoan?.borrowedDate,
      book.libraryLoan?.dueDate,
      book.finishByDate,
      book.rating,
      book.spiceLevel,
      activeEdition?.format,
      activeEdition?.isbn13 ?? activeEdition?.isbn10 ?? activeEdition?.isbn,
      activeEdition?.pageCount,
      book.progressPages,
      book.progressMinutes,
      book.progressPercentage,
      book.dateAdded,
      book.dateStarted,
      book.dateFinished,
      book.privateTags.join(' | '),
      book.collections.join(' | '),
    ].map(csvCell);
  });

  return `\uFEFF${[headers.map(csvCell).join(','), ...rows.map((row) => row.join(','))].join('\n')}`;
}
