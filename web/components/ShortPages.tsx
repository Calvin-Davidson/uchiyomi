'use client';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type RefObject } from 'react';
import { ReaderImg } from '@/components/ReaderPage';
import { containWidth, drawnWidth, fitWidth, neverSofter, panReach } from '@/lib/readerFit';
import { isCatch, readTap, undoWindow, type TapZone } from '@/lib/readerGesture';
import { zoomedScrollOffset } from '@/lib/readerPagedScroll';
import { shortPage, type ShortCard } from '@/lib/shorts';
import { PROBE, USUAL } from '@/lib/shortsColumn';
import { useFlick } from '@/lib/useFlick';
import { t as tr } from '@/lib/i18n';

// One short's pages (docs/design/shorts.md): a sideways track that turns a page at a time, or for tall pages a column
// that scrolls. The gestures are the reader's own (lib/readerGesture.ts), so a tap, a double tap and a pinch mean here
// what they mean there.
//
// ⚠️ The up and down of a finger belong to the feed around this (components/ShortsFeed.tsx), whose track scrolls from
// short to short. A paged short takes sideways only; a column takes up and down until it is at its end, and the next
// swipe goes on. Both rely on the browser handing a scroll it has no use for to what is around it, so neither may say
// `overscroll-behavior: contain` along that axis -- which app/globals.css says to every `data-lenis-prevent` while
// Lenis runs. Hence the inline styles.

export interface PagesHandle {
  /** The next page in reading order, or the one before. `side`: the one to the right of the screen, or the left. */
  turn: (d: 1 | -1, side?: boolean) => boolean;
}

/** How much closer a double tap comes. */
const CLOSE_UP = 2.2;
const ZOOM_MAX = 4;
/** The widest a column of pages gets: past this they are only bigger, not easier to read. */
export const COLUMN_MAX = 760;

type Size = { w: number; h: number };
/** `now`: on screen. `next`: the one after, loaded ahead. `back`: the one before, kept as it was left. */
export type Lead = 'now' | 'next' | 'back';

/** The element's own size, kept in step. */
export function useSize(ref: RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/**
 * A page's picture. Taken away while it is still on its way, it is called off: an <img> that has left the page goes on
 * loading, and a flick through ten shorts would load all ten before the one they stopped at.
 */
export const PageImg = memo(function PageImg({ src, n, of, className, onDrawn }: {
  src: string; n: number;
  /** Whose page it is, handed back with it: for one listener to the pages of several shorts. */
  of?: string;
  className: string; onDrawn: (n: number, of?: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    // Looked at once it is gone: React's strict mode runs this on a page that stays.
    return () => { setTimeout(() => { if (el && !el.isConnected) el.querySelectorAll('img').forEach((i) => { if (!i.complete) i.removeAttribute('src'); }); }); };
  }, []);
  const loaded = useCallback(() => onDrawn(n, of), [onDrawn, n, of]);
  return <div ref={box} className="h-full w-full"><ReaderImg src={src} alt={tr('Page {n}', { n })} className={className} onLoaded={loaded} /></div>;
});

interface Props {
  card: ShortCard;
  lead: Lead;
  /** The short on screen is there, so the ones around it may load. */
  calm: boolean;
  rtl: boolean;
  /** The page it opens at. */
  start: number;
  zoom: number;
  onZoom: (z: number) => void;
  /**
   * The page on screen with how many have been reached, and a page whose picture has arrived. Said again whenever this
   * short takes the screen. A page is reached when it is turned to; in a column the last one is once its end shows.
   */
  onPage: (n: number, reached: number) => void;
  onDrawn: (n: number) => void;
  /** A tap on the middle. */
  onTap: () => void;
  /** Forward from the last page. */
  onPast: () => void;
  behavior: ScrollBehavior;
  handle: RefObject<PagesHandle | null>;
}

export const ShortPages = memo(function ShortPages(p: Props) {
  return p.card.strip ? <Column {...p} /> : <Track {...p} />;
});

/** What both have in common: the page they are on, told to whoever is listening, which pictures have arrived, and which to ask for. */
function usePageState({ lead, calm, start, onPage, onDrawn }: Pick<Props, 'lead' | 'calm' | 'start' | 'onPage' | 'onDrawn'>) {
  const [{ page, reached }, setAt] = useState({ page: start, reached: start - 1 });
  const setPage = useCallback((n: number, to = n) => setAt((s) => (s.page === n && s.reached === to ? s : { page: n, reached: to })), []);
  const drawn = useRef(new Set<number>());
  const live = useRef(lead === 'now');
  live.current = lead === 'now';
  const [, look] = useReducer((n: number) => n + 1, 0);
  const arrived = useCallback((n: number) => { drawn.current.add(n); look(); if (live.current) onDrawn(n); }, [onDrawn]);
  /**
   * Whether to have the picture of a page that is close by. What is looked at comes first and by itself (`seen`: that page
   * is on the screen), then what is around it: on a slow line they would share it, and everything would be late.
   */
  const wants = (n: number, seen: boolean): boolean => drawn.current.has(n) || ((lead === 'now' || calm) && (seen || drawn.current.has(page)));
  useEffect(() => {
    if (lead === 'now') for (const n of drawn.current) onDrawn(n);
  }, [lead, onDrawn]);
  useEffect(() => { if (lead === 'now') onPage(page, reached); }, [lead, page, reached, onPage]);
  return { page, setPage, arrived, wants };
}

/** Only the short on screen answers a key: the ones either side of it are here too, and share the handle. */
function useHandle(handle: Props['handle'], lead: Lead, turn: PagesHandle['turn']) {
  useLayoutEffect(() => {
    if (lead !== 'now') return;
    handle.current = { turn };
    return () => { handle.current = null; };
  });
}

/** The widest each page was asked for: a zoom out keeps the sharper copy it has. */
export function useFit() {
  const asked = useRef(new Map<number | string, number>());
  return (i: number | string, css: number): number => {
    const f = neverSofter(asked.current.get(i), fitWidth(css, typeof window === 'undefined' ? 1 : window.devicePixelRatio));
    asked.current.set(i, f);
    return f;
  };
}

/** Taps, double taps and pinches on a track, and the drag of a page seen close up. */
export function useTouch(o: {
  el: RefObject<HTMLElement | null>; mode: 'paged' | 'vertical'; zoom: number; moved: RefObject<number>;
  zoomTo: (z: number, at?: { x: number; y: number }) => void; drag: (dx: number, dy: number) => void;
  /** Do what a tap there does, and answer how to take it back: a double click may still turn out to be one. */
  tap: (zone: TapZone) => (() => void) | null;
}) {
  const now = useRef(o);
  now.current = o;
  const down = useRef<{ x: number; y: number; t: number } | null>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; zoom: number } | null>(null);
  const caught = useRef(false);
  const last = useRef({ at: 0, x: 0, y: 0, double: 0, handled: 0, pointer: 'mouse' });
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; run: () => void } | null>(null);
  const did = useRef<{ undo: () => void; at: number } | null>(null);

  const drop = () => { if (waiting.current) clearTimeout(waiting.current.timer); waiting.current = null; };
  useEffect(() => drop, []);
  const spread = () => { const [a, b] = [...fingers.current.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const close = (at: { x: number; y: number }) => { last.current.double = Date.now(); now.current.zoomTo(now.current.zoom > 1 ? 1 : CLOSE_UP, at); };

  const end = (e: React.PointerEvent) => {
    const wasPinch = !!pinch.current;
    fingers.current.delete(e.pointerId);
    if (fingers.current.size < 2) pinch.current = null;
    const from = down.current;
    down.current = null;
    if (wasPinch || !from) return;
    // The press that stopped a scroll is somebody catching the page, not asking for anything.
    if (caught.current) { caught.current = false; return; }
    const box = o.el.current?.getBoundingClientRect();
    const to = { x: e.clientX, y: e.clientY, t: Date.now() };
    const act = readTap({
      from, to, width: box?.width ?? window.innerWidth, height: box?.height ?? window.innerHeight, mode: o.mode, layout: 'auto',
      lastTapAt: last.current.at, lastTapPoint: last.current, doubleDetect: e.pointerType !== 'mouse', lastDoubleAt: last.current.double,
    });
    if (act.kind === 'none') return;
    if (act.kind === 'double') { drop(); last.current.at = 0; last.current.handled = to.t; close(to); return; }
    // A finger's second tap that made no double is a tap of its own, and the first one goes ahead (the reader's rule).
    const first = waiting.current;
    drop();
    if (first && e.pointerType !== 'mouse') first.run();
    Object.assign(last.current, { at: to.t, x: to.x, y: to.y });
    const run = () => { const undo = now.current.tap(act.zone); did.current = undo ? { undo, at: Date.now() } : null; };
    waiting.current = { run, timer: setTimeout(() => { waiting.current = null; run(); }, act.after) };
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      last.current.pointer = e.pointerType;
      // A page that did not load has a key of its own to press (ReaderImg).
      if ((e.pointerType === 'mouse' && e.button !== 0) || (e.target as Element).closest('button, a')) { down.current = null; return; }
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      caught.current = e.pointerType === 'touch' && isCatch(o.moved.current, Date.now());
      if (fingers.current.size === 2) { pinch.current = { dist: spread(), zoom: o.zoom }; down.current = null; drop(); }
      else down.current = { x: e.clientX, y: e.clientY, t: Date.now() };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const was = fingers.current.get(e.pointerId);
      if (!was) return;
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch.current && fingers.current.size === 2) o.zoomTo(Math.max(1, Math.min(ZOOM_MAX, pinch.current.zoom * (spread() / pinch.current.dist))));
      else if (o.zoom > 1 && fingers.current.size === 1) o.drag(e.clientX - was.x, e.clientY - was.y);
    },
    onPointerUp: end,
    // The browser took the press over for a scroll: whatever it was, it was no tap.
    onPointerCancel: (e: React.PointerEvent) => { fingers.current.delete(e.pointerId); pinch.current = null; down.current = null; caught.current = false; },
    // A mouse's double click is the browser's to tell, by the setting of the system it runs on. Its first click may have
    // turned a page already: that is taken back.
    onDoubleClick: (e: React.MouseEvent) => {
      if (last.current.pointer !== 'mouse' || Date.now() - last.current.handled < 700 || (e.target as HTMLElement).closest('button, a')) return;
      drop();
      last.current.at = 0;
      const d = did.current;
      did.current = null;
      if (d && undoWindow(d.at, Date.now())) d.undo();
      close({ x: e.clientX, y: e.clientY });
    },
  };
}

/** Pages turned sideways, one to a screen. */
function Track({ card, lead, calm, rtl, start, zoom, onZoom, onPage, onDrawn, onTap, onPast, behavior, handle }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const size = useSize(el);
  const { page, setPage, arrived, wants } = usePageState({ lead, calm, start, onPage, onDrawn });
  const at = useRef(page);
  at.current = page;
  const fit = useFit();
  const moved = useRef(0);
  const total = card.pages.length;

  // A right-to-left track scrolls into the negative (app/reader/page.tsx trackSign).
  const sign = rtl ? -1 : 1;
  const glide = (n: number, how: ScrollBehavior) => { const e = el.current; e?.scrollTo({ left: sign * (n - 1) * e.clientWidth, behavior: how }); };
  // Put back on its page when the screen changes shape or the direction does: a scroll offset means another page then.
  useLayoutEffect(() => { if (size.w) { glide(at.current, 'instant'); setPage(at.current); } }, [size.w, sign]); // eslint-disable-line react-hooks/exhaustive-deps

  const turnTo = (n: number): boolean => {
    if (n < 1 || n > total) return false;
    glide(n, behavior);
    return true;
  };
  /** The page the track is on or gliding to: from there, or two quick presses would turn one page. */
  const onScreen = () => { const e = el.current; return e ? Math.round(Math.abs(e.scrollLeft) / Math.max(1, e.clientWidth)) + 1 : at.current; };
  const turn = (d: 1 | -1, side = false) => turnTo(onScreen() + d * (side ? sign : 1));
  useHandle(handle, lead, turn);
  useFlick(el, 'x', { on: lead === 'now' && zoom <= 1, go: (way) => { turn(way, true); } });

  // ---- close up ----
  const pan = useRef({ x: 0, y: 0 });
  const dimsOf = (i: number): Size => { const [w, h] = card.pages[i] ?? [null, null]; return w && h ? { w, h } : { w: 1, h: USUAL }; };
  const drawnSize = (i: number): Size => { const d = dimsOf(i); const w = containWidth(d.w, d.h, size.w, size.h); return { w, h: w * (d.h / d.w) }; };
  const panTo = (x: number, y: number, z: number) => {
    const d = drawnSize(at.current - 1);
    const reach = panReach(z, size, { w: d.w * z, h: d.h * z });
    pan.current = { x: Math.max(-reach.x, Math.min(reach.x, x)), y: Math.max(-reach.y, Math.min(reach.y, y)) };
    el.current?.style.setProperty('--pan-x', `${pan.current.x}px`);
    el.current?.style.setProperty('--pan-y', `${pan.current.y}px`);
  };
  useLayoutEffect(() => { if (zoom <= 1) { pan.current = { x: 0, y: 0 }; el.current?.style.removeProperty('--pan-x'); el.current?.style.removeProperty('--pan-y'); } }, [zoom]);

  const touch = useTouch({
    el, mode: 'paged', zoom, moved,
    zoomTo: (z, point) => {
      const box = el.current?.getBoundingClientRect();
      // Closer to where they tapped, not to the middle.
      if (z > 1 && point && box) panTo((box.left + box.width / 2 - point.x) * (z - 1), (box.top + box.height / 2 - point.y) * (z - 1), z);
      else if (z > 1) panTo(pan.current.x, pan.current.y, z);
      onZoom(z);
    },
    drag: (dx, dy) => panTo(pan.current.x + dx, pan.current.y + dy, zoom),
    tap: (zone) => {
      if (zone === 'chrome') { onTap(); return onTap; }
      const from = onScreen();
      // The edges of the screen, whichever way the pages run: on a right-to-left read the next page is to the left.
      const d = ((zone === 'forward' ? 1 : -1) * sign) as 1 | -1;
      if (turn(d)) return () => glide(from, 'instant');
      if (d > 0) onPast();
      return null;
    },
  });

  // Ahead of the screen only what is likely to be wanted: two pages on and back here, the first two of the next short,
  // and of the one before the page it was left on.
  const near = (i: number) => { const d = i - (page - 1); return lead === 'now' ? Math.abs(d) <= 2 : lead === 'next' ? d === 0 || d === 1 : d === 0; };
  return (
    <div ref={el} dir={rtl ? 'rtl' : 'ltr'} data-short-track {...touch}
      onScroll={(e) => {
        const t = e.currentTarget;
        moved.current = Date.now();
        // Mid-turn of the screen itself the offset still belongs to the old width.
        if (t.clientWidth !== size.w) return;
        const n = Math.max(1, Math.min(total, Math.round(Math.abs(t.scrollLeft) / t.clientWidth) + 1));
        if (n !== at.current) setPage(n);
      }}
      style={{ overscrollBehaviorX: 'contain', overscrollBehaviorY: 'auto' }}
      className={`hide-scrollbar flex h-full w-full snap-x snap-mandatory overflow-y-hidden ${zoom > 1 ? 'touch-none overflow-x-hidden' : 'touch-pan-x touch-pan-y overflow-x-auto'}`}>
      {card.pages.map((_, i) => {
        const drawn = drawnSize(i);
        const here = i === page - 1;
        const src = size.w && near(i) && wants(i + 1, here)
          ? shortPage(card, i + 1, fit(i, drawnWidth({ width: dimsOf(i).w, height: dimsOf(i).h }, { mode: 'slide', w: size.w, h: size.h, zoom: here ? zoom : 1, pair: false, half: false, rotate: false, crop: false })))
          : null;
        return (
          <div key={i} data-short-page={i + 1} className="flex h-full w-full shrink-0 snap-center snap-always items-center justify-center overflow-hidden">
            {/* Its shape is known before its picture is, so the page is there as a dark sheet rather than as nothing. */}
            {src && (
              <div className="shrink-0 bg-ink-900" style={{ width: drawn.w, height: drawn.h, ...(here && zoom > 1 ? { translate: 'var(--pan-x, 0px) var(--pan-y, 0px)', scale: `${zoom}` } : {}) }}>
                <PageImg src={src} n={i + 1} onDrawn={arrived} className="block h-full w-full object-contain" />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Tall pages, one under the other, read by scrolling. */
function Column({ card, lead, calm, start, zoom, onZoom, onPage, onDrawn, onTap, behavior, handle }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const size = useSize(el);
  const { page, setPage, arrived, wants } = usePageState({ lead, calm, start, onPage, onDrawn });
  const at = useRef(page);
  at.current = page;
  const fit = useFit();
  const moved = useRef(0);
  const [top, setTop] = useState(0);

  const base = Math.min(size.w, COLUMN_MAX);
  const width = base * zoom;
  const tops = useMemo(() => {
    let y = 0;
    const out = card.pages.map(([w, h]) => { const t = y; y += width * (w && h ? h / w : USUAL); return t; });
    return [...out, y];
  }, [card.pages, width]);

  /** Which page is read now, and how far they have come. One page can be ten screens tall: the last counts at its end. */
  const look = (t: HTMLElement) => {
    const last = card.pages.length;
    const end = t.scrollTop + t.clientHeight >= t.scrollHeight - 4;
    const n = end ? last : Math.max(1, Math.min(last, tops.findLastIndex((y) => y <= t.scrollTop + t.clientHeight * PROBE) + 1));
    setPage(n, end ? last : Math.min(n, last - 1));
  };
  useLayoutEffect(() => {
    if (!el.current || !size.w) return;
    el.current.scrollTop = tops[at.current - 1] ?? 0;
    look(el.current);
  }, [size.w]); // eslint-disable-line react-hooks/exhaustive-deps
  // Closer or back: what was in the middle of the screen stays there.
  const before = useRef(zoom);
  useLayoutEffect(() => {
    const e = el.current;
    const was = before.current;
    before.current = zoom;
    if (!e || was === zoom) return;
    e.scrollTop = zoomedScrollOffset(e.scrollTop, e.clientHeight, was, zoom);
    e.scrollLeft = zoom > 1 ? zoomedScrollOffset(e.scrollLeft, e.clientWidth, was, zoom) : 0;
  }, [zoom]);

  const turn = (d: 1 | -1) => {
    const e = el.current;
    if (!e) return false;
    const room = d > 0 ? e.scrollHeight - e.clientHeight - e.scrollTop : e.scrollTop;
    if (room < 4) return false;
    e.scrollBy({ top: d * Math.min(room, e.clientHeight * 0.88), behavior });
    return true;
  };
  useHandle(handle, lead, turn);

  const touch = useTouch({
    el, mode: 'vertical', zoom, moved, zoomTo: (z) => onZoom(z), drag: () => {}, tap: () => { onTap(); return onTap; },
  });
  const [from, to] = lead === 'now' ? [top - size.h, top + 2.5 * size.h] : [top, top + size.h];
  const seen = (i: number) => tops[i] < top + size.h && tops[i + 1] > top;
  return (
    <div ref={el} data-lenis-prevent data-short-column {...touch}
      onScroll={(e) => {
        const t = e.currentTarget;
        moved.current = Date.now();
        // A quarter of a screen at a time: what is drawn does not change more often than that.
        if (Math.abs(t.scrollTop - top) > t.clientHeight / 4 || t.scrollTop < 1) setTop(t.scrollTop);
        look(t);
      }}
      style={{ overscrollBehavior: 'auto' }}
      className={`h-full w-full touch-pan-y overflow-y-auto ${zoom > 1 ? 'touch-pan-x overflow-x-auto' : 'overflow-x-hidden'}`}>
      <div className="relative mx-auto" style={{ width: width || '100%', height: tops[tops.length - 1] || undefined }}>
        {!!size.w && card.pages.map((_, i) => (tops[i] < to && tops[i + 1] > from) && (
          <div key={i} data-short-page={i + 1} className="absolute inset-x-0 bg-ink-900" style={{ top: tops[i], height: tops[i + 1] - tops[i] }}>
            {wants(i + 1, seen(i)) && <PageImg src={shortPage(card, i + 1, fit(i, width))} n={i + 1} onDrawn={arrived} className="block h-full w-full object-cover" />}
          </div>
        ))}
      </div>
    </div>
  );
}
