'use client';
import type { ReactNode } from 'react';
import { feedKey, type Feed, type ShortCard } from '@/lib/shorts';
import { useShortGroups } from '@/lib/useShortGroups';
import { keys, t as tr } from '@/lib/i18n';
import { IncognitoTag } from './IncognitoBanner';
import { IcCheck, IcChevronLeft, IcChevronRight, IcEyeOff, IcHeart, IcMore, IcShare } from './icons';
import type { markShort } from '@/lib/shorts';

/** Each feed's name; a Short Group has its own. `keys()` puts them in front of the translation extractor (lib/i18n.ts). */
const NAMES = keys('For you', 'Following', 'Discover', 'Favourites', 'Reading history', 'Hidden shorts');
export const FEED_NAME: Record<Exclude<Feed['kind'], 'group'>, (typeof NAMES)[number]> = {
  forYou: NAMES[0], following: NAMES[1], discover: NAMES[2], favorites: NAMES[3], history: NAMES[4], hidden: NAMES[5],
};
/** What to call a feed on screen. */
export function useFeedName(feed: Feed, card?: ShortCard): string {
  const { data } = useShortGroups({ enabled: feed.kind === 'group' });
  if (feed.kind !== 'group') return tr(FEED_NAME[feed.kind]);
  return data?.content.find((g) => g.id === feed.group)?.name ?? (card?.group?.id === feed.group ? card?.group?.name : undefined) ?? tr('Short Group');
}

/** A round key on the page. A circle, never a capsule (noPills.test.ts). */
export function RoundKey({ label, onClick, on, pressed, className = '', children }: {
  label: string; onClick: () => void; on?: boolean; pressed?: boolean; className?: string; children: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} aria-pressed={pressed}
      className={`pointer-events-auto grid h-11 w-11 shrink-0 place-items-center rounded-full bg-black/45 backdrop-blur transition active:scale-95 disabled:opacity-30 ${on ? 'text-accent' : 'text-white'} ${className}`}>
      {children}
    </button>
  );
}

/**
 * What lies over the page: where they are, what they can do with this short, and whose it is. All of it goes with a tap
 * on the page and comes back with another, and stays as they left it from short to short.
 *
 * Kept in place while it is away, only faded and out of reach (`inert`), so nothing is laid out again on the way back.
 */
export function ShortsChrome({ shown, card, feed, page, rtl, column, onLeave, onFeeds, onMore, onDetails, onMark, onHide, onShare, onGo, canBack, canNext }: {
  shown: boolean;
  card?: ShortCard;
  feed: Feed;
  page: number;
  /** The bar fills the way the pages run. */
  rtl: boolean;
  /** The feed is read by scrolling (ShortsColumn.tsx). */
  column: boolean;
  onLeave: () => void;
  onFeeds: () => void;
  onMore: () => void;
  onDetails: () => void;
  onMark: (c: ShortCard, m: Parameters<typeof markShort>[1]) => void;
  onHide: (c: ShortCard) => void;
  onShare: (c: ShortCard) => void;
  onGo: (d: 1 | -1) => void;
  canBack: boolean;
  canNext: boolean;
}) {
  const name = useFeedName(feed, card);
  const total = card?.pages.length ?? 0;
  const line = card ? [card.author, card.source.name, card.group && card.group.id !== feed.group ? card.group.name : null].filter(Boolean).join(' · ') : '';
  const mine = card?.mine;
  // On a wide screen an upright page leaves room for all of this at its sides: nothing runs across it, and no shade has to
  // lie over it. A column of tall pages is wider (ShortPages COLUMN_MAX), and a page on its side takes the whole screen.
  const [w, h] = card?.pages[page - 1] ?? [];
  const [above, below] = !column && w && h && w > h ? ['', '']
    : column || card?.strip ? ['xl:landscape:bg-none', 'xl:landscape:max-w-60 xl:landscape:bg-none'] : ['lg:landscape:bg-none', 'lg:landscape:max-w-60 lg:landscape:bg-none'];
  return (
    <div data-shorts-chrome={shown ? 'on' : 'off'} inert={!shown || undefined}
      className={`pointer-events-none absolute inset-0 z-10 transition-opacity duration-200 ${shown ? '' : 'opacity-0'}`}>
      <header className={`absolute inset-x-0 top-0 flex items-center gap-2 bg-linear-to-b from-black/80 via-black/40 to-transparent px-3 pb-8 pt-[max(0.9rem,calc(env(safe-area-inset-top)+0.55rem))] ${above}`}>
        <RoundKey label={tr('Back')} onClick={onLeave}><IcChevronLeft width={22} height={22} className="rtl:rotate-180" /></RoundKey>
        <button type="button" onClick={onFeeds} data-shorts-feeds aria-haspopup="dialog" title={tr('Choose a feed')}
          className="pointer-events-auto flex h-11 min-w-0 items-center gap-1 rounded-xl px-2 font-display text-base font-semibold text-white [text-shadow:0_1px_6px_rgb(0_0_0/0.8)]">
          <span className="truncate">{name}</span><IcChevronRight width={16} height={16} aria-hidden className="shrink-0 rotate-90" />
        </button>
        <span className="flex-1" />
        <IncognitoTag />
        <RoundKey label={tr('More options')} onClick={onMore}><IcMore width={20} height={20} /></RoundKey>
      </header>

      {card && mine && (
        <div className="absolute bottom-[max(6.5rem,calc(env(safe-area-inset-bottom)+6rem))] end-3 flex flex-col gap-3 lg:end-6">
          <RoundKey label={mine.favorite ? tr('Remove from favourites') : tr('Favourite')} pressed={mine.favorite} on={mine.favorite} onClick={() => onMark(card, { favorite: !mine.favorite })}>
            <IcHeart width={22} height={22} fill={mine.favorite ? 'currentColor' : 'none'} />
          </RoundKey>
          <RoundKey label={mine.completed ? tr('Mark unread') : tr('Mark read')} pressed={mine.completed} on={mine.completed} onClick={() => onMark(card, { read: !mine.completed })}>
            <IcCheck width={22} height={22} />
          </RoundKey>
          <RoundKey label={mine.hidden ? tr('Show again') : tr('Hide')} pressed={mine.hidden} on={mine.hidden} onClick={() => (mine.hidden ? onMark(card, { hidden: false }) : onHide(card))}>
            <IcEyeOff width={21} height={21} />
          </RoundKey>
          <RoundKey label={tr('Share')} onClick={() => onShare(card)}><IcShare width={21} height={21} /></RoundKey>
        </div>
      )}

      {/* With a finger, a swipe up goes to the next one -- but not in a column, where it reads on: past one that does not appeal
          there is this, in the corner the title leaves free. A wide screen has its own, below. */}
      {card && column && (
        <div className="absolute bottom-[max(3rem,calc(env(safe-area-inset-bottom)+2.5rem))] end-3 z-10 lg:hidden">
          <RoundKey label={tr('Next short')} onClick={() => onGo(1)}><IcChevronRight width={20} height={20} className="rotate-90" /></RoundKey>
        </div>
      )}

      {/* A mouse has no swipe: the way up and down, beside the page. The wheel and the arrow keys do the same. */}
      <div className="absolute end-6 top-1/2 hidden -translate-y-1/2 flex-col gap-3 lg:flex">
        <button type="button" disabled={!canBack} onClick={() => onGo(-1)} aria-label={tr('Previous short')} title={tr('Previous short')} className="pointer-events-auto grid h-11 w-11 place-items-center rounded-full bg-black/45 text-white backdrop-blur disabled:opacity-30">
          <IcChevronLeft width={20} height={20} className="rotate-90" />
        </button>
        <button type="button" disabled={!canNext} onClick={() => onGo(1)} aria-label={tr('Next short')} title={tr('Next short')} className="pointer-events-auto grid h-11 w-11 place-items-center rounded-full bg-black/45 text-white backdrop-blur disabled:opacity-30">
          <IcChevronRight width={20} height={20} className="rotate-90" />
        </button>
      </div>

      {card && (
        <footer className={`absolute inset-x-0 bottom-0 bg-linear-to-t from-black/85 via-black/45 to-transparent px-4 pb-[max(0.9rem,calc(env(safe-area-inset-bottom)+0.4rem))] pt-14 ${below}`}>
          <button type="button" onClick={onDetails} data-short-details aria-haspopup="dialog" title={tr('Details')} className="pointer-events-auto block max-w-[calc(100%-4rem)] text-start lg:landscape:max-w-full [text-shadow:0_1px_6px_rgb(0_0_0/0.9)]">
            <span dir="auto" className="line-clamp-2 block font-display text-base font-semibold leading-snug text-white">{card.title}</span>
            {line && <span dir="auto" className="mt-0.5 line-clamp-1 block text-xs text-fog-200">{line}</span>}
          </button>
          <div dir={rtl ? 'rtl' : 'ltr'} className="mt-2.5 flex items-center gap-3">
            <div aria-hidden className="h-0.5 flex-1 overflow-hidden rounded-[1px] bg-white/25"><div className="h-full bg-accent" style={{ width: `${total ? (page / total) * 100 : 0}%` }} /></div>
            <span dir="ltr" data-short-count={feedKey(feed)} className="shrink-0 text-2xs tabular-nums text-fog-200">{page}/{total}</span>
          </div>
        </footer>
      )}
    </div>
  );
}
