import type { UserBookRecord } from '../../types';
import { getActiveEdition } from '../reading/bookReadingState';

/** A confirmed removal owns one inactive edition, never the book or its history. */
export function removeInactiveBookEdition(book: UserBookRecord, editionId: string): UserBookRecord {
  if (book.editions.length <= 1 || getActiveEdition(book)?.id === editionId
      || !book.editions.some((edition) => edition.id === editionId)) return book;
  return {
    ...book,
    editions: book.editions.filter((edition) => edition.id !== editionId),
    removedEditionIds: [...new Set([...(book.removedEditionIds ?? []), editionId])],
  };
}
