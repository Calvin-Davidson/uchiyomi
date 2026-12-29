'use client';
import { useEffect, useRef, useState } from 'react';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { canDownload, useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';
import { t as tr } from '@/lib/i18n';
import { markShort, shortCover, type Feed, type FeedPage, type ShortCard } from '@/lib/shorts';
import { useShortsFeed, useShortUpdate } from '@/lib/useShortsFeed';
import { AdultToggle } from './AdultToggle';
import { ConfirmDialog } from './ConfirmDialog';
import { IcChevronLeft, IcChevronRight, IcX } from './icons';
import { RoundKey, useFeedName } from './ShortsChrome';
import { ShortsEmpty } from './ShortsEmpty';
import { FeedsSheet } from './ShortsSheets';
import { useToast } from './Toast';
import { Img } from './ui';

/** What taking one out of each list is called, for the key on its cover. */
const takeOut = (f: Feed): string => (f.kind === 'favorites' ? tr('Remove from favourites') : f.kind === 'history' ? tr('Remove from history') : tr('Show again'));

/** Somebody's own list as covers: their favourites, what they read, what they put away. A cover opens the feed there. */
export function ShortsShelf({ feed, onOpen, onFeed, onLeave }: { feed: Feed; onOpen: (c: ShortCard) => void; onFeed: (f: Feed) => void; onLeave: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useAuth();
  const update = useShortUpdate();
  const name = useFeedName(feed);
  const { query, cards, key, adultHidden } = useShortsFeed(feed, { fresh: true });
  const [feeds, setFeeds] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(false);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;

  const foot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!foot.current || !hasNextPage || isFetchingNextPage) return;
    const io = new IntersectionObserver((e) => { if (e[0]?.isIntersecting) void fetchNextPage(); }, { rootMargin: '600px' });
    io.observe(foot.current);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, cards.length]);

  const without = (keep: (c: ShortCard) => boolean) =>
    qc.setQueryData<InfiniteData<FeedPage, string | null>>(key, (d) => d && { ...d, pages: d.pages.map((p) => ({ ...p, content: p.content.filter(keep) })) });
  const remove = async (c: ShortCard) => {
    try {
      if (feed.kind === 'history') await api(`/api/shorts/history/${c.id}`, { method: 'DELETE' });
      else update(c.id, await markShort(c.id, feed.kind === 'favorites' ? { favorite: false } : { hidden: false, disliked: false }));
      without((x) => x.id !== c.id);
    } catch { toast(tr('Could not save'), 'error'); }
  };
  const clear = async () => {
    setBusy(true);
    try { await api('/api/shorts/history', { method: 'DELETE' }); without(() => false); setClearing(false); } catch { toast(tr('Could not save'), 'error'); }
    setBusy(false);
  };
  /** One whose files went: a favourite is always here, so the heart brings it back (bff lib/shorts/storage.ts). */
  const fetchAgain = async (c: ShortCard) => {
    try { update(c.id, await markShort(c.id, { favorite: true })); toast(tr('It will be back in a few minutes, among your favourites.'), 'success'); }
    catch { toast(tr('Could not save'), 'error'); }
  };
  const under = (c: ShortCard): string => (!c.here ? (c.mine.favorite ? tr('Being fetched again') : tr('No longer here'))
    : c.mine.completed ? [tr('Read'), relativeTime(c.mine.seenAt)].filter(Boolean).join(' · ')
      : c.mine.page > 1 ? tr('Page {n} of {total}', { n: c.mine.page, total: c.pages.length }) : relativeTime(c.mine.seenAt));

  return (
    <div data-lenis-prevent data-shorts-shelf={feed.kind} className="fixed inset-0 z-40 overflow-y-auto overscroll-contain bg-ink-950">
      <header className="sticky top-0 z-10 flex items-center gap-2 bg-ink-950/85 px-3 pb-3 pt-[max(0.9rem,calc(env(safe-area-inset-top)+0.55rem))] backdrop-blur-xl lg:px-6">
        <RoundKey label={tr('Back')} onClick={onLeave}><IcChevronLeft width={22} height={22} className="rtl:rotate-180" /></RoundKey>
        <button type="button" onClick={() => setFeeds(true)} data-shorts-feeds aria-haspopup="dialog" title={tr('Choose a feed')} className="flex h-11 min-w-0 items-center gap-1 rounded-xl px-2 font-display text-base font-semibold text-fog-50">
          <span className="truncate">{name}</span><IcChevronRight width={16} height={16} aria-hidden className="shrink-0 rotate-90" />
        </button>
        <span className="flex-1" />
        <AdultToggle alsoWhen={adultHidden} />
        {feed.kind === 'history' && cards.length > 0 && <button type="button" onClick={() => setClearing(true)} data-shorts-clear className="btn-key btn-key-danger">{tr('Clear history')}</button>}
      </header>
      {query.isPending ? (
        <div className="grid grid-cols-3 gap-x-3 gap-y-5 px-4 pt-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 lg:px-6 xl:grid-cols-8">{Array.from({ length: 9 }, (_, i) => <div key={i} className="skeleton aspect-[2/3] rounded-2xl" />)}</div>
      ) : !cards.length ? (
        <ShortsEmpty feed={feed} failed={query.isError} adultHidden={adultHidden} onRetry={() => void query.refetch()} onFeeds={() => setFeeds(true)} />
      ) : (
        <div className="grid grid-cols-3 gap-x-3 gap-y-5 px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 lg:gap-x-4 lg:px-6 xl:grid-cols-8">
          {cards.map((c, i) => (
            <div key={c.id} data-shelf-short={c.id} data-here={c.here || undefined} className="relative min-w-0">
              <button type="button" disabled={!c.here} onClick={() => onOpen(c)} className="block w-full text-start">
                <Img src={shortCover(c)} alt="" eager={i < 12} className={`aspect-[2/3] rounded-2xl ${c.here ? '' : 'opacity-40'}`} imgClassName="object-top" />
                <span dir="auto" className="mt-2 line-clamp-2 block text-xs font-medium text-fog-100">{c.title}</span>
                <span className="mt-0.5 block truncate text-2xs text-fog-500">{under(c)}</span>
              </button>
              <button type="button" aria-label={`${takeOut(feed)}: ${c.title}`} title={takeOut(feed)} onClick={() => void remove(c)} className="absolute end-1.5 top-1.5 grid h-8 w-8 place-items-center rounded-full bg-black/60 text-white backdrop-blur">
                <IcX width={15} height={15} />
              </button>
              {!c.here && !c.mine.favorite && canDownload(user) && <button type="button" onClick={() => void fetchAgain(c)} className="btn-key mt-1.5 w-full px-1.5">{tr('Get it again')}</button>}
            </div>
          ))}
        </div>
      )}
      <div ref={foot} />
      {feeds && <FeedsSheet feed={feed} adultHidden={adultHidden} onPick={(f) => { setFeeds(false); onFeed(f); }} onClose={() => setFeeds(false)} />}
      {clearing && (
        <ConfirmDialog title={tr('Clear your Shorts history?')} body={tr('Shorts you have read do not come up as new again. Your favourites stay.')} confirmLabel={tr('Clear history')} danger busy={busy}
          onConfirm={() => void clear()} onClose={() => setClearing(false)} />
      )}
    </div>
  );
}
