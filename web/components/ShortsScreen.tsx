'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { t as tr } from '@/lib/i18n';
import { feedKey, isShelf, readAddress, shortsHref, type Feed } from '@/lib/shorts';
import { forgetPlace, ShortsFeed } from './ShortsFeed';
import { ShortsShelf } from './ShortsShelf';

/**
 * /shorts/: the feed the address names (lib/shorts.ts readAddress), a screen to a short. Somebody's own lists open as a
 * shelf of covers first, and a cover opens the feed there: one step in, so Back is one step out.
 *
 * The address is changed in place and never through the router: router.replace asks the server for the route again, and
 * loads the whole page when that answer cannot be used (app/reader/page.tsx). Next keeps useSearchParams in step.
 */
export function ShortsScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const { feed, short } = readAddress(useSearchParams());
  // How they left the controls, for every feed they go through.
  const [chrome, setChrome] = useState(true);
  if (!user?.shorts) {
    return (
      <div className="flex min-h-screen-d flex-col items-center justify-center gap-4 px-8 text-center">
        <p className="font-display text-xl font-semibold text-fog-50">{tr('Shorts is not switched on here')}</p>
        <Link href="/" className="btn-key">{tr('Home')}</Link>
      </div>
    );
  }
  const show = (f: Feed) => window.history.replaceState(null, '', shortsHref(f));
  const leave = () => { if (window.history.length > 1) router.back(); else router.push('/'); };
  if (isShelf(feed) && !short) {
    return <ShortsShelf key={feedKey(feed)} feed={feed} onFeed={show} onLeave={leave}
      onOpen={(c) => { forgetPlace(feed, c.id); window.history.pushState(null, '', shortsHref(feed, c.id)); }} />;
  }
  return <ShortsFeed key={`${feedKey(feed)}|${short ?? ''}`} feed={feed} first={short} chrome={chrome} onChrome={setChrome} onFeed={show} onLeave={leave} />;
}
