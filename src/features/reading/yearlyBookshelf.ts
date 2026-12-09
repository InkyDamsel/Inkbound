import type { UserBookRecord } from '../../types';
import { getReadingCompletions, countCompletedReadsInPeriod } from './bookReadingState';
import { canonicalReadingDateKey } from './inkboundActivity';

/** A prior dated completion survives an in-progress reread. An unfinished
 * record with only a legacy finish mirror does not establish a completed read. */
function completionDates(book: UserBookRecord): string[] {
  if (book.status !== 'finished' && !book.readingCompletions?.some((entry) => Boolean(entry.date))) return [];
  return getReadingCompletions(book).flatMap((entry) => {
    const date = canonicalReadingDateKey(entry.date);
    return date ? [date] : [];
  });
}

export function yearlyShelfYears(books: readonly UserBookRecord[], currentYear: string): string[] {
  const current = Number(currentYear);
  let first = current - 5, last = current;
  for (const book of books) for (const date of completionDates(book)) {
    const year = Number(date.slice(0, 4));
    first = Math.min(first, year);
    last = Math.max(last, year);
  }
  return Array.from({ length: last - first + 1 }, (_, index) => String(last - index).padStart(4, '0'));
}

export interface YearlyShelfEntry {
  book: UserBookRecord;
  count: number;
  firstDate: string;
}

export function yearlyShelfSnapshot(books: readonly UserBookRecord[], year: string) {
  const start = `${year}-01-01`, end = `${year}-12-31`;
  const entries: YearlyShelfEntry[] = [];
  for (const book of books) {
    const dates = completionDates(book).filter((date) => date >= start && date <= end).sort();
    if (!dates.length) continue;
    entries.push({ book, count: countCompletedReadsInPeriod(book, start, end), firstDate: dates[0] });
  }
  entries.sort((a, b) => a.firstDate.localeCompare(b.firstDate) || a.book.id.localeCompare(b.book.id));
  return { entries, totalReads: entries.reduce((total, entry) => total + entry.count, 0) };
}

// Up to 900 titles per image. Above that, explicit numbered parts preserve
// every title without oversized canvases or unreadably tiny covers.
export const YEARLY_EXPORT_PART_SIZE = 900;
export function yearlyShelfExportParts<T>(entries: readonly T[]): T[][] {
  return Array.from({ length: Math.ceil(entries.length / YEARLY_EXPORT_PART_SIZE) }, (_, index) =>
    entries.slice(index * YEARLY_EXPORT_PART_SIZE, (index + 1) * YEARLY_EXPORT_PART_SIZE));
}

export function yearlyShelfCanvasLayout(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > YEARLY_EXPORT_PART_SIZE) throw new RangeError('Invalid yearly shelf image size.');
  const columns = Math.min(32, Math.max(8, Math.ceil(Math.sqrt(count * 1.2))));
  const rows = Math.max(3, Math.ceil(count / columns));
  const slotWidth = columns <= 12 ? 120 : 94;
  const rowHeight = columns <= 12 ? 172 : 124;
  const margin = 48, header = 180, footer = 84;
  return { columns, rows, slotWidth, rowHeight, margin, header, footer,
    width: margin * 2 + columns * slotWidth, height: header + rows * rowHeight + footer };
}

export function fitShelfCover(imageWidth: number, imageHeight: number, boxWidth: number, boxHeight: number) {
  const scale = Math.min(boxWidth / imageWidth, boxHeight / imageHeight);
  return { width: imageWidth * scale, height: imageHeight * scale };
}
