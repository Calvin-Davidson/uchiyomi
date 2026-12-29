'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { numberText } from '@/lib/format';
import { t as tr } from '@/lib/i18n';
import { groupRefusal, iso, lengthVerdict, type Draft, type GroupPreview, type PreviewLength, type PreviewTitle } from '@/lib/shortGroups';
import { useGroupPreview } from '@/lib/useShortGroups';
import { AdultToggle } from './AdultToggle';
import { SaidLine } from './ShortGroupBits';
import { Img } from './ui';

/** Titles whose length one press asks for: a request to their site each, and more of them where it does not say. */
const COUNTED = 8;
const keyOf = (t: PreviewTitle): string => `${t.source.id} ${t.id}`;

/**
 * What the settings on the form would let in, before anything is saved: titles from the first page of its sources, which
 * the server asks for it (bff lib/shorts/preview.ts). How long they are takes opening each, so that waits for a press.
 */
export function ShortGroupPreview({ draft }: { draft: Draft }) {
  const { data, isFetching, isError, error, settling, refetch } = useGroupPreview(draft, true);
  const { lengths, count, counting } = useLengths(draft);
  if (!draft.sources.length) return <Box><p className="text-sm text-fog-500">{tr('Choose a source, and titles like the ones it would collect show up here.')}</p></Box>;
  if (isError && !data) {
    return <Box><p className="text-sm text-fog-300">{groupRefusal(error, tr('The preview did not load.'))}</p><button type="button" onClick={() => void refetch()} className="btn-key mt-3">{tr('Try again')}</button></Box>;
  }
  if (!data) return <Box><p className="mb-3 text-sm text-fog-400" role="status">{tr('Asking the sites…')}</p><div className={GRID}>{Array.from({ length: 6 }, (_, i) => <div key={i} className="skeleton aspect-[2/3] rounded-xl" />)}</div></Box>;
  const left = data.content.filter((t) => !lengths[keyOf(t)]).slice(0, COUNTED);
  return (
    <Box dim={isFetching || settling}>
      <p className="text-sm text-fog-200" role="status" data-preview-count={data.could}>{tr('On the first page of these sources, {n} of {m} could fit.', { n: numberText(data.could), m: numberText(data.looked) })}</p>
      <Notes data={data} draft={draft} />
      {data.content.length > 0 && (
        <>
          <div className={`mt-4 ${GRID}`}>{data.content.map((t) => <Title key={keyOf(t)} t={t} length={lengths[keyOf(t)]} draft={draft} />)}</div>
          <div className="mt-4 space-y-2">
            <p className="max-w-prose text-[11px] leading-relaxed text-fog-500">{tr('A title’s length is only known once it is opened, so some of these may be too long.')}</p>
            {left.length > 0 && <button type="button" disabled={counting} onClick={() => void count(left)} data-preview-lengths className="btn-key">{counting ? tr('Checking…') : tr('Check their length')}</button>}
          </div>
        </>
      )}
      <div className="mt-3 empty:hidden"><AdultToggle alsoWhen={data.adultHidden} /></div>
    </Box>
  );
}

const GRID = 'grid grid-cols-3 gap-x-3 gap-y-4 sm:grid-cols-4 lg:grid-cols-3 2xl:grid-cols-4';
const Box = ({ dim, children }: { dim?: boolean; children: React.ReactNode }) => (
  <section data-group-preview aria-busy={dim || undefined}>
    <h2 className="mb-1.5 flex min-h-8 items-end px-1 text-[13px] font-semibold text-fog-300">{tr('Preview')}</h2>
    <div className={`card grad-border rounded-2xl p-4 transition-opacity ${dim ? 'opacity-60' : ''}`}>{children}</div>
  </section>
);

/** Why the rest did not fit, and what a source could not say. */
function Notes({ data, draft }: { data: GroupPreview; draft: Draft }) {
  const { out } = data;
  const why = [
    out.lang ? tr('{n} are in another language', { n: out.lang }) : null, out.tagsAny ? tr('{n} have none of the tags you want', { n: out.tagsAny }) : null,
    out.tagsNone ? tr('{n} have a tag you do not want', { n: out.tagsNone }) : null, out.adult ? tr('{n} are 18+', { n: out.adult }) : null,
  ].filter(Boolean).join(' · ');
  const tags = draft.tagsAny.length + draft.tagsNone.length > 0;
  const said = data.sources.flatMap((s): string[] => {
    const name = iso(s.name);
    if (s.problem) return [s.problem === 'slow' ? tr('{name} is taking long. Try again in a moment.', { name }) : s.problem === 'unavailable' ? tr('{name} cannot be asked right now.', { name }) : tr('{name} did not answer.', { name })];
    return tags && s.looked > 0 && !s.tagged ? [tr('{name} names no tags in its list. Yours are checked there when a title is opened.', { name })] : [];
  });
  return (
    <div className="mt-1.5 space-y-1.5">
      {why && <p className="text-xs text-fog-500" data-preview-out>{why}</p>}
      {said.map((label) => <SaidLine key={label} said={{ tone: 'warn', label }} />)}
      {data.notAsked > 0 && <p className="text-xs text-fog-500">{data.notAsked === 1 ? tr('1 more source is not asked for a preview.') : tr('{n} more sources are not asked for a preview.', { n: data.notAsked })}</p>}
    </div>
  );
}

function Title({ t, length, draft }: { t: PreviewTitle; length?: PreviewLength | 'asking' | 'failed'; draft: Draft }) {
  const v = length && typeof length === 'object' ? lengthVerdict(length, draft) : null;
  const inside = (
    <>
      <Img src={t.cover ? `/img/sources/cover?u=${encodeURIComponent(t.cover)}&source=${encodeURIComponent(t.source.id)}&w=400` : ''} alt="" className={`aspect-[2/3] rounded-xl ${v && !v.ok ? 'opacity-35' : ''}`} imgClassName="object-top" />
      <span className="mt-1.5 line-clamp-2 text-xs font-medium text-fog-100"><bdi>{t.title}</bdi></span>
      <span className="mt-0.5 block min-h-4 text-[11px]" data-preview-length={v ? (v.ok ? 'fits' : 'out') : undefined}>
        {length === 'asking' ? <span className="text-fog-500">…</span> : length === 'failed' ? <span className="text-fog-500">{tr('Length unknown')}</span>
          : v ? <SaidLine said={{ tone: v.ok ? 'ok' : 'off', label: v.text }} className="text-[11px]" /> : <span className="block truncate text-fog-500">{t.source.name}</span>}
      </span>
    </>
  );
  return t.url && /^https?:\/\//i.test(t.url)
    ? <a href={t.url} target="_blank" rel="noreferrer" title={t.tags.join(', ') || undefined} data-preview-title={t.id} className="block min-w-0">{inside}</a>
    : <div title={t.tags.join(', ') || undefined} data-preview-title={t.id} className="min-w-0">{inside}</div>;
}

/** The lengths asked for so far, one at a time: the server spaces what it asks a site, and nobody waits for eight at once. */
function useLengths(draft: Draft) {
  const [lengths, setLengths] = useState<Record<string, PreviewLength | 'asking' | 'failed'>>({});
  const [counting, setCounting] = useState(false);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);
  // Counted no further than the form allowed then. Allowed more since, those that were over are asked about again.
  const { maxPages, maxChapters } = draft;
  useEffect(() => {
    setLengths((l) => Object.fromEntries(Object.entries(l).filter(([, v]) => v !== 'failed' && (v === 'asking' || v.exact))));
  }, [maxPages, maxChapters]);
  const count = async (titles: PreviewTitle[]) => {
    const c = new AbortController();
    stop.current = c;
    setCounting(true);
    for (const t of titles) {
      const set = (v: PreviewLength | 'asking' | 'failed') => setLengths((l) => ({ ...l, [keyOf(t)]: v }));
      set('asking');
      try { set(await api<PreviewLength>('/api/shorts/groups/preview/length', { json: { source: t.source.id, title: t.id, maxPages, maxChapters }, signal: c.signal })); }
      catch { if (c.signal.aborted) return; set('failed'); }
    }
    setCounting(false);
  };
  return { lengths, count, counting };
}
