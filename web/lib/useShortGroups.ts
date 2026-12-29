'use client';
import { useEffect, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useAdultShown } from '@/components/AdultToggle';
import { api } from './api';
import { isBusy, previewOf, type Draft, type GroupActivity, type GroupOptions, type GroupPreview, type ShortGroup } from './shortGroups';

export const GROUPS_KEY = ['shorts', 'groups'] as const;
/** Something is on its way: looked at again this often while it is on the screen, and otherwise not of its own accord. */
const BUSY_MS = 4000;

/** Every group this reader can see. `live`: kept up while one of them is collecting, for a page that is about them. */
export const useShortGroups = (o: { enabled?: boolean; live?: boolean } = {}) => useQuery({
  queryKey: GROUPS_KEY, queryFn: () => api<{ content: ShortGroup[] }>('/api/shorts/groups'), staleTime: 30_000, enabled: o.enabled ?? true,
  refetchInterval: (q) => (o.live && q.state.data?.content.some(isBusy) ? BUSY_MS : false),
});

/** What a group can be made of, and whether this account may make one. */
export function useGroupOptions(enabled = true) {
  const adult = useAdultShown();
  return useQuery({ queryKey: ['shorts', 'options', adult], queryFn: () => api<GroupOptions>('/api/shorts/options'), staleTime: 60_000, enabled });
}

/** What became of a group's titles. Asked again while `live` says that something is on its way, unless many older pages are open: each is asked for again too. */
export function useGroupActivity(id: string, live: boolean) {
  const adult = useAdultShown();
  return useInfiniteQuery({
    queryKey: ['shorts', 'activity', id, adult],
    queryFn: ({ pageParam, signal }) => api<GroupActivity>(`/api/shorts/groups/${id}/activity${pageParam ? `?cursor=${pageParam}` : ''}`, { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    refetchInterval: (q) => (live && (q.state.data?.pages.length ?? 1) <= 3 ? BUSY_MS : false),
  });
}

/** A moment without a change, and the form is taken to say what it means. */
const PAUSE_MS = 700;

/**
 * What these settings would let in. Asked once they have rested for a moment, and only for what changes the answer: the
 * server remembers what a source listed for ten minutes, so another tag asks no site again.
 */
export function useGroupPreview(draft: Draft, enabled: boolean) {
  const adult = useAdultShown();
  const want = JSON.stringify(previewOf(draft));
  const [asked, setAsked] = useState(want);
  useEffect(() => { const t = setTimeout(() => setAsked(want), PAUSE_MS); return () => clearTimeout(t); }, [want]);
  const query = useQuery({
    queryKey: ['shorts', 'preview', asked, adult], queryFn: ({ signal }) => api<GroupPreview>('/api/shorts/groups/preview', { json: JSON.parse(asked), signal }),
    enabled: enabled && (JSON.parse(asked) as Partial<Draft>).sources!.length > 0, staleTime: 10 * 60_000, retry: false, placeholderData: keepPreviousData,
  });
  return { ...query, settling: asked !== want };
}
