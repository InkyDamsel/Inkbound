import type { Format, OwnershipStatus, Priority, ReadingStatus, UserBookRecord } from '../../types';
import { withBookOwnership } from '../ownership/bookOwnership';
import { withFinishedDate, withReadingStatus } from '../reading/bookReadingState';
import { withCustomReadingStatus } from '../reading/customReadingStatuses';
import { localDateKey } from '../reading/sessionAnalytics';

export interface BatchEditChanges {
  status?: ReadingStatus;
  customReadingStatusId?: string | null;
  ownership?: OwnershipStatus;
  customOwnershipCategoryId?: string | null;
  format?: Format;
  priority?: Priority;
  rating?: number | null;
  spiceLevel?: number | null;
  dateStarted?: string | null;
  dateFinished?: string | null;
  loanDueDate?: string | null;
  addTag?: string;
  removeTag?: string;
  addCollection?: string;
  removeCollection?: string;
  seriesName?: string | null;
}

/** Apply only the reader's selected fields; metadata changes never replay reading. */
export function applyBatchBookChanges(book: UserBookRecord, changes: BatchEditChanges, today = localDateKey()): UserBookRecord {
  let updated: UserBookRecord = { ...book };
  if (changes.format) updated.editions = updated.editions.map((edition) =>
    edition.id === updated.activeEditionId ? { ...edition, format: changes.format! } : edition);

  const clearsFinishedDate = changes.dateFinished !== undefined && !changes.dateFinished;
  if (clearsFinishedDate) updated = withFinishedDate(updated, undefined);
  if (typeof changes.dateFinished === 'string' && changes.dateFinished) {
    updated = withFinishedDate(updated, changes.dateFinished);
  } else {
    const statusChanged = changes.status !== undefined && (
      changes.status !== book.status
      || (changes.status === 'custom' && changes.customReadingStatusId !== book.customReadingStatusId)
    );
    if (changes.status && statusChanged) {
      // Explicitly clearing the date while marking Finished means an undated
      // completion. It is never evidence of a new read completed today.
      if (changes.status === 'finished' && clearsFinishedDate) {
        updated = { ...updated, status: 'finished', customReadingStatusId: undefined, progressPercentage: 100 };
      } else {
        updated = changes.status === 'custom' && changes.customReadingStatusId
          ? withCustomReadingStatus(updated, changes.customReadingStatusId)
          : withReadingStatus(updated, changes.status, today);
      }
    }
  }

  if (changes.ownership) updated = withBookOwnership(updated, changes.ownership,
    changes.ownership === 'custom' ? changes.customOwnershipCategoryId ?? undefined : undefined);
  if (changes.priority) updated.priority = changes.priority;
  if (changes.rating !== undefined) updated.rating = changes.rating ?? undefined;
  if (changes.spiceLevel !== undefined) updated.spiceLevel = changes.spiceLevel ?? undefined;
  if (changes.dateStarted !== undefined) updated.dateStarted = changes.dateStarted ?? undefined;
  if (changes.loanDueDate !== undefined && (changes.loanDueDate || updated.libraryLoan)) {
    updated.libraryLoan = { ...updated.libraryLoan, dueDate: changes.loanDueDate || undefined };
  }
  if (changes.seriesName !== undefined) {
    const name = changes.seriesName?.trim() || undefined;
    updated.work = {
      ...updated.work,
      seriesName: name,
      seriesOrder: name && name === updated.work.seriesName?.trim() ? updated.work.seriesOrder : undefined,
    };
  }
  if (changes.addTag && !updated.privateTags.includes(changes.addTag)) updated.privateTags = [...updated.privateTags, changes.addTag];
  if (changes.removeTag) updated.privateTags = updated.privateTags.filter((tag) => tag.toLowerCase() !== changes.removeTag!.toLowerCase());
  if (changes.addCollection && !updated.collections.includes(changes.addCollection)) updated.collections = [...updated.collections, changes.addCollection];
  if (changes.removeCollection) updated.collections = updated.collections.filter((collection) => collection.toLowerCase() !== changes.removeCollection!.toLowerCase());
  return updated;
}

export function applyBatchLibraryChanges(
  books: UserBookRecord[], selectedBookIds: readonly string[], changes: BatchEditChanges, today = localDateKey(),
): UserBookRecord[] {
  const selected = new Set(selectedBookIds);
  return books.map((book) => selected.has(book.id) ? applyBatchBookChanges(book, changes, today) : book);
}
