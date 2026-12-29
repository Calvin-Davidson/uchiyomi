'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { t as tr } from '@/lib/i18n';
import { loadDevicePrefs } from '@/lib/readerDevice';
import { zoomedScrollOffset } from '@/lib/readerPagedScroll';
import { loadPrefs } from '@/lib/readerPrefs';
import { anchorAt, MAX_WINDOW_PAGES, screenRange, scrollTopFor, type Anchor } from '@/lib/readerWindow';
import { shortPage, type ShortCard } from '@/lib/shorts';
import { BETWEEN, layShorts, offsetOf, readAt } from '@/lib/shortsColumn';
import { COLUMN_MAX, PageImg, useFit, useSize, useTouch } from './ShortPages';
import type { ShortsViewProps } from './ShortsTrack';

// The feed read by scrolling: every short under the one before, as the library's reader puts chapters. The next one is
// there before this one ends, so nothing has to be swiped or pressed to go on.
//
// ⚠️ Where a page lies comes from lib/shortsColumn.ts and is never measured back, and the browser may not adjust the scroll
// by itself (`overflow-anchor`): the two would disagree about which page is being read, with nothing to show for it.

/** Screens whose pages are there behind the one in view, and ahead of it. */
const BEHIND = 1;
const AHEAD = 2.5;
/** What is in view comes first and by itself, unless it takes this long: it may be a page that never comes. */
const LATE_MS = 4000;
/** Further than this many screens is a jump: gliding there would go through every page on the way. */
const GLIDE = 3;

const keyOf = (c: ShortCard, page: number): string => `${c.id}:${page}`;

export function ShortsColumn({ list, index, onIndex, open, zoom, onZoom, onPage, onDrawn, onTap, behavior, handle, cover, end }: ShortsViewProps) {
  const el = useRef<HTMLDivElement>(null);
  const size = useSize(el);
  const fit = useFit();
  const moved = useRef(0);
  // As wide on this device, and with as much between two pages, as the library's reader was set to.
  const [look] = useState(() => ({ gap: loadPrefs().gap, share: loadDevicePrefs().columnWidth / 100 }));
  const width = Math.min(size.w, COLUMN_MAX) * look.share * zoom;
  const col = useMemo(() => layShorts(list, width, look.gap), [list, width, look.gap]);

  // ---- where they are ----
  const [top, setTop] = useState(0);
  const [at, setAt] = useState({ short: open.index, page: open.page, reached: 0 });
  /** What is in the middle of the screen, to put it back there when the column gets another width. */
  const middle = useRef<Anchor | null>(null);
  const read = (e: HTMLElement) => {
    middle.current = anchorAt(col.tops, col.heights, e.scrollTop + e.clientHeight / 2);
    const n = readAt(col, { top: e.scrollTop, height: e.clientHeight });
    setAt((s) => (s.short === n.short && s.page === n.page && s.reached === n.reached ? s : n));
  };
  const laid = useRef<{ width: number; zoom: number } | null>(null);
  useLayoutEffect(() => {
    const e = el.current;
    if (!e || !size.w) return;
    const was = laid.current;
    laid.current = { width, zoom };
    if (!was) e.scrollTop = offsetOf(col, open.index, open.page);
    else if (was.width !== width && middle.current) {
      e.scrollTop = scrollTopFor(middle.current, col.tops, col.heights, e.clientHeight / 2);
      e.scrollLeft = zoom > 1 ? zoomedScrollOffset(e.scrollLeft, e.clientWidth, was.zoom, zoom) : 0;
    }
    setTop(e.scrollTop);
    read(e);
  }, [col, size.w]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (laid.current) onIndex(at.short); }, [at.short, onIndex]);
  // Once the feed knows which short it is about: what is said of a page before that would count for the one they left.
  useEffect(() => { if (at.short === index) onPage(at.page, at.reached); }, [at, index, onPage]);

  // ---- the pictures ----
  const drawn = useRef(new Set<string>());
  const id = list[index]?.id;
  const live = useRef(id);
  live.current = id;
  const [, again] = useReducer((n: number) => n + 1, 0);
  const arrived = useCallback((n: number, of?: string) => { drawn.current.add(`${of}:${n}`); again(); if (of === live.current) onDrawn(n); }, [onDrawn]);
  useEffect(() => {
    const pages = list[index]?.pages.length ?? 0;
    for (let n = 1; n <= pages; n++) if (drawn.current.has(`${id}:${n}`)) onDrawn(n);
  }, [id, onDrawn]); // eslint-disable-line react-hooks/exhaustive-deps

  const span = screenRange(col.tops, col.heights, { top, height: size.h }, BEHIND, AHEAD);
  const rows = size.w ? Array.from({ length: Math.min(MAX_WINDOW_PAGES, span.to - span.from + 1) }, (_, k) => span.from + k) : [];
  // `top` is as of the last quarter of a screen, so what is about to come into view counts as there.
  const seen = (r: number) => col.tops[r] < top + size.h * 1.25 && col.tops[r] + col.heights[r] > top - size.h * 0.25;
  const has = (r: number) => drawn.current.has(keyOf(list[col.rows[r].short], col.rows[r].page));
  const [late, setLate] = useState(false);
  useEffect(() => { setLate(false); const t = setTimeout(() => setLate(true), LATE_MS); return () => clearTimeout(t); }, [top]);
  const calm = late || rows.every((r) => !seen(r) || has(r));

  // ---- going on ----
  const go = (d: 1 | -1) => {
    const e = el.current;
    if (!e) return;
    const from = readAt(col, { top: e.scrollTop, height: e.clientHeight }).short;
    const to = col.starts[Math.max(0, Math.min(list.length, from + d))];
    e.scrollTo({ top: to, behavior: Math.abs(to - e.scrollTop) > GLIDE * e.clientHeight ? 'instant' : behavior });
  };
  const turn = (d: 1 | -1): boolean => {
    const e = el.current;
    if (!e) return false;
    const room = d > 0 ? e.scrollHeight - e.clientHeight - e.scrollTop : e.scrollTop;
    if (room < 2) return false;
    // Most of a screen, so a line of what was read stays in view (the reader's own step).
    e.scrollBy({ top: d * Math.min(room, e.clientHeight * 0.88), behavior });
    return true;
  };
  useLayoutEffect(() => { handle.current = { go, turn }; return () => { handle.current = null; }; });

  const touch = useTouch({ el, mode: 'vertical', zoom, moved, zoomTo: (z) => onZoom(z), drag: () => {}, tap: () => { onTap(); return onTap; } });
  const shorts = [...new Set(rows.map((r) => col.rows[r].short))];
  return (
    <div ref={el} data-lenis-prevent data-shorts-column {...touch}
      onScroll={(e) => {
        const t = e.currentTarget;
        moved.current = Date.now();
        // A quarter of a screen at a time: what is drawn does not change more often than that.
        if (Math.abs(t.scrollTop - top) > t.clientHeight / 4 || t.scrollTop < 1) setTop(t.scrollTop);
        read(t);
      }}
      style={{ overflowAnchor: 'none' }}
      className={`h-screen-d w-full touch-pan-y overflow-y-auto overscroll-contain ${zoom > 1 ? 'touch-pan-x overflow-x-auto' : 'overflow-x-hidden'}`}>
      <div className="relative mx-auto" style={{ width: width || '100%', height: col.starts[list.length] || undefined }}>
        {shorts.map((i) => {
          const c = list[i];
          return (
            <section key={c.id} data-short={c.id} aria-label={c.title} className="absolute inset-x-0" style={{ top: col.starts[i], height: col.starts[i + 1] - col.starts[i] }}>
              {i > 0 && <Next c={c} />}
              {rows.map((r) => {
                const { short, page } = col.rows[r];
                return short === i && (
                  <div key={page} data-short-page={page} className="absolute inset-x-0 bg-ink-900" style={{ top: col.tops[r] - col.starts[i], height: col.heights[r] }}>
                    {(has(r) || seen(r) || calm) && <PageImg src={shortPage(c, page, fit(keyOf(c, page), width))} n={page} of={c.id} onDrawn={arrived} className="block h-full w-full object-cover" />}
                  </div>
                );
              })}
              {cover(c, i === index)}
            </section>
          );
        })}
      </div>
      <div style={{ height: size.h }}>{end}</div>
    </div>
  );
}

/** What comes next, where the short before it ends: the reader's line between two chapters, with whose it is. */
function Next({ c }: { c: ShortCard }) {
  const line = [c.author, c.source.name, c.group?.name].filter(Boolean).join(' · ');
  return (
    <div data-short-next style={{ height: BETWEEN }} className="flex flex-col items-center justify-center gap-1.5 px-6 text-center">
      <span className="flex items-center gap-3">
        <span className="h-px w-8 bg-ink-700" />
        <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-fog-500 rtl:tracking-normal">{tr('Up Next')}</span>
        <span className="h-px w-8 bg-ink-700" />
      </span>
      <span dir="auto" className="line-clamp-2 max-w-full font-display text-base font-semibold leading-snug text-fog-50">{c.title}</span>
      {line && <span dir="auto" className="max-w-full truncate text-xs text-fog-400">{line}</span>}
    </div>
  );
}
