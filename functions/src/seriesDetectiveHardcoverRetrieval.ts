// Detective-only read-only retrieval helpers. Ordinary Search remains isolated.
export interface HardcoverAnchor {
  title: string;
  author: string;
}
export interface HardcoverAnchorBook {
  id?: string | number;
  title?: string;
  canonical_id?: string | number | null;
  contributions?: Array<{ author?: { name?: string } }>;
  book_series?: Array<{ position?: number | null; series?: { id?: string | number; name?: string } }>;
}
export const HARDCOVER_ANCHOR_LIMIT = 3;
export const HARDCOVER_SERIES_LIMIT = 3;
export const HARDCOVER_ROSTER_PAGE_SIZE = 100;
export const HARDCOVER_ROSTER_PAGE_LIMIT = 3;

export const normalizeHardcoverText = (value?: string): string =>
  (value ?? '').normalize('NFKC').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export const normalizeHardcoverSeries = (value?: string): string => {
  const tokens = normalizeHardcoverText(value).split(' ').filter(Boolean);
  while (tokens.length > 1 && ['a', 'an', 'the'].includes(tokens[0])) tokens.shift();
  while (tokens.length > 1 && ['series', 'saga', 'novel', 'novels', 'book', 'books', 'collection', 'collections', 'trilogy', 'duology', 'duet', 'quartet', 'quintet', 'sextet', 'septet', 'octet'].includes(tokens[tokens.length - 1])) tokens.pop();
  return tokens.filter((token) => token !== 'x' && token !== 'and').join(' ');
};

const identityText = (value?: string): string =>
  (value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function decodeHardcoverSearch(value: unknown): { documents: Record<string, unknown>[]; recognized: boolean } {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return { documents: [], recognized: false }; }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const hits = (value as { hits?: unknown }).hits;
    if (Array.isArray(hits)) value = hits;
  }
  if (!Array.isArray(value)) return { documents: [], recognized: false };
  const documents = value.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    const document = record.document;
    return [document && typeof document === 'object' && !Array.isArray(document) ? document as Record<string, unknown> : record];
  });
  return { documents, recognized: true };
}

export function selectAnchoredHardcoverSeries(books: readonly HardcoverAnchorBook[], anchors: readonly HardcoverAnchor[], requestedSeries?: string) {
  const ids = new Set<number>();
  const requested = normalizeHardcoverSeries(requestedSeries);
  let unresolved = false;
  for (const anchor of anchors) {
    const title = identityText(anchor.title);
    const author = identityText(anchor.author);
    const matches = books.filter((book) =>
      book.canonical_id === null
      && Boolean(title && author)
      && identityText(book.title) === title
      && book.contributions?.some((contribution) => identityText(contribution.author?.name) === author));
    const unique = new Map(matches.map((book) => [String(book.id ?? ''), book]));
    if (unique.size !== 1 || unique.has('')) { unresolved = true; continue; }
    const book = [...unique.values()][0];
    const memberships = (book.book_series ?? []).filter((membership) =>
      !requested || normalizeHardcoverSeries(membership.series?.name) === requested);
    let found = false;
    for (const membership of memberships) {
      const id = Number(membership.series?.id);
      if (Number.isSafeInteger(id) && id > 0 && membership.series?.name?.trim()) { ids.add(id); found = true; }
    }
    if (!found) unresolved = true;
  }
  return { ids: [...ids].slice(0, HARDCOVER_SERIES_LIMIT), partial: unresolved || !ids.size || ids.size > HARDCOVER_SERIES_LIMIT };
}

// Same supported ID-based roster shape exercised in the live Phase 0 probe.
export const HARDCOVER_ROSTER_QUERY = `query SeriesDetectiveRoster($id: Int!, $offset: Int!, $limit: Int!) {
  series(where: {id: {_eq: $id}}, limit: 1) {
    id name books_count
    book_series(limit: $limit, offset: $offset,
      order_by: [{position: asc_nulls_last}, {book: {id: asc}}],
      where: {book: {canonical_id: {_is_null: true}, is_partial_book: {_eq: false}}, compilation: {_eq: false}}) {
      position
      book { id title subtitle description release_year image { url } contributions { author { name } } }
    }
  }
}`;
