'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ART } from '@/lib/art';
import { useAuth } from '@/lib/auth';
import { bytes, relativeTime } from '@/lib/format';
import { t as tr } from '@/lib/i18n';
import { cannotMake, doingText, groupHref, groupRefusal, iso, NEW_GROUP_HREF, shortsText, unreadText, type ShortGroup } from '@/lib/shortGroups';
import { shortsHref } from '@/lib/shorts';
import { useGroupOptions, useShortGroups } from '@/lib/useShortGroups';
import { EmptyState } from './EmptyState';
import { IcMore, IcPlus, IcStar } from './icons';
import { GroupCover, GroupsHeader, GroupTag, SaidLine, useGroupActions } from './ShortGroupBits';
import { ShortGroupEditor } from './ShortGroupEditor';
import { ShortGroupPage } from './ShortGroupPage';

/**
 * /shorts/groups/: every Short Group this reader can see; `?id=` is one of them, `?edit=` its settings and `?new` those
 * of a group that is not there yet. Inside the app's own shell, unlike the feed: this is looking after, not reading.
 */
export function ShortGroupsScreen() {
  const { user } = useAuth();
  const p = useSearchParams();
  const [id, edit] = [p.get('id'), p.get('edit')];
  if (!user?.shorts) {
    return (
      <div className="flex min-h-screen-d flex-col items-center justify-center gap-4 px-8 text-center">
        <p className="font-display text-xl font-semibold text-fog-50">{tr('Shorts is not switched on here')}</p>
        <Link href="/" className="btn-key">{tr('Home')}</Link>
      </div>
    );
  }
  if (edit || p.has('new')) return <ShortGroupEditor key={edit ?? 'new'} id={edit} />;
  if (id) return <ShortGroupPage key={id} id={id} />;
  return <GroupList />;
}

function GroupList() {
  const router = useRouter();
  const { data, isPending, isError, error, refetch } = useShortGroups({ live: true });
  const { data: options } = useGroupOptions();
  const groups = data?.content ?? [];
  const [mine, theirs] = [groups.filter((g) => g.mine), groups.filter((g) => !g.mine)];
  const why = cannotMake(options);
  const make = <button type="button" onClick={() => router.push(NEW_GROUP_HREF)} disabled={!!why} title={why ?? undefined} data-group-new className="btn-accent shrink-0 px-3.5 py-2 text-sm disabled:opacity-45"><IcPlus width={16} height={16} aria-hidden />{tr('New group')}</button>;
  const grid = 'grid grid-cols-1 gap-3 px-4 pt-3 sm:grid-cols-2 lg:grid-cols-3 lg:px-0 3xl:grid-cols-4';
  return (
    <div className="min-h-screen-d pb-6" data-short-groups>
      <GroupsHeader title={tr('Short Groups')} sub={tr('Each one is a stack of short reads that the server keeps filled.')} onBack={() => (window.history.length > 1 ? router.back() : router.push('/shorts/'))}>
        {groups.length > 0 && make}
      </GroupsHeader>
      {why && groups.length > 0 && <p className="px-4 text-xs text-fog-400 lg:px-0" data-group-why>{why}</p>}
      {isPending ? (
        <div className={grid}>{Array.from({ length: 3 }, (_, i) => <div key={i} className="skeleton h-64 rounded-2xl" />)}</div>
      ) : isError ? (
        <div className="flex flex-col items-center gap-4 px-6 py-16 text-center">
          <p className="text-sm text-fog-300">{groupRefusal(error, tr('The groups did not load.'))}</p>
          <button type="button" onClick={() => void refetch()} className="btn-key">{tr('Try again')}</button>
        </div>
      ) : !groups.length ? (
        <EmptyState art={ART.emptyLibrary} title={tr('No Short Groups yet')} sub={why ?? tr('A group says what to look for: on which sites, how long, with which tags. The server does the rest.')}>{!why && make}</EmptyState>
      ) : (
        <>
          {theirs.length > 0 && mine.length > 0 && <h2 className="px-4 pt-4 font-display text-base font-semibold text-fog-100 lg:px-0">{tr('Yours')}</h2>}
          {mine.length > 0 && <div className={grid}>{mine.map((g) => <GroupCard key={g.id} g={g} />)}</div>}
          {theirs.length > 0 && mine.length > 0 && <h2 className="px-4 pt-6 font-display text-base font-semibold text-fog-100 lg:px-0">{tr('For everybody')}</h2>}
          {theirs.length > 0 && <div className={grid}>{theirs.map((g) => <GroupCard key={g.id} g={g} />)}</div>}
        </>
      )}
    </div>
  );
}

/** One group: its cover and its numbers open its page, and the two things done most have a key of their own. */
function GroupCard({ g }: { g: ShortGroup }) {
  const { follow, menu, element } = useGroupActions(g);
  const trouble = g.status?.sources.filter((s) => s.standing !== 'usable' || s.error || s.idle === 'failing').length ?? 0;
  const facts = [
    g.sources === 1 ? tr('1 source') : tr('{n} sources', { n: g.sources }),
    g.status && g.status.bytes > 0 ? bytes(g.status.bytes) : null,
    g.readAt ? tr('last checked {when}', { when: relativeTime(g.readAt) }) : null,
  ].filter(Boolean).join(' · ');
  return (
    <div className="card group relative flex flex-col overflow-hidden" data-group-card={g.id} {...menu.bind}>
      <Link href={groupHref(g.id)} className="block flex-1">
        <div className="relative h-36">
          <GroupCover g={g} className="h-full" />
          <div aria-hidden className="absolute inset-0 bg-linear-to-t from-ink-900 via-ink-900/40 to-transparent" />
        </div>
        <div className="relative -mt-6 space-y-1.5 px-4">
          <p className="truncate font-display text-lg font-semibold text-fog-50 [text-shadow:0_1px_10px_rgba(0,0,0,0.6)]"><bdi>{g.name}</bdi></p>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fog-400">
            <GroupTag g={g} /><span>{shortsText(g.ready)} · {unreadText(g.unread)}</span>
          </p>
          <p className="text-xs text-fog-500">{facts}</p>
          {g.status && <SaidLine said={doingText(g)} />}
          {trouble > 0 && <SaidLine said={{ tone: 'warn', label: trouble === 1 ? tr('1 source has a problem') : tr('{n} sources have a problem', { n: trouble }) }} />}
        </div>
      </Link>
      <div className="flex items-center gap-1.5 px-4 pb-4 pt-3">
        <Link href={shortsHref({ kind: 'group', group: g.id })} className="btn-key btn-key-accent" data-group-read>{tr('Start reading')}</Link>
        <button type="button" onClick={follow} aria-pressed={g.followed} aria-label={tr('Follow {name}', { name: iso(g.name) })} data-group-follow className={`btn-key w-8 px-0 ${g.followed ? 'text-accent' : ''}`}>
          <IcStar width={15} height={15} fill={g.followed ? 'currentColor' : 'none'} />
        </button>
        <button type="button" onClick={(e) => menu.openFrom(e.currentTarget)} aria-haspopup="menu" aria-expanded={menu.open} aria-label={tr('Actions for {title}', { title: iso(g.name) })} data-group-more className="btn-key ms-auto w-8 px-0">
          <IcMore width={15} height={15} />
        </button>
      </div>
      {element}
    </div>
  );
}
