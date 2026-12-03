import type { Edition, UserBookRecord } from '../../types';
import type { BookSearchEdition, BookSearchWorkGroup } from '../book-search/model/bookSearch';
import { equivalentCatalogIsbns } from '../book-search/isbnResolution';
import type { ReferenceCatalog, ReferenceEntry } from '../collections/referenceCatalog';

// Strict whole-title and whole-author identity. Do not strip subtitles,
// series numbers or author names to manufacture a match.
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\u200B-\u200F\u2060\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
const workKey = (title: string, author: string): string | undefined => {
  const t = normalize(title), a = normalize(author);
  if (!t || !a || /^(unknown author|unknown|anonymous|n\/a)$/.test(a) || /^(untitled|unknown title)$/.test(t)) return undefined;
  return JSON.stringify([t, a]);
};

function indexByWork<T>(values: readonly T[], identity: (value: T) => string | undefined): Map<string, T[]> {
  const index = new Map<string, T[]>();
  for (const value of values) {
    const key = identity(value);
    if (!key) continue;
    const list = index.get(key);
    if (list) list.push(value); else index.set(key, [value]);
  }
  return index;
}

export function indexSearchLibrary(books: readonly UserBookRecord[]) {
  return indexByWork(books, (book) => workKey(book.work.title, book.work.author));
}

export function indexSearchReferences(catalog: ReferenceCatalog) {
  return indexByWork(Object.values(catalog), (entry) => workKey(entry.title, entry.author));
}

function isbnFamily(values: (string | undefined)[]): Set<string> {
  return new Set(values.flatMap((value) => value ? equivalentCatalogIsbns(value) : []));
}
type EditionRelation = 'exact' | 'different' | 'unknown';

export function searchEditionRelation(saved: Edition, candidate: BookSearchEdition): EditionRelation {
  const left = isbnFamily([saved.isbn, saved.isbn10, saved.isbn13]);
  const right = isbnFamily([candidate.isbn10, candidate.isbn13]);
  // A valid ISBN-10/13 family has at most one ISBN-13. Multiple families
  // in a single edition are conflicting evidence, not a confirmed match.
  if ([left, right].some((family) => [...family].filter((isbn) => isbn.length === 13).length > 1)) return 'unknown';
  const shared = [...left].some((isbn) => right.has(isbn));
  const provider = Boolean(saved.externalSource === candidate.source && saved.externalEditionId && saved.externalEditionId === candidate.externalEditionId);
  const differentIsbn = left.size > 0 && right.size > 0 && !shared;
  if (shared || provider) {
    if (saved.format !== candidate.format || (provider && differentIsbn)) return 'unknown';
    return 'exact';
  }
  if (saved.format !== candidate.format || differentIsbn) return 'different';
  return 'unknown';
}

export function findSearchLibraryPresence(index: ReturnType<typeof indexSearchLibrary>, work: BookSearchWorkGroup, edition: BookSearchEdition) {
  const key = workKey(work.title, work.authors.join(', '));
  const matches = key ? index.get(key) ?? [] : [];
  const editionAgreesWithWork = Boolean(key && key === workKey(edition.title, edition.authors.join(', ')));
  const exact = editionAgreesWithWork ? matches.filter((book) => book.editions.some((saved) => searchEditionRelation(saved, edition) === 'exact')) : [];
  const editionTarget = editionAgreesWithWork && matches.length === 1 && matches[0].editions.length > 0
    && matches[0].editions.every((saved) => searchEditionRelation(saved, edition) === 'different') ? matches[0] : undefined;
  return { matches, exact, editionTarget };
}

export function findSearchReferencePresence(index: ReturnType<typeof indexSearchReferences>, work: BookSearchWorkGroup): ReferenceEntry[] {
  const key = workKey(work.title, work.authors.join(', '));
  return key ? index.get(key) ?? [] : [];
}

/** Append a proven distinct edition only; preserve every personal field,
 * active edition, history and prior edition tombstone. */
export function appendSearchEdition(book: UserBookRecord, work: BookSearchWorkGroup, candidate: BookSearchEdition, newEdition: Edition): UserBookRecord {
  const presence = findSearchLibraryPresence(indexSearchLibrary([book]), work, candidate);
  // The mapper can fill missing provider metadata. Recheck the exact
  // mapped edition so enrichment cannot introduce a duplicate on save.
  const mappedCandidate: BookSearchEdition = {
    ...candidate,
    isbn10: newEdition.isbn10 ?? (newEdition.isbn?.length === 10 ? newEdition.isbn : undefined),
    isbn13: newEdition.isbn13 ?? (newEdition.isbn?.length === 13 ? newEdition.isbn : undefined),
    externalEditionId: newEdition.externalEditionId ?? '',
    format: newEdition.format,
  };
  if (presence.editionTarget?.id !== book.id || newEdition.externalSource !== candidate.source
      || searchEditionRelation(newEdition, candidate) !== 'exact'
      || !book.editions.every((saved) => searchEditionRelation(saved, mappedCandidate) === 'different')
      || book.editions.some((edition) => edition.id === newEdition.id)
      || book.removedEditionIds?.includes(newEdition.id)) return book;
  return { ...book, editions: [...book.editions, newEdition] };
}
