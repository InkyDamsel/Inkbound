import React from 'react';

interface CoverPreview {
  id: string;
  title: string;
  url?: string;
  gradient?: string;
}

/** Desktop/tablet preview only. The date, session duration, day selection and
 * complete details remain owned by ReadingActivityOverview. */
export function BusyCalendarDayCovers({ total, covers }: { total: number; covers: readonly CoverPreview[] }) {
  if (total < 3) return null;
  const visible = covers.slice(0, 2);
  return <>
    <span className="pointer-events-none absolute inset-x-1.5 bottom-5 top-7 hidden items-end justify-center gap-1 overflow-hidden sm:flex" aria-hidden="true">
      {visible.map((cover) => (
        <span key={cover.id} title={cover.title} className={`relative flex h-full min-w-0 max-w-[45%] flex-1 items-end justify-center overflow-hidden rounded-sm ${cover.url ? '' : `bg-gradient-to-br ${cover.gradient ?? 'from-[#4b2f50] via-[#2c1c32] to-[#161018]'}`}`}>
          {cover.url
            ? <img src={cover.url} alt="" className="h-full w-full object-contain object-bottom drop-shadow-md" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
            : <span className="line-clamp-3 px-0.5 text-center font-serif text-[7px] leading-tight text-[var(--ink-ivory)]/85">{cover.title}</span>}
        </span>
      ))}
    </span>
    <span title={`${total - visible.length} more books read`} aria-hidden="true" className="absolute right-1 top-1 z-30 hidden max-w-[calc(100%_-_1.75rem)] truncate rounded-full bg-black/75 px-1 py-0.5 text-[9px] font-bold leading-4 text-white sm:block">+{total - visible.length}</span>
  </>;
}
