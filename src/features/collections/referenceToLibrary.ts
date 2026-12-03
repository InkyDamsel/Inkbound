import type { Format, OwnershipStatus, ReadingStatus, UserBookRecord } from '../../types';
import { FORMAT_OPTIONS, OWNERSHIP_OPTIONS, READING_STATUS_OPTIONS } from '../../domain/libraryTaxonomy';
import { compactCatalogIsbn, isValidCatalogIsbn } from '../book-search/isbnResolution';
import { withReadingStatus } from '../reading/bookReadingState';
import { withCustomReadingStatus } from '../reading/customReadingStatuses';
import { withBookOwnership } from '../ownership/bookOwnership';
import { localDateKey } from '../reading/sessionAnalytics';
import { referenceCoverUrl, type ReferenceEntry } from './referenceCatalog';

export interface ReferenceLibrarySelection {
  format: Format | '';
  status: string;
  ownership: string;
}
export type AddReferenceToLibrary = (uid: string, entryId: string, selection: ReferenceLibrarySelection) => boolean;

/** Explicit reader action, never an import-side mutation. Copy only known
 * bibliographic evidence; reference tags, membership and ownership are not
 * personal evidence. Never guess the format or publication year. */
export function createPersonalBookFromReference(
  entry: ReferenceEntry,
  selection: ReferenceLibrarySelection,
  customStatuses: readonly {id: string}[],
  customOwnership: readonly {id: string}[],
  now = new Date(),
  makeId = (prefix: string) => prefix + '-' + crypto.randomUUID(),
): UserBookRecord {
  if (!entry.title.trim() || !entry.author.trim()) throw new Error('Title and author are required. Use Add Reading Material to enter missing details.');
  if (!selection.format || !FORMAT_OPTIONS.some((option) => option.value === selection.format)
      || (entry.format && entry.format !== selection.format)) throw new Error('Choose the format of the reference book.');
  const format = selection.format;
  const statusId = selection.status.startsWith('custom:') ? selection.status.slice(7) : undefined;
  const ownershipId = selection.ownership.startsWith('custom:') ? selection.ownership.slice(7) : undefined;
  if (statusId !== undefined ? !statusId || !customStatuses.some((item) => item.id === statusId)
    : !READING_STATUS_OPTIONS.some((option) => option.value === selection.status)) throw new Error('Choose a valid reading status.');
  if (ownershipId !== undefined ? !ownershipId || !customOwnership.some((item) => item.id === ownershipId)
    : selection.ownership === 'custom' || !OWNERSHIP_OPTIONS.some((option) => option.value === selection.ownership)) throw new Error('Choose a valid ownership category.');
  const editionId = makeId('edition');
  const isbn = entry.isbn ? compactCatalogIsbn(entry.isbn) : '';
  const validIsbn = isValidCatalogIsbn(isbn) ? isbn : undefined;
  const year = /^(\d{4})(?:$|-\d{2}(?:-\d{2})?$)/.exec(entry.publishedDate ?? '')?.[1];
  const date = localDateKey(now);
  const base: UserBookRecord = {
    id: makeId('book'),
    work: { id: makeId('work'), title: entry.title, author: entry.author, summary: '', genres: [], publicationYear: year ? Number(year) : 0,
      ...(entry.series ? { seriesName: entry.series } : {}) },
    activeEditionId: editionId,
    editions: [{
      id: editionId, format, coverGradient: 'from-[#5c3d62] via-[#35243f] to-[#171117]',
      ...(validIsbn ? { isbn: validIsbn, ...(validIsbn.length === 13 ? {isbn13: validIsbn} : {isbn10: validIsbn}), coverUrl: referenceCoverUrl(entry) } : {}),
      ...(entry.publisher ? { publisher: entry.publisher } : {}),
      ...(year ? { publicationDate: entry.publishedDate } : {}),
      ...(format !== 'audiobook' && entry.pages ? { pageCount: entry.pages } : {}),
    }],
    status: 'tbr', ownership: 'none', progressPages: selection.status === 'finished' && format !== 'audiobook' ? entry.pages ?? 0 : 0,
    progressMinutes: 0, progressPercentage: 0, favoriteQuotes: [], privateTags: [], priority: 'medium',
    moods: [], collections: [], sourceOfImport: 'Reference catalog', dateAdded: date, dateAddedAt: now.toISOString(),
  };
  const owned = withBookOwnership(base, ownershipId ? 'custom' : selection.ownership as OwnershipStatus, ownershipId);
  return statusId ? withCustomReadingStatus(owned, statusId) : withReadingStatus(owned, selection.status as ReadingStatus, date);
}
