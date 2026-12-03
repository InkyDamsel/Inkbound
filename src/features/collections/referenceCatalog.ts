import { detectImportColumnMapping, mappedValue } from '../import/columnMapping';
import { parseCsv } from '../import/csvImport';
import { referenceDisplayName, type CollectionDefinition } from './collectionDefinitions';
import { compactCatalogIsbn, isValidCatalogIsbn } from '../book-search/isbnResolution';

/** A reference is not a UserBookRecord. It has no reading or personal ownership fields. */
export interface ReferenceEntry {
  collectionId: string;
  collectionName: string;
  title: string;
  author: string;
  isbn?: string;
  format?: 'hardcover' | 'paperback' | 'ebook' | 'audiobook';
  series?: string;
  publisher?: string;
  publishedDate?: string;
  pages?: number;
  tags?: string;
}

/** Immutable content-addressed entries. Never infer deletion from an absent key. */
export type ReferenceCatalog = Record<string, ReferenceEntry>;
export type ReferenceCatalogView = 'import' | 'browse';

/** Collection IDs come from the existing account-owned definitions, not names,
 * tags, or personal membership rules. Smart and manual shelves are equally
 * valid reference destinations; their personal membership remains independent. */
export function referenceCollectionChoices(
  definitions: readonly Pick<CollectionDefinition, 'id' | 'name' | 'referenceAppearance'>[],
  catalog: ReferenceCatalog,
  view: ReferenceCatalogView,
): Map<string, { name: string; available: boolean }> {
  const result = new Map<string, { name: string; available: boolean }>();
  if (view === 'import') {
    for (const definition of definitions) result.set(definition.id, { name: referenceDisplayName(definition), available: true });
  } else {
    const names = new Map(definitions.map((definition) => [definition.id, referenceDisplayName(definition)]));
    // Browse only saved reference catalogs. Missing collection definitions
    // never delete entries and cannot authorize a new import.
    for (const entry of Object.values(catalog)) {
      if (!result.has(entry.collectionId)) result.set(entry.collectionId, {
        name: names.get(entry.collectionId) ?? entry.collectionName,
        available: names.has(entry.collectionId),
      });
    }
  }
  return new Map([...result].sort(([, a], [, b]) => a.name.localeCompare(b.name)));
}
/** Read-only tile summaries. Counts come from the catalog, never from personal
 * membership or smart rules. Orphaned reference entries remain visible. */
export function referenceCollectionSummaries(
  definitions: readonly Pick<CollectionDefinition, 'id' | 'name' | 'referenceAppearance'>[],
  catalog: ReferenceCatalog,
) {
  const choices = referenceCollectionChoices(definitions, catalog, 'browse');
  const counts = new Map<string, number>();
  const covers = new Map<string, string>();
  for (const entry of Object.values(catalog)) {
    counts.set(entry.collectionId, (counts.get(entry.collectionId) ?? 0) + 1);
    if (!covers.has(entry.collectionId)) {
      const cover = referenceCoverUrl(entry);
      if (cover) covers.set(entry.collectionId, cover);
    }
  }
  return [...choices].map(([id, choice]) => ({
    id, ...choice, count: counts.get(id) ?? 0, coverUrl: covers.get(id),
  }));
}

const optionalText = ['isbn', 'series', 'publisher', 'publishedDate', 'tags'] as const;
const allowedFields = new Set<string>(['collectionId', 'collectionName', 'title', 'author', 'format', 'pages', ...optionalText]);
const formats = ['hardcover', 'paperback', 'ebook', 'audiobook'] as const;
const plain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const clean = (value: string) => value.normalize('NFC').replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '').trim();
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

export function validateReferenceCatalog(value: unknown): asserts value is ReferenceCatalog {
  if (!plain(value)) throw new Error('Invalid reference catalog. No references were removed.');
  for (const [id, entry] of Object.entries(value)) {
    if (!/^[a-f0-9]{64}$/.test(id) || !plain(entry)
      || Object.keys(entry).some((key) => !allowedFields.has(key))
      || !text(entry.collectionId) || !text(entry.collectionName) || !text(entry.title)
      || typeof entry.author !== 'string'
      || optionalText.some((key) => entry[key] !== undefined && !text(entry[key]))
      || (entry.format !== undefined && !formats.some((format) => format === entry.format))
      || (entry.pages !== undefined && (typeof entry.pages !== 'number' || !Number.isSafeInteger(entry.pages) || entry.pages <= 0))) {
      throw new Error('Invalid reference entry. No references were removed.');
    }
  }
}

export function mergeReferenceCatalogs(...sources: unknown[]): ReferenceCatalog {
  const entries = new Map<string, ReferenceEntry>();
  for (const source of sources) {
    if (source === undefined) continue;
    validateReferenceCatalog(source);
    for (const [id, entry] of Object.entries(source)) {
      const canonical = Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key as keyof ReferenceEntry]])) as unknown as ReferenceEntry;
      const previous = entries.get(id);
      if (previous) {
        // An ID is derived from the immutable catalog facts, not the editable
        // collection label. Conflicting facts are corruption, not a match.
        const { collectionName: previousName, ...previousFacts } = previous;
        const { collectionName: incomingName, ...incomingFacts } = canonical;
        if (JSON.stringify(previousFacts) !== JSON.stringify(incomingFacts)) throw new Error('Conflicting reference identity. Existing data was preserved.');
        // Collection definitions supply the live name. This deterministic
        // fallback only matters when a definition is absent.
        if (previousName <= incomingName) continue;
      }
      entries.set(id, canonical);
    }
  }
  return Object.fromEntries([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

/** Conservative budget for the existing auxiliary Firestore document (1 MiB hard limit).
 * Keep room for document metadata and encoding overhead. Never truncate to fit. */
export function assertReferenceCatalogFits(catalog: ReferenceCatalog) {
  const bytes = new TextEncoder().encode(JSON.stringify(catalog)).byteLength;
  if (bytes > 750 * 1024) throw new Error('Reference catalog exceeds the current sync document budget. Nothing was truncated.');
}

const formatOf = (input: string): ReferenceEntry['format'] => {
  const normalized = input.toLowerCase().replace(/[\s_-]+/g, '');
  if (['hardback', 'hardcover', 'hardbound'].includes(normalized)) return 'hardcover';
  if (['paperback', 'softcover', 'massmarketpaperback'].includes(normalized)) return 'paperback';
  if (['ebook', 'kindle', 'epub', 'digitalbook'].includes(normalized)) return 'ebook';
  if (['audio', 'audiobook', 'audible'].includes(normalized)) return 'audiobook';
  return undefined;
};

async function referenceId(entry: ReferenceEntry): Promise<string> {
  // The title and author are always part of the key, even when an ISBN exists:
  // an omnibus may have multiple works with one physical ISBN. Different
  // formats, ISBNs, or other supplied catalog evidence remain separate.
  const { collectionName: _name, ...identity } = entry;
  const canonical = Object.fromEntries(Object.keys(identity).sort().map((key) => [key, identity[key as keyof typeof identity]]));
  if (!globalThis.crypto?.subtle) throw new Error('Secure catalog identity is unavailable on this device.');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canonical)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function planReferenceCsv(csv: string, collection: { id: string; name: string }) {
  if (!text(collection.id) || !text(collection.name)) throw new Error('Select an existing collection.');
  const rows = parseCsv(csv.replace(/^\uFEFF/, ''), true);
  if (!rows.length) throw new Error('No catalog rows found.');
  const headers = Object.keys(rows[0]);
  const mapping = detectImportColumnMapping(headers);
  if (!mapping.title) throw new Error('The CSV needs a Title column.');
  const headerValue = (row: Record<string, string>, aliases: string[]) => {
    const key = headers.find((header) => aliases.includes(header.trim().toLowerCase().replace(/[\s_-]+/g, ' ')));
    return key ? clean(row[key] ?? '') : '';
  };
  let missingTitle = 0;
  const planned = await Promise.all(rows.map(async (row) => {
    const title = clean(mappedValue(row, mapping, 'title'));
    if (!title) { missingTitle += 1; return null; }
    const author = clean(mappedValue(row, mapping, 'author'));
    // Keep source ISBN evidence (including invalid identifiers) searchable.
    // Never assert an edition match merely because this value exists.
    const isbn = clean(mappedValue(row, mapping, 'isbn'));
    const format = formatOf(mappedValue(row, mapping, 'format'));
    const series = clean(mappedValue(row, mapping, 'seriesName'));
    const publisher = headerValue(row, ['publisher', 'publishing house']);
    const publishedDate = headerValue(row, ['published date', 'publication date', 'published']);
    const pages = Number(mappedValue(row, mapping, 'pageCount'));
    const tags = clean(mappedValue(row, mapping, 'tags'));
    const entry: ReferenceEntry = {
      collectionId: collection.id, collectionName: collection.name, title, author,
      ...(isbn ? { isbn } : {}), ...(format ? { format } : {}), ...(series ? { series } : {}),
      ...(publisher ? { publisher } : {}), ...(publishedDate ? { publishedDate } : {}),
      ...(Number.isSafeInteger(pages) && pages > 0 ? { pages } : {}), ...(tags ? { tags } : {}),
    };
    return [await referenceId(entry), entry] as const;
  }));
  const catalog = mergeReferenceCatalogs(Object.fromEntries(planned.filter((entry): entry is NonNullable<typeof entry> => entry !== null)));
  return { catalog, rows: rows.length, missingTitle, repeated: rows.length - missingTitle - Object.keys(catalog).length };
}

/** The existing Open Library ISBN cover endpoint resolves publication art.
 * Use only a checksum-valid source ISBN, not a title guess. A shared anthology
 * ISBN intentionally resolves the same physical cover for all its stories.
 * Presentation only: never add cover lookup results to a reference identity. */
export function referenceCoverUrl(entry: Pick<ReferenceEntry, 'isbn'>): string | undefined {
  const isbn = entry.isbn ? compactCatalogIsbn(entry.isbn) : '';
  if (!isValidCatalogIsbn(isbn)) return undefined;
  return `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg?default=false`;
}

export function referenceMatches(entry: ReferenceEntry, query: string): boolean {
  const q = clean(query).toLowerCase();
  if (!q) return true;
  const fields = [entry.title, entry.author, entry.isbn, entry.series, entry.publisher, entry.tags];
  const compact = (value: string) => value.replace(/[\s-]+/g, '').toLowerCase();
  return fields.some((field) => field && clean(field).toLowerCase().includes(q))
    || Boolean(entry.isbn && /^[0-9x\s-]+$/i.test(q) && compact(entry.isbn).includes(compact(q)));
}
