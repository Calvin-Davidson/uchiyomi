// The pages of a short, for the image routes: which file holds page n, and what to do when the file is gone.
import { stat } from 'fs/promises';
import { join } from 'path';
import { one, q } from '../db';
import { realContainedPath } from '../fsGuard';
import { DL_ROOT, LIBRARY_ROOT } from '../library';
import { Params } from '../visibility';
import { groupSeenSql, heldSql, openableSql, under18, type Viewer } from './access';
import { adultSources, adultTitleSql } from './match';
import { SHORTS_FOLDER } from './store';
import { kickShorts } from './worker';

export interface PageFile {
  book: string; abs: string; page: number;
  /** A public group has it. What only their own group or their heart holds is theirs alone (routes/shorts.ts). */
  shared: boolean;
}

/**
 * The file behind page `n` of a short, counted over all its chapters, when this viewer may open it. Asked for every
 * image: an address somebody kept is worth nothing once the short is not theirs to open. Null is a 404, and never says
 * which of the reasons it was.
 */
export async function pageFile(v: Viewer, id: string, n: number): Promise<PageFile | null> {
  const p = new Params();
  const books = await q<{ id: string; root: string | null; file: string; pages: number; linked: boolean; shared: boolean }>(
    `SELECT b.id, b.root, b.file, b.pages, s.linked,
            EXISTS (SELECT 1 FROM short_group_items i JOIN short_groups g ON g.id = i.group_id
                     WHERE i.short_id = s.id AND i.released_at IS NULL AND g.enabled AND g.visibility = 'public' AND ${groupSeenSql('g', v, p)}) AS shared
       FROM shorts s LEFT JOIN lib_series l ON l.id = s.series_id
       JOIN lib_books b ON b.series_id = s.series_id AND b.pruned_at IS NULL
      WHERE s.id = ${p.add(id)}::uuid AND ${heldSql('s', v, p)} AND ${openableSql('s', 'l', v, p)}
      ORDER BY b.number, b.file`, p.values as any[]);
  let left = n;
  for (const b of books) {
    // The last file takes what is over: its count can be behind the file, and the file's own answer is the right one.
    if (left > b.pages && b !== books[books.length - 1]) { left -= b.pages; continue; }
    const abs = join(b.root || LIBRARY_ROOT, b.file);
    if (await stat(abs).catch(() => null)) return { book: b.id, abs, page: left, shared: b.shared };
    if (!b.linked) await fileGone(id);
    return null;
  }
  return null;
}

/**
 * A short's file is not there: a backup was restored, or somebody tidied by hand. It is asked for again, so its groups
 * have it back in a while, and until then no feed offers it.
 * ⚠️ Only when the folder it should be in is there. A disk that is not mounted has lost nothing, and taking its word for
 * it would download everything a second time.
 */
async function fileGone(id: string): Promise<void> {
  const dir = await realContainedPath(DL_ROOT, SHORTS_FOLDER);
  if (!dir || !(await stat(dir).catch(() => null))) return;
  const gone = await q(`UPDATE shorts SET state = 'queued', attempts = 0, retry_at = NULL, error = NULL, bytes = NULL WHERE id = $1 AND state = 'ready' AND NOT linked RETURNING 1`, [id]);
  if (gone.length) kickShorts();
}

/**
 * Where a short's own cover is on its site, for a list that names a short whose pages cannot be opened now. For what is
 * in the viewer's own lists only, and the same whatever the reason is (feed.ts listedPage).
 */
export async function coverAddress(v: Viewer, id: string): Promise<{ url: string; source: string } | null> {
  const p = new Params();
  const r = await one<{ cover_url: string | null; source_id: string }>(
    `SELECT s.cover_url, s.source_id FROM shorts s JOIN short_views v ON v.short_id = s.id AND v.user_id = ${p.add(v.userId)}::uuid
      WHERE s.id = ${p.add(id)}::uuid AND (v.history_at IS NOT NULL OR v.favorited_at IS NOT NULL OR v.hidden_at IS NOT NULL OR v.disliked_at IS NOT NULL)
        ${under18(v.ctx) ? `AND NOT ${adultTitleSql('s', p.add(adultSources()))}` : ''}`, p.values as any[]);
  return r?.cover_url ? { url: r.cover_url, source: r.source_id } : null;
}
