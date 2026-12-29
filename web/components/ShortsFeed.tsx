'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useReducedMotion } from 'framer-motion';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useReduceEffects } from '@/lib/effects';
import { t as tr } from '@/lib/i18n';
import { useLayers } from '@/lib/layers';
import { publicServerURL } from '@/lib/native';
import { ADVANCE_MS, feedKey, isRtl, isShelf, markShort, prefsOf, sendView, shortsHref, startPage, ViewMeter, type Feed, type ShortCard } from '@/lib/shorts';
import { useShortsFeed, useShortUpdate } from '@/lib/useShortsFeed';
import { ShortsChrome } from './ShortsChrome';
import { ShortsColumn } from './ShortsColumn';
import { ShortsEmpty, ShortsEnd } from './ShortsEmpty';
import { FeedsSheet, MoreSheet, ShortDetails } from './ShortsSheets';
import { ShortsTrack, type ShortsHandle, type ShortsViewProps } from './ShortsTrack';
import { useToast } from './Toast';

// The feed (docs/design/shorts.md): what is in it, which short is being read and for how long, and what can be done with
// one. How they lie on the screen is somebody's own choice: one to a screen, swiped from each to the next (ShortsTrack.tsx),
// or all of them in one column that is scrolled (ShortsColumn.tsx).

/** The short each feed was left on, and at which page, for coming back to it: from its details, from the library. For this visit only. */
const places = new Map<string, { id: string; page: number }>();
const placeKey = (f: Feed, first?: string) => `${feedKey(f)}|${first ?? ''}`;
export const forgetPlace = (f: Feed, first?: string): void => { places.delete(placeKey(f, first)); };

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
  // Begun again, a feed begins with its own first.
  const anew = useRef(false);
  const leads = useMemo(() => !!first && !anew.current && !(isShelf(feed) && known), [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useMemo(() => {
    const front = leads ? cards.find((c) => c.id === first) ?? one.data : undefined;
    return [...(front ? [front] : []), ...cards.filter((c) => c.here && c.id !== front?.id)];
  }, [leads, first, one.data, cards]);
  useEffect(() => { if (one.isError) toast(tr('That short is not available to you.'), 'info'); }, [one.isError, toast]);

  // Both hooks on every render and in this order (effects.test.ts).
  const plain = useReduceEffects();
  const still = useReducedMotion();
  const behavior: ScrollBehavior = plain || still ? 'instant' : 'smooth';

  const view = useRef<ShortsHandle | null>(null);
  const [zoom, setZoom] = useState(1);
  const [sheet, setSheet] = useState<'feeds' | 'more' | 'details' | null>(null);
  const covered = useLayers().dialog > 0;

  // ---- where they are ----
  const place = placeKey(feed, first);
  /** Where the pages open as they come onto the screen: where this feed was left, or at the short they were sent. */
  const open = useRef<ShortsViewProps['open'] | null>(null);
  if (!ready || !list.length) open.current = null;
  else if (!open.current) {
    const was = places.get(place);
    const i = Math.max(0, list.findIndex((c) => c.id === (was?.id ?? (anew.current ? undefined : first))));
    open.current = { index: i, page: was && was.id === list[i].id ? was.page : startPage(list[i]) };
  }
  /** Unset until they have moved: then it is where it opened. */
  const [moved, setIndex] = useState<number>();
  const index = moved ?? open.current?.index ?? 0;
  const card = list[index] as ShortCard | undefined;
  const [at, setAt] = useState<{ id?: string; page: number; reached: number }>({ page: 1, reached: 0 });
  const here = at.id === card?.id ? at : { page: !card ? 1 : open.current?.index === index ? open.current.page : startPage(card), reached: 0 };
  // Read the other way from now on: the other layout opens exactly where they are.
  const paged = prefs.mode === 'paged';
  const before = useRef(paged);
  if (open.current && before.current !== paged) open.current = { index: Math.min(index, list.length - 1), page: here.page };
  before.current = paged;
  useEffect(() => setZoom(1), [paged]);
  useEffect(() => { if (card) places.set(place, { id: card.id, page: here.page }); }, [card?.id, here.page, place]); // eslint-disable-line react-hooks/exhaustive-deps

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    if (!ready || index < list.length - 4 || !hasNextPage || isFetchingNextPage) return;
    // The server did not answer: asked again after a while, for as long as they are near the end.
    const t = setTimeout(() => void fetchNextPage(), isFetchNextPageError ? 5000 : 0);
    return () => clearTimeout(t);
  }, [ready, index, list.length, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  /** To the short after this one, or before. */
  const go = (d: 1 | -1) => view.current?.go(d);

  // ---- what they read ----
  const meter = useMemo(() => new ViewMeter(), [card?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const nowRef = useRef({ meter, id: card?.id });
  nowRef.current = { meter, id: card?.id };
  const onPage = useCallback((page: number, reached: number) => { nowRef.current.meter.turn(page, reached); setAt({ id: nowRef.current.id, page, reached }); }, []);
  const onDrawn = useCallback((n: number) => nowRef.current.meter.draw(n), []);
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
    if (!paged || !prefs.advance || !atEnd || covered || zoom > 1 || feed.kind === 'hidden') return;
    const t = setTimeout(() => { if (!document.hidden) go(1); }, ADVANCE_MS);
    return () => clearTimeout(t);
  }, [paged, prefs.advance, atEnd, covered, zoom, id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- keys ----
  const rtl = !!card && isRtl(card, prefs);
  const act = useRef<(e: KeyboardEvent) => boolean>(() => false);
  act.current = (e) => {
    const turn = (d: 1 | -1, side?: boolean) => !!view.current?.turn(d, side);
    // In a column there is no side to turn to, so these go from short to short.
    const side = (d: 1 | -1) => { if (!paged) go(d); else if (!turn(d, true) && (d > 0) !== rtl) go(1); };
    switch (e.key) {
      // Down reads on in a column first: it scrolls, as it would anywhere.
      case 'ArrowDown': case 'PageDown': if ((paged && !card?.strip) || !turn(1)) go(1); return true;
      case 'ArrowUp': case 'PageUp': if ((paged && !card?.strip) || !turn(-1)) go(-1); return true;
      case 'ArrowRight': side(1); return true;
      case 'ArrowLeft': side(-1); return true;
      case ']': if (!e.repeat) go(1); return true;
      case '[': if (!e.repeat) go(-1); return true;
      case ' ': if (e.shiftKey) turn(-1); else if (!turn(1)) go(1); return true;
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

  // The screen stays on while somebody reads (the reader's wake lock).
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const ask = async () => { try { lock = await (navigator as unknown as { wakeLock?: { request: (k: 'screen') => Promise<typeof lock> } }).wakeLock?.request('screen') ?? null; } catch { /* not allowed, or not there */ } };
    void ask();
    const again = () => { if (!document.hidden) void ask(); };
    document.addEventListener('visibilitychange', again);
    return () => { document.removeEventListener('visibilitychange', again); void lock?.release().catch(() => {}); };
  }, []);

  const startOver = () => { anew.current = true; forgetPlace(feed, first); open.current = null; setIndex(undefined); void restart(); };
  const pick = (f: Feed) => { setSheet(null); if (feedKey(f) === feedKey(feed)) startOver(); else onFeed(f); };
  const toggle = useCallback(() => onChrome(!chrome), [onChrome, chrome]);
  // Over the whole of a short, which in a column is many screens: what it says stays in the one they are looking at.
  const cover = (c: ShortCard, now: boolean) => (c.mine.hidden || c.mine.disliked) && feed.kind !== 'hidden' && (
    <div className="absolute inset-0 bg-black/85" data-short-hidden>
      <div className="h-screen-d sticky top-0 flex max-h-full flex-col items-center justify-center gap-4 px-8 text-center">
        <p className="text-sm text-fog-300">{c.mine.disliked ? tr('You will see less like this.') : tr('Hidden. It will not come up again.')}</p>
        <button type="button" tabIndex={now ? 0 : -1} onClick={() => mark(c, c.mine.disliked ? { disliked: false, hidden: false } : { hidden: false })} className="btn-key">{tr('Undo')}</button>
      </div>
    </div>
  );
  const end = hasNextPage || isFetchingNextPage
    ? <div className="flex h-full items-center justify-center text-sm text-fog-500"><span className="animate-pulse-soft">{tr('Loading…')}</span></div>
    : <ShortsEnd feed={feed} onAgain={startOver} onFeeds={() => setSheet('feeds')} />;
  const shown = open.current && { list, index, onIndex: setIndex, open: open.current, zoom, onZoom: setZoom, onPage, onDrawn, onTap: toggle, behavior, handle: view, cover, end };

  return (
    <div className="fixed inset-0 z-40 bg-black" data-shorts={feedKey(feed)}>
      {shown && (paged ? <ShortsTrack {...shown} rtl={(c) => isRtl(c, prefs)} /> : <ShortsColumn {...shown} />)}

      {!ready && <div className="absolute inset-0 flex items-center justify-center text-sm text-fog-500"><span className="animate-pulse-soft">{tr('Loading…')}</span></div>}
      {ready && !list.length && <ShortsEmpty feed={feed} failed={query.isError || cut} gone={query.error instanceof ApiError && query.error.status === 404} adultHidden={adultHidden} onRetry={() => void query.refetch()} onFeeds={() => setSheet('feeds')} />}

      <ShortsChrome shown={chrome || !card} card={card} feed={feed} page={here.page} rtl={rtl} column={!paged} onLeave={onLeave} onFeeds={() => setSheet('feeds')} onMore={() => setSheet('more')}
        onDetails={() => setSheet('details')} onMark={mark} onHide={(c) => hide(c, 'hidden')} onShare={(c) => void share(c)} onGo={go} canBack={index > 0} canNext={index < list.length} />
      <p className="sr-only" role="status">{card?.title}</p>

      {sheet === 'feeds' && <FeedsSheet feed={feed} adultHidden={adultHidden} onPick={pick} onClose={() => setSheet(null)} />}
      {sheet === 'more' && <MoreSheet card={card} onClose={() => setSheet(null)} onDetails={() => setSheet('details')} onLess={(c) => { setSheet(null); hide(c, 'disliked'); }} onFeed={pick} />}
      {sheet === 'details' && card && <ShortDetails card={card} onClose={() => setSheet(null)} />}
    </div>
  );
}
