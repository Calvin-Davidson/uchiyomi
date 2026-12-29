'use client';
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { languageName } from '@/lib/format';
import { t as tr } from '@/lib/i18n';
import { useLayer } from '@/lib/layers';
import {
  cannotMake, changesOf, COMMON_LANGS, draftOf, filtersChanged, firstSource, groupHref, groupRefusal, iso, KNOWN_TAGS, NEW_DRAFT, problemsOf,
  type Draft, type GroupOptions, type ShortGroup, type ShortSort,
} from '@/lib/shortGroups';
import { hoursText, intervalChoices } from '@/lib/settingsChoices';
import { standingMark } from '@/lib/status';
import { GROUPS_KEY, useGroupOptions, useShortGroups } from '@/lib/useShortGroups';
import { AdultToggle } from './AdultToggle';
import { ConfirmDialog } from './ConfirmDialog';
import { GenreTagInput } from './GenreTagInput';
import { IcCheck, IcPlus, IcX } from './icons';
import { MoreOptions, NumberRow, Row, RowBlock, RowGroup, SaveScope, Segmented, SelectRow, SwitchRow } from './settings';
import { GroupsHeader, SaidLine } from './ShortGroupBits';
import { ShortGroupPreview } from './ShortGroupPreview';
import { SourceIcon } from './SourcePicker';
import { useToast } from './Toast';
import { Sheet } from './ui';

const GB = 2 ** 30;

/** The settings of a group, or of one that is not there yet (`id` null). One Save for all of it: they mean something together. */
export function ShortGroupEditor({ id }: { id: string | null }) {
  const router = useRouter();
  const groups = useShortGroups({ enabled: !!id });
  const options = useGroupOptions();
  const g = id ? groups.data?.content.find((x) => x.id === id && x.manage) : undefined;
  const back = () => (window.history.length > 1 ? router.back() : router.push('/shorts/groups/'));
  if (options.data && (id ? g : options.data.make.ok)) return <Form g={g} options={options.data} onBack={back} />;
  const waiting = options.isPending || (!!id && groups.isPending);
  return (
    <div className="min-h-screen-d">
      <GroupsHeader title={id ? tr('Edit group') : tr('New group')} onBack={back} />
      {waiting ? <div className="grid gap-3 px-4 pt-2 lg:grid-cols-2 lg:px-0">{Array.from({ length: 4 }, (_, i) => <div key={i} className="skeleton h-40 rounded-2xl" />)}</div>
        : <p className="px-6 py-16 text-center text-sm text-fog-300">{options.isError ? groupRefusal(options.error, tr('The groups did not load.')) : id ? tr('That Short Group is not available to you.') : cannotMake(options.data)}</p>}
    </div>
  );
}

function firstDraft(o: GroupOptions): Draft {
  const first = firstSource(o, document.documentElement.lang);
  return { ...NEW_DRAFT, sources: first ? [first] : [] };
}

function Form({ g, options, onBack }: { g?: ShortGroup; options: GroupOptions; onBack: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  // As it was when the form was opened: a refetch behind it changes nothing somebody is typing.
  const [was] = useState<Draft>(() => (g ? draftOf(g) : firstDraft(options)));
  const [d, setDraft] = useState<Draft>(was);
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((x) => ({ ...x, [k]: v }));
  const problems = problemsOf(d, options.sources);
  const changes = changesOf(d, was);
  const bad = Object.values(problems)[0];
  const nameId = useId();
  const aboutId = useId();
  const foot = useRef<HTMLDivElement>(null);
  useLayer('toolbar', true, { ref: foot });

  const save = async () => {
    setTried(true);
    if (bad) { document.querySelector('[data-problem]')?.scrollIntoView({ block: 'center' }); return; }
    if (g && !Object.keys(changes).length) { onBack(); return; }
    setSaving(true);
    try {
      // A new group is sent whole but for what nobody touched: the server's own defaults are the ones that count.
      const json = { ...(g ? changes : { ...changesOf(d, NEW_DRAFT), sources: d.sources }), ...(g && !('name' in changes) ? {} : { name: d.name.trim() }), ...('description' in changes ? { description: d.description.trim() || null } : {}) };
      const saved = await api<ShortGroup>(g ? `/api/shorts/groups/${g.id}` : '/api/shorts/groups', { method: g ? 'PATCH' : 'POST', json });
      qc.removeQueries({ queryKey: ['shorts', 'feed'] });
      await Promise.all([qc.invalidateQueries({ queryKey: GROUPS_KEY }), qc.invalidateQueries({ queryKey: ['shorts', 'options'] })]);
      toast(g ? tr('Saved') : tr('Group created. The server starts collecting within a minute.'), 'success');
      // An admin who made a member's group private has just stopped seeing it.
      router.replace(g && !saved.name ? '/shorts/groups/' : groupHref(saved.id));
    } catch (e) { toast(groupRefusal(e), 'error'); }
    setSaving(false);
  };
  const wrong = (k: keyof Draft) => (tried && problems[k] ? <p data-problem={k} role="alert" className="mt-2 text-xs text-rose-300">{problems[k]}</p> : null);

  return (
    <div className="min-h-screen-d" data-group-editor={g?.id ?? 'new'}>
      <GroupsHeader title={g ? tr('Edit group') : tr('New group')} sub={g ? <span dir="auto">{g.name}</span> : undefined} onBack={() => (Object.keys(changes).length ? setLeaving(true) : onBack())} />
      <div className="grid items-start gap-5 px-4 pt-2 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:px-0">
        {/* One Save for the whole form, so no row says "Saved" of itself. */}
        <SaveScope report={quiet}>
          <div className="grid min-w-0 items-start gap-5 2xl:grid-cols-2">
            <RowGroup title={tr('General')}>
              <Row stacked label={tr('Name')} htmlFor={nameId}>
                <input id={nameId} value={d.name} maxLength={80} dir="auto" required aria-invalid={tried && !!problems.name} placeholder={tr('Daily one-shots')} onChange={(e) => set('name', e.target.value)} className="field max-w-none" data-field="name" />
                {wrong('name')}
              </Row>
              <Row stacked label={tr('Description')} htmlFor={aboutId}>
                <textarea id={aboutId} value={d.description} maxLength={500} rows={2} dir="auto" onChange={(e) => set('description', e.target.value)} className="field max-w-none resize-y" data-field="description" />
              </Row>
              <Row stacked label={tr('Who sees it')} help={!options.publish && was.visibility === 'private' ? tr('An admin has to allow your account to make a group public.')
                : d.visibility === 'private' ? tr('Nobody else can see it. An admin sees how many groups you have and how much space they take, and nothing else.') : tr('Everybody on this server who has Shorts can read it.')}>
                <Segmented label={tr('Who sees it')} value={d.visibility} disabled={!options.publish && was.visibility === 'private'} onChange={(v) => set('visibility', v)}
                  options={[{ value: 'private', label: tr('Only me') }, { value: 'public', label: tr('Everybody') }]} />
              </Row>
              {g && <SwitchRow label={tr('Group is on')} help={tr('Off takes it out of every feed and stops collecting.')} on={d.enabled} onChange={(on) => set('enabled', on)} />}
            </RowGroup>

            <Sources d={d} g={g} options={options} onRemove={(id) => set('sources', d.sources.filter((s) => s !== id))} onAdd={() => setChoosing(true)} problem={wrong('sources')} />

            <RowGroup title={tr('What it collects')}>
              <RowBlock><PageRange d={d} set={set} />{wrong('minPages')}</RowBlock>
              <NumberRow label={tr('Chapters at most')} value={d.maxChapters} min={1} max={50} onSave={async (n) => set('maxChapters', n)} />
              <Languages d={d} g={g} options={options} onChange={(l) => set('langs', l)} />
              <Tags label={tr('Tags you want')} help={tr('A title needs one of these. Leave it empty to take any.')} value={d.tagsAny} onChange={(v) => set('tagsAny', v)} name="tagsAny" />
              <Tags label={tr('Tags you do not want')} help={tr('A title with one of these is left out.')} value={d.tagsNone} onChange={(v) => set('tagsNone', v)} name="tagsNone" />
              {options.adult && <SwitchRow label={tr('Allow 18+ titles')} help={tr('Readers still only see them with Show 18+ on.')} on={d.allowAdult} onChange={(on) => set('allowAdult', on)} />}
            </RowGroup>

            <RowGroup title={tr('Downloads')}>
              <SwitchRow label={tr('Automatic downloads')} help={tr('Off keeps what is there and downloads nothing new.')} on={d.collect} onChange={(on) => set('collect', on)} />
              <RowBlock><NumberRow label={tr('Unread shorts to keep ready')} value={d.buffer} min={1} max={200} onSave={async (n) => set('buffer', n)} />{wrong('buffer')}</RowBlock>
              <SelectRow label={tr('Time between checks')} help={tr('How often its sources are asked for new titles.')} value={String(d.refreshHours)} onChange={(v) => set('refreshHours', Number(v))}
                options={intervalChoices(d.refreshHours).map((h) => ({ value: String(h), label: hoursText(h) }))} />
              <SelectRow<ShortSort> label={tr('Sort by')} help={tr('The order of its own feed, and of what it collects first.')} value={d.sort} onChange={(v) => set('sort', v)}
                options={[{ value: 'random', label: tr('Random') }, { value: 'newest', label: tr('Newest first') }, { value: 'oldest', label: tr('Oldest first') }, { value: 'shortest', label: tr('Shortest first') }, { value: 'longest', label: tr('Longest first') }]} />
              <MoreOptions id="group-more" label={tr('Limits')}>
                <NumberRow label={tr('Shorts at most')} help={tr('When it is full, shorts that have been read make room, never unread ones.')} value={d.maxItems} min={1} max={5000} onSave={async (n) => set('maxItems', n)} />
                <Bound label={tr('Limit disk space')} of={tr('At most')} unit={tr('GB')} value={d.maxBytes === null ? null : Math.max(1, Math.round(d.maxBytes / GB))} start={2} max={100_000} onChange={(n) => set('maxBytes', n === null ? null : n * GB)} />
                <Bound label={tr('Remove old shorts')} help={tr('Counted from the day they came in, read or not.')} of={tr('After')} unit={tr('days')} value={d.keepDays} start={60} max={3650} onChange={(n) => set('keepDays', n)} />
                <Bound label={tr('Remove read shorts')} help={tr('This many days after everyone who opened one has finished it.')} of={tr('After')} unit={tr('days')} value={d.dropReadDays} start={7} min={0} max={3650} onChange={(n) => set('dropReadDays', n)} />
              </MoreOptions>
            </RowGroup>
          </div>
        </SaveScope>
        {/* Beside the form it stays in sight, and is taller than the window: it scrolls by itself there. */}
        <div data-lenis-prevent className="min-w-0 lg:sticky lg:top-20 lg:max-h-[calc(100dvh-11rem)] lg:overflow-y-auto lg:overscroll-contain"><ShortGroupPreview draft={d} /></div>
      </div>

      <div ref={foot} className="sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-10 mt-5 border-t border-ink-800 bg-ink-950/95 px-4 py-3 backdrop-blur lg:bottom-0 lg:px-0">
        {tried && bad ? <p className="mb-2 text-xs text-rose-300">{bad}</p>
          : g && g.ready > 0 && filtersChanged(changes) && <p className="mb-2 text-xs text-amber-300" data-group-warning>{tr('Shorts that no longer fit leave the group when you save.')}</p>}
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void save()} disabled={saving} data-group-save className="btn-accent flex-1 py-2.5 text-sm disabled:opacity-50 sm:flex-none sm:px-8">{saving ? tr('Saving…') : g ? tr('Save') : tr('Create group')}</button>
          <button type="button" onClick={() => (Object.keys(changes).length ? setLeaving(true) : onBack())} className="btn-ghost py-2.5 text-sm">{tr('Cancel')}</button>
        </div>
      </div>

      {choosing && <SourceChooser d={d} options={options} onChange={(ids) => set('sources', ids)} onClose={() => setChoosing(false)} />}
      {leaving && <ConfirmDialog title={tr('Leave without saving?')} body={tr('What you changed here is lost.')} confirmLabel={tr('Leave')} danger onConfirm={onBack} onClose={() => setLeaving(false)} />}
    </div>
  );
}
const quiet = () => {};

type Set = <K extends keyof Draft>(k: K, v: Draft[K]) => void;

/** From and to in one row: either alone says little. */
function PageRange({ d, set }: { d: Draft; set: Set }) {
  const box = (k: 'minPages' | 'maxPages', label: string) => <NumberBox label={label} value={d[k]} min={1} max={1000} onChange={(n) => set(k, n)} name={k} />;
  return <Row label={tr('Pages')} help={tr('In the whole short, across all its chapters.')}>{box('minPages', tr('Fewest pages'))}<span className="text-xs text-fog-500">–</span>{box('maxPages', tr('Most pages'))}</Row>;
}
/** A number that is taken as it is typed and put right when left: a form with one Save has nothing to wait for. */
function NumberBox({ label, value, min, max, onChange, name }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void; name: string }) {
  const [typed, setTyped] = useState<string | null>(null);
  const right = (n: number) => Math.min(max, Math.max(min, Math.floor(n)));
  return (
    <input type="number" inputMode="numeric" aria-label={label} min={min} max={max} value={typed ?? String(value)} data-field={name} className="field w-20"
      onChange={(e) => { setTyped(e.target.value); const n = Number(e.target.value); if (e.target.value.trim() && Number.isFinite(n) && right(n) === n) onChange(n); }}
      onBlur={() => { const n = Number(typed); if (typed?.trim() && Number.isFinite(n)) onChange(right(n)); setTyped(null); }} />
  );
}

/** A limit a group need not have: a switch, and the number while it is on. */
function Bound({ label, help, of, unit, value, start, min = 1, max, onChange }: {
  label: string; help?: string; of: string; unit: string; value: number | null; start: number; min?: number; max: number; onChange: (n: number | null) => void;
}) {
  return (
    <>
      <SwitchRow label={label} help={help} on={value !== null} onChange={(on) => onChange(on ? start : null)} />
      {value !== null && <NumberRow label={of} unit={unit} value={value} min={min} max={max} onSave={async (n) => onChange(n)} />}
    </>
  );
}

function Tags({ label, help, value, onChange, name }: { label: string; help: string; value: string[]; onChange: (v: string[]) => void; name: string }) {
  const id = useId();
  return <Row stacked label={label} help={help} htmlFor={id}><div data-field={name}><GenreTagInput id={id} genres={value} onChange={(v) => onChange(v.slice(0, 50))} known={KNOWN_TAGS} placeholder={tr('Add a tag…')} /></div></Row>;
}

/** What is said of a source beside its name. */
const aboutSource = (s: GroupOptions['sources'][number]): string =>
  [s.lang ? languageName(s.lang) : tr('Several languages'), s.alone ? tr('lists one-shots separately') : null, s.adult ? '18+' : null].filter(Boolean).join(' · ');

/** The sources chosen so far. One the server no longer has keeps its name, from the group itself. */
function Sources({ d, g, options, onRemove, onAdd, problem }: { d: Draft; g?: ShortGroup; options: GroupOptions; onRemove: (id: string) => void; onAdd: () => void; problem: ReactNode }) {
  const known = new Map(options.sources.map((s) => [s.id, s]));
  const names = new Map(g?.status?.sources.map((s) => [s.id, s.name]));
  const mixed = d.sources.some((id) => known.get(id)?.alone === false);
  return (
    <RowGroup title={tr('Sources')} description={mixed ? tr('Most sites have no list of just their short titles. The server opens titles there one by one to find them, and a site of long series has hardly any.') : undefined}
      action={<button type="button" onClick={onAdd} data-group-add-sources className="btn-key"><IcPlus width={14} height={14} aria-hidden />{tr('Add sources')}</button>}>
      {!d.sources.length && !problem && <p className="px-4 py-3 text-sm text-fog-500">{tr('No source yet.')}</p>}
      {problem && <div className="px-4 pb-3 pt-1">{problem}</div>}
      {d.sources.map((id) => {
        const s = known.get(id);
        const name = s?.name ?? names.get(id) ?? id;
        const mark = s ? (s.standing === 'usable' ? null : standingMark(s.standing)) : { tone: 'warn' as const, label: tr('Not available right now') };
        const foreign = !!s?.lang && d.langs.length > 0 && !d.langs.some((l) => l === s.lang || l === s.lang!.split('-')[0]);
        return (
          <div key={id} className="flex items-center gap-3 px-4 py-2.5" data-chosen-source={id}>
            <SourceIcon id={id} name={name} size={24} registered={!!s} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="truncate text-sm text-fog-100">{name}</p>
              {s && <p className="text-[11px] text-fog-500">{aboutSource(s)}</p>}
              {mark && <SaidLine said={mark} className="text-[11px]" />}
              {foreign && <SaidLine said={{ tone: 'warn', label: tr('Its titles are in {language}, which this group does not take.', { language: languageName(s!.lang!) }) }} className="text-[11px]" />}
            </div>
            <button type="button" onClick={() => onRemove(id)} aria-label={tr('Remove {name}', { name: iso(name) })} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-fog-500 transition hover:text-rose-300"><IcX width={15} height={15} /></button>
          </div>
        );
      })}
    </RowGroup>
  );
}

/**
 * Languages, only where they are a choice: a source in one language is chosen with it, so this is for the ones that have
 * several, and for a group that already names some.
 */
function Languages({ d, g, options, onChange }: { d: Draft; g?: ShortGroup; options: GroupOptions; onChange: (l: string[]) => void }) {
  const chosen = options.sources.filter((s) => d.sources.includes(s.id));
  const named = g?.settings?.langs ?? [];
  if (!chosen.some((s) => !s.lang) && !d.langs.length && !named.length) return null;
  const offered = [...new Set([...d.langs, ...named, ...chosen.flatMap((s) => s.lang ?? []), ...COMMON_LANGS])];
  return (
    <Row stacked label={tr('Languages')} help={tr('Choose none to take any language.')}>
      <div className="flex flex-wrap gap-1.5" data-field="langs">
        {offered.map((l) => {
          const on = d.langs.includes(l);
          return <button key={l} type="button" aria-pressed={on} onClick={() => onChange(on ? d.langs.filter((x) => x !== l) : [...d.langs, l])} className={`chip text-xs ${on ? 'chip-active' : ''}`}>{languageName(l)}</button>;
        })}
      </div>
    </Row>
  );
}

/** Every source there is to choose from: the ones that list their short titles alone first, then by name. */
function SourceChooser({ d, options, onChange, onClose }: { d: Draft; options: GroupOptions; onChange: (ids: string[]) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const list = useMemo(() => [...options.sources].sort((a, b) => Number(b.alone) - Number(a.alone) || a.name.localeCompare(b.name)), [options.sources]);
  const word = q.trim().toLowerCase();
  const shown = list.filter((s) => !word || s.name.toLowerCase().includes(word) || (s.lang && languageName(s.lang).toLowerCase().includes(word)));
  return (
    <Sheet title={tr('Add sources')} onClose={onClose} overBottomNav expanded footer={<button type="button" onClick={onClose} data-sources-done className="btn-key btn-key-primary w-full">{tr('Done')}</button>}>
      {list.length > 8 && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('Search sources…')} aria-label={tr('Search sources…')} className="field mb-2 max-w-none" />}
      {shown.map((s) => {
        const on = d.sources.includes(s.id);
        const mark = s.standing === 'usable' ? null : standingMark(s.standing);
        const shut = s.adult && !d.allowAdult && !on;
        return (
          <button key={s.id} type="button" role="checkbox" aria-checked={on} disabled={shut || (!on && d.sources.length >= 30)} data-source-option={s.id}
            onClick={() => onChange(on ? d.sources.filter((x) => x !== s.id) : [...d.sources, s.id])}
            className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-start transition hover:bg-white/[0.04] disabled:opacity-45">
            <SourceIcon id={s.id} name={s.name} size={24} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-fog-100">{s.name}</span>
              <span className="block text-[11px] text-fog-500">{shut ? tr('Turn on “Allow 18+ titles” first') : aboutSource(s)}</span>
              {mark && <SaidLine said={mark} className="text-[11px]" />}
            </span>
            <span aria-hidden className={`grid h-5 w-5 shrink-0 place-items-center rounded-md border ${on ? 'border-transparent bg-accent text-black' : 'border-ink-600'}`}>{on && <IcCheck width={13} height={13} strokeWidth={2.6} />}</span>
          </button>
        );
      })}
      {!shown.length && <p className="py-6 text-center text-sm text-fog-400">{word ? tr('No source is called that.') : tr('This server has no source to collect from.')}</p>}
      <div className="mt-3 empty:hidden"><AdultToggle alsoWhen={options.adultHidden > 0} /></div>
    </Sheet>
  );
}
