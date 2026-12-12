import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookHeart,
  BookOpen,
  CalendarDays,
  Clock3,
  Library,
  Play,
  Quote,
  Sparkles,
  Target,
} from 'lucide-react';
import { ReadingSession, ReadingStatus, UserBookRecord } from '../types';
import { getBookReadingState, countCompletedReadsInPeriod } from '../features/reading/bookReadingState';
import { getEffectivePagesReadForPeriod, getEffectivePageBreakdownForPeriod } from '../features/reading/readingPageTotals';
import { getAnnualReadingGoalAudit } from '../features/reading/annualReadingGoalAudit';
import { getAnnualReadingGoal, setAnnualReadingGoal } from '../features/reading/readingPreferences';
import { getSessionDurationMinutes, isRecordedReadingActivity } from '../features/reading/sessionAnalytics';
import { getReadingSessionTimestamp, sortCurrentlyReadingByRecency } from '../features/reading/readingRecency';
import { selectPrimaryCurrentlyReadingBook } from '../features/reading/primaryReadingSelection';
import { hasTrustworthyFinishedHistory } from '../features/reading/inkboundActivity';
import { BookCover } from './BookCover';
import { usePersistentState } from '../hooks/usePersistentState';
import { ACCOUNT_DATA_STORAGE_KEYS } from '../features/sync/storageKeys';

interface HomeDashboardProps {
  books: UserBookRecord[];
  sessions: ReadingSession[];
  onSelectBook: (book: UserBookRecord) => void;
  onStartSessionForBook: (book: UserBookRecord) => void;
  onUpdateStatus: (bookId: string, status: ReadingStatus) => void;
  onNavigateToTab: (tab: any) => void;
  onViewCurrentlyReading: () => void;
  onOpenAddBook: () => void;
}

const AWAKE_LUMIS_ASSET = '/assets/lumis/lumis-awake.svg';
const SLEEPING_LUMIS_ASSET = '/assets/lumis/lumis-sleeping.svg';
const RECENT_READING_WINDOW_MS = 6 * 60 * 60 * 1000;

const formatLocalBookDate = (value?: string) => {
  if (!value) return null;
  const dateOnly = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const [, yearText, monthText, dayText] = dateOnly;
    const parsed = new Date(Number(yearText), Number(monthText) - 1, Number(dayText), 12, 0, 0, 0);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toLocaleDateString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toLocaleDateString();
};

export const HomeDashboard: React.FC<HomeDashboardProps> = ({
  books,
  sessions,
  onSelectBook,
  onStartSessionForBook,
  onUpdateStatus,
  onNavigateToTab,
  onViewCurrentlyReading,
  onOpenAddBook,
}) => {
  const [dragon] = usePersistentState(ACCOUNT_DATA_STORAGE_KEYS.dragonProfile, { id: 'library-dragon', name: 'Lumis' });
  const dragonName = dragon.name?.trim() || 'Lumis';
  const now = new Date();
  const greeting = getGreeting(now.getHours());
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const monthPrefix = `${monthKey}-`;
  const monthStart = `${monthKey}-01`;
  const monthEnd = `${monthKey}-${String(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()).padStart(2, '0')}`;
  const [annualGoal, setAnnualGoalState] = useState(() => getAnnualReadingGoal());
  const [isEditingAnnualGoal, setIsEditingAnnualGoal] = useState(false);
  const [annualGoalDraft, setAnnualGoalDraft] = useState(() => String(getAnnualReadingGoal()));

  const currentlyReading = useMemo(
    () => sortCurrentlyReadingByRecency(books, sessions),
    [books, sessions],
  );
  const currentBook = selectPrimaryCurrentlyReadingBook(books, sessions) ?? null;
  const finishedBooks = books.filter(hasTrustworthyFinishedHistory);
  const annualGoalAudit = useMemo(() => getAnnualReadingGoalAudit(books, now.getFullYear()), [books, now.getFullYear()]);
  const annualCompletedReads = annualGoalAudit.completedReads;
  const monthlyCompletedReads = books.reduce((sum, book) => sum + countCompletedReadsInPeriod(book, monthStart, monthEnd), 0);
  const recentlyFinished = [...finishedBooks]
    .filter((book) => Boolean(book.dateFinished))
    .sort((a, b) => (b.dateFinished ?? '').localeCompare(a.dateFinished ?? ''))
    .slice(0, 5);

  // Reading activity includes page-only and audio-progress sessions without a timer.
  // The monthly recap already uses this canonical predicate; Home must agree.
  const monthSessions = sessions.filter((session) => session.date.startsWith(monthPrefix) && isRecordedReadingActivity(session));
  const monthMinutes = monthSessions.reduce((sum, session) => sum + getSessionDurationMinutes(session), 0);
  const monthPageTotal = getEffectivePagesReadForPeriod(books, sessions, monthStart, monthEnd);
  const monthPages = getEffectivePageBreakdownForPeriod(books, sessions, monthStart, monthEnd, monthPageTotal);
  const goalPercent = annualGoal > 0 ? Math.min(100, Math.round((annualCompletedReads / annualGoal) * 100)) : 0;

  const saveAnnualGoal = () => {
    const nextGoal = setAnnualReadingGoal(annualGoalDraft);
    setAnnualGoalState(nextGoal);
    setAnnualGoalDraft(String(nextGoal));
    setIsEditingAnnualGoal(false);
  };

  const recentMemory = useMemo(() => {
    const withQuotes = books
      .filter((book) => Boolean(book.favoriteQuotes?.length))
      .sort((a, b) => new Date(b.lastSessionDate ?? b.dateAdded).getTime() - new Date(a.lastSessionDate ?? a.dateAdded).getTime())[0];
    if (withQuotes?.favoriteQuotes?.[0]) {
      return { type: 'quote' as const, book: withQuotes, text: withQuotes.favoriteQuotes[0].quote };
    }
    const withReview = books
      .filter((book) => Boolean(book.review?.trim()))
      .sort((a, b) => new Date(b.dateFinished ?? b.dateAdded).getTime() - new Date(a.dateFinished ?? a.dateAdded).getTime())[0];
    if (withReview?.review) return { type: 'review' as const, book: withReview, text: withReview.review };
    return null;
  }, [books]);

  const recentSession = useMemo(
    () => [...sessions].filter((session) => getSessionDurationMinutes(session) > 0).sort((a, b) => getReadingSessionTimestamp(b) - getReadingSessionTimestamp(a))[0],
    [sessions],
  );
  const recentSessionTimestamp = recentSession ? getReadingSessionTimestamp(recentSession) : Number.NEGATIVE_INFINITY;
  const isAwakePose = Number.isFinite(recentSessionTimestamp)
    && recentSessionTimestamp <= Date.now()
    && Date.now() - recentSessionTimestamp <= RECENT_READING_WINDOW_MS;
  const lumisPortrait = isAwakePose
    ? { src: AWAKE_LUMIS_ASSET, alt: `${dragonName}, an alert purple library dragon resting on a book beside a candle and tea`, title: `${dragonName} is curled up by your newest book`, detail: 'Eager for your next adventure.' }
    : { src: SLEEPING_LUMIS_ASSET, alt: `${dragonName}, a sleeping purple library dragon resting on a book beside a candle and tea`, title: `${dragonName} is resting after a day of stories`, detail: "Dreaming of tomorrow's adventures." };

  return (
    <div className="space-y-8 pb-24 md:pb-12">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="inkbound-kicker">Your reading life</p>
          <h1 className="inkbound-page-title">{greeting}</h1>
          <p className="inkbound-page-copy mt-3 max-w-2xl">Welcome back. Your books, memories, and quiet reading moments are all here.</p>
        </div>
        <button type="button" onClick={onOpenAddBook} className="quiet-shelf-primary-action w-full justify-center sm:w-auto"><BookOpen className="h-4 w-4" /> Add a book</button>
      </header>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(320px,0.55fr)]">
        <ContinueReadingCard book={currentBook} onSelectBook={onSelectBook} onStartSessionForBook={onStartSessionForBook} onNavigateToLibrary={() => onNavigateToTab('library')} />
        <button type="button" onClick={() => onNavigateToTab('my-dragon')} className="inkbound-panel group overflow-hidden rounded-3xl text-left transition hover:border-[var(--ink-border-strong)]" aria-label="Open My Dragon">
          <div className="p-5 pb-4 sm:p-6 sm:pb-4"><div className="flex items-center justify-between gap-3"><div><p className="inkbound-kicker">Your companion</p><h2 className="mt-1 font-serif text-2xl text-[var(--ink-ivory)]">{dragonName}</h2></div><Sparkles className="h-5 w-5 text-[var(--ink-mauve)] transition group-hover:scale-110" /></div></div>
          <div className="mx-5 overflow-hidden rounded-2xl border border-[var(--ink-border-subtle)] bg-[#171117] sm:mx-6"><img src={lumisPortrait.src} alt={lumisPortrait.alt} className="aspect-[16/9] w-full object-cover" /><div className="border-t border-white/10 bg-[#171117] px-5 py-4 text-center"><p className="font-serif text-lg leading-6 text-[#f2e9df]">{lumisPortrait.title}</p><p className="mt-1 text-xs leading-5 text-[#b9a9b5]">{lumisPortrait.detail}</p></div></div>
          <p className="px-5 py-4 text-xs leading-6 text-[var(--ink-muted)] sm:px-6">{dragonName} stays quiet, notices your reading life, and never interrupts it.</p>
        </button>
      </div>

      <section>
        <SectionHeading icon={<CalendarDays className="h-5 w-5" />} eyebrow="This month" title="Your reading at a glance" />
        <div className="mt-4 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          <MetricCard value={monthlyCompletedReads.toString()} label="books finished" />
          <MetricCard value={formatHours(monthMinutes)} label="hours tracked" />
          <MetricCard value={monthPages.total.toLocaleString()} label={monthPages.estimated > 0 ? 'pages, incl. estimates' : 'pages tracked'} />
          <MetricCard value={monthSessions.length.toString()} label="reading activities" />
        </div>
        {monthPages.estimated > 0 && (
          <p className="mt-2 text-xs leading-5 text-[var(--ink-muted)]">
            {monthPages.tracked.toLocaleString()} tracked pages + {monthPages.estimated.toLocaleString()} estimated from finished books with recorded dates. Historical estimates are not logged reading sessions.
          </p>
        )}
      </section>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.2fr)_minmax(300px,0.8fr)]">
        <section className="inkbound-panel rounded-3xl p-5 sm:p-7"><div className="flex items-center justify-between gap-4"><SectionHeading icon={<Quote className="h-5 w-5" />} eyebrow="Recent memory" title="Something worth keeping" /><button type="button" onClick={() => onNavigateToTab('memories')} className="quiet-shelf-secondary-action hidden sm:inline-flex">View memories</button></div>{recentMemory ? <button type="button" onClick={() => onSelectBook(recentMemory.book)} className="mt-5 w-full rounded-2xl border border-[var(--ink-border-subtle)] bg-[var(--ink-surface-soft)] p-5 text-left transition hover:border-[var(--ink-border-strong)]"><p className="line-clamp-4 font-serif text-xl italic leading-8 text-[var(--ink-ivory)]">“{recentMemory.text}”</p><p className="mt-4 text-xs text-[var(--ink-muted)]">{recentMemory.type === 'quote' ? 'Favorite quote' : 'Your review'} · {recentMemory.book.work.title}</p></button> : <div className="mt-5 rounded-2xl border border-dashed border-[var(--ink-border-subtle)] bg-[var(--ink-surface-soft)] p-6"><BookHeart className="h-6 w-6 text-[var(--ink-mauve)]" /><p className="mt-3 font-serif text-xl text-[var(--ink-ivory)]">Your first memory is waiting.</p><p className="mt-2 text-sm leading-6 text-[var(--ink-muted)]">Save a quote or review and it will quietly return here.</p></div>}</section>
        <section className="inkbound-panel rounded-3xl p-5 sm:p-7">
          <SectionHeading icon={<Target className="h-5 w-5" />} eyebrow="Reading goal" title={`${annualCompletedReads} of ${annualGoal} books`} />
          <div className="mt-6 flex flex-col gap-5 min-[380px]:flex-row min-[380px]:items-center">
            <div className="relative grid h-24 w-24 shrink-0 place-items-center rounded-full" style={{ background: `conic-gradient(var(--ink-mauve) ${goalPercent * 3.6}deg, var(--ink-surface-soft) 0deg)` }}><div className="grid h-[74px] w-[74px] place-items-center rounded-full bg-[var(--ink-surface-raised)]"><strong className="font-serif text-2xl text-[var(--ink-ivory)]">{goalPercent}%</strong></div></div>
            <div className="min-w-0 flex-1">
              <p className="text-sm leading-6 text-[var(--ink-muted)]">{annualCompletedReads >= annualGoal ? `Goal reached! ${annualCompletedReads - annualGoal} extra ${annualCompletedReads - annualGoal === 1 ? 'read' : 'reads'} this year.` : 'You are building a reading year one story at a time.'}</p>
              {!isEditingAnnualGoal ? (
                <button type="button" onClick={() => { setAnnualGoalDraft(String(annualGoal)); setIsEditingAnnualGoal(true); }} className="mt-2 inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-[var(--ink-mauve)]">Edit reading goal <ArrowRight className="h-3.5 w-3.5" /></button>
              ) : (
                <div className="mt-3 rounded-2xl border border-[var(--ink-border-subtle)] bg-[var(--ink-surface-soft)] p-4">
                  <label htmlFor="annual-reading-goal" className="block text-xs font-semibold text-[var(--ink-ivory)]">Books you want to read this year</label>
                  <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                    <input id="annual-reading-goal" type="number" min={1} max={1000} step={1} inputMode="numeric" value={annualGoalDraft} onChange={(event) => setAnnualGoalDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') saveAnnualGoal(); }} className="inkbound-input min-h-11 min-w-0 flex-1" aria-label="Annual reading goal" />
                    <button type="button" onClick={saveAnnualGoal} className="quiet-shelf-primary-action justify-center">Save goal</button>
                    <button type="button" onClick={() => { setAnnualGoalDraft(String(annualGoal)); setIsEditingAnnualGoal(false); }} className="quiet-shelf-secondary-action justify-center">Cancel</button>
                  </div>
                  <p className="mt-2 text-[11px] leading-5 text-[var(--ink-muted)]">Your goal is saved to your Inkbound account and follows you across devices.</p>
                </div>
              )}
            </div>
          </div>
          <p className="mt-4 text-xs leading-5 text-[var(--ink-muted)]">
            {annualGoalAudit.finishedTitlesAllYears} titles marked Finished across all years; {annualCompletedReads} dated completions in {now.getFullYear()}.
            {annualGoalAudit.missingFinishDates.length > 0 && ` ${annualGoalAudit.missingFinishDates.length} Finished titles need dated history.`}
          </p>
          <details className="mt-3 rounded-xl border border-[var(--ink-border-subtle)] bg-[var(--ink-surface-soft)] p-3">
            <summary className="cursor-pointer text-xs font-semibold text-[var(--ink-ivory)]">Why might my {now.getFullYear()} goal differ from My Library?</summary>
            <div className="mt-3 space-y-2 text-xs leading-5 text-[var(--ink-muted)]">
              <p>Annual goals count dated finishes and dated rereads in {now.getFullYear()}. Library filters count titles, including older finishes, and are not a yearly total.</p>
              <p><strong className="text-[var(--ink-ivory)]">{annualGoalAudit.finishedTitlesAllYears}</strong> titles marked Finished across all years · <strong className="text-[var(--ink-ivory)]">{annualCompletedReads}</strong> dated completion events in {now.getFullYear()}.</p>
              {annualGoalAudit.finishedOutsideSelectedYear > 0 && <p>{annualGoalAudit.finishedOutsideSelectedYear} Finished titles have recorded completion dates outside {now.getFullYear()}.</p>}
              {annualGoalAudit.undatedRereads > 0 && <p>{annualGoalAudit.undatedRereads} rereads have no recorded dates and cannot be assigned to a year automatically.</p>}
              {annualGoalAudit.missingFinishDates.length > 0 && <div>
                <p className="font-semibold text-[var(--ink-ivory)]">{annualGoalAudit.missingFinishDates.length} Finished titles need a valid completion date to count toward a year:</p>
                <div className="mt-2 flex flex-col gap-1">
                  {annualGoalAudit.missingFinishDates.slice(0, 12).map((book) => <button key={book.id} type="button" onClick={() => onSelectBook(book)} className="min-h-9 rounded-md px-2 py-1 text-left text-[var(--ink-mauve)] underline underline-offset-2">{book.work.title} — review finish date</button>)}
                  {annualGoalAudit.missingFinishDates.length > 12 && <p>Showing the first 12 titles. The remaining records are unchanged.</p>}
                </div>
              </div>}
              {annualGoalAudit.conflictingFinishHistory.length > 0 && <div>
                <p className="font-semibold text-[var(--ink-ivory)]">{annualGoalAudit.conflictingFinishHistory.length} titles have a finish-date display that differs from their saved completion history. Please review; Inkbound will not guess which event to count.</p>
                <div className="mt-2 flex flex-col gap-1">
                  {annualGoalAudit.conflictingFinishHistory.slice(0, 12).map((book) => <button key={book.id} type="button" onClick={() => onSelectBook(book)} className="min-h-9 rounded-md px-2 py-1 text-left text-[var(--ink-mauve)] underline underline-offset-2">{book.work.title} — review history</button>)}
                </div>
              </div>}
            </div>
          </details>
        </section>
      </div>

      <BookRow title="Currently Reading" eyebrow="Continue your journey" books={currentlyReading} emptyText="Start a book and it will appear here." actionLabel="View library" onAction={onViewCurrentlyReading} onSelectBook={onSelectBook} onStart={(book) => onStartSessionForBook(book)} />
      <BookRow title="Recently Finished" eyebrow="Stories you have carried" books={recentlyFinished} emptyText="Finished books will collect here." actionLabel="View timeline" onAction={() => onNavigateToTab('timeline')} onSelectBook={onSelectBook} />

      {currentlyReading.length === 0 && books.some((book) => book.status === 'tbr') && <section className="inkbound-panel rounded-3xl p-5 sm:p-7"><div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"><div><p className="inkbound-kicker">A gentle suggestion</p><h2 className="mt-1 font-serif text-2xl text-[var(--ink-ivory)]">Choose something from your TBR</h2><p className="mt-2 text-sm text-[var(--ink-muted)]">Your next story may already be waiting.</p></div><button type="button" onClick={() => { const nextBook = books.find((book) => book.status === 'tbr'); if (nextBook) onUpdateStatus(nextBook.id, 'currently-reading'); }} className="quiet-shelf-primary-action w-full justify-center sm:w-auto">Start next book</button></div></section>}
    </div>
  );
};

interface ContinueReadingCardProps {
  book: UserBookRecord | null;
  onSelectBook: (book: UserBookRecord) => void;
  onStartSessionForBook: (book: UserBookRecord) => void;
  onNavigateToLibrary: () => void;
}

const ContinueReadingCard: React.FC<ContinueReadingCardProps> = ({ book, onSelectBook, onStartSessionForBook, onNavigateToLibrary }) => {
  const readingState = book ? getBookReadingState(book) : null;
  const lastReadLabel = formatLocalBookDate(book?.lastSessionDate);
  return (
    <section className="inkbound-panel overflow-hidden rounded-3xl p-5 sm:p-7">
      <p className="inkbound-kicker">Continue reading</p>
      {book && readingState ? (
        <div className="mt-5 flex flex-col gap-6 sm:flex-row">
          <button type="button" onClick={() => onSelectBook(book)} className="shrink-0 text-left">
            <BookCover work={book.work} edition={readingState.activeEdition} size="lg" progressPercentage={readingState.progressPercentage} isFinished={readingState.isFinished} />
          </button>
          <div className="min-w-0 flex-1">
            <h2 className="break-words font-serif text-3xl leading-tight text-[var(--ink-ivory)] sm:text-4xl">{book.work.title}</h2>
            <p className="mt-2 break-words text-sm text-[var(--ink-muted)]">{book.work.author}</p>
            <p className="mt-4 line-clamp-3 max-w-2xl text-sm leading-7 text-[var(--ink-text-secondary)]">{book.work.personalSummary ?? book.work.summary}</p>
            <div className="mt-6">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-[var(--ink-muted)]">
                <span>{readingState.progressNeedsCorrection ? 'Progress needs correction' : `${readingState.progressPercentage}% complete`}</span>
                <span>{lastReadLabel ? `Last read ${lastReadLabel}` : 'Ready when you are'}</span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--ink-surface-soft)]"><span className="block h-full rounded-full bg-[linear-gradient(90deg,var(--ink-mauve),var(--ink-lavender,#aa95b8))]" style={{ width: `${readingState.progressPercentage}%` }} /></div>
            </div>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap"><button type="button" onClick={() => onStartSessionForBook(book)} className="quiet-shelf-primary-action w-full justify-center sm:w-auto"><Play className="h-4 w-4" /> Continue reading</button><button type="button" onClick={() => onSelectBook(book)} className="quiet-shelf-secondary-action w-full justify-center sm:w-auto">View details</button></div>
          </div>
        </div>
      ) : (
        <div className="mt-5 rounded-2xl border border-dashed border-[var(--ink-border-subtle)] bg-[var(--ink-surface-soft)] p-6 text-center sm:p-8"><Library className="mx-auto h-9 w-9 text-[var(--ink-mauve)]" /><h2 className="mt-4 font-serif text-2xl text-[var(--ink-ivory)]">Choose your next story</h2><p className="mt-2 text-sm text-[var(--ink-muted)]">Start a book from your library and it will be waiting here.</p><button type="button" onClick={onNavigateToLibrary} className="quiet-shelf-primary-action mt-5 w-full justify-center sm:w-auto">Visit library <ArrowRight className="h-4 w-4" /></button></div>
      )}
    </section>
  );
};

interface BookRowProps { title: string; eyebrow: string; books: UserBookRecord[]; emptyText: string; actionLabel: string; onAction: () => void; onSelectBook: (book: UserBookRecord) => void; onStart?: (book: UserBookRecord) => void; }

const BookRow: React.FC<BookRowProps> = ({ title, eyebrow, books, emptyText, actionLabel, onAction, onSelectBook, onStart }) => (
  <section><div className="flex items-end justify-between gap-4"><div className="min-w-0"><p className="inkbound-kicker">{eyebrow}</p><h2 className="mt-1 font-serif text-2xl text-[var(--ink-ivory)]">{title}</h2></div><button type="button" onClick={onAction} className="inline-flex min-h-11 shrink-0 items-center gap-1 px-1 text-xs font-semibold text-[var(--ink-mauve)]">{actionLabel} <ArrowRight className="h-3.5 w-3.5" /></button></div>{books.length > 0 ? <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{books.slice(0, 5).map((book) => { const readingState = getBookReadingState(book); return <article key={book.id} className="group min-w-0"><button type="button" onClick={() => onSelectBook(book)} className="block w-full text-left"><div className="transition duration-200 group-hover:-translate-y-1"><BookCover work={book.work} edition={readingState.activeEdition} size="lg" progressPercentage={readingState.progressPercentage} isFinished={readingState.isFinished} /></div><h3 className="mt-3 line-clamp-2 font-serif text-base text-[var(--ink-ivory)]">{book.work.title}</h3><p className="mt-1 truncate text-xs text-[var(--ink-muted)]">{book.work.author}</p></button>{onStart && <button type="button" onClick={() => onStart(book)} className="mt-1 inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-[var(--ink-mauve)]"><Play className="h-3.5 w-3.5" /> Continue</button>}</article>; })}</div> : <div className="mt-4 rounded-2xl border border-dashed border-[var(--ink-border-subtle)] bg-[var(--ink-surface-soft)] p-6 text-sm text-[var(--ink-muted)]">{emptyText}</div>}</section>
);

const SectionHeading: React.FC<{ icon: React.ReactNode; eyebrow: string; title: string }> = ({ icon, eyebrow, title }) => <div className="min-w-0 flex items-center gap-3"><span className="shrink-0 text-[var(--ink-mauve)]">{icon}</span><div className="min-w-0"><p className="inkbound-kicker">{eyebrow}</p><h2 className="mt-1 break-words font-serif text-2xl text-[var(--ink-ivory)]">{title}</h2></div></div>;
const MetricCard: React.FC<{ value: string; label: string }> = ({ value, label }) => <div className="inkbound-panel min-w-0 rounded-2xl p-3 sm:p-5"><strong className="block break-words font-serif text-2xl text-[var(--ink-ivory)] sm:text-3xl">{value}</strong><span className="mt-1 block text-xs leading-4 text-[var(--ink-muted)] sm:mt-2">{label}</span></div>;
function getGreeting(hour: number): string { if (hour < 12) return 'Good morning'; if (hour < 18) return 'Good afternoon'; return 'Good evening'; }
function formatHours(minutes: number): string { if (minutes === 0) return '0'; const hours = minutes / 60; return hours >= 10 ? Math.round(hours).toString() : hours.toFixed(1); }
