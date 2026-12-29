'use client';
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { languageName, relativeTime } from '@/lib/format';
import { keys, t as tr } from '@/lib/i18n';
import { iso, unreadText, type ShortGroup } from '@/lib/shortGroups';
import { feedKey, prefsOf, shortCover, type Feed, type ShortCard, type ShortsPrefs } from '@/lib/shorts';
import { useShortGroups } from '@/lib/useShortGroups';
import { AdultToggle } from './AdultToggle';
import { IcClock, IcEyeOff, IcHeart, IcInfo, IcLink, IcPlus, IcRefresh, IcSparkle, IcStar } from './icons';
import { Segmented } from './settings';
import { FEED_NAME } from './ShortsChrome';
import { Switch } from './Switch';
import { useToast } from './Toast';
import { Img, Sheet } from './ui';

/** One thing to choose, a thumb tall. */
function Choice({ icon, label, sub, on, end, onClick, href, ...rest }: {
  icon?: ReactNode; label: string; sub?: string; on?: boolean; end?: ReactNode; onClick?: () => void; href?: string; [data: `data-${string}`]: string;
}) {
  const inside = (
    <>
      {icon && <span aria-hidden className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${on ? 'bg-accent-soft text-accent' : 'bg-ink-800/80 text-fog-300'}`}>{icon}</span>}
      <span className="min-w-0 flex-1">
        <span dir="auto" className={`block truncate text-sm font-medium ${on ? 'text-accent' : 'text-fog-100'}`}>{label}</span>
        {sub && <span className="block truncate text-xs text-fog-500">{sub}</span>}
      </span>
    </>
  );
  const look = 'flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-2 text-start transition hover:bg-white/[0.04]';
  return (
    <div className="flex items-center gap-1">
      {href ? <a href={href} target="_blank" rel="noreferrer" className={look} {...rest}>{inside}</a> : <button type="button" onClick={onClick} aria-current={on || undefined} className={look} {...rest}>{inside}</button>}
      {end}
    </div>
  );
}
const Heading = ({ children }: { children: ReactNode }) => <p className="mb-1 mt-4 px-2 text-xs font-medium uppercase tracking-wider text-fog-500">{children}</p>;

const ABOUT = keys('From all your groups, most to your liking first', 'Only the Short Groups you follow', 'The public Short Groups on this server');

/** Which feed: theirs, their own lists, and every Short Group they can see, with a star to follow it. */
export function FeedsSheet({ feed, adultHidden, onPick, onClose }: { feed: Feed; adultHidden: boolean; onPick: (f: Feed) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data } = useShortGroups();
  const here = feedKey(feed);
  const follow = async (g: ShortGroup) => {
    const set = (on: boolean) => qc.setQueryData<{ content: ShortGroup[] }>(['shorts', 'groups'], (d) => d && { content: d.content.map((x) => (x.id === g.id ? { ...x, followed: on } : x)) });
    set(!g.followed);
    try {
      await api(`/api/shorts/groups/${g.id}/follow`, { method: 'PUT', json: { on: !g.followed } });
      void qc.resetQueries({ queryKey: ['shorts', 'feed', 'following'] });
    } catch { set(g.followed); toast(tr('Could not save'), 'error'); }
  };
  return (
    <Sheet title={tr('Feeds')} onClose={onClose}>
      <Choice icon={<IcSparkle width={18} height={18} />} label={tr(FEED_NAME.forYou)} sub={tr(ABOUT[0])} on={here === 'forYou'} onClick={() => onPick({ kind: 'forYou' })} data-feed="forYou" />
      <Choice icon={<IcStar width={18} height={18} />} label={tr(FEED_NAME.following)} sub={tr(ABOUT[1])} on={here === 'following'} onClick={() => onPick({ kind: 'following' })} data-feed="following" />
      <Choice icon={<IcPlus width={18} height={18} />} label={tr(FEED_NAME.discover)} sub={tr(ABOUT[2])} on={here === 'discover'} onClick={() => onPick({ kind: 'discover' })} data-feed="discover" />
      <Choice icon={<IcHeart width={18} height={18} />} label={tr(FEED_NAME.favorites)} on={here === 'favorites'} onClick={() => onPick({ kind: 'favorites' })} data-feed="favorites" />
      <Choice icon={<IcClock width={18} height={18} />} label={tr(FEED_NAME.history)} on={here === 'history'} onClick={() => onPick({ kind: 'history' })} data-feed="history" />
      <div className="flex items-end justify-between gap-3">
        <Heading>{tr('Short Groups')}</Heading>
        <Link href="/shorts/groups/" className="btn-key" data-feeds-manage>{tr('Manage')}</Link>
      </div>
      {data && !data.content.length && <p className="px-2 text-sm text-fog-500">{tr('Nothing here yet')}</p>}
      {data?.content.map((g) => (
        <Choice key={g.id} label={g.name} sub={[g.visibility === 'private' ? tr('Private') : tr('Public'), unreadText(g.unread)].join(' · ')} on={here === `group:${g.id}`}
          onClick={() => onPick({ kind: 'group', group: g.id })} data-feed={g.id}
          end={(
            <button type="button" aria-pressed={g.followed} aria-label={tr('Follow {name}', { name: iso(g.name) })} title={tr('Follow {name}', { name: g.name })} onClick={() => void follow(g)}
              className={`grid h-11 w-11 shrink-0 place-items-center rounded-full transition hover:bg-white/[0.06] ${g.followed ? 'text-accent' : 'text-fog-500'}`}>
              <IcStar width={20} height={20} fill={g.followed ? 'currentColor' : 'none'} />
            </button>
          )} />
      ))}
      <div className="mt-4 empty:hidden"><AdultToggle alsoWhen={adultHidden} /></div>
    </Sheet>
  );
}

/** What is needed less often: about this short, how they read, and what is kept about them. */
export function MoreSheet({ card, onClose, onDetails, onLess, onFeed }: {
  card?: ShortCard; onClose: () => void; onDetails: () => void; onLess: (c: ShortCard) => void; onFeed: (f: Feed) => void;
}) {
  const { user, setSettings } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const prefs = prefsOf(user?.settings);
  // Only what they chose is written down (lib/shorts.ts ShortsPrefs).
  const kept = (user?.settings?.shorts ?? {}) as Partial<ShortsPrefs>;
  const save = (p: Partial<ShortsPrefs>) => {
    const next = { ...kept, ...p };
    setSettings({ shorts: next });
    api('/api/settings', { method: 'PUT', json: { shorts: next } }).catch(() => { setSettings({ shorts: kept }); toast(tr('Could not save'), 'error'); });
  };
  const reset = async () => {
    setBusy(true);
    try {
      await api('/api/shorts/reset', { method: 'POST' });
      void qc.resetQueries({ queryKey: ['shorts', 'feed', 'forYou'] });
      toast(tr('Recommendations start over from here.'), 'success');
      onClose();
    } catch { toast(tr('Could not save'), 'error'); }
    setBusy(false);
  };
  return (
    <Sheet title={tr('More options')} onClose={onClose}>
      {card && (
        <>
          <Choice icon={<IcInfo width={18} height={18} />} label={tr('Details')} onClick={onDetails} data-more="details" />
          {card.url && <Choice icon={<IcLink width={18} height={18} />} label={card.source.name ? tr('Open on {source}', { source: card.source.name }) : tr('Open the original')} href={card.url} data-more="source" />}
          <Choice icon={<IcEyeOff width={18} height={18} />} label={tr('Less like this')} sub={tr('Hides it, and shows you less with the same tags')} onClick={() => onLess(card)} data-more="less" />
        </>
      )}
      <Heading>{tr('Reading')}</Heading>
      <div className="px-2 py-2" data-more="mode">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-fog-200">{tr('Reading mode')}</span>
          <Segmented label={tr('Reading mode')} value={prefs.mode} onChange={(mode) => save({ mode })}
            options={[{ value: 'paged', label: tr('Paged (swipe)') }, { value: 'vertical', label: tr('Webtoon (scroll)') }]} />
        </div>
        <p className="mt-1.5 text-xs text-fog-500">{prefs.mode === 'paged' ? tr('A page at a time, sideways. Up and down goes from short to short.') : tr('Scroll down to read, and straight on into the next short.')}</p>
      </div>
      {/* Neither means anything while everything is in one column. */}
      {prefs.mode === 'paged' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-2" data-more="turn">
            <span className="text-sm text-fog-200">{tr('Reading direction')}</span>
            <Segmented label={tr('Reading direction')} value={prefs.turn} onChange={(turn) => save({ turn })}
              options={[{ value: 'ltr', label: tr('Left to right') }, { value: 'rtl', label: tr('Right to left') }, { value: 'series', label: tr('Series default') }]} />
          </div>
          <div className="flex items-center justify-between gap-3 px-2 py-2">
            <span className="min-w-0 text-sm text-fog-200">{tr('Go on to the next short after the last page')}</span>
            <Switch on={prefs.advance} onChange={(advance) => save({ advance })} label={tr('Go on to the next short after the last page')} />
          </div>
        </>
      )}
      <Heading>{tr('About you')}</Heading>
      <Choice icon={<IcEyeOff width={18} height={18} />} label={tr(FEED_NAME.hidden)} onClick={() => onFeed({ kind: 'hidden' })} data-more="hidden" />
      <button type="button" disabled={busy} onClick={() => void reset()} data-more="reset" className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-start transition hover:bg-white/[0.04] disabled:opacity-45">
        <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-ink-800/80 text-fog-300"><IcRefresh width={18} height={18} /></span>
        <span className="min-w-0"><span className="block text-sm font-medium text-fog-100">{tr('Reset recommendations')}</span><span className="block text-xs text-fog-500">{tr('Forgets what you like. Your favourites and history stay.')}</span></span>
      </button>
    </Sheet>
  );
}

/** Everything known about one short, and the ways on from it. */
export function ShortDetails({ card, onClose }: { card: ShortCard; onClose: () => void }) {
  const facts = [
    card.lang ? languageName(card.lang) : null,
    card.chapters > 1 ? tr('{n} chapters', { n: card.chapters }) : null,
    card.pages.length === 1 ? tr('1 page') : tr('{n} pages', { n: card.pages.length }),
    card.publishedAt ? relativeTime(card.publishedAt) : null,
  ].filter(Boolean).join(' · ');
  return (
    <Sheet title={card.title} wrapTitle onClose={onClose}>
      <div className="flex gap-4 pb-2" data-short-about>
        <Img src={shortCover(card)} alt="" eager className="aspect-[2/3] w-28 shrink-0 rounded-xl" imgClassName="object-top" />
        <div className="min-w-0 space-y-1.5 text-sm">
          {card.author && <p dir="auto" className="text-fog-100">{card.author}</p>}
          <p className="text-xs text-fog-400">{facts}</p>
          {card.source.name && <p className="text-xs text-fog-400">{tr('From {source}', { source: card.source.name })}</p>}
          {card.group && <p dir="auto" className="text-xs text-fog-400">{tr('Short Group: {name}', { name: iso(card.group.name) })}</p>}
          {card.tags.length > 0 && <p dir="auto" className="text-xs leading-relaxed text-fog-300">{card.tags.join(' · ')}</p>}
        </div>
      </div>
      {card.summary && <p dir="auto" className="whitespace-pre-line py-2 text-sm leading-relaxed text-fog-300">{card.summary}</p>}
      <div className="flex flex-wrap gap-2 py-2">
        {card.seriesId && <Link href={`/series/?id=${card.seriesId}`} className="btn-key btn-key-primary">{tr('Open in library')}</Link>}
        {card.url && <a href={card.url} target="_blank" rel="noreferrer" className="btn-key">{card.source.name ? tr('Open on {source}', { source: card.source.name }) : tr('Open the original')}</a>}
      </div>
    </Sheet>
  );
}
