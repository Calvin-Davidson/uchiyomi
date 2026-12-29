'use client';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { bytes, numberText, relativeTime } from '@/lib/format';
import { t as tr } from '@/lib/i18n';
import {
  doingText, groupEditHref, groupRefusal, isBusy, iso, lengthText, shortsText, sourceText, titleText, unreadText, type GroupSource, type GroupTitle, type ShortGroup,
} from '@/lib/shortGroups';
import { shortCover, shortsHref } from '@/lib/shorts';
import { useGroupActivity, useShortGroups } from '@/lib/useShortGroups';
import { useContextMenu } from './ContextMenu';
import { IcBookmark, IcMore, IcPencil, IcRefresh, IcStar } from './icons';
import { GroupCover, GroupsHeader, GroupTag, SaidLine, useGroupActions } from './ShortGroupBits';
import { SourceIcon } from './SourcePicker';
import { useToast } from './Toast';
import { Img } from './ui';

/** One group: what it is doing and why, what each source gave it, and what became of its titles. */
export function ShortGroupPage({ id }: { id: string }) {
  const router = useRouter();
  const { data, isPending } = useShortGroups({ live: true });
  const g = data?.content.find((x) => x.id === id);
  const back = () => (window.history.length > 1 ? router.back() : router.push('/shorts/groups/'));
  if (g) return <Group g={g} onBack={back} />;
  return (
    <div className="min-h-screen-d">
      <GroupsHeader title={isPending ? '…' : tr('Short Group')} onBack={back} />
      {isPending
        ? <div className="px-4 lg:px-0"><div className="skeleton h-40 rounded-2xl" /></div>
        : <p className="px-6 py-16 text-center text-sm text-fog-300">{tr('That Short Group is not available to you.')}</p>}
    </div>
  );
}

function Group({ g, onBack }: { g: ShortGroup; onBack: () => void }) {
  const router = useRouter();
  const { refresh, follow, menu, element, busy } = useGroupActions(g, { onGone: () => router.replace('/shorts/groups/') });
  const said = g.status && doingText(g);
  const facts = [
    shortsText(g.ready), unreadText(g.unread), g.status && g.status.bytes > 0 ? bytes(g.status.bytes) : null, g.readAt ? tr('last checked {when}', { when: relativeTime(g.readAt) }) : null,
  ].filter(Boolean).join(' · ');
  return (
    <div className="min-h-screen-d pb-8" data-group-page={g.id}>
      <GroupsHeader title={<><span dir="auto" className="truncate">{g.name}</span><GroupTag g={g} /></>} sub={facts} onBack={onBack} />
      <div className="space-y-5 px-4 pt-2 lg:px-0">
        <GroupCover g={g} className="h-44 rounded-2xl lg:h-56" />
        {g.description && <p dir="auto" className="max-w-prose whitespace-pre-line text-sm leading-relaxed text-fog-300">{g.description}</p>}
        <div className="flex flex-wrap items-center gap-2" data-group-keys>
          <Link href={shortsHref({ kind: 'group', group: g.id })} className="btn-accent px-4 py-2 text-sm" data-group-read>{tr('Start reading')}</Link>
          <button type="button" onClick={follow} aria-pressed={g.followed} data-group-follow className={`btn-key ${g.followed ? 'btn-key-accent' : ''}`}>
            <IcStar width={14} height={14} fill={g.followed ? 'currentColor' : 'none'} aria-hidden />{g.followed ? tr('Following') : tr('Follow')}
          </button>
          {g.manage && (
            <>
              <Link href={groupEditHref(g.id)} className="btn-key" data-group-edit><IcPencil width={14} height={14} aria-hidden />{tr('Edit')}</Link>
              <button type="button" onClick={refresh} disabled={busy} data-group-refresh className="btn-key"><IcRefresh width={14} height={14} aria-hidden />{tr('Check for new titles')}</button>
            </>
          )}
          <button type="button" onClick={(e) => menu.openFrom(e.currentTarget)} aria-haspopup="menu" aria-expanded={menu.open} aria-label={tr('Actions for {title}', { title: iso(g.name) })} data-group-more className="btn-key w-8 px-0">
            <IcMore width={15} height={15} />
          </button>
        </div>
        {said && (
          <div className="card grad-border p-4" data-group-status={g.status!.doing}>
            <SaidLine said={said} className="text-sm font-medium" />
            {said.hint && <p className="mt-1 max-w-prose ps-[1.15rem] text-xs leading-relaxed text-fog-400">{said.hint}</p>}
          </div>
        )}
        {g.status && <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"><Sources list={g.status.sources} /><Activity g={g} /></div>}
      </div>
      {element}
    </div>
  );
}

const Part = ({ title, children, ...rest }: { title: string; children: ReactNode; [data: `data-${string}`]: string }) => (
  <section className="min-w-0" {...rest}>
    <h2 className="mb-1.5 px-1 text-[13px] font-semibold text-fog-300">{title}</h2>
    <div className="card grad-border divide-y divide-ink-800/80 overflow-hidden rounded-2xl">{children}</div>
  </section>
);

/** Where it looks, and what that brought: a source that gives a group nothing should be easy to spot. */
function Sources({ list }: { list: GroupSource[] }) {
  return (
    <Part title={tr('Sources')} data-group-sources="">
      {list.map((s) => {
        const said = sourceText(s);
        return (
          <div key={s.id} className="flex items-start gap-3 px-4 py-3" data-group-source={s.id}>
            <SourceIcon id={s.id} name={s.name} size={24} registered={s.standing !== 'not_loaded'} />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="flex items-baseline justify-between gap-3 text-sm text-fog-100"><span className="truncate">{s.name}</span><span className="shrink-0 text-xs text-fog-400">{shortsText(s.held)}</span></p>
              <SaidLine said={said} />
              {/* The site's own words, for whoever can make something of them: never translated, so never instead of a sentence. */}
              {s.error && said.tone === 'warn' && <p dir="ltr" className="break-words text-start font-mono text-[11px] text-fog-500">{s.error}</p>}
              {s.opened > 0 && <p className="text-[11px] text-fog-500">{tr('Titles opened: {n} · fit: {m}', { n: numberText(s.opened), m: numberText(s.fitted) })}</p>}
            </div>
          </div>
        );
      })}
    </Part>
  );
}

function Activity({ g }: { g: ShortGroup }) {
  const { data, isPending, isError, error, hasNextPage, isFetchingNextPage, fetchNextPage, refetch } = useGroupActivity(g.id, isBusy(g));
  const coming = data?.pages[0]?.coming ?? [];
  const past = (data?.pages ?? []).flatMap((p) => p.content);
  if (isPending) return <div className="skeleton h-64 rounded-2xl" />;
  if (isError) {
    return (
      <Part title={tr('Activity')}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm text-fog-300"><span>{groupRefusal(error, tr('The activity did not load.'))}</span><button type="button" onClick={() => void refetch()} className="btn-key">{tr('Try again')}</button></div>
      </Part>
    );
  }
  return (
    <div className="min-w-0 space-y-5" data-group-activity>
      {coming.length > 0 && <Part title={tr('On their way')} data-group-coming="">{coming.map((t) => <TitleRow key={t.id} g={g} t={t} />)}</Part>}
      <Part title={tr('Activity')} data-group-past="">
        {!past.length && <p className="px-4 py-3 text-sm text-fog-500">{tr('Nothing has come in yet.')}</p>}
        {past.map((t) => <TitleRow key={t.id} g={g} t={t} />)}
        {hasNextPage && <button type="button" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()} data-group-older className="block w-full px-4 py-3 text-center text-sm text-fog-300 transition hover:bg-ink-800/40 hover:text-fog-100">{isFetchingNextPage ? tr('Loading…') : tr('Show older')}</button>}
      </Part>
    </div>
  );
}

/** One title and what became of it. A ready one opens the feed at itself. */
function TitleRow({ g, t }: { g: ShortGroup; t: GroupTitle }) {
  const qc = useQueryClient();
  const toast = useToast();
  const said = titleText(t);
  const at = `/api/shorts/groups/${g.id}/titles/${t.id}`;
  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); await Promise.all([qc.invalidateQueries({ queryKey: ['shorts', 'activity', g.id] }), qc.invalidateQueries({ queryKey: ['shorts', 'groups'] })]); }
    catch (e) { toast(groupRefusal(e), 'error'); }
  };
  const held = t.state === 'ready' || t.state === 'waiting' || t.state === 'retrying' || t.state === 'loading';
  const menu = useContextMenu(() => [
    { label: t.kept ? tr('Stop protecting') : tr('Protect from cleanup'), hook: 'keep', disabled: !held, onSelect: () => act(() => api(at, { method: 'PUT', json: { kept: !t.kept } })) },
    ...(t.url ? [{ label: tr('Open on {source}', { source: t.source.name }), hook: 'source', onSelect: () => { window.open(t.url!, '_blank', 'noopener,noreferrer'); } }] : []),
    { label: tr('Remove from this group'), hook: 'drop', divider: true, danger: true, disabled: !held, onSelect: () => act(() => api(at, { method: 'DELETE' })) },
  ], { label: t.title });
  const inside = (
    <>
      <span aria-hidden className="h-14 w-10 shrink-0 overflow-hidden rounded-md bg-ink-800">
        {t.state === 'ready' && <Img src={shortCover({ id: t.id, v: Date.parse(t.at) })} alt="" className="h-full w-full" imgClassName="object-top" />}
      </span>
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-sm text-fog-100">
          <span dir="auto" className="truncate">{t.title}</span>
          {t.kept && <IcBookmark width={13} height={13} fill="currentColor" className="shrink-0 text-accent" aria-label={tr('Protected')} />}
        </span>
        <span className="block truncate text-[11px] text-fog-500">{[t.source.name, lengthText(t), t.bytes ? bytes(t.bytes) : null].filter(Boolean).join(' · ')}</span>
        <SaidLine said={said} className="text-[11px]" />
        {t.error && <span dir="ltr" className="block break-words text-start font-mono text-[11px] text-fog-500">{t.error}</span>}
      </span>
    </>
  );
  const look = 'flex min-w-0 flex-1 items-start gap-3 text-start';
  return (
    <div className="flex items-start gap-2 px-4 py-3" data-group-title={t.id} data-state={t.state}>
      {t.state === 'ready' ? <Link href={shortsHref({ kind: 'group', group: g.id }, t.id)} className={look}>{inside}</Link> : <div className={look}>{inside}</div>}
      <button type="button" onClick={(e) => menu.openFrom(e.currentTarget)} aria-haspopup="menu" aria-expanded={menu.open} aria-label={tr('Actions for {title}', { title: iso(t.title) })} data-title-more
        className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-fog-500 transition hover:bg-ink-800 hover:text-fog-200"><IcMore width={16} height={16} /></button>
      {menu.element}
    </div>
  );
}
