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
  const requested = normalizeHardcoverSeries(requestedSeries);
  const hasRequestedLabel = Boolean(requestedSeries?.trim());
  const membershipsByAnchor: Array<Array<{ id: number; name: string }>> = [];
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
    const memberships = (book.book_series ?? []).flatMap((membership) => {
      const id = Number(membership.series?.id);
      const name = membership.series?.name?.trim();
      return Number.isSafeInteger(id) && id > 0 && name ? [{ id, name }] : [];
    });
    membershipsByAnchor.push(memberships);
  }
  // A direct catalog label keeps an ordinary series request precise. When
  // the reader has renamed or combined collections, retrieve the anchors'
  // actual memberships instead; this does not establish label equivalence.
  const hasRequestedMembership = Boolean(requested) && membershipsByAnchor.some((memberships) =>
    memberships.some((membership) => normalizeHardcoverSeries(membership.name) === requested));
  const eligible = membershipsByAnchor.map((memberships) => memberships.filter((membership) =>
    !hasRequestedMembership || normalizeHardcoverSeries(membership.name) === requested).map((membership) => membership.id));
  const allIds = new Set(eligible.flat());
  const ids = new Set<number>();
  // Give each resolved anchor a turn before spending the bounded roster
  // budget on another membership of the same anchor. Skip shared IDs so a
  // duplicate membership does not consume another anchor's turn.
  const remaining = eligible.map((memberships) => [...memberships]);
  while (ids.size < HARDCOVER_SERIES_LIMIT) {
    let added = false;
    for (const memberships of remaining) {
      while (memberships.length && ids.has(memberships[0])) memberships.shift();
      const id = memberships.shift();
      if (id === undefined) continue;
      ids.add(id);
      added = true;
      if (ids.size === HARDCOVER_SERIES_LIMIT) break;
    }
    if (!added) break;
  }
  return {
    ids: [...ids],
    partial: unresolved || eligible.some((memberships) => !memberships.length) || !ids.size
      || allIds.size > HARDCOVER_SERIES_LIMIT || (hasRequestedLabel && !hasRequestedMembership),
  };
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
