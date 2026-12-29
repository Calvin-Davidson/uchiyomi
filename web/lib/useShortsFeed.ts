'use client';
import { useCallback, useMemo } from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useAdultShown } from '@/components/AdultToggle';
import { api } from './api';
import { feedKey, feedPath, isShelf, type Feed, type FeedPage, type Mine, type ShortCard } from './shorts';

const FEEDS = ['shorts', 'feed'] as const;
const PAGE = 8;
const SHELF_PAGE = 20;
type Pages = InfiniteData<FeedPage, string | null>;

/**
 * A feed as far as it has been read. Kept as it is for as long as the app is open on it, and half an hour after: what was
 * dealt does not change, so it is never asked for again behind somebody's back. A shelf is, each time it is opened: what
 * they read since belongs on it (`fresh`).
 */
export function useShortsFeed(feed: Feed, o: { fresh?: boolean } = {}) {
  const qc = useQueryClient();
  const adult = useAdultShown();
  const key = useMemo(() => [...FEEDS, feedKey(feed), adult], [feed.kind, feed.group, adult]); // eslint-disable-line react-hooks/exhaustive-deps
  const query = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam, signal }) => api<FeedPage>(feedPath(feed, pageParam, isShelf(feed) ? SHELF_PAGE : PAGE), { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: o.fresh ? 'always' : false,
    // Nothing there yet: a new group's first shorts take a minute or two to come in, and this is where they are waited for.
    refetchInterval: (q) => (!isShelf(feed) && q.state.data && !q.state.data.pages.some((p) => p.content.length) ? 10_000 : false),
  });
  const cards = useMemo(() => {
    const seen = new Set<string>();
    return (query.data?.pages ?? []).flatMap((p) => p.content).filter((c) => !seen.has(c.id) && !!seen.add(c.id));
  }, [query.data]);
  return { query, cards, key, adultHidden: !!query.data?.pages[0]?.adultHidden, restart: useCallback(() => qc.resetQueries({ queryKey: key }), [qc, key]) };
}

/** Change what is known of one short in every feed it is in. */
export function useShortUpdate(): (id: string, mine: Partial<Mine>) => void {
  const qc = useQueryClient();
  return useCallback((id, mine) => {
    const change = (c: ShortCard): ShortCard => (c.id === id ? { ...c, mine: { ...c.mine, ...mine } } : c);
    qc.setQueriesData<Pages>({ queryKey: FEEDS }, (d) => d && { ...d, pages: d.pages.map((p) => (p.content.some((c) => c.id === id) ? { ...p, content: p.content.map(change) } : p)) });
    qc.setQueryData<ShortCard>(['shorts', 'one', id], (c) => c && change(c));
  }, [qc]);
}
