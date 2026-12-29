// A group's own cover: a picture somebody uploaded, or the first page of one of its shorts. A group without one is
// shown by the covers of its newest shorts, which the app lays out itself (groups.ts `art`).
import sharp from 'sharp';
import { one, q } from '../db';
import { cbzPageAt } from '../library';
import { Params } from '../visibility';
import { groupSeenSql, type Viewer } from './access';
import { GroupRefused, managed } from './groups';
import { pageFile } from './pages';

/** The longest side it is kept at: it is never shown larger than a card's band or a page's head. */
const MAX_PX = 1000;
/** Any member can send one: no more than an uploaded chapter's page may unpack to (imageChapter.ts), and nothing but pictures of pixels. */
const MAX_INPUT_PIXELS = 64 * 1024 * 1024;
const FORMATS: ReadonlySet<string | undefined> = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif']);

const unreadable = () => new GroupRefused(400, 'bad_image', "That file isn't a readable image.");

/**
 * Give a group its cover, or take it away again. A short's page is copied, not pointed at: the short can be cleaned up,
 * and the cover stays. Only one of the group's own, which this viewer may open, or it would be a way to look at others.
 */
export async function setCover(id: string, from: { dataUrl: string } | { short: string } | null, v: Viewer): Promise<void> {
  await managed(id, v);
  if (!from) { await q('DELETE FROM short_group_covers WHERE group_id = $1', [id]); return; }
  let raw: Buffer | undefined;
  if ('dataUrl' in from) {
    const m = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/i.exec(from.dataUrl);
    if (!m) throw unreadable();
    raw = Buffer.from(m[1], 'base64');
  } else {
    const held = await one('SELECT 1 FROM short_group_items WHERE group_id = $1 AND short_id = $2 AND released_at IS NULL', [id, from.short]);
    const f = held ? await pageFile(v, from.short, 1) : null;
    raw = f ? (await cbzPageAt(f.abs, f.page - 1).catch(() => null))?.bytes : undefined;
    if (!raw) throw new GroupRefused(404, 'not_found', 'That short is not in this group any more.');
  }
  let webp: Buffer;
  try {
    const image = sharp(raw, { limitInputPixels: MAX_INPUT_PIXELS });
    if (!FORMATS.has((await image.metadata()).format)) throw new Error('not a picture this takes');
    webp = await image.rotate().resize({ width: MAX_PX, height: MAX_PX, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  } catch { throw unreadable(); }
  await q(`INSERT INTO short_group_covers (group_id, webp) VALUES ($1, $2) ON CONFLICT (group_id) DO UPDATE SET webp = EXCLUDED.webp, changed_at = now()`, [id, webp]);
}

/** The picture, for whoever may know of the group. `shared`: everybody may, so a browser can keep it. */
export async function groupCover(id: string, v: Viewer): Promise<{ webp: Buffer; shared: boolean } | null> {
  const p = new Params();
  return one<{ webp: Buffer; shared: boolean }>(
    `SELECT c.webp, g.visibility = 'public' AS shared FROM short_group_covers c JOIN short_groups g ON g.id = c.group_id
      WHERE g.id = ${p.add(id)}::uuid AND ${groupSeenSql('g', v, p)}`, p.values as any[]);
}
