// How much Shorts keeps, and how its files go.
//
// Two steps, never one. A limit makes a GROUP let go of a title (short_group_items.released_at). Files go only when no
// group holds the title any more and nobody made it a favourite, so one group's limit never costs another anything.
// What is left is the title, its cover's address and everybody's history (short_views): all a re-download needs.
import { rm } from 'fs/promises';
import { one, q } from '../db';
import { realContainedPath } from '../fsGuard';
import { DL_ROOT } from '../library';
import { deleteSeries, deleteSeriesFiles, forgetSeries } from '../libraryAdmin';
import { SHORTS_LIBRARY, visibleToAll } from '../visibility';
import { metSql } from './match';
import { mayCollectSql } from './pick';
import { saveShortsSettings, SHORTS_FOLDER } from './store';

type Log = { info(m: string): void; warn(m: string): void };

/** The people whose reading decides for a group: its owner, or everybody when it is public. */
const readerOf = (g: string, v: string): string => `(${g}.visibility = 'public' OR ${v}.user_id = ${g}.owner_user_id)`;
/** A view that needs its short no longer: read to the end, or put away. */
const doneSql = (v: string): string => `(${v}.completed_at IS NOT NULL OR ${v}.hidden_at IS NOT NULL OR ${v}.disliked_at IS NOT NULL)`;

/** What is on disk for Shorts, all of it and by the member whose groups hold it, in bytes. */
export async function diskUse(): Promise<{ total: number; byMember: Map<string, number> }> {
  const [all, members] = await Promise.all([
    one<{ n: number }>('SELECT COALESCE(sum(bytes), 0)::bigint AS n FROM shorts WHERE series_id IS NOT NULL AND NOT linked'),
    q<{ owner: string; n: number }>(
      `SELECT x.owner, sum(x.bytes)::bigint AS n
         FROM (SELECT DISTINCT g.owner_user_id AS owner, s.id, COALESCE(s.bytes, 0) AS bytes
                 FROM short_groups g JOIN short_group_items i ON i.group_id = g.id AND i.released_at IS NULL
                 JOIN shorts s ON s.id = i.short_id AND s.state = 'ready' AND NOT s.linked
                WHERE g.owner_user_id IS NOT NULL) x
        GROUP BY x.owner`),
  ]);
  return { total: all?.n ?? 0, byMember: new Map(members.map((m) => [m.owner, m.n])) };
}

/** A group's own bounds on age: what it has had for too long, and what everyone who opened it finished long enough ago. */
export async function releaseByAge(): Promise<number> {
  const rows = await q(
    `UPDATE short_group_items i SET released_at = now()
       FROM short_groups g, shorts s
      WHERE g.id = i.group_id AND s.id = i.short_id AND s.state = 'ready' AND i.released_at IS NULL AND NOT i.kept
        AND (g.keep_days IS NOT NULL OR g.drop_read_days IS NOT NULL)
        AND (i.added_at < now() - make_interval(days => g.keep_days)
          OR EXISTS (SELECT 1 FROM short_views v WHERE v.short_id = i.short_id AND ${metSql('v')} AND ${readerOf('g', 'v')}
                     HAVING count(*) > 0 AND bool_and(${doneSql('v')})
                        AND max(COALESCE(v.last_at, v.completed_at, v.hidden_at, v.disliked_at)) < now() - make_interval(days => g.drop_read_days)))
      RETURNING 1`);
  return rows.length;
}

/**
 * Make these groups let go of up to `n` titles their readers have met: finished ones first, then those most readers
 * know, then the longest ago. Never one nobody has met: a bound is reached by reading, and a group full of unread
 * shorts needs no more. Answers how many went.
 */
export async function makeRoom(groups: readonly string[], n: number): Promise<number> {
  if (n <= 0 || !groups.length) return 0;
  const rows = await q(
    `UPDATE short_group_items x SET released_at = now()
       FROM (SELECT i.group_id, i.short_id
               FROM short_group_items i JOIN short_groups g ON g.id = i.group_id JOIN shorts s ON s.id = i.short_id AND s.state = 'ready'
              CROSS JOIN LATERAL (SELECT count(*) AS readers, bool_and(${doneSql('v')}) AS done, max(GREATEST(v.last_at, v.passed_at)) AS last
                                    FROM short_views v WHERE v.short_id = i.short_id AND ${metSql('v')} AND ${readerOf('g', 'v')}) r
              WHERE i.group_id = ANY($1::uuid[]) AND i.released_at IS NULL AND NOT i.kept AND r.readers > 0
              ORDER BY r.done DESC, r.readers DESC, r.last NULLS FIRST LIMIT $2) y
      WHERE x.group_id = y.group_id AND x.short_id = y.short_id RETURNING 1`, [groups, n]);
  return rows.length;
}

/** The same for the server's own bound: titles somebody has met, let go by every group at once, or no byte would go. */
export async function makeRoomOnDisk(n: number): Promise<number> {
  const rows = await q<{ id: string }>(
    `WITH old AS (
       SELECT s.id FROM shorts s
        CROSS JOIN LATERAL (SELECT count(*) AS readers, bool_and(${doneSql('v')}) AS done, max(GREATEST(v.last_at, v.passed_at)) AS last, bool_or(v.favorited_at IS NOT NULL) AS loved
                              FROM short_views v WHERE v.short_id = s.id AND (${metSql('v')} OR v.favorited_at IS NOT NULL)) r
        WHERE s.state = 'ready' AND NOT s.linked AND r.readers > 0 AND NOT r.loved
          AND NOT EXISTS (SELECT 1 FROM short_group_items k WHERE k.short_id = s.id AND k.kept AND k.released_at IS NULL)
        ORDER BY r.done DESC, r.last NULLS FIRST LIMIT $1),
     gone AS (UPDATE short_group_items i SET released_at = now() FROM old WHERE i.short_id = old.id AND i.released_at IS NULL)
     SELECT id FROM old`, [n]);
  return rows.length;
}

/**
 * Remove the files of what nobody holds, up to `max` titles. `all`: whoever holds it (Remove all shorts).
 *
 * The state changes first, so no feed serves a title whose pages are going; then the steps an admin takes by hand on a
 * library series: remove, delete the files, forget. Forget is what clears `series_id` (lib/libraryAdmin.ts), so a title
 * still carrying one was interrupted, or its disk could not be written, and comes round again here.
 */
export async function sweepFiles(max: number, log: Log, o: { all?: boolean } = {}): Promise<number> {
  const rows = await q<{ id: string; series_id: string }>(
    `UPDATE shorts SET state = 'cleaned' WHERE id IN (
       SELECT s.id FROM shorts s
        WHERE s.series_id IS NOT NULL AND NOT s.linked AND (s.state = 'cleaned' OR (s.state = 'ready' ${o.all ? '' : `
          AND NOT EXISTS (SELECT 1 FROM short_group_items i WHERE i.short_id = s.id AND i.released_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM short_views v WHERE v.short_id = s.id AND v.favorited_at IS NOT NULL)`}))
        LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id, series_id`, [max]);
  let gone = 0;
  for (const r of rows) {
    try {
      await deleteSeries(r.series_id);
      // `gone`: a file already missing from a disk that is there is missing for good. They are ours alone.
      const files = await deleteSeriesFiles(r.series_id, { gone: true });
      const done = await forgetSeries(r.series_id);
      if (done.ok) { gone++; continue; }
      log.warn(`shorts: the files of one title could not be removed: ${files.ok ? done.message : files.reason}`);
      break; // the disk, not the title: the next round tries again
    } catch (e) {
      // Its message would hold the path, which is the title: somebody's private group may be all that ever had it.
      log.warn(`shorts: removing one title's files failed (${(e as NodeJS.ErrnoException)?.code ?? 'unexpected error'})`);
    }
  }
  return gone;
}

/** A short that is the library's own series follows it: gone or emptied there, the title is only known again. */
export async function settleLinks(): Promise<void> {
  await q(
    `UPDATE shorts x SET state = 'cleaned', linked = false, series_id = NULL
      WHERE x.ready_at IS NOT NULL AND x.state = 'ready' AND (x.series_id IS NULL OR (x.linked AND NOT EXISTS (
        SELECT 1 FROM lib_series s JOIN lib_books b ON b.series_id = s.id AND b.pruned_at IS NULL
         WHERE s.id = x.series_id AND ${visibleToAll('s')})))`);
}

/**
 * A favourite is kept until somebody takes the heart off, so one whose files are not here is asked for again: they went
 * with everything else (Remove all shorts), or it was let go of before anybody loved it (views.ts markShort). For
 * somebody who may still make this server download.
 */
export async function restoreFavorites(): Promise<number> {
  const rows = await q(
    `UPDATE shorts s SET state = 'queued', attempts = 0, retry_at = NULL, error = NULL
      WHERE s.state = 'cleaned' AND s.series_id IS NULL AND s.pages_exact AND s.id IN (
        SELECT v.short_id FROM short_views v JOIN users u ON u.id = v.user_id WHERE v.favorited_at IS NOT NULL AND ${mayCollectSql('u')})
      RETURNING 1`);
  return rows.length;
}

/**
 * Remove all shorts, a batch at a time: every file and library row, whatever holds it, and at the end the library
 * itself. For going back to a release from before Shorts, which would list that library like any other, the content of
 * private groups included. The groups and everyone's history stay: that release does not read them.
 */
export async function removeAllStep(log: Log): Promise<{ gone: number }> {
  await q(`UPDATE shorts SET state = 'measured', attempts = 0, retry_at = NULL WHERE state = 'queued'`);
  await q('DELETE FROM short_group_items');
  const gone = await sweepFiles(50, log, { all: true });
  const left = (await one<{ n: number }>('SELECT count(*) AS n FROM lib_series WHERE library_id = $1', [SHORTS_LIBRARY]))?.n ?? 0;
  if (!left) {
    // The folder itself, with whatever no row knows of: a title that was still coming in.
    const dir = await realContainedPath(DL_ROOT, SHORTS_FOLDER);
    if (dir) await rm(dir, { recursive: true, force: true }).catch((e) => log.warn(`shorts: ${SHORTS_FOLDER} could not be removed: ${(e as Error).message}`));
    await q('DELETE FROM libraries WHERE id = $1', [SHORTS_LIBRARY]); // its folder's row goes with it
    await saveShortsSettings({ removing: false });
    log.info('shorts: everything collected was removed; collecting stays paused');
  }
  return { gone };
}
