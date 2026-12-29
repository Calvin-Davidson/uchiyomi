'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { startPage, WHEEL_AT_REST, wheelStep, type ShortCard } from '@/lib/shorts';
import { useFlick } from '@/lib/useFlick';
import { ShortPages, type PagesHandle } from './ShortPages';

// The feed a screen to a short: up and down from one to the next, sideways through its pages. The scrolling is the
// browser's own, snapped, so it runs as smoothly as the device can; keys, the wheel and the buttons only ask it to go.
//
// Three shorts have their pages mounted: the one on screen, the next, loading ahead, and the one before. The rest are
// empty screens of the right height, so nothing moves when one is filled or emptied.

/** What a key or a button can ask of the shorts on the screen, whichever way they are read. */
export interface ShortsHandle {
  /** To the short after this one, or the one before. */
  go: (d: 1 | -1) => void;
  /** On, or back: a page, or most of a screen. `side`: the page to the right, or the left. False: there is none that way. */
  turn: (d: 1 | -1, side?: boolean) => boolean;
}
/** What the two ways of reading a feed have in common (the other is ShortsColumn.tsx). */
export interface ShortsViewProps {
  list: ShortCard[];
  /** The short on screen. One past the last is the end of the feed. */
  index: number;
  onIndex: (i: number) => void;
  /** Where to open. Read once, as this comes onto the screen. */
  open: { index: number; page: number };
  zoom: number;
  onZoom: (z: number) => void;
  /** The page on screen with how many have been reached, and a page of the short on screen whose picture has arrived. */
  onPage: (n: number, reached: number) => void;
  onDrawn: (n: number) => void;
  /** A tap that turns no page. */
  onTap: () => void;
  behavior: ScrollBehavior;
  handle: RefObject<ShortsHandle | null>;
  /** What lies over a short they have put away. */
  cover: (c: ShortCard, here: boolean) => ReactNode;
  /** What comes after the last one. */
  end: ReactNode;
}

/** This long on a short whose page is there, and the ones around it are worth loading. Somebody flicking past loads none. */
const SETTLE_MS = 160;
/** They are loaded after this long in any case: the page on screen may be one that never comes. */
const LATE_MS = 6000;

export function ShortsTrack({ list, index, onIndex, open, rtl, zoom, onZoom, onPage, onDrawn, onTap, behavior, handle, cover, end }: ShortsViewProps & {
  /** Whether the next page of this one is to the left. */
  rtl: (c: ShortCard) => boolean;
}) {
  const track = useRef<HTMLDivElement>(null);
  const pages = useRef<PagesHandle | null>(null);
  const height = useRef(0);
  const [settled, setSettled] = useState(-1);
  /** The short on screen, once a page of it is drawn. */
  const [arrived, setArrived] = useState<string>();
  const id = list[index]?.id;
  const now = useRef({ index, id });
  now.current = { index, id };
  /** The short this opened at shows the page it opened at. After that, each shows the one it was left on. */
  const opening = useRef<ShortsViewProps['open'] | null>(open);
  useEffect(() => { opening.current = null; }, []);

  // In place before anything is painted, and at the same short when the screen is turned on its side or its window resized.
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    height.current = el.clientHeight;
    el.scrollTop = now.current.index * el.clientHeight;
    const ro = new ResizeObserver(() => {
      if (el.clientHeight === height.current) return;
      height.current = el.clientHeight;
      el.scrollTop = now.current.index * el.clientHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const there = !!id && arrived === id;
  useEffect(() => { const t = setTimeout(() => setSettled(index), there ? SETTLE_MS : LATE_MS); return () => clearTimeout(t); }, [index, there]);
  const drew = useCallback((n: number) => { setArrived(now.current.id); onDrawn(n); }, [onDrawn]);

  /** From the one on screen, so a held key goes one at a time. */
  const go = (d: 1 | -1) => {
    const el = track.current;
    if (!el) return;
    const from = Math.round(el.scrollTop / el.clientHeight);
    const to = Math.max(0, Math.min(list.length, from + d));
    if (to === from) return;
    onZoom(1);
    el.scrollTo({ top: to * el.clientHeight, behavior });
  };
  useLayoutEffect(() => {
    handle.current = { go, turn: (d, side) => pages.current?.turn(d, side) ?? false };
    return () => { handle.current = null; };
  });
  const past = useRef(go);
  past.current = go;
  const onPast = useCallback(() => past.current(1), []);

  useFlick(track, 'y', {
    on: zoom <= 1, go,
    may: (t, way) => {
      const column = t.closest('[data-short-column]');
      return !column || (way > 0 ? column.scrollHeight - column.clientHeight - column.scrollTop : column.scrollTop) < 4;
    },
  });

  // ---- the wheel ----
  const roll = useRef<(d: 1 | -1, sideways: boolean) => void>(() => {});
  roll.current = (d, sideways) => { if (sideways) { if (!pages.current?.turn(d) && d > 0) go(1); } else go(d); };
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    let w = WHEEL_AT_REST;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; // the browser's own zoom, and a trackpad's pinch
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientHeight : 1;
      const across = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      // Two fingers sideways scroll the pages themselves. With Shift held a mouse means the same, a page a notch.
      if (across && !e.shiftKey) return;
      const column = (e.target as Element).closest?.<HTMLElement>('[data-short-column]');
      if (column && !e.shiftKey) {
        const room = e.deltaY > 0 ? column.scrollHeight - column.clientHeight - column.scrollTop : column.scrollTop;
        // Its own to scroll, and what is left of this push when it gets to the end does not carry on into the next short.
        if (room > 2) { w = { ...WHEEL_AT_REST, at: e.timeStamp, size: Math.abs(e.deltaY * unit), until: e.timeStamp + 350, spent: true }; return; }
      }
      e.preventDefault();
      if (el.dataset.close) return;
      const r = wheelStep(w, (across ? e.deltaX : e.deltaY) * unit, e.timeStamp);
      w = r.wheel;
      if (r.step) roll.current(r.step, e.shiftKey);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div ref={track} data-lenis-prevent data-shorts-track data-close={zoom > 1 || undefined}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (el.clientHeight !== height.current) return;
        const n = Math.max(0, Math.min(list.length, Math.round(el.scrollTop / el.clientHeight)));
        if (n !== index) { onIndex(n); onZoom(1); }
      }}
      className={`hide-scrollbar h-screen-d w-full snap-y snap-mandatory overflow-x-hidden overscroll-contain ${zoom > 1 ? 'overflow-y-hidden' : 'touch-pan-x touch-pan-y overflow-y-auto'}`}>
      {list.map((c, i) => (
        <section key={c.id} data-short={c.id} aria-label={c.title} aria-hidden={i !== index || undefined} className="relative h-full w-full snap-start snap-always overflow-hidden">
          {(i === index || Math.abs(i - settled) <= 1) && (
            <ShortPages card={c} lead={i === index ? 'now' : i > index ? 'next' : 'back'} calm={settled === index} rtl={rtl(c)} start={opening.current?.index === i ? opening.current.page : startPage(c)}
              zoom={i === index ? zoom : 1} onZoom={onZoom} onPage={onPage} onDrawn={drew} onTap={onTap} onPast={onPast} behavior={behavior} handle={pages} />
          )}
          {cover(c, i === index)}
        </section>
      ))}
      <section className="h-full w-full snap-start snap-always" aria-hidden={index !== list.length || undefined}>{end}</section>
    </div>
  );
}
