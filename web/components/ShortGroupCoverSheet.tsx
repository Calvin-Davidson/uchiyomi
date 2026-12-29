'use client';
import { useRef, useState, type ReactNode } from 'react';
import { ART_MAX_BYTES, ART_MAX_MB, dataUrlOf } from '@/lib/artUpload';
import { t as tr } from '@/lib/i18n';
import type { ShortGroup } from '@/lib/shortGroups';
import { shortCover } from '@/lib/shorts';
import { useGroupActivity } from '@/lib/useShortGroups';
import { useToast } from './Toast';
import { Img, Sheet } from './ui';

type Choice = { reset: true } | { short: string } | { dataUrl: string };

/**
 * A group's cover: its newest shorts side by side, which changes with them; one of its shorts, for good; or a picture of
 * one's own. The series' cover picker (CoverPickerSheet.tsx) in small.
 */
export function GroupCoverSheet({ g, busy, onSave, onClose }: { g: ShortGroup; busy: boolean; onSave: (c: Choice) => Promise<boolean>; onClose: () => void }) {
  const toast = useToast();
  const { data } = useGroupActivity(g.id, false);
  const shorts = (data?.pages ?? []).flatMap((p) => p.content).filter((t) => t.state === 'ready').slice(0, 23);
  const [picked, setPicked] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const save = async (c: Choice) => { if (await onSave(c)) onClose(); };
  const upload = async (f: File) => {
    if (!f.type.startsWith('image/')) { toast(tr('That file is not an image this server can read.'), 'error'); return; }
    if (f.size > ART_MAX_BYTES) { toast(tr('That image is over {n} MB. Pick a smaller one.', { n: ART_MAX_MB }), 'error'); return; }
    try { await save({ dataUrl: await dataUrlOf(f) }); } catch { toast(tr('That file is not an image this server can read.'), 'error'); }
  };
  const tile = (key: string, label: string, art: ReactNode) => (
    <button key={key} type="button" disabled={busy} onClick={() => setPicked(key)} aria-pressed={picked === key} data-cover-option={key} className="group block min-w-0 text-start">
      <span className={`block aspect-[2/3] overflow-hidden rounded-xl border-2 bg-ink-900 transition ${picked === key ? 'border-accent' : 'border-ink-700 group-hover:border-fog-500'}`}>{art}</span>
      <span className={`mt-1.5 block truncate text-xs ${picked === key ? 'text-accent' : 'text-fog-300'}`}><bdi>{label}</bdi></span>
    </button>
  );
  return (
    <Sheet title={tr('Change cover')} onClose={onClose} overBottomNav
      footer={<button type="button" disabled={!picked || busy} data-cover-use onClick={() => void save(picked === 'auto' ? { reset: true } : { short: picked! })} className="btn-key btn-key-primary w-full">{tr('Use this cover')}</button>}>
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
        {tile('auto', tr('Its newest shorts'), (
          <span className="grid h-full grid-cols-2 gap-px">
            {g.art.map((a) => <Img key={a.id} src={shortCover(a)} alt="" className="h-full w-full" imgClassName="object-top" />)}
          </span>
        ))}
        {shorts.map((t) => tile(t.id, t.title, <Img src={shortCover({ id: t.id, v: Date.parse(t.at) })} alt="" className="h-full w-full" imgClassName="object-top" />))}
      </div>
      <div className="mt-4 pb-1">
        <input ref={file} type="file" accept="image/*" hidden data-cover-file onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
        <button type="button" disabled={busy} onClick={() => file.current?.click()} data-cover-upload className="btn-key">{tr('Upload your own…')}</button>
      </div>
    </Sheet>
  );
}
