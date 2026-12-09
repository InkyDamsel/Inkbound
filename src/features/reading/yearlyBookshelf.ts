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

// Preserve the full-shelf option, but default to more readable shareable
// pages for larger collections. Both modes balance the parts, avoiding a
// nearly empty final image. Neither mode discards or duplicates any title.
export const YEARLY_EXPORT_PART_SIZE = 900;
export const YEARLY_SHAREABLE_PART_SIZE = 120;
export type YearlyShelfExportMode = 'pages' | 'full';

export function yearlyShelfExportParts<T>(entries: readonly T[], mode: YearlyShelfExportMode = 'pages'): T[][] {
  const limit = mode === 'full' ? YEARLY_EXPORT_PART_SIZE : YEARLY_SHAREABLE_PART_SIZE;
  const partCount = Math.ceil(entries.length / limit);
  if (partCount === 0) return [];
  const baseSize = Math.floor(entries.length / partCount);
  const remainder = entries.length % partCount;
  let start = 0;
  return Array.from({ length: partCount }, (_, index) => {
    const end = start + baseSize + (index < remainder ? 1 : 0);
    const part = entries.slice(start, end);
    start = end;
    return part;
  });
}

/** Same logical shelf geometry as Monthly. Increase columns for larger
 * collections, then scale the entire composition uniformly to bound memory. */
export function yearlyShelfCanvasLayout(count: number, showStats = true, mode: YearlyShelfExportMode = 'full') {
  if (!Number.isInteger(count) || count < 1 || count > YEARLY_EXPORT_PART_SIZE) throw new RangeError('Invalid yearly shelf image size.');
  const columns = mode === 'pages' ? 12 : Math.min(40, Math.max(12, Math.ceil(Math.sqrt(count * 1.8))));
  const rows = Math.max(3, Math.ceil(count / columns));
  const slotWidth = 1456 / 12, rowHeight = 225;
  const margin = 72, header = 235, footer = showStats ? 145 : 55;
  const logicalWidth = Math.round(margin * 2 + columns * slotWidth);
  const logicalHeight = header + rows * rowHeight + footer;
  const scale = Math.min(1, 4096 / logicalWidth, 4096 / logicalHeight, Math.sqrt(12_000_000 / (logicalWidth * logicalHeight)));
  return { columns, rows, slotWidth: (logicalWidth - margin * 2) / columns, rowHeight, margin, header, footer,
    logicalWidth, logicalHeight, scale, width: Math.floor(logicalWidth * scale), height: Math.floor(logicalHeight * scale) };
}

export function fitShelfCover(imageWidth: number, imageHeight: number, boxWidth: number, boxHeight: number) {
  const scale = Math.min(boxWidth / imageWidth, boxHeight / imageHeight);
  return { width: imageWidth * scale, height: imageHeight * scale };
}
