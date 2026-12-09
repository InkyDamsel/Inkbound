import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BusyCalendarDayCovers } from '../src/components/reading/BusyCalendarDayCovers';
import { readFileSync } from 'node:fs';

const covers = Array.from({ length: 8 }, (_, i) => ({ id: String(i), title: `Book ${i}`, url: `https://example.invalid/${i}.png` }));
for (const total of [0, 1, 2]) {
  assert.equal(renderToStaticMarkup(React.createElement(BusyCalendarDayCovers, { total, covers: covers.slice(0, total) })), '');
}
for (const total of [3, 4, 8, 125]) {
  const html = renderToStaticMarkup(React.createElement(BusyCalendarDayCovers, { total, covers }));
  assert.equal((html.match(/<img\b/g) ?? []).length, 2);
  assert.ok(html.includes(`+${total - 2}</span>`));
  assert.ok(html.includes('object-contain'));
  assert.ok(html.includes('bottom-5 top-7 hidden'));
  assert.ok(html.includes('sm:flex') && html.includes('sm:block'));
  assert.ok(!html.includes('object-cover'));
}
const fallback = renderToStaticMarkup(React.createElement(BusyCalendarDayCovers, { total: 3, covers: [{ id: 'missing', title: 'Missing cover' }, covers[1]] }));
assert.ok(fallback.includes('Missing cover'));
const screen = readFileSync('src/components/ReadingActivityOverview.tsx', 'utf8');
assert.ok(screen.includes('<ShareReadingCalendar month={visibleMonth} books={books} sessions={trackerSessions} />'));
assert.ok(screen.includes('onClick={() => setSelectedDate(date)}'));
assert.ok(screen.includes('!busyDay && visibleBooks.length > 0'));
assert.ok(screen.includes('selectedSessionBooks.map'));
assert.ok(screen.includes("busyDay ? 'sm:absolute sm:left-1 sm:top-0.5' : ''"), 'Reserve the top row only on crowded desktop cells');
assert.ok(screen.includes("busyDay ? 'max-w-[calc(100%_-_0.75rem)] truncate' : ''"), 'Keep busy-day duration inside its footer');
assert.ok(renderToStaticMarkup(React.createElement(BusyCalendarDayCovers, { total: 8, covers })).includes('max-w-[calc(100%_-_1.75rem)]'));
console.log('Interactive calendar busy-day cover preview regressions passed.');
