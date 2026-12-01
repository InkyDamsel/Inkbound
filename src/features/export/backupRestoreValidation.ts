import type { ReadingSession, UserBookRecord } from '../../types';
import type { InkboundExportPreferences } from './libraryExport';
import type { SeriesOverrides } from '../series/seriesOverrides';

/** Validation is read-only. Never mutate persistent state while parsing an untrusted backup. */
export interface ValidatedInkboundBackup {
  schemaVersion: 3;
  app: 'Inkbound';
  exportDate: string;
  books: UserBookRecord[];
  sessions: ReadingSession[];
  preferences: InkboundExportPreferences;
  seriesOrganization: { overrides: SeriesOverrides };
  ownershipOrganization: { customCategories: unknown[] };
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

function uniqueIds(items: unknown[], label: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (!record(item) || !nonempty(item.id)) throw new Error(`Invalid ${label} record ID.`);
    if (seen.has(item.id)) throw new Error(`Duplicate ${label} ID: ${item.id}`);
    seen.add(item.id);
  }
}

/** Parse schema v3 without coercing IDs, dates, progress, or reader-owned fields. */
export function parseInkboundBackup(json: string): ValidatedInkboundBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('The selected file is not valid JSON. No data was changed.');
  }
  if (!record(parsed) || parsed.app !== 'Inkbound' || parsed.schemaVersion !== 3) {
    throw new Error('Unsupported Inkbound backup. Expected schema version 3. No data was changed.');
  }
  if (!nonempty(parsed.exportDate) || !Number.isFinite(Date.parse(parsed.exportDate))) {
    throw new Error('Backup export date is missing or invalid.');
  }
  if (!Array.isArray(parsed.books) || !Array.isArray(parsed.sessions)) {
    throw new Error('Backup books or sessions are missing.');
  }
  uniqueIds(parsed.books, 'book');
  uniqueIds(parsed.sessions, 'session');
  for (const book of parsed.books) {
    if (!record(book) || !record(book.work) || !nonempty(book.work.title) ||
        !Array.isArray(book.editions) || !Array.isArray(book.collections) ||
        !Array.isArray(book.privateTags)) {
      throw new Error('Backup contains an incomplete book record.');
    }
    uniqueIds(book.editions, 'edition');
  }
  const bookIds = new Set(parsed.books.map((book: { id: string }) => book.id));
  for (const session of parsed.sessions) {
    if (!record(session) || !nonempty(session.bookId) || !bookIds.has(session.bookId)) {
      throw new Error('Backup contains a session referencing a missing book.');
    }
  }
  if (!record(parsed.preferences) || !nonempty(parsed.preferences.annualGoal) ||
      !nonempty(parsed.preferences.dailyGoalMins) || !nonempty(parsed.preferences.dailyGoalPages) ||
      (parsed.preferences.theme !== 'dark' && parsed.preferences.theme !== 'light')) {
    throw new Error('Backup preferences are incomplete.');
  }
  if (!record(parsed.seriesOrganization) || !record(parsed.seriesOrganization.overrides) ||
      !record(parsed.ownershipOrganization) || !Array.isArray(parsed.ownershipOrganization.customCategories)) {
    throw new Error('Backup organization metadata is incomplete.');
  }
  return parsed as unknown as ValidatedInkboundBackup;
}
