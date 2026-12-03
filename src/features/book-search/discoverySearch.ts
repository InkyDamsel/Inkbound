import type { BookSearchWorkGroup } from './model/bookSearch';
import { hardenCatalogGroups } from './catalogHardening';
import { equivalentCatalogIsbns } from './isbnResolution';
import type { UserBookRecord } from '../../types';

// Discovery matching is read-only and does not establish work/edition identity.
// Preserve Unicode letters; require whole query words, never substring guesses.
const normalize = (value?: string) => (value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const titleForms = (title: string, subtitle?: string) => [...new Set([normalize(title), normalize(title.split(/:\s*/)[0]), normalize([title, subtitle].filter(Boolean).join(' '))].filter(Boolean))];
const creditedNames = (authors: string[]) => authors.flatMap((author) => [normalize(author), ...author.split(/[,;] */).map(normalize)]).filter(Boolean);
const words = (value: string) => value.split(' ').filter(Boolean);

export function discoveryScore(query: string, title: string, subtitle: string | undefined, authors: string[]): number {
  const wanted = normalize(query);
  if (!wanted) return 0;
  const titles = titleForms(title, subtitle);
  const names = creditedNames(authors);
  if (titles.includes(wanted)) return 1000;
  if (names.includes(wanted)) return 950;
  for (const t of titles) for (const name of names) {
    if (wanted === t + ' ' + name || wanted === name + ' ' + t) return 1200;
  }
  const wantedWords = words(wanted);
  const allWords = new Set([...titles, ...names].flatMap(words));
  if (wantedWords.length < 2 || !wantedWords.every((word) => allWords.has(word))) return 0;
  return 400 + wantedWords.filter((word) => titles.some((t) => words(t).includes(word))).length * 10;
}

export function rankDiscoveryGroups(query: string, providers: readonly BookSearchWorkGroup[][]): BookSearchWorkGroup[] {
  // Score before merging, so unrelated results do not contaminate known matches.
  const candidates = providers.flat().filter((group) => discoveryScore(query, group.title, group.subtitle, group.authors) > 0);
  const groups = hardenCatalogGroups(candidates);
  return groups.map((group, index) => ({ group, index, score: discoveryScore(query, group.title, group.subtitle, group.authors) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 50).map(({ group }) => group);
}

export function findSavedDiscoveryBooks(books: readonly UserBookRecord[], query: string): UserBookRecord[] {
  const text = query.trim().replace(/^isbn:\s*/i, '');
  const isbn = /^[\dXx\s-]+$/.test(text) ? new Set(equivalentCatalogIsbns(text)) : new Set<string>();
  return books.map((book, index) => ({
    book, index,
    score: isbn.size
      ? (book.editions.some((edition) => [edition.isbn, edition.isbn10, edition.isbn13].some((value) => value && equivalentCatalogIsbns(value).some((id) => isbn.has(id)))) ? 1500 : 0)
      : discoveryScore(query, book.work.title, book.work.subtitle, [book.work.author]),
  })).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || a.index - b.index).map(({ book }) => book);
}
