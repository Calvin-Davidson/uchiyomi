// Short Groups: what one may be set to, who may set it, and how each stands.
import { z } from 'zod';
import { one, q, tx } from '../db';
import { canonLang } from '../lang';
import { getSource, type SourceAdapter } from '../sources';
import { standingsOf, type Standing } from '../sourceStanding';
import { Params, sourceAllowedFor, sourceRatedAdult } from '../visibility';
import { groupSeenSql, mayManage, openableSql, shownSql, under18, type Viewer } from './access';
import { canList } from './discover';
import { adultSources, fitsSql, metSql } from './match';
import { ASLEEP_DAYS, mayCollectSql, type Sort } from './pick';
import { quick, shortsSettings } from './store';
import { collectingNow, sourceIdle, startAnew, tidySoon, type GroupState, type ServerWait, type SourceIdle } from './worker';

const int = (min: number, max: number) => z.number().int().min(min).max(max);
const tags = z.array(z.string().trim().min(1).max(60)).max(50);

/** What a group can be set to. Every field on its own; what one leaves out keeps its value, or the schema's default. */
const fields = {
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).nullable(),
  // `shared`, for chosen people, is in the schema and not here: there is no screen to choose them on yet.
  visibility: z.enum(['public', 'private']),
  enabled: z.boolean(),
  collect: z.boolean(),
  sources: z.array(z.string().min(1).max(200)).min(1).max(30),
  minPages: int(1, 1000), maxPages: int(1, 1000), maxChapters: int(1, 50),
  // Kept as the app spells them (lib/lang.ts). One that is no language is refused: dropped, it would leave "any".
  langs: z.array(z.string().max(20).refine((l) => canonLang(l) !== null).transform((l) => canonLang(l)!)).max(40),
  tagsAny: tags, tagsNone: tags,
  allowAdult: z.boolean(),
  sort: z.enum(['random', 'newest', 'oldest', 'shortest', 'longest']),
  refreshHours: int(1, 168),
  buffer: int(1, 200), maxItems: int(1, 5000),
  maxBytes: z.number().int().min(10 * 2 ** 20).max(2 ** 50).nullable(),
  keepDays: int(1, 3650).nullable(), dropReadDays: int(0, 3650).nullable(),
};
export const newGroupBody = z.object(fields).partial().required({ name: true, sources: true }).strict();
export const groupPatchBody = z.object(fields).partial().strict();
export type GroupFields = z.infer<typeof groupPatchBody>;

const COLUMN: Record<Exclude<keyof GroupFields, 'sources'>, string> = {
  name: 'name', description: 'description', visibility: 'visibility', enabled: 'enabled', collect: 'collect',
  minPages: 'min_pages', maxPages: 'max_pages', maxChapters: 'max_chapters', langs: 'langs', tagsAny: 'tags_any', tagsNone: 'tags_none',
  allowAdult: 'allow_adult', sort: 'sort', refreshHours: 'refresh_hours', buffer: 'buffer', maxItems: 'max_items', maxBytes: 'max_bytes',
  keepDays: 'keep_days', dropReadDays: 'drop_read_days',
};
/** The ones that change which titles belong in a group. */
const FILTERS: ReadonlyArray<keyof GroupFields> = ['sources', 'minPages', 'maxPages', 'maxChapters', 'langs', 'tagsAny', 'tagsNone', 'allowAdult'];

/** A save that cannot be, and what to answer: a code for the web to word, and a sentence for everything else. */
export class GroupRefused extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}

export const adultSource = (s: SourceAdapter): boolean => !!s.isNsfw || sourceRatedAdult(s);

/** Whether this viewer may collect from a source: loaded, within their age limit, and with something to list. */
export function mayPick(id: string, v: Viewer): boolean {
  const s = getSource(id);
  return !!s && !s.backup && canList(s) && sourceAllowedFor(s, v.ctx.maxAgeRating);
}

interface GroupRow {
  id: string; owner_user_id: string | null; name: string; description: string | null; visibility: 'public' | 'private'; enabled: boolean; collect: boolean;
  min_pages: number; max_pages: number; max_chapters: number; langs: string[]; tags_any: string[]; tags_none: string[]; allow_adult: boolean; sort: Sort;
  refresh_hours: number; buffer: number; max_items: number; max_bytes: number | null; keep_days: number | null; drop_read_days: number | null;
}

/** What an account may do about groups, limits aside: collect at all, as everything else that downloads, and make one everybody's. */
export async function rightsOf(v: Viewer): Promise<{ collect: boolean; publish: boolean }> {
  if (v.admin) return { collect: true, publish: true };
  const me = await one<{ perms: { canDownload?: boolean; canPublishShorts?: boolean } | null }>('SELECT perms FROM users WHERE id = $1', [v.userId]);
  return { collect: me?.perms?.canDownload !== false, publish: me?.perms?.canPublishShorts === true };
}
/** Refuses what no group of theirs may be set to, whatever else it says. */
export function mayBe(b: GroupFields, v: Viewer, rights: { collect: boolean }): void {
  if (!rights.collect) throw new GroupRefused(403, 'downloads_off', 'Your account may not download, so it cannot collect shorts.');
  if (b.allowAdult && under18(v.ctx)) throw new GroupRefused(403, 'age_limit', 'Your account has an age limit below 18.');
}
/** An 18+ source among these, for a group that takes no 18+ titles: it would give it nothing. */
export function refuseAdult(sources: readonly string[]): void {
  const adult = sources.map((s) => getSource(s)).find((s) => s && adultSource(s));
  if (adult) throw new GroupRefused(400, 'adult_source', `${adult.name} is an 18+ source, and this group does not take 18+ titles.`);
}

/**
 * Make a group, or change the one named. In one transaction, judged as it would stand afterwards: a bound that only
 * makes sense beside another (fewest pages and most, buffer and maximum) is read back whole, not guessed from the patch.
 */
export async function saveGroup(id: string | null, b: GroupFields, v: Viewer): Promise<string> {
  const [set, rights] = await Promise.all([shortsSettings(), rightsOf(v)]);
  mayBe(b, v, rights);

  const saved = await tx(async (qq) => {
    await qq('SET LOCAL jit = off'); // store.ts quick
    let was: GroupRow | undefined;
    let had: string[] = [];
    if (id) {
      const p = new Params();
      [was] = await qq<GroupRow>(`SELECT g.* FROM short_groups g WHERE g.id = ${p.add(id)}::uuid AND ${groupSeenSql('g', v, p)} FOR UPDATE`, p.values as any[]);
      if (!was || !mayManage(was, v)) throw new GroupRefused(404, 'not_found', 'There is no such group.');
      had = (await qq<{ source_id: string }>('SELECT source_id FROM short_group_sources WHERE group_id = $1', [id])).map((r) => r.source_id);
    } else if (!v.admin) {
      // Under a lock on the account: two saves at once would each count the other's group as not there yet.
      await qq('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [v.userId]);
      const [n] = await qq<{ n: number }>('SELECT count(*) AS n FROM short_groups WHERE owner_user_id = $1', [v.userId]);
      if (n.n >= set.memberGroups) {
        throw new GroupRefused(409, 'too_many_groups', set.memberGroups ? `You have ${n.n} groups, the most this server allows.` : 'Only an admin can make groups on this server.');
      }
    }
    const publish = b.visibility === 'public' && was?.visibility !== 'public';
    if (publish && !rights.publish) throw new GroupRefused(403, 'publish_off', 'An admin has to allow your account to make a group public.');

    // Only what is added is judged: a source that has since been uninstalled is no reason to refuse a new name.
    const sources = b.sources ? [...new Set(b.sources)] : had;
    const bad = sources.find((s) => !had.includes(s) && !mayPick(s, v));
    if (bad) throw new GroupRefused(400, 'source_unavailable', `"${bad}" is not a source shorts can be collected from.`);

    const cols = (Object.keys(COLUMN) as Array<keyof typeof COLUMN>).filter((k) => b[k] !== undefined);
    const values = cols.map((k) => (k === 'description' ? b[k] || null : b[k]));
    // The server's own group made private has to be somebody's: whoever does it.
    const owner = !id || (b.visibility === 'private' && !was!.owner_user_id) ? v.userId : was!.owner_user_id;
    const [row] = id
      ? await qq<GroupRow>(`UPDATE short_groups SET ${cols.map((k, i) => `${COLUMN[k]} = $${i + 3}, `).join('')}owner_user_id = $2, opened_at = now(), updated_at = now() WHERE id = $1 RETURNING *`,
        [id, owner, ...values])
      : await qq<GroupRow>(`INSERT INTO short_groups (owner_user_id${cols.map((k) => `, ${COLUMN[k]}`).join('')}) VALUES ($1${cols.map((_, i) => `, $${i + 2}`).join('')}) RETURNING *`,
        [owner, ...values]);
    if (row.min_pages > row.max_pages) throw new GroupRefused(400, 'pages_range', 'The fewest pages cannot be more than the most.');
    if (row.buffer > row.max_items) throw new GroupRefused(400, 'buffer_range', 'A group cannot keep more unread shorts ready than it may hold.');
    // As above: one rated 18+ since the group was made gives it nothing (match.ts), and is no reason to refuse a new name.
    if (!row.allow_adult && (!id || b.sources || b.allowAdult !== undefined)) refuseAdult(sources);
    if (b.sources) {
      await qq('DELETE FROM short_group_sources WHERE group_id = $1 AND source_id <> ALL($2::text[])', [row.id, sources]);
      await qq('INSERT INTO short_group_sources (group_id, source_id) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING', [row.id, sources]);
    }
    // What its new filters would not let in goes, without the mark that keeps a title from coming back: set them back,
    // and it may.
    if (id && FILTERS.some((k) => b[k] !== undefined)) {
      await qq(
        `DELETE FROM short_group_items i USING short_groups g, shorts s
          WHERE g.id = $1 AND i.group_id = g.id AND s.id = i.short_id AND NOT i.kept AND NOT ${fitsSql('g', 's', '$2')}`, [id, adultSources()]);
      await qq('UPDATE short_group_sources SET opened = 0, fitted = 0 WHERE group_id = $1', [id]);
    }
    // Private from now on, and nobody else may go on knowing it was there.
    if (was?.visibility === 'public' && row.visibility === 'private') {
      await qq('DELETE FROM short_follows WHERE group_id = $1 AND user_id <> $2', [row.id, owner]);
    }
    return row.id;
  });
  startAnew();
  return saved;
}

/** A copy to change at will: the settings of a group they can see, as a private group of their own. */
export async function duplicateGroup(id: string, name: string | undefined, v: Viewer): Promise<string> {
  const p = new Params();
  const g = await one<GroupRow & { sources: string[] }>(
    `SELECT g.*, ARRAY(SELECT gs.source_id FROM short_group_sources gs WHERE gs.group_id = g.id) AS sources
       FROM short_groups g WHERE g.id = ${p.add(id)}::uuid AND ${groupSeenSql('g', v, p)}`, p.values as any[]);
  if (!g) throw new GroupRefused(404, 'not_found', 'There is no such group.');
  const sources = g.sources.filter((s) => mayPick(s, v));
  if (!sources.length) throw new GroupRefused(409, 'source_unavailable', 'None of its sources can be collected from now.');
  return saveGroup(null, {
    name: name ?? g.name, description: g.description, visibility: 'private', sources, minPages: g.min_pages, maxPages: g.max_pages, maxChapters: g.max_chapters,
    langs: g.langs, tagsAny: g.tags_any, tagsNone: g.tags_none, allowAdult: g.allow_adult, sort: g.sort, refreshHours: g.refresh_hours,
    buffer: g.buffer, maxItems: g.max_items, maxBytes: g.max_bytes, keepDays: g.keep_days, dropReadDays: g.drop_read_days,
  }, v);
}

/** The group, when this viewer may change it. Anything else is no group at all, whatever the reason. */
export async function managed(id: string, v: Viewer): Promise<GroupRow> {
  const p = new Params();
  const g = await one<GroupRow>(`SELECT g.* FROM short_groups g WHERE g.id = ${p.add(id)}::uuid AND ${groupSeenSql('g', v, p)}`, p.values as any[]);
  if (!g || !mayManage(g, v)) throw new GroupRefused(404, 'not_found', 'There is no such group.');
  return g;
}

/** Its associations go with it. Files go when nothing else holds them (storage.ts), and never because of this alone. */
export async function deleteGroup(id: string, v: Viewer): Promise<{ name: string; visibility: string }> {
  const g = await managed(id, v);
  await q('DELETE FROM short_groups WHERE id = $1', [id]);
  tidySoon();
  return g;
}

/** Let go of everything it holds but what somebody marked to stay. It does not take the same titles again by itself. */
export async function clearGroup(id: string, v: Viewer): Promise<number> {
  await managed(id, v);
  const gone = await q('UPDATE short_group_items SET released_at = now() WHERE group_id = $1 AND released_at IS NULL AND NOT kept RETURNING 1', [id]);
  tidySoon();
  return gone.length;
}

/**
 * Look for new titles now: its sources' listings are read from the top again, and what was given up on gets another
 * chance. A source read within five minutes is left alone, however often this is pressed.
 */
export async function refreshGroup(id: string, v: Viewer): Promise<void> {
  await managed(id, v);
  await q(
    `UPDATE short_walks w SET head_at = NULL, done_at = NULL, retry_at = NULL FROM short_group_sources gs
      WHERE gs.group_id = $1 AND gs.source_id = w.source_id AND COALESCE(w.ok_at < now() - interval '5 minutes', true)`, [id]);
  await q(
    `UPDATE shorts s SET state = CASE WHEN s.pages_exact THEN 'measured' ELSE 'found' END, attempts = 0, retry_at = NULL, error = NULL
       FROM short_group_sources gs WHERE gs.group_id = $1 AND gs.source_id = s.source_id AND s.state = 'failed'`, [id]);
  await q('DELETE FROM short_group_items WHERE group_id = $1 AND failed IS NOT NULL', [id]);
  await q('UPDATE short_group_sources SET read_at = NULL WHERE group_id = $1', [id]);
  await q('UPDATE short_groups SET opened_at = now() WHERE id = $1', [id]);
  startAnew();
}

export async function followGroup(id: string, on: boolean, v: Viewer): Promise<void> {
  if (!on) { await q('DELETE FROM short_follows WHERE user_id = $1 AND group_id = $2', [v.userId, id]); return; }
  const p = new Params();
  const seen = await one(`SELECT 1 FROM short_groups g WHERE g.id = ${p.add(id)}::uuid AND ${groupSeenSql('g', v, p)}`, p.values as any[]);
  if (!seen) throw new GroupRefused(404, 'not_found', 'There is no such group.');
  await q('INSERT INTO short_follows (user_id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [v.userId, id]);
}

// ---- how a group stands ------------------------------------------------------------------------------------------

/**
 * What it is doing, in one word: its own switches first, then the server's reasons, then its own. `not_allowed`: whoever
 * made it may not download any more.
 */
export type GroupDoing = 'off' | 'not_allowed' | 'asleep' | ServerWait | GroupState;

export interface GroupView {
  id: string; name: string; description: string | null; visibility: 'public' | 'private'; mine: boolean; manage: boolean; followed: boolean;
  sort: Sort; ready: number; unread: number; sources: number; readAt: string | null;
  /** When it was given a cover of its own (cover.ts), else null: then `art`, its newest shorts, is what stands for it. */
  cover: number | null;
  art: Array<{ id: string; v: number }>;
  /** Only for those who may change it. */
  settings?: Omit<GroupFields, 'name' | 'description' | 'visibility' | 'sort'>;
  status?: { doing: GroupDoing; pending: number; bytes: number; sources: SourceView[] };
}
export interface SourceView {
  id: string; name: string; standing: Standing;
  /** When it was last read for this group; null after a refresh, until it is. */
  readAt: string | null;
  /**
   * Shorts the group holds from it; titles opened there for this group since its filters last changed, and how many fitted.
   * ⚠️ What it took ready counted is among them: "none opened" beside titles it holds would say that somebody else's
   * group had opened them.
   */
  held: number; opened: number; fitted: number;
  /** Both only while the group collects: they come from what every group on the source has met there. */
  idle: SourceIdle | null;
  /** The last thing that went wrong reading its listings, until one is read again. */
  error: string | null;
}

/** The groups this viewer may know about, or the one named: their own first, then by name. */
export async function groupViews(v: Viewer, id?: string): Promise<GroupView[]> {
  const p = new Params();
  const me = p.add(v.userId);
  const rows = await quick<GroupRow & {
    sources: string[]; read_at: Date | null; by: Record<string, { at: string | null; opened: number; fitted: number; held: number; took: number }> | null;
    cover: number | null; art: Array<{ id: string; v: number }> | null; followed: boolean; asleep: boolean; allowed: boolean; ready: number; unread: number; pending: number; bytes: number;
  }>(
    `SELECT g.*, f.user_id IS NOT NULL AS followed, g.opened_at < now() - interval '${ASLEEP_DAYS} days' AS asleep, ${mayCollectSql('u')} AS allowed,
            ARRAY(SELECT gs.source_id FROM short_group_sources gs WHERE gs.group_id = g.id ORDER BY gs.source_id) AS sources,
            (SELECT max(gs.read_at) FROM short_group_sources gs WHERE gs.group_id = g.id) AS read_at,
            -- Only for whoever may change it: counted for every group anybody sees, it was most of the time this takes.
            CASE WHEN g.owner_user_id = ${me}::uuid OR ${v.admin ? `g.visibility = 'public'` : 'false'} THEN
              (SELECT jsonb_object_agg(gs.source_id, jsonb_build_object('at', gs.read_at, 'opened', gs.opened, 'fitted', gs.fitted, 'held', COALESCE(t.held, 0), 'took', COALESCE(t.took, 0)))
                 FROM short_group_sources gs
                 LEFT JOIN (SELECT s.source_id, count(*) AS took, count(*) FILTER (WHERE i.released_at IS NULL AND s.state = 'ready') AS held
                              FROM short_group_items i JOIN shorts s ON s.id = i.short_id WHERE i.group_id = g.id GROUP BY s.source_id) t USING (source_id)
                WHERE gs.group_id = g.id) END AS by,
            (SELECT extract(epoch FROM c.changed_at)::bigint FROM short_group_covers c WHERE c.group_id = g.id) AS cover, h.*
       FROM short_groups g LEFT JOIN users u ON u.id = g.owner_user_id
       LEFT JOIN short_follows f ON f.group_id = g.id AND f.user_id = ${me}::uuid
      CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE can.open) AS ready,
               count(*) FILTER (WHERE can.open AND NOT EXISTS (SELECT 1 FROM short_views v WHERE v.short_id = s.id AND v.user_id = ${me}::uuid AND ${metSql('v')})) AS unread,
               to_jsonb((array_agg(jsonb_build_object('id', s.id, 'v', extract(epoch FROM s.ready_at)::bigint) ORDER BY s.ready_at DESC, s.id)
                         FILTER (WHERE can.open${v.ctx.hideAdultLibraries ? ` AND ${shownSql(v, p)}` : ''}))[1:4]) AS art,
               count(*) FILTER (WHERE s.state = 'queued') AS pending,
               COALESCE(sum(s.bytes) FILTER (WHERE s.state = 'ready' AND NOT s.linked), 0)::bigint AS bytes
          FROM short_group_items i JOIN shorts s ON s.id = i.short_id LEFT JOIN lib_series l ON l.id = s.series_id
         CROSS JOIN LATERAL (SELECT ${openableSql('s', 'l', v, p)} AS open) can
         WHERE i.group_id = g.id AND i.released_at IS NULL) h
      WHERE ${groupSeenSql('g', v, p)}${id ? ` AND g.id = ${p.add(id)}::uuid` : ''}
      ORDER BY (g.owner_user_id = ${me}::uuid) DESC NULLS LAST, lower(g.name), g.id`, p.values as any[]);
  const ids = [...new Set(rows.flatMap((r) => r.sources))];
  const [standing, walks] = await Promise.all([
    standingsOf(ids),
    q<{ source_id: string; error: string | null }>(
      `SELECT source_id, max(error) AS error FROM short_walks WHERE source_id = ANY($1::text[]) GROUP BY source_id`, [ids]),
  ]);
  const errors = new Map(walks.map((w) => [w.source_id, w.error]));
  const iso = (d: string | Date | null | undefined) => (d ? new Date(d).toISOString() : null);
  return rows.map((g) => {
    const manage = mayManage(g, v);
    const now = collectingNow(g.id);
    const own = !g.enabled || !g.collect ? 'off' as const : !g.allowed ? 'not_allowed' as const : g.asleep ? 'asleep' as const : null;
    return {
      id: g.id, name: g.name, description: g.description, visibility: g.visibility, mine: g.owner_user_id === v.userId, manage, followed: g.followed,
      sort: g.sort, ready: g.ready, unread: g.unread, sources: g.sources.length, readAt: iso(g.read_at),
      cover: g.cover, art: g.art ?? [],
      ...(manage ? {
        settings: {
          enabled: g.enabled, collect: g.collect, sources: g.sources, minPages: g.min_pages, maxPages: g.max_pages, maxChapters: g.max_chapters,
          langs: g.langs, tagsAny: g.tags_any, tagsNone: g.tags_none, allowAdult: g.allow_adult, refreshHours: g.refresh_hours,
          buffer: g.buffer, maxItems: g.max_items, maxBytes: g.max_bytes, keepDays: g.keep_days, dropReadDays: g.drop_read_days,
        },
        status: {
          doing: own ?? now.wait ?? now.state ?? 'starting' as const,
          pending: g.pending, bytes: g.bytes,
          sources: g.sources.map((s) => {
            const by = g.by?.[s] ?? { at: null, opened: 0, fitted: 0, held: 0, took: 0 };
            const ready = Math.max(0, by.took - by.fitted);
            return {
              id: s, name: getSource(s)?.name ?? s, standing: standing.get(s) ?? 'not_loaded', readAt: iso(by.at),
              held: by.held, opened: by.opened + ready, fitted: by.fitted + ready,
              idle: own ? null : sourceIdle(s, g.id), error: own ? null : errors.get(s) ?? null,
            };
          }),
        },
      } : {}),
    };
  });
}
