'use client';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { t as tr } from '@/lib/i18n';
import { cannotMake, doingText, groupHref } from '@/lib/shortGroups';
import { isShelf, type Feed } from '@/lib/shorts';
import { useGroupOptions, useShortGroups } from '@/lib/useShortGroups';
import { AdultToggle } from './AdultToggle';
import { ShortsFirstRun } from './ShortsFirstRun';

function Note({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-8 text-center">
      <p className="font-display text-xl font-semibold text-fog-50">{title}</p>
      {sub && <p className="mt-2 max-w-sm text-sm text-fog-400">{sub}</p>}
      {children && <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{children}</div>}
    </div>
  );
}

/** Why a feed has nothing in it, and what to do about that. */
export function ShortsEmpty({ feed, failed, gone, adultHidden, onRetry, onFeeds }: {
  feed: Feed; failed: boolean;
  /** The server knows no such group, or none they may see: it does not say which. */
  gone?: boolean;
  adultHidden: boolean; onRetry: () => void; onFeeds: () => void;
}) {
  const { data, isPending } = useShortGroups({ live: true });
  const groups = data?.content ?? [];
  const options = useGroupOptions(!!data && !groups.length);
  const feeds = <button type="button" onClick={onFeeds} className="btn-key">{tr('Choose a feed')}</button>;

  let note: ReactNode;
  if (gone) note = <Note title={tr('That Short Group is not available to you.')}>{feeds}</Note>;
  else if (failed) note = <Note title={tr('Shorts did not load')} sub={tr('The server did not answer.')}><button type="button" onClick={onRetry} className="btn-key">{tr('Try again')}</button></Note>;
  else if (adultHidden) note = <Note title={tr('Nothing to show')} sub={tr('What is here is 18+, and Show 18+ is off.')}><AdultToggle alsoWhen />{feeds}</Note>;
  else if (isShelf(feed)) note = <Note title={tr('Nothing here yet')}>{feeds}</Note>;
  else if (isPending) note = null;
  else if (!groups.length) {
    note = !options.data ? null : options.data.make.ok ? <ShortsFirstRun options={options.data} />
      : <Note title={tr('No shorts yet')} sub={`${tr('Nobody has made a public Short Group on this server.')} ${cannotMake(options.data)}`} />;
  } else if (feed.kind === 'following' && !groups.some((g) => g.followed)) note = <Note title={tr('You follow no Short Group yet')} sub={tr('Follow one from the list of feeds, and its shorts come here.')}>{feeds}</Note>;
  else if (!groups.some((g) => g.ready)) {
    // On their way, unless the group says why not: then that is what somebody waiting here has to know.
    const own = groups.find((g) => g.status);
    const said = own && !['starting', 'collecting'].includes(own.status!.doing) ? doingText(own) : null;
    note = (
      <Note title={said?.label ?? tr('Your first shorts are on their way')} sub={said ? said.hint : tr('The server is collecting them. That takes a few minutes; this page fills by itself.')}>
        <Link href={own ? groupHref(own.id) : '/shorts/groups/'} className="btn-key" data-empty-group>{tr('See what it is doing')}</Link>
      </Note>
    );
  }
  else note = <Note title={tr('Nothing here yet')}>{feeds}</Note>;
  return <div className="absolute inset-0" data-shorts-empty>{note}</div>;
}

/** Past the last short of a feed. */
export function ShortsEnd({ feed, onAgain, onFeeds }: { feed: Feed; onAgain: () => void; onFeeds: () => void }) {
  return (
    <Note title={tr('That is everything for now')} sub={isShelf(feed) ? undefined : tr('New shorts come in as the server finds them.')}>
      <button type="button" onClick={onAgain} className="btn-key btn-key-primary">{isShelf(feed) ? tr('Back to the first') : tr('Start again')}</button>
      <button type="button" onClick={onFeeds} className="btn-key">{tr('Choose a feed')}</button>
    </Note>
  );
}
