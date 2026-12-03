import type { ReadingSession, UserBookRecord } from '../../types';
import { validateReferenceCatalog, type ReferenceCatalog } from '../collections/referenceCatalog';
import type { CollectionDefinition } from '../collections/collectionDefinitions';
import type { CustomLibraryOrders } from '../library/customLibraryOrder';
import type { CustomOwnershipCategory } from '../ownership/customOwnershipCategories';
import type { CustomReadingStatus } from '../reading/customReadingStatuses';
import type { SeriesOverrides } from '../series/seriesOverrides';
import type { InkboundExportPreferences } from './libraryExport';

export const MAX_BACKUP_FILE_BYTES = 100 * 1024 * 1024;

/** Validation never normalizes reader data or writes to runtime storage. */
export interface ValidatedInkboundBackup {
  schemaVersion: 3;
  app: 'Inkbound';
  exportDate: string;
  books: UserBookRecord[];
  sessions: ReadingSession[];
  preferences: InkboundExportPreferences;
  seriesOrganization: { overrides: SeriesOverrides };
  ownershipOrganization: { customCategories: CustomOwnershipCategory[] };
  /** Older schema-v3 exports did not include these definitions. */
  readingOrganization?: { customStatuses: CustomReadingStatus[] };
  collectionOrganization?: { definitions: CollectionDefinition[]; customOrders: CustomLibraryOrders };
  referenceCatalog?: ReferenceCatalog;
}

export type BackupRestoreMode = 'merge' | 'replace';
type JsonRecord = Record<string, unknown>;

const record = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function invalid(path: string, requirement: string): never {
  throw new Error(`Invalid backup: ${path} ${requirement}. No data was changed.`);
}

function requireRecord(value: unknown, path: string): asserts value is JsonRecord {
  if (!record(value)) invalid(path, 'must be an object');
}

function requireString(value: unknown, path: string, nonempty = false): asserts value is string {
  if (typeof value !== 'string' || (nonempty && !value.trim())) {
    invalid(path, nonempty ? 'must contain text' : 'must be text');
  }
}

function requireArray(value: unknown, path: string): asserts value is unknown[] {
  if (!Array.isArray(value)) invalid(path, 'must be a list');
}

function requireStrings(value: unknown, path: string): asserts value is string[] {
  requireArray(value, path);
  value.forEach((item, index) => requireString(item, `${path}[${index}]`));
}

function requireNumber(value: unknown, path: string, min = -Infinity, max = Infinity) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    invalid(path, 'must be a finite number in the supported range');
  }
}

function requireChoice(value: unknown, path: string, choices: readonly string[]) {
  if (typeof value !== 'string' || !choices.includes(value)) invalid(path, 'has an unsupported value');
}

function optionalStrings(value: JsonRecord, names: readonly string[], path: string) {
  for (const name of names) if (value[name] !== undefined) requireString(value[name], `${path}.${name}`);
}

function optionalNumbers(value: JsonRecord, names: readonly string[], path: string, min = 0, max = Infinity) {
  for (const name of names) if (value[name] !== undefined) requireNumber(value[name], `${path}.${name}`, min, max);
}

function optionalBooleans(value: JsonRecord, names: readonly string[], path: string) {
  for (const name of names) {
    if (value[name] !== undefined && typeof value[name] !== 'boolean') invalid(`${path}.${name}`, 'must be true or false');
  }
}

function validCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function requireDate(value: unknown, path: string, allowEmpty = false, allowTimestamp = false) {
  requireString(value, path);
  if (allowEmpty && value === '') return;
  if (validCalendarDate(value)) return;
  if (allowTimestamp && /^\d{4}-\d{2}-\d{2}T/.test(value)
      && validCalendarDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value))) return;
  invalid(path, 'must contain a valid date');
}

function optionalDates(value: JsonRecord, names: readonly string[], path: string) {
  for (const name of names) if (value[name] !== undefined) requireDate(value[name], `${path}.${name}`, true, true);
}

function requireUniqueIds(value: unknown, path: string): asserts value is JsonRecord[] {
  requireArray(value, path);
  const seen = new Set<string>();
  value.forEach((item, index) => {
    requireRecord(item, `${path}[${index}]`);
    requireString(item.id, `${path}[${index}].id`, true);
    if (seen.has(item.id)) invalid(path, `contains duplicate ID ${item.id}`);
    seen.add(item.id);
  });
}

/** JSON can contain prototype keys or numeric overflow even when parsing succeeds. */
function validateJsonValues(value: unknown) {
  const pending: unknown[] = [value];
  while (pending.length) {
    const next = pending.pop();
    if (typeof next === 'number' && !Number.isFinite(next)) invalid('number', 'must be finite');
    if (Array.isArray(next)) {
      for (const item of next) pending.push(item);
    } else if (record(next)) {
      for (const [key, child] of Object.entries(next)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') invalid(key, 'is not a supported object key');
        pending.push(child);
      }
    }
  }
}

function validateBook(book: JsonRecord, path: string) {
  requireRecord(book.work, `${path}.work`);
  const work = book.work;
  requireString(work.id, `${path}.work.id`, true);
  requireString(work.title, `${path}.work.title`, true);
  requireString(work.author, `${path}.work.author`);
  requireString(work.summary, `${path}.work.summary`);
  requireStrings(work.genres, `${path}.work.genres`);
  requireNumber(work.publicationYear, `${path}.work.publicationYear`);
  optionalStrings(work, ['subtitle', 'publisherSummary', 'personalSummary', 'seriesName', 'originalLanguage', 'externalWorkId'], `${path}.work`);
  optionalNumbers(work, ['seriesOrder'], `${path}.work`, -Infinity);
  for (const name of ['tropes', 'contentWarnings']) if (work[name] !== undefined) requireStrings(work[name], `${path}.work.${name}`);
  if (work.materialType !== undefined) requireChoice(work.materialType, `${path}.work.materialType`, ['book', 'manga', 'comic', 'graphic-novel', 'magazine', 'light-novel', 'novella', 'short-story', 'anthology']);

  requireUniqueIds(book.editions, `${path}.editions`);
  requireString(book.activeEditionId, `${path}.activeEditionId`, true);
  if (!book.editions.some((edition) => edition.id === book.activeEditionId)) invalid(`${path}.activeEditionId`, 'does not identify one of this book’s editions');
  book.editions.forEach((edition, index) => {
    const editionPath = `${path}.editions[${index}]`;
    requireChoice(edition.format, `${editionPath}.format`, ['hardcover', 'paperback', 'ebook', 'audiobook']);
    requireString(edition.coverGradient, `${editionPath}.coverGradient`);
    optionalStrings(edition, ['isbn', 'isbn10', 'isbn13', 'asin', 'lccn', 'narrator', 'publisher', 'publicationDate', 'coverIcon', 'coverUrl', 'language', 'editionName', 'binding', 'externalEditionId'], editionPath);
    optionalNumbers(edition, ['pageCount', 'audiobookDurationMins'], editionPath);
    optionalDates(edition, ['manualCoverUpdatedAt'], editionPath);
    if (edition.specialFeatures !== undefined) requireStrings(edition.specialFeatures, `${editionPath}.specialFeatures`);
    if (edition.externalSource !== undefined) requireChoice(edition.externalSource, `${editionPath}.externalSource`, ['google-books', 'open-library', 'hardcover', 'penguin-random-house', 'inkbound-catalog', 'manual', 'import']);
  });

  requireChoice(book.status, `${path}.status`, ['currently-reading', 'tbr', 'finished', 'custom', 'paused', 'dnf', 'wishlist']);
  requireChoice(book.ownership, `${path}.ownership`, ['owned', 'borrowed-library', 'borrowed-person', 'subscription', 'wishlist', 'custom', 'none']);
  requireChoice(book.priority, `${path}.priority`, ['top', 'high', 'medium', 'low']);
  requireNumber(book.progressPages, `${path}.progressPages`, 0);
  requireNumber(book.progressMinutes, `${path}.progressMinutes`, 0);
  requireNumber(book.progressPercentage, `${path}.progressPercentage`, 0, 100);
  for (const name of ['privateTags', 'moods', 'collections']) requireStrings(book[name], `${path}.${name}`);
  if (book.removedEditionIds !== undefined) requireStrings(book.removedEditionIds, `${path}.removedEditionIds`);
  optionalStrings(book, ['customReadingStatusId', 'customOwnershipCategoryId', 'review', 'personalNotes', 'whyIAddedThis', 'sourceOfImport'], path);
  optionalNumbers(book, ['rating', 'spiceLevel'], path, 0, 5);
  optionalNumbers(book, ['rereadCount'], path);
  if (book.rereadCount !== undefined && !Number.isInteger(book.rereadCount)) invalid(`${path}.rereadCount`, 'must be a whole number');
  optionalBooleans(book, ['importMetadataVerified', 'importMetadataReviewNeeded', 'importFinishedDateProvided'], path);
  if (book.subscriptionService !== undefined) requireChoice(book.subscriptionService, `${path}.subscriptionService`, ['kindle-unlimited', 'audible-plus', 'everand', 'kobo-plus', 'libby', 'hoopla', 'other']);
  // Book Details permits clearing Date Added; an exported blank is still saved
  // reader data, not permission to synthesize today's date during restoration.
  requireDate(book.dateAdded, `${path}.dateAdded`, true, true);
  optionalDates(book, ['dateAddedAt', 'dateStarted', 'dateFinished', 'lastSessionDate', 'lastProgressUpdatedAt', 'finishByDate', 'backupRestoredAt'], path);
  if (book.libraryLoan !== undefined) {
    requireRecord(book.libraryLoan, `${path}.libraryLoan`);
    optionalDates(book.libraryLoan, ['borrowedDate', 'dueDate'], `${path}.libraryLoan`);
  }
  if (book.favoriteQuotes !== undefined) {
    requireUniqueIds(book.favoriteQuotes, `${path}.favoriteQuotes`);
    book.favoriteQuotes.forEach((quote, index) => {
      const quotePath = `${path}.favoriteQuotes[${index}]`;
      requireString(quote.quote, `${quotePath}.quote`);
      optionalStrings(quote, ['pageOrChapter', 'note'], quotePath);
      optionalBooleans(quote, ['isFavorite'], quotePath);
    });
  }
  if (book.readingCompletions !== undefined) {
    requireUniqueIds(book.readingCompletions, `${path}.readingCompletions`);
    book.readingCompletions.forEach((completion, index) => {
      const completionPath = `${path}.readingCompletions[${index}]`;
      requireDate(completion.date, `${completionPath}.date`, false, true);
      if (completion.source !== undefined) requireChoice(completion.source, `${completionPath}.source`, ['tracked', 'manual', 'import', 'legacy-finish']);
    });
  }
}

function validateSession(session: JsonRecord, path: string, bookIds: Set<string>) {
  requireString(session.bookId, `${path}.bookId`, true);
  if (!bookIds.has(session.bookId)) invalid(`${path}.bookId`, 'references a missing book');
  // Historical activity can refer to an edition later removed from the book.
  // Keep that identity intact: never rebind it to today's active edition.
  if (session.editionId !== undefined) requireString(session.editionId, `${path}.editionId`, true);
  optionalStrings(session, ['activityKey', 'notes', 'mood', 'location'], path);
  optionalDates(session, ['backupRestoredAt'], path);
  requireDate(session.date, `${path}.date`);
  for (const name of ['startTime', 'endTime']) {
    requireString(session[name], `${path}.${name}`);
    if (session[name] !== '' && !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(session[name] as string)) invalid(`${path}.${name}`, 'must be a time in 24-hour format');
  }
  requireNumber(session.durationMinutes, `${path}.durationMinutes`, 0);
  optionalNumbers(session, ['startPage', 'endPage', 'pagesRead', 'startTimestampSec', 'endTimestampSec', 'minutesListened'], path);
  if (session.listeningSpeed !== undefined) requireNumber(session.listeningSpeed, `${path}.listeningSpeed`, Number.MIN_VALUE);
  if (session.activitySource !== undefined) requireChoice(session.activitySource, `${path}.activitySource`, ['timer', 'manual-session', 'progress-confirmation']);
}

function validateDefinitions(value: unknown, path: string) {
  requireUniqueIds(value, path);
  value.forEach((item, index) => {
    requireString(item.name, `${path}[${index}].name`, true);
    requireDate(item.createdAt, `${path}[${index}].createdAt`, false, true);
  });
}

function validateCollectionOrganization(value: unknown) {
  const path = 'collectionOrganization';
  requireRecord(value, path);
  requireUniqueIds(value.definitions, `${path}.definitions`);
  value.definitions.forEach((collection, index) => {
    const collectionPath = `${path}.definitions[${index}]`;
    requireString(collection.name, `${collectionPath}.name`, true);
    requireString(collection.description, `${collectionPath}.description`);
    requireString(collection.accent, `${collectionPath}.accent`);
    requireDate(collection.createdAt, `${collectionPath}.createdAt`, false, true);
    optionalStrings(collection, ['emoji', 'bannerUrl', 'coverBookId'], collectionPath);
    optionalDates(collection, ['updatedAt'], collectionPath);
    optionalNumbers(collection, ['sortOrder'], collectionPath, -Infinity);
    optionalBooleans(collection, ['referenceOnly'], collectionPath);
    if (collection.referenceAppearance !== undefined) {
      requireRecord(collection.referenceAppearance, `${collectionPath}.referenceAppearance`);
      requireString(collection.referenceAppearance.name, `${collectionPath}.referenceAppearance.name`, true);
      requireString(collection.referenceAppearance.description, `${collectionPath}.referenceAppearance.description`);
      requireString(collection.referenceAppearance.bannerUrl, `${collectionPath}.referenceAppearance.bannerUrl`);
    }
    if (collection.kind !== undefined) requireChoice(collection.kind, `${collectionPath}.kind`, ['manual', 'smart']);
    if (collection.matchMode !== undefined) requireChoice(collection.matchMode, `${collectionPath}.matchMode`, ['all', 'any']);
    if (collection.rule !== undefined) {
      requireRecord(collection.rule, `${collectionPath}.rule`);
      requireChoice(collection.rule.field, `${collectionPath}.rule.field`, ['status', 'format', 'rating', 'tag', 'author', 'title', 'year']);
      requireString(collection.rule.value, `${collectionPath}.rule.value`);
    }
    if (collection.rules !== undefined) {
      requireUniqueIds(collection.rules, `${collectionPath}.rules`);
      collection.rules.forEach((rule, ruleIndex) => {
        const rulePath = `${collectionPath}.rules[${ruleIndex}]`;
        requireChoice(rule.field, `${rulePath}.field`, ['title', 'author', 'series', 'genre', 'tag', 'status', 'format', 'ownership', 'priority', 'rating', 'year', 'page-count', 'progress']);
        requireChoice(rule.operator, `${rulePath}.operator`, ['contains', 'not-contains', 'equals', 'not-equals', 'at-least', 'at-most']);
        requireString(rule.value, `${rulePath}.value`);
      });
    }
  });
  requireRecord(value.customOrders, `${path}.customOrders`);
  for (const [context, ids] of Object.entries(value.customOrders)) {
    requireStrings(ids, `${path}.customOrders.${context}`);
    // Absent IDs retain their saved positions. Absence never deletes metadata.
  }
}

/** Parse schema v3 without changing IDs, dates, progress, rereads or other saved fields. */
export function parseInkboundBackup(json: string): ValidatedInkboundBackup {
  if (new TextEncoder().encode(json).byteLength > MAX_BACKUP_FILE_BYTES) {
    throw new Error('This backup exceeds the 100 MiB file limit. No data was changed.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('The selected file is not valid JSON. No data was changed.');
  }
  if (!record(parsed) || parsed.app !== 'Inkbound' || parsed.schemaVersion !== 3) {
    throw new Error('Unsupported Inkbound backup. Expected schema version 3. No data was changed.');
  }
  validateJsonValues(parsed);
  requireDate(parsed.exportDate, 'exportDate', false, true);
  requireUniqueIds(parsed.books, 'books');
  requireUniqueIds(parsed.sessions, 'sessions');
  parsed.books.forEach((book, index) => validateBook(book, `books[${index}]`));
  const bookIds = new Set(parsed.books.map((book) => book.id as string));
  parsed.sessions.forEach((session, index) => validateSession(session, `sessions[${index}]`, bookIds));

  requireRecord(parsed.preferences, 'preferences');
  // Goal controls persist their text, including an empty draft. Preserve that
  // exact value; their normal readers already own fallback/range handling.
  for (const name of ['annualGoal', 'dailyGoalMins', 'dailyGoalPages']) {
    requireString(parsed.preferences[name], `preferences.${name}`);
  }
  requireChoice(parsed.preferences.theme, 'preferences.theme', ['dark', 'light']);
  requireRecord(parsed.ownershipOrganization, 'ownershipOrganization');
  validateDefinitions(parsed.ownershipOrganization.customCategories, 'ownershipOrganization.customCategories');
  requireRecord(parsed.seriesOrganization, 'seriesOrganization');
  requireRecord(parsed.seriesOrganization.overrides, 'seriesOrganization.overrides');
  const overrideIds = new Set<string>();
  for (const [key, override] of Object.entries(parsed.seriesOrganization.overrides)) {
    const path = `seriesOrganization.overrides.${key}`;
    requireRecord(override, path);
    requireString(override.id, `${path}.id`, true);
    if (overrideIds.has(override.id)) invalid(path, 'contains a duplicate series ID');
    overrideIds.add(override.id);
    requireString(override.name, `${path}.name`, true);
    requireString(override.author, `${path}.author`);
    requireDate(override.createdAt, `${path}.createdAt`, false, true);
    requireDate(override.updatedAt, `${path}.updatedAt`, false, true);
    requireArray(override.books, `${path}.books`);
    const seenBooks = new Set<string>();
    override.books.forEach((entry, index) => {
      const entryPath = `${path}.books[${index}]`;
      requireRecord(entry, entryPath);
      requireString(entry.bookId, `${entryPath}.bookId`, true);
      if (seenBooks.has(entry.bookId)) invalid(entryPath, 'contains a duplicate book ID');
      seenBooks.add(entry.bookId);
      if (entry.position !== null) requireNumber(entry.position, `${entryPath}.position`);
      optionalStrings(entry, ['label'], entryPath);
      // Series organization can retain references to books explicitly removed
      // since its last edit. Those references are data, not new library records.
    });
  }
  if (parsed.readingOrganization !== undefined) {
    requireRecord(parsed.readingOrganization, 'readingOrganization');
    validateDefinitions(parsed.readingOrganization.customStatuses, 'readingOrganization.customStatuses');
  }
  if (parsed.collectionOrganization !== undefined) validateCollectionOrganization(parsed.collectionOrganization);
  if (parsed.referenceCatalog !== undefined) validateReferenceCatalog(parsed.referenceCatalog);
  // Keep unknown optional fields, including future reader-owned metadata. No
  // object reconstruction here: a restore must not become a lossy CSV import.
  return parsed as unknown as ValidatedInkboundBackup;
}

export interface BackupRestorePlan {
  books: UserBookRecord[];
  sessions: ReadingSession[];
  deletedBooks: UserBookRecord[];
  deletedSessions: ReadingSession[];
  summary: {
    addedBooks: number;
    replacedBooks: number;
    keptBooks: number;
    removedBooks: number;
    addedSessions: number;
    replacedSessions: number;
    keptSessions: number;
    removedSessions: number;
  };
  warnings: string[];
}

/** Pure preview. Only an explicitly selected replacement can enumerate deletions. */
export function planBackupRestore(
  backup: ValidatedInkboundBackup,
  currentBooks: UserBookRecord[],
  currentSessions: ReadingSession[],
  mode: BackupRestoreMode,
): BackupRestorePlan {
  if (mode !== 'merge' && mode !== 'replace') throw new Error('Choose merge or replace before restoring a backup.');
  const bookIds = new Set(backup.books.map((book) => book.id));
  const sessionIds = new Set(backup.sessions.map((session) => session.id));
  const currentBooksById = new Map(currentBooks.map((book) => [book.id, book]));
  const currentSessionsById = new Map(currentSessions.map((session) => [session.id, session]));
  const addedBooks = backup.books.filter((book) => !currentBooksById.has(book.id));
  const addedSessions = backup.sessions.filter((session) => !currentSessionsById.has(session.id));
  const conflictingBooks = backup.books.filter((book) => currentBooksById.has(book.id)
    && JSON.stringify(currentBooksById.get(book.id)) !== JSON.stringify(book));
  const conflictingSessions = backup.sessions.filter((session) => currentSessionsById.has(session.id)
    && JSON.stringify(currentSessionsById.get(session.id)) !== JSON.stringify(session));
  const deletedBooks = mode === 'replace' ? currentBooks.filter((book) => !bookIds.has(book.id)) : [];
  const deletedSessions = mode === 'replace' ? currentSessions.filter((session) => !sessionIds.has(session.id)) : [];
  const books = mode === 'replace' ? backup.books : [...currentBooks, ...addedBooks];
  const sessions = mode === 'replace' ? backup.sessions : [...currentSessions, ...addedSessions];
  const finalBookIds = new Set(books.map((book) => book.id));
  if (sessions.some((session) => !finalBookIds.has(session.bookId))) {
    throw new Error('The resulting library would contain a reading session with no book. No data was changed.');
  }
  const warnings: string[] = [];
  if (mode === 'merge' && (conflictingBooks.length || conflictingSessions.length)) {
    warnings.push(`Your current versions of ${conflictingBooks.length} book(s) and ${conflictingSessions.length} session(s) will be kept where the same IDs have different saved details.`);
  }
  return {
    books,
    sessions,
    deletedBooks,
    deletedSessions,
    summary: {
      addedBooks: addedBooks.length,
      replacedBooks: mode === 'replace' ? conflictingBooks.length : 0,
      keptBooks: mode === 'merge' ? currentBooks.length : backup.books.length - addedBooks.length - conflictingBooks.length,
      removedBooks: deletedBooks.length,
      addedSessions: addedSessions.length,
      replacedSessions: mode === 'replace' ? conflictingSessions.length : 0,
      keptSessions: mode === 'merge' ? currentSessions.length : backup.sessions.length - addedSessions.length - conflictingSessions.length,
      removedSessions: deletedSessions.length,
    },
    warnings,
  };
}
