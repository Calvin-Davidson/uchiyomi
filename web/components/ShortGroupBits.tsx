'use client';
// What a Short Group's card and its page have in common: its cover, how it stands, and what can be done with it.
import { useState, type ReactNode, type SyntheticEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { t as tr } from '@/lib/i18n';
import { TONE_TEXT } from '@/lib/status';
import { groupCoverUrl, groupEditHref, groupRefusal, iso, type Said, type ShortGroup } from '@/lib/shortGroups';
import { shortCover } from '@/lib/shorts';
import { GROUPS_KEY } from '@/lib/useShortGroups';
import { ConfirmDialog } from './ConfirmDialog';
import { useContextMenu, type MenuItem } from './ContextMenu';
import { IcChevronLeft } from './icons';
import { GroupCoverSheet } from './ShortGroupCoverSheet';
import { StatusGlyph } from './StatusMark';
import { useToast } from './Toast';
import { Img, OnBody } from './ui';

/** A page's top line: Back, its name, and whatever belongs at the end of it. */
export function GroupsHeader({ title, sub, onBack, children }: { title: ReactNode; sub?: ReactNode; onBack: () => void; children?: ReactNode }) {
  return (
    <header className="safe-top flex flex-wrap items-center gap-x-2 gap-y-3 px-4 pb-2 lg:px-0 lg:pt-6">
      <button type="button" onClick={onBack} aria-label={tr('Back')} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-ink-800/70 text-fog-100">
        <IcChevronLeft width={22} height={22} className="rtl:-scale-x-100" />
      </button>
      <div className="min-w-0 flex-1 basis-40">
        <h1 className="flex min-w-0 items-center gap-2.5 font-display text-2xl font-bold lg:text-3xl">{title}</h1>
        {sub && <p className="mt-0.5 text-xs text-fog-500">{sub}</p>}
      </div>
      {children}
    </header>
  );
}

/**
 * Its own cover, or its newest shorts side by side; one that holds nothing yet has a plain wash of the accent. A cover is
 * mostly upright and its place is wide, so it stands there whole and its own blur fills the sides (as in DiscoverHero).
 */
export function GroupCover({ g, className = '' }: { g: ShortGroup; className?: string }) {
  if (g.cover) {
    const src = groupCoverUrl(g);
    const hide = (e: SyntheticEvent<HTMLImageElement>) => { e.currentTarget.style.visibility = 'hidden'; };
    // Plain images, not Img: its shimmer and its broken-image tile would be blurred across the band (ForYouBand).
    return (
      <div aria-hidden className={`relative overflow-hidden bg-ink-900 ${className}`} data-group-cover="own">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt="" decoding="async" onError={hide} className="absolute inset-0 h-full w-full scale-125 object-cover opacity-50 blur-2xl" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt="" decoding="async" onError={hide} className="relative h-full w-full object-contain" />
      </div>
    );
  }
  return (
    <div aria-hidden className={`overflow-hidden bg-ink-900 ${className}`} data-group-cover={g.art.length ? 'art' : 'none'}>
      {g.art.length > 0 ? (
        <div className="grid h-full gap-px" style={{ gridTemplateColumns: `repeat(${Math.max(g.art.length, 3)}, minmax(0, 1fr))` }}>
          {g.art.map((a) => <Img key={a.id} src={shortCover(a)} alt="" className="h-full w-full" imgClassName="object-top" />)}
          {Array.from({ length: Math.max(0, 3 - g.art.length) }, (_, i) => <div key={i} className="bg-linear-to-br from-accent/25 to-transparent" />)}
        </div>
      ) : <div className="h-full w-full bg-linear-to-br from-accent/30 to-transparent" />}
    </div>
  );
}

const TAG = 'rounded-[4px] border px-1.5 text-[10px] font-semibold leading-4';
/** Who sees it, squared like a list's tags (ListBits.tsx). */
export const GroupTag = ({ g }: { g: Pick<ShortGroup, 'visibility'> }) => (
  <span className={`${TAG} ${g.visibility === 'private' ? 'border-ink-600 text-fog-300' : 'border-accent/40 text-accent'}`} data-group-tag={g.visibility}>
    {g.visibility === 'private' ? tr('Private') : tr('Public')}
  </span>
);

/** A status in words, with its glyph. The words wrap: a sentence cut short tells nobody anything. */
export function SaidLine({ said, className = '', children }: { said: Said; className?: string; children?: ReactNode }) {
  return (
    <span className={`flex min-w-0 items-start gap-1.5 text-xs ${TONE_TEXT[said.tone]} ${className}`} data-tone={said.tone}>
      <span className="mt-0.5 shrink-0"><StatusGlyph tone={said.tone} working={said.working} /></span>
      <span className="min-w-0">{said.label}{children}</span>
    </span>
  );
}

/**
 * Everything that can be done with a group, for its card's menu and its page's keys: what each asks first, and what has
 * to be looked at again afterwards. `element` carries the menu and the dialogs, and goes anywhere on the page.
 */
export function useGroupActions(g: ShortGroup, o: { onGone?: () => void } = {}) {
  const qc = useQueryClient();
  const toast = useToast();
  const router = useRouter();
  const [asking, setAsking] = useState<'empty' | 'delete' | 'cover' | null>(null);
  const [busy, setBusy] = useState(false);

  /** `feeds`: what it held may be gone, so no feed that was dealt from it is shown again as it was. */
  const run = async (fn: () => Promise<unknown>, say: { done?: string; feeds?: boolean } = {}): Promise<boolean> => {
    setBusy(true);
    try {
      await fn();
      if (say.done) toast(say.done, 'success');
      if (say.feeds) qc.removeQueries({ queryKey: ['shorts', 'feed'] });
      // Busy until this is on the screen: a second press would work from what it said before.
      await Promise.all([qc.invalidateQueries({ queryKey: GROUPS_KEY }), qc.invalidateQueries({ queryKey: ['shorts', 'activity', g.id] }), qc.invalidateQueries({ queryKey: ['shorts', 'options'] })]);
      return true;
    } catch (e) {
      toast(groupRefusal(e), 'error');
      return false;
    } finally { setBusy(false); }
  };
  const at = `/api/shorts/groups/${g.id}`;
  const patch = (json: Record<string, unknown>, done: string) => run(() => api(at, { method: 'PATCH', json }), { done, feeds: 'enabled' in json });

  const refresh = () => void run(() => api(`${at}/refresh`, { method: 'POST' }), { done: tr('Checking for new titles.') });
  const follow = () => {
    const set = (on: boolean) => qc.setQueryData<{ content: ShortGroup[] }>(GROUPS_KEY, (d) => d && { content: d.content.map((x) => (x.id === g.id ? { ...x, followed: on } : x)) });
    set(!g.followed);
    api(`${at}/follow`, { method: 'PUT', json: { on: !g.followed } })
      .then(() => qc.resetQueries({ queryKey: ['shorts', 'feed', 'following'] }), (e) => { set(g.followed); toast(groupRefusal(e), 'error'); });
  };
  const copy = () => void run(async () => {
    const made = await api<ShortGroup>(`${at}/duplicate`, { json: { name: tr('{name} (copy)', { name: g.name }).slice(0, 80) } });
    await qc.invalidateQueries({ queryKey: GROUPS_KEY });
    router.push(groupEditHref(made.id));
  });

  const s = g.settings;
  const menu = useContextMenu((): MenuItem[] => [
    ...(g.manage ? [
      { label: tr('Edit'), hook: 'edit', onSelect: () => router.push(groupEditHref(g.id)) },
      { label: tr('Change cover'), hook: 'cover', onSelect: () => setAsking('cover') },
      { label: tr('Check for new titles'), hook: 'refresh', disabled: busy, onSelect: refresh },
    ] : []),
    { label: tr('Make my own copy'), hook: 'copy', disabled: busy, onSelect: copy },
    ...(g.manage && s ? [
      { label: s.collect ? tr('Stop downloads') : tr('Resume downloads'), hook: 'collect', divider: true, disabled: busy, onSelect: () => void patch({ collect: !s.collect }, s.collect ? tr('Downloads stopped') : tr('Downloads resumed')) },
      { label: s.enabled ? tr('Turn off') : tr('Turn on'), hook: 'enabled', disabled: busy, onSelect: () => void patch({ enabled: !s.enabled }, s.enabled ? tr('Switched off') : tr('Turned on')) },
      { label: tr('Remove its shorts…'), hook: 'empty', divider: true, danger: true, disabled: busy || !(g.ready || g.status?.pending), onSelect: () => setAsking('empty') },
      { label: tr('Delete…'), hook: 'delete', danger: true, disabled: busy, onSelect: () => setAsking('delete') },
    ] : []),
  ], { label: g.name });

  const gone = tr('Its shorts are deleted from the server, unless another group holds them or somebody has them as a favourite. What people have read stays in their history.');
  const element = (
    <>
      {menu.element}
      {asking === 'empty' && (
        <OnBody>
          <ConfirmDialog title={tr('Remove the shorts of “{name}”?', { name: iso(g.name) })} body={`${gone} ${tr('Shorts you protected are kept, and the same ones are not fetched again.')}`}
            confirmLabel={tr('Remove')} danger busy={busy} onClose={() => setAsking(null)}
            onConfirm={() => void run(() => api(`${at}/clear`, { method: 'POST' }), { done: tr('Removed'), feeds: true }).then((ok) => ok && setAsking(null))} />
        </OnBody>
      )}
      {asking === 'delete' && (
        <OnBody>
          <ConfirmDialog title={tr('Delete “{name}”?', { name: iso(g.name) })} body={g.visibility === 'public' ? `${tr('It disappears for everybody on this server.')} ${gone}` : gone}
            confirmLabel={tr('Delete')} danger busy={busy} onClose={() => setAsking(null)}
            onConfirm={() => void run(() => api(at, { method: 'DELETE' }), { done: tr('Deleted'), feeds: true }).then((ok) => { if (ok) { setAsking(null); o.onGone?.(); } })} />
        </OnBody>
      )}
      {asking === 'cover' && <OnBody><GroupCoverSheet g={g} busy={busy} onClose={() => setAsking(null)} onSave={(json) => run(() => api(`${at}/cover`, { method: 'PUT', json }), { done: tr('Cover updated') })} /></OnBody>}
    </>
  );
  return { refresh, follow, menu, element, busy };
}
