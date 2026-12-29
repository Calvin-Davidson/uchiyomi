'use client';
import { useEffect, useRef, type RefObject } from 'react';

/** Under this a finger only rested; past it, or this fast when it left, it meant to go on. */
const MIN_PX = 30;
const FAST = 0.2; // px per ms
const FAR = 0.35; // of the screen

/** What a finger did on the axis that counts: where it went, and how fast it was going when it left. */
export interface Flick { d: number; across: number; speed: number; size: number }

/** Which way a finger meant to go: 1 on, -1 back, 0 nowhere. Up, and towards the left, is on. */
export function flickWay({ d, across, speed, size }: Flick): -1 | 0 | 1 {
  if (Math.abs(d) < MIN_PX || Math.abs(across) > Math.abs(d)) return 0;
  // Pulled back at the last moment is a change of mind, however far it had gone.
  if (speed * d < 0 && Math.abs(speed) > FAST) return 0;
  if (Math.abs(speed) < FAST && Math.abs(d) < size * FAR) return 0;
  return d < 0 ? 1 : -1;
}

/**
 * Finishes a flick on a snapping track when the browser lets it spring back.
 *
 * The scrolling and the snapping are the browser's own, off the main thread, and stay that way: nearly every swipe never
 * gets here. But whether a short, quick flick reaches the next stop is up to how the browser reads its last few
 * milliseconds -- in Chrome three or four in ten did not (100 to 250 px in a tenth of a second) -- and in a feed that is
 * nothing but such flicks each miss is a swipe that did nothing. So the track is looked at just after the finger has
 * left: on its way home again, it is sent on.
 */
export function useFlick(ref: RefObject<HTMLElement | null>, axis: 'x' | 'y', o: {
  /** Off while the page is seen close up: a finger then moves the page. */
  on: boolean;
  /** Whether a flick that starts here may go that way: not while a column of tall pages has further to scroll. */
  may?: (target: Element, way: 1 | -1) => boolean;
  /** One stop on, or back, the way the finger went. */
  go: (way: 1 | -1) => void;
}): void {
  const now = useRef(o);
  now.current = o;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const size = () => (axis === 'y' ? el.clientHeight : el.clientWidth) || 1;
    const at = () => Math.abs(axis === 'y' ? el.scrollTop : el.scrollLeft);
    let from: { main: number; cross: number; home: number; on: boolean; back: boolean } | null = null;
    let trail: Array<{ t: number; main: number }> = [];
    let timers: Array<ReturnType<typeof setTimeout>> = [];
    const point = (t: Touch) => (axis === 'y' ? { main: t.clientY, cross: t.clientX } : { main: t.clientX, cross: t.clientY });
    const start = (e: TouchEvent) => {
      timers.forEach(clearTimeout);
      timers = [];
      if (e.touches.length !== 1 || !now.current.on) { from = null; return; }
      const p = point(e.touches[0]);
      const t = e.target as Element;
      const may = now.current.may;
      from = { ...p, home: Math.round(at() / size()) * size(), on: !may || may(t, 1), back: !may || may(t, -1) };
      trail = [{ t: e.timeStamp, main: p.main }];
    };
    const move = (e: TouchEvent) => {
      if (!from) return;
      if (e.touches.length !== 1) { from = null; return; }
      trail.push({ t: e.timeStamp, main: point(e.touches[0]).main });
      while (trail.length > 2 && e.timeStamp - trail[0].t > 100) trail.shift();
    };
    const end = (e: TouchEvent) => {
      const f = from;
      from = null;
      if (!f || e.changedTouches.length !== 1) return;
      const p = point(e.changedTouches[0]);
      const first = trail[0];
      const way = flickWay({ d: p.main - f.main, across: p.cross - f.cross, speed: (p.main - first.main) / Math.max(1, e.timeStamp - first.t), size: size() });
      if (!way || !(way > 0 ? f.on : f.back)) return;
      const away = () => Math.abs(at() - f.home);
      let before = 0;
      timers = [
        setTimeout(() => { before = away(); }, 60),
        setTimeout(() => { const d = away(); if (d < 2 || d < before - 1) now.current.go(way); }, 110),
      ];
    };
    const passive = { passive: true } as const;
    el.addEventListener('touchstart', start, passive);
    el.addEventListener('touchmove', move, passive);
    el.addEventListener('touchend', end, passive);
    return () => {
      timers.forEach(clearTimeout);
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
    };
  }, [ref, axis]);
}
