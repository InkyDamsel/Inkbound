import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import { BookshelfThroughTimeScreen } from '../../src/components/BookshelfThroughTimeScreen';
import { ReadingActivityOverview } from '../../src/components/ReadingActivityOverview';
import { configureRuntimeStorage } from '../../src/platform/runtimeStorage';
import { configureRuntimeMedia } from '../../src/platform/runtimeMedia';
import { isFirebaseConfigured } from '../../src/lib/firebase';
import type { UserBookRecord, ReadingSession, Format } from '../../src/types';

if (!import.meta.env.DEV || isFirebaseConfigured) throw new Error('Visual fixtures require a development server with Firebase configuration disabled.');

// No actual library, account, localStorage or network-provider access.
const prefs = new Map<string, string>();
configureRuntimeStorage({
  getItem: key => prefs.get(key) ?? null,
  setItem: (key, value) => { prefs.set(key, value); },
  removeItem: key => { prefs.delete(key); },
  getAllKeys: () => [...prefs.keys()],
});
configureRuntimeMedia({
  async fetchDataUrl(url) {
    if (url.startsWith('data:image/')) return url;
    if (!url.startsWith('/assets/')) throw new Error('Fixture media is restricted to synthetic covers and bundled art.');
    const response = await fetch(url);
    if (!response.ok) throw new Error('Bundled art unavailable.');
    const blob = await response.blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  },
});

const colors = ['#76516d', '#235873', '#78613b', '#365b4c', '#594472', '#a66a50', '#43556d'];
const cover = (n: number, format: Format) => {
  const w = 160, h = format === 'audiobook' ? 160 : 240;
  const color = colors[n % colors.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${color}"/><rect x="9" y="9" width="${w-18}" height="${h-18}" rx="4" fill="none" stroke="#e4cda3" stroke-width="2"/><circle cx="80" cy="42" r="15" fill="none" stroke="#e4cda3"/><text x="80" y="86" text-anchor="middle" fill="#fff4d9" font-family="Georgia" font-size="19">STORY</text><text x="80" y="113" text-anchor="middle" fill="#fff4d9" font-family="Georgia" font-size="24">${n+1}</text><path d="M38 ${h-26} H122" stroke="#e4cda3"/><text x="80" y="${h-34}" text-anchor="middle" fill="#fff4d9" font-family="Georgia" font-size="10">INKBOUND</text></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
};
const formats: Format[] = ['hardcover', 'paperback', 'ebook', 'audiobook'];
const makeBook = (n: number, year = '2026'): UserBookRecord => {
  const format = formats[n % formats.length];
  const id = `fixture-${year}-${n}`;
  const month = String(n % 12 + 1).padStart(2, '0');
  const date = `${year}-${month}-15`;
  return {
    id, work: { id, title: `Story ${n+1}`, author: 'Fixture Author', summary: '', genres: [], publicationYear: 2025 },
    activeEditionId: id + '-edition',
    editions: [{ id: id + '-edition', format, pageCount: format === 'audiobook' ? undefined : 300,
      audiobookDurationMins: format === 'audiobook' ? 420 : undefined, coverGradient: '',
      coverUrl: n === 5 ? undefined : cover(n, format) }],
    status: 'finished', ownership: 'owned', progressPages: 300, progressMinutes: format === 'audiobook' ? 420 : 0,
    progressPercentage: 100, privateTags: [], priority: 'medium', moods: [], collections: [],
    dateAdded: `${year}-01-01`, dateFinished: date, rating: n % 3 === 0 ? 5 : undefined,
    ...(n === 0 ? { readingCompletions: [{ id: id+'-first', date: `${year}-01-01` }, { id: id+'-second', date: `${year}-01-15` }], rereadCount: 1 } : {}),
  };
};

const calendarBooks = Array.from({ length: 12 }, (_, n) => makeBook(n));
const sessions: ReadingSession[] = [1, 2, 3, 5, 8].flatMap((count, index) =>
  calendarBooks.slice(0, count).map((book, n) => ({
    id: `fixture-session-${index}-${n}`, bookId: book.id, date: `2026-12-${String(index + 1).padStart(2, '0')}`,
    startTime: '18:00', endTime: '18:15', durationMinutes: 15, startPage: 0, endPage: 10, pagesRead: 10,
    activitySource: 'manual-session' as const,
  })));

function Fixtures() {
  const [mode, setMode] = useState<'shelf'|'calendar'>('shelf');
  const [size, setSize] = useState(24);
  const [selected, setSelected] = useState('');
  const books = React.useMemo(() => [...Array.from({ length: size }, (_, n) => makeBook(n)), ...Array.from({ length: 3 }, (_, n) => makeBook(n, '2024'))], [size]);
  const selectBook = (book: UserBookRecord) => setSelected(book.work.title);
  return <main className="min-h-screen p-3 sm:p-6" style={{ background: 'var(--ink-surface)', color: 'var(--ink-ivory)' }}>
    <header className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-[var(--ink-border)] p-3">
      <strong>Development-only fixtures · no personal library</strong>
      <button className="quiet-shelf-secondary-action" onClick={() => setMode('shelf')}>Bookshelf</button>
      <button className="quiet-shelf-secondary-action" onClick={() => setMode('calendar')}>Calendar</button>
      {mode === 'shelf' && <label>2026 titles <select aria-label="Fixture size" className="rounded border bg-[var(--ink-surface)] p-2" value={size} onChange={event => setSize(Number(event.target.value))}>
        {[0,1,24,100,500,900,905].map(n => <option key={n} value={n}>{n}</option>)}
      </select></label>}
      {selected && <span role="status">Selected: {selected}</span>}
    </header>
    {mode === 'shelf' ? <BookshelfThroughTimeScreen books={books} sessions={[]} onSelectBook={selectBook} />
      : <ReadingActivityOverview books={calendarBooks} sessions={sessions} onSelectBook={selectBook} />}
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixtures />);
