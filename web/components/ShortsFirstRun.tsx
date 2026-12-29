'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { languageName } from '@/lib/format';
import { keys, t as tr } from '@/lib/i18n';
import { firstSource, groupRefusal, NEW_GROUP_HREF, type GroupOptions } from '@/lib/shortGroups';
import { useToast } from './Toast';

/** Tags most one-shots have one of, as MangaDex names them: what goes to the server is the English word. */
const MOODS = keys('Comedy', 'Romance', 'Slice of Life', 'Drama', 'Fantasy', 'Action', 'Horror', 'Mystery', 'Sci-Fi', 'School Life', 'Supernatural', 'Sports');

/**
 * The first time somebody opens Shorts and there is nothing to read: what they feel like, in which language, and off it
 * goes. It makes them one group of their own, from the sources that can list their short titles alone; everything else
 * about it can be changed later.
 */
export function ShortsFirstRun({ options }: { options: GroupOptions }) {
  const qc = useQueryClient();
  const toast = useToast();
  const from = options.sources.filter((s) => s.alone && !s.adult);
  const [moods, setMoods] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string[]>(() => { const s = firstSource(options, document.documentElement.lang); return s ? [s] : []; });
  const [busy, setBusy] = useState(false);
  const flip = (list: string[], x: string) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  const start = async () => {
    setBusy(true);
    try {
      await api('/api/shorts/groups', { json: { name: tr('Daily shorts'), sources: chosen, tagsAny: moods } });
      await qc.invalidateQueries({ queryKey: ['shorts'] });
    } catch (e) { toast(groupRefusal(e), 'error'); }
    setBusy(false);
  };
  const own = <Link href={NEW_GROUP_HREF} className="btn-key" data-first-own>{tr('Set up a group myself')}</Link>;
  if (!from.length) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-8 text-center" data-shorts-first="own">
        <p className="font-display text-xl font-semibold text-fog-50">{tr('No shorts yet')}</p>
        <p className="mb-5 mt-2 max-w-sm text-sm text-fog-400">{tr('The server collects one-shots and other short titles by itself, for Short Groups that say what to look for.')}</p>
        {own}
      </div>
    );
  }
  const chip = (on: boolean) => `chip ${on ? 'chip-active' : ''}`;
  /** Its language, and its name too where that alone would not tell it from another. */
  const called = (s: GroupOptions['sources'][number]) => (!s.lang ? s.name : from.filter((x) => x.lang === s.lang).length > 1 ? `${languageName(s.lang)} · ${s.name}` : languageName(s.lang));
  return (
    <div data-lenis-prevent className="h-full overflow-y-auto overscroll-contain" data-shorts-first="moods">
      <div className="mx-auto flex min-h-full max-w-lg flex-col justify-center gap-6 px-6 pb-10 pt-24 text-center">
        <div>
          <h1 className="font-display text-2xl font-bold text-fog-50">{tr('What do you feel like reading?')}</h1>
          <p className="mt-2 text-sm leading-relaxed text-fog-400">{tr('The server finds one-shots and other short manga by itself, and keeps a stack ready for you. Pick a few moods, or none for a bit of everything.')}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2" role="group" aria-label={tr('Moods')}>
          {MOODS.map((m) => <button key={m} type="button" aria-pressed={moods.includes(m)} onClick={() => setMoods((l) => flip(l, m))} data-mood={m} className={chip(moods.includes(m))}>{tr(m)}</button>)}
        </div>
        {from.length > 1 && (
          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wider text-fog-500 rtl:tracking-normal">{tr('Languages')}</p>
            <div className="flex flex-wrap justify-center gap-2" role="group" aria-label={tr('Languages')}>
              {from.map((s) => <button key={s.id} type="button" aria-pressed={chosen.includes(s.id)} onClick={() => setChosen((l) => flip(l, s.id))} data-first-source={s.id} title={s.name} className={chip(chosen.includes(s.id))}>{called(s)}</button>)}
            </div>
          </div>
        )}
        <div className="flex flex-col items-center gap-3">
          <button type="button" disabled={busy || !chosen.length} onClick={() => void start()} data-first-start className="btn-accent w-full max-w-xs disabled:opacity-50">{busy ? tr('Starting…') : tr('Start')}</button>
          <p className="text-xs text-fog-500">{tr('Only you will see this group. You can change it at any time.')}</p>
          {own}
        </div>
      </div>
    </div>
  );
}
