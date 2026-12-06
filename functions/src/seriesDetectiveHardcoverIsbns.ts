// Exact identifier lookup is additive; a missing match never proves nonownership.
export const HARDCOVER_OWNED_ISBN_LIMIT = 100;
export const HARDCOVER_OWNED_ISBN_RESULT_LIMIT = 200;
const compact = (value: unknown): string =>
  typeof value === 'string' ? value.trim().replace(/[\s-]/g, '').toUpperCase() : '';
const isbn13Check = (prefix: string): string =>
  String((10 - [...prefix].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 1 : 3), 0) % 10) % 10);
export function hardcoverIsbnForms(value: unknown): string[] {
  const isbn = compact(value);
  if (!/^(?:\d{9}[\dX]|\d{13})$/.test(isbn)) return [];
  const forms = [isbn];
  if (isbn.length === 10 && [...isbn].reduce((sum, digit, index) =>
    sum + (digit === 'X' ? 10 : Number(digit)) * (10 - index), 0) % 11 === 0) {
    const prefix = '978' + isbn.slice(0, 9);
    forms.push(prefix + isbn13Check(prefix));
  } else if (isbn.length === 13 && isbn.startsWith('978') && isbn13Check(isbn.slice(0, 12)) === isbn[12]) {
    const prefix = isbn.slice(3, 12);
    const check = (11 - [...prefix].reduce((sum, digit, index) => sum + Number(digit) * (10 - index), 0) % 11) % 11;
    forms.push(prefix + (check === 10 ? 'X' : String(check)));
  }
  return forms;
}
export function planHardcoverOwnedIsbns(values: unknown) {
  const forms = [...new Set((Array.isArray(values) ? values : []).flatMap(hardcoverIsbnForms))];
  return { isbns: forms.slice(0, HARDCOVER_OWNED_ISBN_LIMIT), truncated: forms.length > HARDCOVER_OWNED_ISBN_LIMIT };
}
export function isRequestedHardcoverEdition(
  edition: { book_id?: string | number; book?: { id?: string | number }; isbn_10?: string; isbn_13?: string },
  workIds: ReadonlySet<number>, isbns: ReadonlySet<string>,
): boolean {
  const bookId = Number(edition.book_id ?? edition.book?.id);
  return workIds.has(bookId) && [edition.isbn_10, edition.isbn_13].some((isbn) => hardcoverIsbnForms(isbn).some((form) => isbns.has(form)));
}
