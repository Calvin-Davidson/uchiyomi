// How well stocked each group is, and which titles it takes next.
//
// A group holds a title from the moment it picks it (short_group_items), downloaded or not. Picking is the only way in:
// nothing is handed to a group because some other group fetched it. That is a privacy rule as much as a tidy one -- see
// pickFor.
import { q } from '../db';
import { fitsSql, metSql } from './match';
import { quick } from './store';

/** A group nobody has read from, edited or refreshed for this long is left as it is until somebody does. */
export const ASLEEP_DAYS = 14;
/** Titles a group may be waiting for on one source at once. Few, so a change of its filters finds little on its way. */
const PENDING_MAX = 3;

export type Sort = 'random' | 'newest' | 'oldest' | 'shortest' | 'longest';

export interface Stock {
  id: string;
  /** Whose limits it counts against; null for an admin's group and the server's own. */
  member: string | null;
  sources: string[];
  sort: Sort;
  refreshHours: number;
  buffer: number;
  maxItems: number;
  maxBytes: number | null;
  ready: number;
  pending: number;
  bytes: number;
  /** Who is closest to running out of it, and how many of its shorts they have not met yet. */
  reader: string | null;
  unread: number;
  /** Per source, what it has that its reader has not met or is waiting for, and how much of that is still to come. */
  by: Record<string, { have: number; pending: number }>;
}

/** SQL: the account `u` that made a group may still make this server download. No account is the server's own group. */
export const mayCollectSql = (u: string): string =>
  `(${u}.id IS NULL OR (NOT ${u}.disabled AND (${u}.role = 'admin' OR ${u}.perms->>'canDownload' IS DISTINCT FROM 'false')))`;

/**
 * Every group that may collect now, and how it stands: switched on, not asleep, and made by somebody who still may.
 *
 * Its reader is the owner of a private group. A public one goes by whoever of its readers of the last two weeks has the
 * least left, so one keen reader is enough to keep it filled and one who never came back does not empty it.
 */
export async function stocks(): Promise<Stock[]> {
  const rows = await quick<{
    id: string; member: string | null; sources: string[]; sort: Sort; refresh_hours: number; buffer: number; max_items: number; max_bytes: number | null; reader: string | null;
    held: Array<{ source: string; ready: number; pending: number; unmet: number; bytes: number }>;
  }>(
    `SELECT g.id, CASE WHEN u.role <> 'admin' THEN g.owner_user_id END AS member, g.sort, g.refresh_hours, g.buffer, g.max_items, g.max_bytes, r.user_id AS reader,
            ARRAY(SELECT gs.source_id FROM short_group_sources gs WHERE gs.group_id = g.id ORDER BY gs.source_id) AS sources, h.held
       FROM short_groups g
       LEFT JOIN users u ON u.id = g.owner_user_id
      CROSS JOIN LATERAL (SELECT CASE WHEN g.visibility <> 'public' THEN g.owner_user_id ELSE (
        SELECT v.user_id FROM short_group_items i
          JOIN shorts s ON s.id = i.short_id AND s.state = 'ready'
          JOIN short_views v ON v.short_id = i.short_id AND ${metSql('v')}
         WHERE i.group_id = g.id AND i.released_at IS NULL
         GROUP BY v.user_id HAVING max(GREATEST(v.last_at, v.passed_at)) > now() - interval '${ASLEEP_DAYS} days'
         ORDER BY count(*) DESC LIMIT 1) END AS user_id) r
      CROSS JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(x), '[]') AS held FROM (
          SELECT s.source_id AS source, count(*) FILTER (WHERE s.state = 'ready') AS ready,
                 -- One that failed and waits for its next try is not coming soon: another may take its place meanwhile.
                 count(*) FILTER (WHERE s.state = 'queued' AND s.attempts = 0) AS pending,
                 count(*) FILTER (WHERE s.state = 'ready' AND v.user_id IS NULL) AS unmet,
                 COALESCE(sum(s.bytes) FILTER (WHERE s.state = 'ready' AND NOT s.linked), 0) AS bytes
            FROM short_group_items i JOIN shorts s ON s.id = i.short_id
            LEFT JOIN short_views v ON v.user_id = r.user_id AND v.short_id = i.short_id AND ${metSql('v')}
           WHERE i.group_id = g.id AND i.released_at IS NULL GROUP BY s.source_id) x) h
      WHERE g.enabled AND g.collect AND g.opened_at > now() - interval '${ASLEEP_DAYS} days'
        AND ${mayCollectSql('u')}
      ORDER BY g.created_at, g.id`);
  return rows.map((r) => {
    const sum = (k: 'ready' | 'pending' | 'unmet' | 'bytes') => r.held.reduce((n, h) => n + h[k], 0);
    return {
      id: r.id, member: r.member, sources: r.sources, sort: r.sort, refreshHours: r.refresh_hours, buffer: r.buffer, maxItems: r.max_items, maxBytes: r.max_bytes,
      ready: sum('ready'), pending: sum('pending'), bytes: sum('bytes'), unread: sum('unmet'), reader: r.reader,
      by: Object.fromEntries(r.held.map((h) => [h.source, { have: h.unmet + h.pending, pending: h.pending }])),
    };
  });
}

/** How many more titles a group would take, its own bounds aside. */
export const shortBy = (s: Stock): number => Math.max(0, s.buffer - s.unread - s.pending);

/**
 * How many of them each of these sources owes it, the one it has least of first. An even share of its buffer from each:
 * whatever is known already would otherwise fill a new group by itself, and a source it was made for never be asked.
 */
export function owed(s: Stock, able: readonly string[]): Array<{ source: string; n: number }> {
  const share = Math.ceil(s.buffer / Math.max(1, able.length));
  const at = (id: string) => s.by[id] ?? { have: 0, pending: 0 };
  return able.map((source) => ({ source, n: Math.min(share - at(source).have, PENDING_MAX - at(source).pending) }))
    .filter((o) => o.n > 0).sort((a, b) => at(a.source).have - at(b.source).have);
}

/** Each is the order of an index over the counted titles of one source (shortsSchema.ts), so a pick stops at the first that fit. */
const ORDER: Record<Sort, string> = {
  random: 's.rand', newest: 's.published_at DESC', oldest: 's.published_at', shortest: 's.pages', longest: 's.pages DESC',
};

/** Where in a source's shuffle a group starts, so that two over the same source do not fill up with the same titles. */
const startOf = (groupId: string): number => parseInt(groupId.slice(0, 8), 16) / 2 ** 32;

/**
 * Let a group take up to `n` titles of one source that fit it: ones already downloaded are its at once, the rest are
 * queued. Answers how many it took. `up`: the source can be downloaded from now. Not taken: what it held before (its
 * limits let it go on purpose), what its reader has met in another group, and the same title from a second source.
 *
 * ⚠️ That a title is here already counts for nothing in the choice, and one that is here only because of somebody else's
 * PRIVATE group is offered exactly like one that is not here at all: its source has to be up. Offered otherwise, a
 * household's open group would fill with whatever one member had just collected, which says what they read. While a
 * source is down only what a public group holds, or another of the owner's own, can still be taken.
 */
export async function pickFor(s: Stock, n: number, source: string, up: boolean, adult: readonly string[]): Promise<number> {
  if (n <= 0) return 0;
  if (s.sort !== 'random') return take(s, n, source, up, adult, 'true', []);
  const at = startOf(s.id);
  const got = await take(s, n, source, up, adult, 's.rand >= $7', [at]);
  return got < n ? got + await take(s, n - got, source, up, adult, 's.rand < $7', [at]) : got;
}

async function take(s: Stock, n: number, source: string, up: boolean, adult: readonly string[], where: string, more: unknown[]): Promise<number> {
  const rows = await quick(
    `WITH picked AS (
       SELECT s.id, s.state
         FROM shorts s JOIN short_groups g ON g.id = $1
        WHERE s.source_id = $3 AND s.pages_exact AND ${where}
          AND (($4 AND (s.state IN ('ready', 'queued') OR (s.state IN ('measured', 'cleaned') AND s.series_id IS NULL)))
            OR (s.state = 'ready' AND EXISTS (SELECT 1 FROM short_group_items oi JOIN short_groups o ON o.id = oi.group_id
                                               WHERE oi.short_id = s.id AND oi.released_at IS NULL
                                                 AND ((o.visibility = 'public' AND o.enabled) OR o.owner_user_id = g.owner_user_id))))
          AND NOT EXISTS (SELECT 1 FROM short_group_items i WHERE i.group_id = g.id AND i.short_id = s.id)
          AND NOT EXISTS (SELECT 1 FROM short_views v WHERE v.short_id = s.id AND v.user_id = $5::uuid AND ${metSql('v')})
          AND ${fitsSql('g', 's', '$6')}
          AND NOT EXISTS (SELECT 1 FROM short_group_items i JOIN shorts t ON t.id = i.short_id
                           WHERE i.group_id = g.id AND i.failed IS NULL AND t.name_key = s.name_key AND t.name_key <> '' AND abs(t.pages - s.pages) <= 2)
        ORDER BY ${ORDER[s.sort]}
        LIMIT $2 FOR UPDATE OF s SKIP LOCKED),
     held AS (INSERT INTO short_group_items (group_id, short_id) SELECT $1, id FROM picked ON CONFLICT DO NOTHING RETURNING short_id),
     asked AS (UPDATE shorts s SET state = 'queued', attempts = 0, retry_at = NULL, error = NULL
                 FROM picked p WHERE s.id = p.id AND p.state IN ('measured', 'cleaned') RETURNING s.id)
     SELECT short_id FROM held`, [s.id, n, source, up, s.reader, adult, ...more]);
  return rows.length;
}

/**
 * Take back what is queued and no longer wanted: its groups were deleted, switched off or stopped collecting before its
 * turn came. It goes back to being a title that is merely known, unless it is somebody's favourite (storage.ts).
 */
export async function dropUnwanted(): Promise<void> {
  await q(
    `DELETE FROM short_group_items i USING short_groups g, shorts s
      WHERE g.id = i.group_id AND s.id = i.short_id AND s.state = 'queued' AND NOT (g.enabled AND g.collect)`);
  await q(
    `UPDATE shorts s SET state = 'measured', attempts = 0, retry_at = NULL, error = NULL
      WHERE s.state = 'queued' AND COALESCE(s.lease_until <= now(), true)
        AND NOT EXISTS (SELECT 1 FROM short_group_items i WHERE i.short_id = s.id AND i.released_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM short_views v WHERE v.short_id = s.id AND v.favorited_at IS NOT NULL)`);
}
