// What became of a group's titles: on their way, here, given up on, let go. For those who may change the group.
//
// Read from what the group holds, not from a log: every line is a title this group picked, so nothing in it comes from
// anybody else's. ⚠️ A title can be another group's too, and was theirs first: what happened to it before this group had
// it is not told (`since`), or a failure from last week would say that somebody has been trying.
import { one, q } from '../db';
import { getSource } from '../sources';
import { ratedSql, type Viewer } from './access';
import { Params, visible } from '../visibility';
import { managed } from './groups';
import { quick } from './store';
import { tidySoon } from './worker';

/** `waiting` for its turn, `loading` now, `retrying` after a failure; then `ready`, `failed` for good, or `gone` again. */
export type TitleState = 'waiting' | 'loading' | 'retrying' | 'ready' | 'failed' | 'gone';
export interface GroupTitle {
  id: string; title: string; author: string | null; url: string | null; source: { id: string; name: string };
  state: TitleState;
  /** When that came about; for one that is on its way, when the group picked it. */
  at: string;
  chapters: number | null; pages: number | null; bytes: number | null;
  /** What was said when it last failed, and when it is tried again. */
  error: string | null; retryAt: string | null;
  /** Marked to stay, whatever the group's limits say. */
  kept: boolean;
}
export interface GroupActivity {
  /** Titles on their way, all of them, on the first page only. */
  coming: GroupTitle[];
  /** What happened, latest first. */
  content: GroupTitle[];
  next: string | null;
}

interface TitleRow {
  id: string; title: string; author: string | null; url: string | null; source_id: string; state: TitleState; at: Date; k: number;
  chapters: number | null; pages: number | null; bytes: number | null; error: string | null; retry_at: Date | null; kept: boolean;
}
/** SQL: it has failed since this group picked it. chargeTitle writes the time with every failure. */
const FAILED_HERE = `(s.attempts > 0 AND s.measured_at > i.added_at)`;
const STATE = `CASE WHEN i.failed IS NOT NULL THEN 'failed' WHEN i.released_at IS NOT NULL OR s.state NOT IN ('ready', 'queued') THEN 'gone'
                    WHEN s.state = 'ready' THEN 'ready' WHEN s.lease_until > now() THEN 'loading' WHEN ${FAILED_HERE} THEN 'retrying' ELSE 'waiting' END`;
/** SQL: when that came about. One that was here before the group picked it became theirs when they did. */
const AT = `COALESCE(i.released_at, CASE WHEN s.state = 'ready' THEN GREATEST(i.added_at, s.ready_at) END, i.added_at)`;

const COMING = `i.released_at IS NULL AND s.state = 'queued'`;
const view = (r: TitleRow): GroupTitle => ({
  id: r.id, title: r.title, author: r.author, url: r.url && /^https?:\/\//i.test(r.url) ? r.url : null, source: { id: r.source_id, name: getSource(r.source_id)?.name ?? r.source_id },
  state: r.state, at: r.at.toISOString(), chapters: r.chapters, pages: r.pages, bytes: r.bytes, error: r.error, retryAt: r.retry_at?.toISOString() ?? null, kept: r.kept,
});

/** A page of it. GroupRefused when there is no such group for them to manage. What may not be named to them is not in it, as in their history. */
export async function groupActivity(id: string, cursor: string | undefined, limit: number, v: Viewer): Promise<GroupActivity> {
  await managed(id, v);
  const rows = (where: string, order: string, p: Params, n: number) => quick<TitleRow>(
    `SELECT s.id, s.title, s.author, s.url, s.source_id, ${STATE} AS state, ${AT} AS at, (extract(epoch FROM ${AT}) * 1000000)::bigint AS k, i.kept,
            CASE WHEN s.pages_exact THEN s.chapters END AS chapters, CASE WHEN s.pages_exact THEN s.pages END AS pages,
            CASE WHEN i.released_at IS NULL AND s.state = 'ready' AND NOT s.linked THEN s.bytes END AS bytes,
            COALESCE(i.failed, CASE WHEN ${COMING} AND ${FAILED_HERE} THEN s.error END) AS error, CASE WHEN ${COMING} AND ${FAILED_HERE} THEN s.retry_at END AS retry_at
       FROM short_group_items i JOIN shorts s ON s.id = i.short_id LEFT JOIN lib_series l ON l.id = s.series_id
      WHERE i.group_id = ${p.add(id)}::uuid AND ${where} AND (NOT s.linked OR ${visible('l', v.ctx, p)}) AND ${ratedSql(v, p)}
      ORDER BY ${order} LIMIT ${p.add(n)}`, p.values as any[]);

  const after = /^(\d{1,17})_([0-9a-f-]{36})$/.exec(cursor ?? '');
  const p = new Params();
  const past = after ? ` AND (${AT}, s.id) < (timestamptz 'epoch' + ${p.add(Number(after[1]))}::bigint * interval '1 microsecond', ${p.add(after[2])}::uuid)` : '';
  const [content, coming] = await Promise.all([
    rows(`NOT (${COMING})${past}`, `${AT} DESC, s.id DESC`, p, limit + 1),
    after ? [] : rows(COMING, `(s.lease_until > now()) DESC NULLS LAST, i.added_at, s.id`, new Params(), 200),
  ]);
  const shown = content.slice(0, limit);
  const last = shown[shown.length - 1];
  return { coming: coming.map(view), content: shown.map(view), next: content.length > limit && last ? `${last.k}_${last.id}` : null };
}

/** Mark a title of the group to stay, or no longer. False when the group does not hold it. */
export async function keepTitle(id: string, short: string, on: boolean, v: Viewer): Promise<boolean> {
  await managed(id, v);
  return !!(await one('UPDATE short_group_items SET kept = $3 WHERE group_id = $1 AND short_id = $2 AND released_at IS NULL RETURNING 1', [id, short, on]));
}

/** Take one title out of the group. As with a limit's, the group does not pick it again by itself. */
export async function dropTitle(id: string, short: string, v: Viewer): Promise<boolean> {
  await managed(id, v);
  const gone = await q('UPDATE short_group_items SET released_at = now(), kept = false WHERE group_id = $1 AND short_id = $2 AND released_at IS NULL RETURNING 1', [id, short]);
  if (gone.length) tidySoon();
  return gone.length > 0;
}
