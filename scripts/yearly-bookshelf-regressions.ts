import assert from 'node:assert/strict';
import type { UserBookRecord } from '../src/types';
import { yearlyShelfYears, yearlyShelfSnapshot, yearlyShelfExportParts, yearlyShelfCanvasLayout, fitShelfCover } from '../src/features/reading/yearlyBookshelf';

const book = (id: string, overrides: Partial<UserBookRecord> = {}): UserBookRecord => ({
  id, work: { id, title: id, author: 'Fixture Author', summary: '', genres: [], publicationYear: 2025 },
  activeEditionId: 'edition', editions: [{ id: 'edition', format: 'paperback', pageCount: 300, coverGradient: '' }],
  status: 'finished', ownership: 'owned', progressPages: 300, progressMinutes: 0, progressPercentage: 100,
  privateTags: [], priority: 'medium', moods: [], collections: [], dateAdded: '2025-01-01', dateFinished: '2026-01-01', ...overrides,
});
const reread = book('reread', { dateFinished: '2026-12-31', rereadCount: 9, readingCompletions: [
  { id: 'a', date: '2024-12-31' }, { id: 'b', date: '2026-01-01' }, { id: 'c', date: '2026-12-31' },
] });
const audio = book('audio', { editions: [{ id: 'edition', format: 'audiobook', coverGradient: '' }] });
const ebook = book('ebook', { editions: [{ id: 'edition', format: 'ebook', coverGradient: '' }] });
const inProgress = book('in-progress-reread', { status: 'currently-reading', dateFinished: undefined, readingCompletions: [{ id: 'd', date: '2026-05-01' }] });
const unfinished = book('unfinished', { status: 'currently-reading', dateFinished: '2026-02-01' });
const reference = book('catalog-only', { status: 'tbr', dateFinished: undefined, collections: ['Reference'] });
const malformed = book('invalid', { dateFinished: '2026-02-30' });
const future = book('future', { dateFinished: '2027-01-01' });
const imported = book('imported', { sourceOfImport: 'Library import', dateFinished: '2026-08-01' });
const books = [reread, audio, ebook, inProgress, unfinished, reference, malformed, future, imported];
const before = JSON.stringify(books);
const annual = yearlyShelfSnapshot(books, '2026');
assert.deepEqual(annual.entries.map(e => e.book.id), ['audio', 'ebook', 'reread', 'in-progress-reread', 'imported']);
assert.equal(annual.totalReads, 6);
assert.equal(annual.entries.find(e => e.book.id === 'reread')?.count, 2);
assert.equal(yearlyShelfSnapshot(books, '2024').totalReads, 1);
assert.equal(yearlyShelfSnapshot(books, '2025').totalReads, 0);
assert.equal(yearlyShelfSnapshot(books, '2027').totalReads, 1);
assert.ok(yearlyShelfYears(books, '2026').includes('2025'));
assert.equal(JSON.stringify(books), before);
for (let n = 1; n <= 900; n++) {
  const plan = yearlyShelfCanvasLayout(n);
  assert.ok(plan.columns * plan.rows >= n);
  assert.ok(plan.width <= 4096 && plan.height <= 4096 && plan.width * plan.height <= 12_000_000);
  assert.ok(plan.slotWidth >= 121 && plan.rowHeight === 225 && plan.scale > 0);
  assert.ok(plan.width <= plan.logicalWidth && plan.height <= plan.logicalHeight);
}
const monthlyGeometry = yearlyShelfCanvasLayout(24);
assert.equal(monthlyGeometry.columns, 12);
assert.equal(monthlyGeometry.rows, 3);
assert.equal(monthlyGeometry.width, 1600);
assert.equal(monthlyGeometry.height, 235 + 3 * 225 + 145);
assert.equal(yearlyShelfCanvasLayout(24, false).height, 235 + 3 * 225 + 55);
assert.equal(monthlyGeometry.scale, 1);
for (const size of [0, 1, 100, 500, 900, 901, 2200]) {
  const list = Array.from({ length: size }, (_, i) => i);
  for (const mode of ['pages', 'full'] as const) {
    const parts = yearlyShelfExportParts(list, mode);
    assert.deepEqual(parts.flat(), list);
    assert.ok(parts.every(part => part.length > 0 && part.length <= (mode === 'pages' ? 120 : 900)));
    if (parts.length) assert.ok(Math.max(...parts.map(part => part.length)) - Math.min(...parts.map(part => part.length)) <= 1);
  }
}
const fiveHundred = Array.from({ length: 500 }, (_, i) => i);
assert.deepEqual(yearlyShelfExportParts(fiveHundred).map(part => part.length), [100, 100, 100, 100, 100]);
assert.deepEqual(yearlyShelfExportParts(fiveHundred, 'full').map(part => part.length), [500]);
const nineHundredFive = Array.from({ length: 905 }, (_, i) => i);
assert.deepEqual(yearlyShelfExportParts(nineHundredFive, 'full').map(part => part.length), [453, 452]);
assert.deepEqual(yearlyShelfExportParts(nineHundredFive).map(part => part.length), [114, 113, 113, 113, 113, 113, 113, 113]);
for (let n = 1; n <= 120; n++) {
  const plan = yearlyShelfCanvasLayout(n, true, 'pages');
  assert.equal(plan.columns, 12);
  assert.equal(plan.width, 1600);
  assert.equal(plan.scale, 1);
  assert.ok(plan.rows * plan.columns >= n && plan.height <= 4096);
}
assert.deepEqual(fitShelfCover(600, 900, 100, 120), { width: 80, height: 120 });
assert.deepEqual(fitShelfCover(600, 600, 100, 120), { width: 100, height: 100 });
assert.deepEqual(fitShelfCover(900, 600, 120, 100), { width: 120, height: 80 });
console.log('Yearly bookshelf canonical history, reread, format and export layout regressions passed.');
