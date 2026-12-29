'use client';
// Admin -> Settings -> Shorts: what Shorts may take of this server, what it takes now, and what members may do with it.
// A page of the console's own only while the server has Shorts (lib/settingsIndex.admin.ts, the `shorts` condition).
//
// ⚠️ Of a member's private groups it says how many there are and how much disk they take, and that is all the server
// tells (bff GET /api/admin/shorts): what is in them is theirs.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { bytes, numberText } from '@/lib/format';
import { t as tr } from '@/lib/i18n';
import { doingText, groupRefusal, type Doing, type Said } from '@/lib/shortGroups';
import { ConfirmDialog } from './ConfirmDialog';
import { NumberRow, Row, RowBlock, RowGroup, SummaryRow, SwitchRow } from './settings';
import { SaidLine } from './ShortGroupBits';
import { useToast } from './Toast';
import { OnBody } from './ui';

interface Limits { paused: boolean; maxGb: number; memberGb: number; memberGroups: number; perDay: number }
interface AdminShorts {
  settings: Limits; removing: boolean; wait: Doing | null; bytes: number; freeBytes: number | null; downloadedToday: number;
  titles: { known: number; queued: number; ready: number }; members: Array<{ id: string; name: string; groups: number; bytes: number }>;
}
const KEY = ['admin-shorts'] as const;

/** The server's own state in the words a group uses for it: they are the same reasons. */
const stateOf = (d: AdminShorts): Said => (d.wait ? doingText({ status: { doing: d.wait, pending: 0, bytes: 0, sources: [] } })
  : d.titles.queued ? { tone: 'accent', working: true, label: d.titles.queued === 1 ? tr('1 title on its way') : tr('{n} titles on their way', { n: numberText(d.titles.queued) }) } : { tone: 'ok', label: tr('Collects whenever a group runs low') });

export function ShortsSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const { data, isError, refetch } = useQuery({ queryKey: KEY, queryFn: () => api<AdminShorts>('/api/admin/shorts'), refetchInterval: (q) => (q.state.data?.removing || q.state.data?.wait === 'starting' ? 2000 : 20_000) });
  const save = async (patch: Partial<Limits>) => {
    const r = await api<{ settings: Limits }>('/api/admin/shorts', { method: 'PATCH', json: patch });
    qc.setQueryData<AdminShorts>(KEY, (d) => d && { ...d, settings: r.settings });
    void qc.invalidateQueries({ queryKey: KEY });
    void qc.invalidateQueries({ queryKey: ['shorts'] });
  };
  const removeAll = async () => {
    setBusy(true);
    try { await api('/api/admin/shorts', { method: 'DELETE' }); await qc.invalidateQueries({ queryKey: KEY }); void qc.invalidateQueries({ queryKey: ['shorts'] }); setAsking(false); }
    catch (e) { toast(groupRefusal(e, tr('Could not remove them')), 'error'); }
    setBusy(false);
  };
  if (!data) {
    return (
      <div className="card grad-border p-6 text-center text-sm text-fog-500">
        {isError ? <><p>{tr('Shorts did not load')}</p><button type="button" onClick={() => void refetch()} className="btn-key mt-3">{tr('Try again')}</button></> : tr('Loading…')}
      </div>
    );
  }
  const { settings: s, titles } = data;
  const said = stateOf(data);
  return (
    <>
      <RowGroup title={tr('Downloads')}>
        <SwitchRow id="shorts-collect" label={tr('Collect shorts')} help={tr('Off, nothing new is looked for or downloaded, for anybody. What is there can still be read.')} on={!s.paused} disabled={data.removing} onChange={(on) => save({ paused: !on })} />
        <RowBlock><SaidLine said={said} className="text-sm" />{said.hint && <p className="mt-1 ps-[1.15rem] text-[11px] leading-relaxed text-fog-500">{said.hint}</p>}</RowBlock>
        <Row label={tr('Space in use')}><span className="text-sm tabular-nums text-fog-200" data-shorts-used={data.bytes}>{tr('{used} of {max}', { used: bytes(data.bytes), max: tr('{n} GB', { n: numberText(s.maxGb) }) })}</span></Row>
        {data.freeBytes !== null && <Row label={tr('Free on the disk')}><span className="text-sm tabular-nums text-fog-200">{bytes(data.freeBytes)}</span></Row>}
        <Row label={tr('Downloaded in the last 24 hours')}><span className="text-sm tabular-nums text-fog-200">{tr('{n} of {m}', { n: numberText(data.downloadedToday), m: numberText(s.perDay) })}</span></Row>
        <Row label={tr('Titles')} help={tr('Known titles take no disk space.')}><span className="text-sm tabular-nums text-fog-200">{tr('{n} readable · {m} known', { n: numberText(titles.ready), m: numberText(titles.known) })}</span></Row>
      </RowGroup>

      <RowGroup title={tr('Limits')} description={tr('At a limit, what has been read makes room first. A disk that is nearly full stops Shorts before it stops anything else.')}>
        <RowBlock id="shorts-space"><NumberRow label={tr('Space for Shorts (GB)')} value={s.maxGb} min={1} max={100_000} onSave={(n) => save({ maxGb: n })} /></RowBlock>
        <RowBlock id="shorts-per-day"><NumberRow label={tr('Titles a day')} help={tr('Over all groups together, counted over the last 24 hours.')} value={s.perDay} min={1} max={10_000} onSave={(n) => save({ perDay: n })} /></RowBlock>
      </RowGroup>

      <RowGroup title={tr('Members')} description={tr('Of a member’s private groups you see how many there are and how much space they take, and nothing else.')}>
        <RowBlock id="shorts-member-groups"><NumberRow label={tr('Groups for each member')} help={tr('0 means only admins make groups.')} value={s.memberGroups} min={0} max={100} onSave={(n) => save({ memberGroups: n })} /></RowBlock>
        <RowBlock id="shorts-member-space"><NumberRow label={tr('Space for each member (GB)')} help={tr('What all of their groups may hold together. Admins are not held to it.')} value={s.memberGb} min={1} max={100_000} onSave={(n) => save({ memberGb: n })} /></RowBlock>
        <SummaryRow label={tr('Who may use Shorts, and publish groups')} help={tr('Set on each member: Shorts is one of the libraries they can open, and making a group public is a permission.')} href="/admin/?tab=members" />
        {data.members.map((m) => (
          <Row key={m.id} label={<span dir="auto" data-shorts-member={m.id}>{m.name}</span>}><span className="text-xs text-fog-400">{m.groups === 1 ? tr('1 group') : tr('{n} groups', { n: m.groups })} · {bytes(m.bytes)}</span></Row>
        ))}
      </RowGroup>

      <RowGroup title={tr('Remove')}>
        <RowBlock id="shorts-remove">
          <Row label={tr('Remove all shorts')} help={tr('Every file Shorts has collected, for everybody. Groups, favourites and history stay, and collecting stays off until you turn it on. Do this before going back to an older version of Uchiyomi: it would show them to everybody.')}>
            <button type="button" disabled={data.removing || busy} onClick={() => setAsking(true)} data-shorts-remove className="btn-key btn-key-danger">{data.removing ? tr('Removing…') : tr('Remove…')}</button>
          </Row>
        </RowBlock>
      </RowGroup>

      {asking && (
        <OnBody>
          <ConfirmDialog title={tr('Remove all shorts?')} body={tr('{size} are deleted from the disk, for everybody. Titles that are still wanted have to be downloaded again.', { size: bytes(data.bytes) })}
            confirmLabel={tr('Remove')} confirmText={tr('Shorts')} danger busy={busy} onConfirm={() => void removeAll()} onClose={() => setAsking(false)} />
        </OnBody>
      )}
    </>
  );
}
