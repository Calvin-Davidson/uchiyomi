'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useReducedMotion } from 'framer-motion';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useReduceEffects } from '@/lib/effects';
import { t as tr } from '@/lib/i18n';
import { useLayers } from '@/lib/layers';
import { publicServerURL } from '@/lib/native';
import {
  ADVANCE_MS, feedKey, isRtl, isShelf, markShort, prefsOf, sendView, shortsHref, startPage, ViewMeter, WHEEL_AT_REST, wheelStep, type Feed, type ShortCard,
} from '@/lib/shorts';
import { useFlick } from '@/lib/useFlick';
import { useShortsFeed, useShortUpdate } from '@/lib/useShortsFeed';
import { ShortPages, type PagesHandle } from './ShortPages';
import { ShortsChrome } from './ShortsChrome';
import { ShortsEmpty, ShortsEnd } from './ShortsEmpty';
import { FeedsSheet, MoreSheet, ShortDetails } from './ShortsSheets';
import { useToast } from './Toast';

// The feed (docs/design/shorts.md): one short to a screen, up and down from one to the next. The scrolling is the
// browser's own, snapped, so it runs as smoothly as the device can; keys, the wheel and the buttons only ask it to go.
//
// Three shorts have their pages mounted: the one on screen, the next, loading ahead, and the one before. The rest are
// empty screens of the right height, so nothing moves when one is filled or emptied.

/** The short each feed was left on, for coming back to it: from its details, from the library. For this visit only. */
const places = new Map<string, string>();
const placeKey = (f: Feed, first?: string) => `${feedKey(f)}|${first ?? ''}`;
export const forgetPlace = (f: Feed, first?: string): void => { places.delete(placeKey(f, first)); };

/** This long on a short whose page is there, and the ones around it are worth loading. Somebody flicking past loads none. */
const SETTLE_MS = 160;
/** They are loaded after this long in any case: the page on screen may be one that never comes. */
const LATE_MS = 6000;

export function ShortsFeed({ feed, first, chrome, onChrome, onFeed, onLeave }: {
  feed: Feed;
  /** The short to start with: a link somebody was sent, or the cover they opened. */
  first?: string;
  chrome: boolean;
  onChrome: (on: boolean) => void;
  onFeed: (f: Feed) => void;
  onLeave: () => void;
}) {
  const toast = useToast();
  const { user } = useAuth();
  const prefs = prefsOf(user?.settings);
  const update = useShortUpdate();
  const { query, cards, adultHidden, restart } = useShortsFeed(feed);
  const known = !first || cards.some((c) => c.id === first);
  const one = useQuery({ queryKey: ['shorts', 'one', first], queryFn: () => api<ShortCard>(`/api/shorts/${first}`), enabled: !known, retry: false, staleTime: Infinity });
  // With no network the question is not even asked (React Query pauses it), and asked by itself once there is one.
  const cut = query.isPending && query.fetchStatus === 'paused';
  const ready = cut || (!query.isPending && (known || !one.isLoading));
  // A short somebody was sent comes first, and the feed goes on behind it; one opened from a shelf keeps its place there.
  // Settled once: a later page of the feed can hold that same short, and nothing may move under them when it comes in.
  const leads = useMemo(() => !!first && !(isShelf(feed) && known), [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useMemo(() => {
    const front = leads ? cards.find((c) => c.id === first) ?? one.data : undefined;
    return [...(front ? [front] : []), ...cards.filter((c) => c.here && c.id !== front?.id)];
  }, [leads, first, one.data, cards]);
  useEffect(() => { if (one.isError) toast(tr('That short is not available to you.'), 'info'); }, [one.isError, toast]);

  // Both hooks on every render and in this order (effects.test.ts).
  const plain = useReduceEffects();
  const still = useReducedMotion();
  const behavior: ScrollBehavior = plain || still ? 'instant' : 'smooth';

  const track = useRef<HTMLDivElement>(null);
  const pages = useRef<PagesHandle | null>(null);
  const [index, setIndex] = useState(0);
  const [settled, setSettled] = useState(-1);
  /** The short on screen, once a page of it is drawn. */
  const [arrived, setArrived] = useState<string>();
  const [zoom, setZoom] = useState(1);
  const [sheet, setSheet] = useState<'feeds' | 'more' | 'details' | null>(null);
  const covered = useLayers().dialog > 0;
  const card = list[index] as ShortCard | undefined;
  const [at, setAt] = useState<{ id?: string; page: number; reached: number }>({ page: 1, reached: 0 });
  const here = at.id === card?.id ? at : { page: card ? startPage(card) : 1, reached: 0 };

  // ---- where they are ----
  const place = placeKey(feed, first);
  const placed = useRef(false);
  const height = useRef(0);
  const jump = (i: number) => { const el = track.current; if (el) { el.scrollTop = i * el.clientHeight; setIndex(i); } };
  useLayoutEffect(() => {
    if (!ready || placed.current || !list.length) return;
    placed.current = true;
    const was = places.get(place) ?? first;
    jump(Math.max(0, list.findIndex((c) => c.id === was)));
  }, [ready, list, place, first]);
  useEffect(() => { if (placed.current && card) places.set(place, card.id); }, [card?.id, place]); // eslint-disable-line react-hooks/exhaustive-deps
  const there = !!card && arrived === card.id;
  useEffect(() => { const t = setTimeout(() => setSettled(index), there ? SETTLE_MS : LATE_MS); return () => clearTimeout(t); }, [index, there]);
  // Turned on its side, or its window resized: the same short, at its new place.
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    height.current = el.clientHeight;
    const ro = new ResizeObserver(() => {
      if (el.clientHeight === height.current) return;
      height.current = el.clientHeight;
      el.scrollTop = nowRef.current.index * el.clientHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    if (!ready || index < list.length - 4 || !hasNextPage || isFetchingNextPage) return;
    // The server did not answer: asked again after a while, for as long as they are near the end.
    const t = setTimeout(() => void fetchNextPage(), isFetchNextPageError ? 5000 : 0);
    return () => clearTimeout(t);
  }, [ready, index, list.length, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  /** To the short after this one, or before. From the one on screen, so a held key goes one at a time. */
  const go = (d: 1 | -1) => {
    const el = track.current;
    if (!el) return;
    const from = Math.round(el.scrollTop / el.clientHeight);
    const to = Math.max(0, Math.min(list.length, from + d));
    if (to === from) return;
    setZoom(1);
    el.scrollTo({ top: to * el.clientHeight, behavior });
  };

  useFlick(track, 'y', {
    on: zoom <= 1, go,
    may: (t, way) => {
      const column = t.closest('[data-short-column]');
      return !column || (way > 0 ? column.scrollHeight - column.clientHeight - column.scrollTop : column.scrollTop) < 4;
    },
  });

  // ---- what they read ----
  const meter = useMemo(() => new ViewMeter(), [card?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const nowRef = useRef({ index, meter, id: card?.id });
  nowRef.current = { index, meter, id: card?.id };
  const onPage = useCallback((page: number, reached: number) => { nowRef.current.meter.turn(page, reached); setAt({ id: nowRef.current.id, page, reached }); }, []);
  const onDrawn = useCallback((n: number) => { nowRef.current.meter.draw(n); setArrived(nowRef.current.id); }, []);
  const id = card?.id;
  useEffect(() => {
    if (!id) return;
    const say = (leaving: boolean) => {
      const r = meter.take(leaving);
      // A report that is lost is a few seconds of reading not counted. Nothing is worth stopping anybody for.
      if (r) sendView(id, r, leaving).then((mine) => update(id, mine), () => {});
    };
    const every = setInterval(() => say(false), 1000);
    const onHide = () => { if (document.hidden) { meter.run(false); say(true); } else meter.run(true); };
    document.addEventListener('visibilitychange', onHide);
    return () => { clearInterval(every); document.removeEventListener('visibilitychange', onHide); meter.run(false); say(true); };
  }, [id, meter, update]);
  useEffect(() => { meter.run(!covered && !document.hidden); }, [meter, covered]);

  const mark = useCallback((c: ShortCard, m: Parameters<typeof markShort>[1]) => {
    const { read, ...rest } = m;
    update(c.id, { ...rest, ...(read === undefined ? {} : { completed: read }) });
    markShort(c.id, m).then((mine) => update(c.id, mine), () => { update(c.id, c.mine); toast(tr('Could not save'), 'error'); });
  }, [update, toast]);
  const hide = (c: ShortCard, how: 'hidden' | 'disliked') => {
    mark(c, { [how]: true });
    toast(how === 'hidden' ? tr('Hidden. It will not come up again.') : tr('You will see less like this.'), 'info', { key: 'short-hidden' });
    go(1);
  };
  const share = async (c: ShortCard) => {
    const url = publicServerURL(shortsHref({ kind: 'forYou' }, c.id), window.location.href);
    if (navigator.share) {
      try { await navigator.share({ title: c.title, url }); return; } catch (e) { if ((e as Error)?.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(url); toast(tr('Link copied'), 'success'); } catch { toast(tr('Could not copy the link'), 'error'); }
  };

  // ---- after the last page ----
  const atEnd = !!card && here.reached >= card.pages.length;
  useEffect(() => {
    if (!prefs.advance || !atEnd || covered || zoom > 1 || feed.kind === 'hidden') return;
    const t = setTimeout(() => { if (!document.hidden) go(1); }, ADVANCE_MS);
    return () => clearTimeout(t);
  }, [prefs.advance, atEnd, covered, zoom, id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- keys ----
  const rtl = !!card && isRtl(card, prefs);
  const act = useRef<(e: KeyboardEvent) => boolean>(() => false);
  act.current = (e) => {
    const forward = () => { if (!pages.current?.turn(1)) go(1); };
    const side = (d: 1 | -1) => { if (!pages.current?.turn(d, true) && (d > 0) !== rtl) go(1); };
    switch (e.key) {
      // Down reads on in a column first: it scrolls, as it would anywhere.
      case 'ArrowDown': case 'PageDown': if (!card?.strip || !pages.current?.turn(1)) go(1); return true;
      case 'ArrowUp': case 'PageUp': if (!card?.strip || !pages.current?.turn(-1)) go(-1); return true;
      case 'ArrowRight': side(1); return true;
      case 'ArrowLeft': side(-1); return true;
      case ' ': if (e.shiftKey) pages.current?.turn(-1); else forward(); return true;
      case 'c': if (!e.repeat) onChrome(!chrome); return true;
      case 'l': if (!e.repeat && card) mark(card, { favorite: !card.mine.favorite }); return true;
      case 'f': if (!e.repeat) { if (document.fullscreenElement) void document.exitFullscreen().catch(() => {}); else void document.documentElement.requestFullscreen?.().catch(() => {}); } return true;
      case 'Escape': if (!e.repeat) { if (zoom > 1) setZoom(1); else onLeave(); } return true;
      default: return false;
    }
  };
  useEffect(() => {
    // Taken before anything else hears it: a sheet closes itself on Escape, and by the time the press got here it would be
    // shut, and the same press would leave Shorts (the reader's escFoundDialog).
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || covered) return;
      const t = e.target as HTMLElement | null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
      // A button that has the focus is pressed with the space bar.
      if (e.key === ' ' && t?.closest('button, a')) return;
      if (act.current(e)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [covered]);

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
  }, [ready]);

  // The screen stays on while somebody reads (the reader's wake lock).
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const ask = async () => { try { lock = await (navigator as unknown as { wakeLock?: { request: (k: 'screen') => Promise<typeof lock> } }).wakeLock?.request('screen') ?? null; } catch { /* not allowed, or not there */ } };
    void ask();
    const again = () => { if (!document.hidden) void ask(); };
    document.addEventListener('visibilitychange', again);
    return () => { document.removeEventListener('visibilitychange', again); void lock?.release().catch(() => {}); };
  }, []);

  const startOver = () => { forgetPlace(feed, first); placed.current = false; void restart(); jump(0); };
  const pick = (f: Feed) => { setSheet(null); if (feedKey(f) === feedKey(feed)) startOver(); else onFeed(f); };
  const toggle = useCallback(() => onChrome(!chrome), [onChrome, chrome]);
  const past = useRef(go);
  past.current = go;
  const onPast = useCallback(() => past.current(1), []);

  return (
    <div className="fixed inset-0 z-40 bg-black" data-shorts={feedKey(feed)}>
      <div ref={track} data-lenis-prevent data-shorts-track data-close={zoom > 1 || undefined}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.clientHeight !== height.current) return;
          const n = Math.max(0, Math.min(list.length, Math.round(el.scrollTop / el.clientHeight)));
          if (n !== index) { setIndex(n); setZoom(1); }
        }}
        className={`hide-scrollbar h-screen-d w-full snap-y snap-mandatory overflow-x-hidden overscroll-contain ${zoom > 1 ? 'overflow-y-hidden' : 'touch-pan-x touch-pan-y overflow-y-auto'}`}>
        {list.map((c, i) => (
          <section key={c.id} data-short={c.id} aria-label={c.title} aria-hidden={i !== index || undefined} className="relative h-full w-full snap-start snap-always overflow-hidden">
            {(i === index || Math.abs(i - settled) <= 1) && (
              <ShortPages card={c} lead={i === index ? 'now' : i > index ? 'next' : 'back'} calm={settled === index} rtl={isRtl(c, prefs)} start={startPage(c)} zoom={i === index ? zoom : 1} onZoom={setZoom}
                onPage={onPage} onDrawn={onDrawn} onTap={toggle} onPast={onPast} behavior={behavior} handle={pages} />
            )}
            {(c.mine.hidden || c.mine.disliked) && feed.kind !== 'hidden' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/85 px-8 text-center" data-short-hidden>
                <p className="text-sm text-fog-300">{c.mine.disliked ? tr('You will see less like this.') : tr('Hidden. It will not come up again.')}</p>
                <button type="button" tabIndex={i === index ? 0 : -1} onClick={() => mark(c, c.mine.disliked ? { disliked: false, hidden: false } : { hidden: false })} className="btn-key">{tr('Undo')}</button>
              </div>
            )}
          </section>
        ))}
        {ready && !!list.length && (
          <section className="h-full w-full snap-start snap-always" aria-hidden={index !== list.length || undefined}>
            {hasNextPage || isFetchingNextPage
              ? <div className="flex h-full items-center justify-center text-sm text-fog-500"><span className="animate-pulse-soft">{tr('Loading…')}</span></div>
              : <ShortsEnd feed={feed} onAgain={startOver} onFeeds={() => setSheet('feeds')} />}
          </section>
        )}
      </div>

      {!ready && <div className="absolute inset-0 flex items-center justify-center text-sm text-fog-500"><span className="animate-pulse-soft">{tr('Loading…')}</span></div>}
      {ready && !list.length && <ShortsEmpty feed={feed} failed={query.isError || cut} gone={query.error instanceof ApiError && query.error.status === 404} adultHidden={adultHidden} onRetry={() => void query.refetch()} onFeeds={() => setSheet('feeds')} />}

      <ShortsChrome shown={chrome || !card} card={card} feed={feed} page={here.page} rtl={rtl} onLeave={onLeave} onFeeds={() => setSheet('feeds')} onMore={() => setSheet('more')}
        onDetails={() => setSheet('details')} onMark={mark} onHide={(c) => hide(c, 'hidden')} onShare={(c) => void share(c)} onGo={go} canBack={index > 0} canNext={index < list.length} />
      <p className="sr-only" role="status">{card?.title}</p>

      {sheet === 'feeds' && <FeedsSheet feed={feed} adultHidden={adultHidden} onPick={pick} onClose={() => setSheet(null)} />}
      {sheet === 'more' && <MoreSheet card={card} onClose={() => setSheet(null)} onDetails={() => setSheet('details')} onLess={(c) => { setSheet(null); hide(c, 'disliked'); }} onFeed={pick} />}
      {sheet === 'details' && card && <ShortDetails card={card} onClose={() => setSheet(null)} />}
    </div>
  );
}
