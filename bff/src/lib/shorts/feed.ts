// What a feed shows, a page at a time.
//
// Two kinds of feed. For you, Following, Discover and a single group are DEALT: a batch at a time is chosen and written
// down (short_feeds), and a page is a slice of what was written, so the order holds while new shorts land and going back
// finds what was there. Favourites, history and what somebody hid are LISTS, in the order of their own dates.
//
// ⚠️ A dealt id is no permission. Between two pages a group can turn private, its files can go, an age limit can be set:
// every card is looked up again as it leaves here (cards), and one that is not theirs any more is simply not in it.
import { createHash } from 'crypto';
import { content as library } from '../backend';
import { one, tx } from '../db';
import { getSource } from '../sources';
import { Params, visible } from '../visibility';
import { groupSeenSql, openableSql, ratedSql, shownSql, under18, type Viewer } from './access';
import { isStrip } from './collect';
import { deal, WINDOW, type Dealt } from './deal';
import { adultSources, adultTitleSql, metSql } from './match';
import { ASLEEP_DAYS, type Sort } from './pick';
import { quick } from './store';
import { tasteOf, type Candidate, type Met, type Taste } from './taste';
import { mineOf, type Mine } from './views';
import { kickShorts } from './worker';

export const DEALT = ['forYou', 'following', 'discover', 'group'] as const;
export const LISTED = ['favorites', 'history', 'hidden'] as const;
export type DealtKind = (typeof DEALT)[number];
export type ListedKind = (typeof LISTED)[number];

export interface ShortCard {
  id: string;
  title: string;
  author: string | null;
  summary: string | null;
  tags: string[];
  lang: string | null;
  source: { id: string; name: string | null };
  url: string | null;
  publishedAt: string | null;
  adult: boolean;
  /** False only in a list: they met it, and it cannot be opened now. Why is not said, whatever the reason. */
  here: boolean;
  chapters: number;
  /** Every page's size, in reading order over all its chapters: [width, height], or nulls for one that has none. */
  pages: Array<[number | null, number | null]>;
  /** Its pages are tall and scroll rather than turn. */
  strip: boolean;
  rtl: boolean;
  /** Part of its pages' addresses: other files, other addresses. */
  v: string;
  /** The group it came through, of those they can see. */
  group: { id: string; name: string } | null;
  /** The library's own series, when this short is one. */
  seriesId: string | null;
  mine: Mine;
}

export interface FeedPage {
  content: ShortCard[];
  next: string | null;
  /** 18+ shorts were left out because Show 18+ is off. */
  adultHidden?: true;
}

type Query = <T = any>(text: string, params?: any[]) => Promise<T[]>;

/** Shorts chosen at a time. More than a page, so that most pages are only read back; few, so that a feed keeps learning. */
const BATCH = 16;
/** Titles considered for one batch: the newest, and as many again by chance. */
const POOL = 200;
/** What somebody's taste is read from. */
const TASTE_FROM = 500;
/** One they swiped past stays away for this long, without that being held against it. */
const PASSED_DAYS = 3;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

// ---- what can be reached ------------------------------------------------------------------------------------------

/** SQL: the groups `g` a feed deals from. `f` is the viewer's follow of it. */
function groupsSql(v: Viewer, p: Params, kind: DealtKind, group: string | null): string {
  const of = kind === 'following' ? ' AND f.user_id IS NOT NULL' : kind === 'discover' ? ` AND g.visibility = 'public'`
    : kind === 'group' ? ` AND g.id = ${p.add(group)}::uuid` : '';
  return `g.enabled AND ${groupSeenSql('g', v, p)}${of}`;
}

/**
 * SQL, FROM and WHERE: the shorts `s` a feed can deal, a row for each group `g` that holds them, and `m`, what the viewer
 * did with it. `all`: 18+ whatever the switch says.
 */
function reachSql(v: Viewer, p: Params, kind: DealtKind, group: string | null, o: { all?: boolean } = {}): string {
  const hide = v.ctx.hideAdultLibraries && !o.all;
  const me = p.add(v.userId);
  return `short_groups g
    LEFT JOIN short_follows f ON f.group_id = g.id AND f.user_id = ${me}::uuid
    JOIN short_group_items i ON i.group_id = g.id AND i.released_at IS NULL
    JOIN shorts s ON s.id = i.short_id
    LEFT JOIN short_views m ON m.short_id = s.id AND m.user_id = ${me}::uuid
    LEFT JOIN lib_series l ON l.id = s.series_id
   WHERE ${groupsSql(v, p, kind, group)} AND ${openableSql('s', 'l', v, p)}${hide ? ` AND ${shownSql(v, p)}` : ''}`;
}

/** SQL, beside reachSql: they have not met it, nor swiped past it in the last few days. */
const NEW_TO_THEM = `NOT COALESCE(${metSql('m')} OR m.passed_at > now() - interval '${PASSED_DAYS} days', false)`;
/** SQL, beside reachSql: not among these ids. */
const notIn = (p: Params, ids: readonly string[]): string => `NOT EXISTS (SELECT 1 FROM unnest(${p.add([...ids])}::uuid[]) d WHERE d = s.id)`;

/** SQL: the group a short of `s` is shown under: the one being read, else one they follow, else the first to have it. */
const viaSql = (v: Viewer, p: Params, group: string | null): string =>
  `(SELECT g.id, g.name FROM short_group_items i JOIN short_groups g ON g.id = i.group_id
      LEFT JOIN short_follows f ON f.group_id = g.id AND f.user_id = ${p.add(v.userId)}::uuid
     WHERE i.short_id = s.id AND i.released_at IS NULL AND g.enabled AND ${groupSeenSql('g', v, p)}
     ORDER BY COALESCE(g.id = ${p.add(group)}::uuid, false) DESC, f.user_id IS NOT NULL DESC, i.added_at, g.id LIMIT 1)`;

// ---- dealing ------------------------------------------------------------------------------------------------------

/** A group's own order. Chance is a new throw for every batch: what was dealt before is never dealt again. */
const ORDER: Record<Sort, string> = {
  random: 'random()', newest: 's.published_at DESC NULLS LAST, s.id', oldest: 's.published_at NULLS LAST, s.id',
  shortest: 's.pages, s.id', longest: 's.pages DESC, s.id',
};

async function tasteFor(qq: Query, v: Viewer): Promise<Taste> {
  const [set] = await qq<{ from: string | null }>(`SELECT data->>'shortsTasteFrom' AS "from" FROM app_settings WHERE user_id = $1`, [v.userId]);
  const from = Date.parse(set?.from ?? '');
  const p = new Params();
  const [me, since] = [p.add(v.userId), p.add(new Date(Number.isFinite(from) ? from : 0))];
  const rows = await qq<Omit<Met, 'pages'> & { pages: number | null }>(
    `SELECT s.genres AS tags, s.author, s.source_id AS source, s.pages, x.shown, x.completed_at IS NOT NULL AS completed,
            x.favorited_at IS NOT NULL AS favorite, x.hidden_at IS NOT NULL AS hidden, x.disliked_at IS NOT NULL AS disliked,
            x.history_at IS NOT NULL AS recorded, (extract(epoch FROM now() - x.at) / 86400)::float8 AS days,
            ARRAY(SELECT i.group_id::text FROM short_group_items i JOIN short_groups g ON g.id = i.group_id
                   WHERE i.short_id = s.id AND ${groupSeenSql('g', v, p)}) AS groups
       FROM (SELECT v.*, GREATEST(v.last_at, v.favorited_at, v.hidden_at, v.disliked_at) AS at FROM short_views v
              WHERE v.user_id = ${me}::uuid AND (${metSql('v')} OR v.favorited_at IS NOT NULL)) x
       JOIN shorts s ON s.id = x.short_id
      WHERE x.at > ${since} ORDER BY x.at DESC LIMIT ${TASTE_FROM}`, p.values as any[]);
  return tasteOf(rows.map((r) => ({ ...r, pages: r.pages ?? 0 })));
}

/** The next `n` for a feed: what they have not met, and once that has run out, what they met longest ago. */
async function choose(qq: Query, v: Viewer, feed: { kind: DealtKind; group_id: string | null; items: string[] }, n: number): Promise<string[]> {
  const fresh = await unmet(qq, v, feed, n);
  if (fresh.length >= n) return fresh;
  const p = new Params();
  const again = await qq<{ id: string }>(
    `SELECT id FROM (SELECT DISTINCT ON (s.id) s.id, GREATEST(m.last_at, m.passed_at) AS at FROM ${reachSql(v, p, feed.kind, feed.group_id)}
                       AND m.hidden_at IS NULL AND m.disliked_at IS NULL AND ${notIn(p, [...feed.items, ...fresh])}) x
      ORDER BY at NULLS FIRST, id LIMIT ${p.add(n - fresh.length)}`, p.values as any[]);
  return [...fresh, ...again.map((r) => r.id)];
}

async function unmet(qq: Query, v: Viewer, feed: { kind: DealtKind; group_id: string | null; items: string[] }, n: number): Promise<string[]> {
  const p = new Params();
  const from = `${reachSql(v, p, feed.kind, feed.group_id)} AND ${NEW_TO_THEM} AND ${notIn(p, feed.items)}`;
  if (feed.kind === 'group') {
    const [g] = await qq<{ sort: Sort }>('SELECT sort FROM short_groups WHERE id = $1', [feed.group_id]);
    const rows = await qq<{ id: string }>(`SELECT s.id FROM ${from} ORDER BY ${ORDER[g?.sort ?? 'random']} LIMIT ${p.add(n)}`, p.values as any[]);
    return rows.map((r) => r.id);
  }
  const pool = await qq<Omit<Candidate, 'days'> & { days: number }>(
    `WITH reach AS MATERIALIZED (
       SELECT DISTINCT ON (s.id) s.id, s.ready_at, g.id AS "group", f.user_id IS NOT NULL AS followed FROM ${from}
        ORDER BY s.id, f.user_id IS NOT NULL DESC, i.added_at, g.id),
     pool AS ((SELECT * FROM reach ORDER BY ready_at DESC NULLS LAST, id LIMIT ${POOL}) UNION (SELECT * FROM reach ORDER BY random() LIMIT ${POOL}))
     SELECT pool.id, pool."group", pool.followed, s.genres AS tags, s.author, s.source_id AS source,
            (extract(epoch FROM now() - COALESCE(s.ready_at, now())) / 86400)::float8 AS days
       FROM pool JOIN shorts s ON s.id = pool.id`, p.values as any[]);
  if (!pool.length) return [];
  return deal(pool, await tasteFor(qq, v), await lately(qq, v, feed.items.slice(-(WINDOW - 1))), feed.items.length, n).map((c) => c.id);
}

/** The end of what a feed has dealt, as the rules of variety see it (deal.ts). */
async function lately(qq: Query, v: Viewer, ids: string[]): Promise<Dealt[]> {
  if (!ids.length) return [];
  const p = new Params();
  return qq<Dealt>(
    `SELECT s.author, s.source_id AS source, COALESCE(via.id::text, '') AS "group"
       FROM unnest(${p.add(ids)}::uuid[]) WITH ORDINALITY AS x(id, at) JOIN shorts s ON s.id = x.id LEFT JOIN LATERAL ${viaSql(v, p, null)} via ON true
      ORDER BY x.at`, p.values as any[]);
}

/**
 * A page of a dealt feed. Without a cursor, or with one whose feed is gone, a new feed: `null` when it is a group's and
 * they know no such group. A cursor names a feed and a place in it, and is worth nothing to anybody else.
 */
export async function dealtPage(v: Viewer, kind: DealtKind, group: string | null, cursor: string | undefined, limit: number): Promise<FeedPage | null> {
  if (kind === 'group') {
    const p = new Params();
    if (!(await one(`SELECT 1 FROM short_groups g WHERE g.id = ${p.add(group)}::uuid AND g.enabled AND ${groupSeenSql('g', v, p)}`, p.values as any[]))) return null;
  }
  const at = new RegExp(`^(${UUID})\\.(\\d{1,6})$`).exec(cursor ?? '');
  const slice = await tx(async (qq) => {
    await qq('SET LOCAL jit = off'); // store.ts quick
    // Locked while it deals: two requests for the same next page get the same page.
    const [old] = at ? await qq<{ id: string; items: string[] }>(
      'SELECT id, items FROM short_feeds WHERE id = $1 AND user_id = $2 AND kind = $3 AND group_id IS NOT DISTINCT FROM $4 FOR UPDATE',
      [at[1], v.userId, kind, group]) : [];
    const known = old && Number(at![2]) <= old.items.length ? old : null;
    const [from, items] = known ? [Number(at![2]), known.items] : [0, []];
    const short = from + limit - items.length;
    const more = short > 0 ? await choose(qq, v, { kind, group_id: group, items }, Math.max(short, BATCH)) : [];
    // A new feed is written down once there is something in it: a screen that waits for its first shorts asks again and again.
    const [feed] = known ? await qq<{ id: string }>('UPDATE short_feeds SET items = items || $2::uuid[], used_at = now() WHERE id = $1 RETURNING id', [known.id, more])
      : more.length ? await qq<{ id: string }>('INSERT INTO short_feeds (user_id, kind, group_id, items) VALUES ($1, $2, $3, $4::uuid[]) RETURNING id', [v.userId, kind, group, more]) : [];
    const ids = [...items, ...more].slice(from, from + limit);
    return { ids, next: feed && ids.length === limit ? `${feed.id}.${from + ids.length}` : null, first: from === 0 };
  });
  if (slice.first) await opened(v, kind, group);
  const content = (await cards(v, slice.ids, group)).filter((c) => c.here);
  return { content, next: slice.next, ...(slice.first && await leftOut(v, kind, group) ? { adultHidden: true as const } : {}) };
}

/** Whether Show 18+ being off is what keeps something out of this feed. */
async function leftOut(v: Viewer, kind: DealtKind, group: string | null): Promise<boolean> {
  if (!v.ctx.hideAdultLibraries || under18(v.ctx)) return false;
  const p = new Params();
  const [r] = await quick<{ yes: boolean }>(`SELECT EXISTS (SELECT 1 FROM ${reachSql(v, p, kind, group, { all: true })} AND NOT (${shownSql(v, p)})) AS yes`, p.values as any[]);
  return !!r?.yes;
}

/**
 * Somebody opened these groups: they go on collecting for another two weeks (pick.ts ASLEEP_DAYS), and one that had
 * stopped is looked at now rather than at the worker's next turn. Written once an hour at most.
 */
async function opened(v: Viewer, kind: DealtKind, group: string | null): Promise<void> {
  const p = new Params();
  const [r] = await quick<{ woke: boolean | null }>(
    `WITH old AS (SELECT g.id, g.opened_at FROM short_groups g LEFT JOIN short_follows f ON f.group_id = g.id AND f.user_id = ${p.add(v.userId)}::uuid
                   WHERE ${groupsSql(v, p, kind, group)} AND g.opened_at < now() - interval '1 hour' ORDER BY g.id FOR UPDATE OF g),
          now_open AS (UPDATE short_groups g SET opened_at = now() FROM old WHERE g.id = old.id RETURNING 1)
     SELECT bool_or(opened_at < now() - interval '${ASLEEP_DAYS} days') AS woke FROM old`, p.values as any[]);
  if (r?.woke) kickShorts();
}

// ---- lists --------------------------------------------------------------------------------------------------------

const LIST: Record<ListedKind, { has: string; at: string }> = {
  favorites: { has: 'v.favorited_at IS NOT NULL', at: 'v.favorited_at' },
  history: { has: 'v.history_at IS NOT NULL', at: 'v.last_at' },
  hidden: { has: '(v.hidden_at IS NOT NULL OR v.disliked_at IS NOT NULL)', at: 'GREATEST(v.hidden_at, v.disliked_at)' },
};

/**
 * A page of somebody's own list, latest first. What cannot be opened any more stays in it, by its name: they read it.
 * ⚠️ Why it cannot is not said, and must look the same whatever it is. Files that were cleaned up are the ordinary case,
 * and a group that turned private, or a title only somebody else's private group has fetched since, may not stand out
 * from it. What is left out altogether is what they may not be told of: 18+ under an age limit, and a series of a library
 * they are not in.
 */
export async function listedPage(v: Viewer, kind: ListedKind, cursor: string | undefined, limit: number): Promise<FeedPage> {
  const { has, at } = LIST[kind];
  const after = new RegExp(`^(\\d{1,17})_(${UUID})$`).exec(cursor ?? '');
  const p = new Params();
  const mine = `short_views v JOIN shorts s ON s.id = v.short_id LEFT JOIN lib_series l ON l.id = s.series_id
     WHERE v.user_id = ${p.add(v.userId)}::uuid AND ${has} AND (NOT s.linked OR ${visible('l', v.ctx, p)})`;
  const out = ` AND ${ratedSql(v, p)}`;
  const page = after ? ` AND (${at}, v.short_id) < (timestamptz 'epoch' + ${p.add(Number(after[1]))}::bigint * interval '1 microsecond', ${p.add(after[2])}::uuid)` : '';
  const rows = await quick<{ id: string; k: number }>(
    `SELECT v.short_id AS id, (extract(epoch FROM ${at}) * 1000000)::bigint AS k FROM ${mine}${out}${page}
      ORDER BY ${at} DESC, v.short_id DESC LIMIT ${p.add(limit + 1)}`, p.values as any[]);
  const shown = rows.slice(0, limit);
  const last = shown[shown.length - 1];
  const next = rows.length > limit && last ? `${last.k}_${last.id}` : null;
  let hidden = false;
  if (!cursor && v.ctx.hideAdultLibraries && !under18(v.ctx)) {
    const h = new Params();
    const [r] = await quick<{ yes: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM short_views v JOIN shorts s ON s.id = v.short_id LEFT JOIN lib_series l ON l.id = s.series_id
                       WHERE v.user_id = ${h.add(v.userId)}::uuid AND ${has} AND NOT (${shownSql(v, h)})) AS yes`, h.values as any[]);
    hidden = !!r?.yes;
  }
  return { content: await cards(v, shown.map((r) => r.id)), next, ...(hidden ? { adultHidden: true as const } : {}) };
}

// ---- cards --------------------------------------------------------------------------------------------------------

interface CardRow {
  id: string; title: string; author: string | null; genres: string[]; lang: string | null; url: string | null; source_id: string; summary: string | null;
  chapters: number | null; strip: boolean | null; published_at: Date | null; ready_at: Date | null; linked: boolean; series_id: string | null; direction: string | null;
  adult: boolean; here: boolean; group_id: string | null; group_name: string | null; books: Array<{ id: string; dims: Array<{ width: number | null; height: number | null }> | null; ver: string | null }> | null;
  page: number | null; first_at: Date | null; last_at: Date | null; completed_at: Date | null; favorited_at: Date | null; hidden_at: Date | null; disliked_at: Date | null;
}
const iso = (d: Date | null): string | null => (d ? new Date(d).toISOString() : null);
const link = (u: string | null): string | null => (u && /^https?:\/\//i.test(u) ? u : null);

/**
 * These shorts as this viewer may see them, in the order asked for. `here` says whether one may be opened now: it is in
 * a group they can see, or a favourite, and it is within their age limit and its library's rules. The caller leaves out
 * the rest, or shows no more of them than their name.
 */
export async function cards(v: Viewer, ids: readonly string[], group: string | null = null): Promise<ShortCard[]> {
  if (!ids.length) return [];
  const p = new Params();
  const rows = await quick<CardRow>(
    `SELECT s.id, s.title, s.author, s.genres, s.lang, s.url, s.source_id, left(s.details->>'summary', 1200) AS summary, s.chapters, s.strip,
            s.published_at, s.ready_at, s.linked, s.series_id, COALESCE(o.reading_direction, l.reading_direction) AS direction,
            ${adultTitleSql('s', p.add(adultSources()))} AS adult, via.id AS group_id, via.name AS group_name, bk.books,
            COALESCE((via.id IS NOT NULL OR m.favorited_at IS NOT NULL) AND ${openableSql('s', 'l', v, p)}, false) AS here,
            m.page, m.first_at, m.last_at, m.completed_at, m.favorited_at, m.hidden_at, m.disliked_at
       FROM unnest(${p.add([...ids])}::uuid[]) WITH ORDINALITY AS x(id, at)
       JOIN shorts s ON s.id = x.id
       LEFT JOIN lib_series l ON l.id = s.series_id LEFT JOIN series_overrides o ON o.series_id = l.id
       LEFT JOIN short_views m ON m.short_id = s.id AND m.user_id = ${p.add(v.userId)}::uuid
       LEFT JOIN LATERAL ${viaSql(v, p, group)} via ON true
       LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('id', b.id, 'dims', b.page_dims, 'ver', b.page_dims_version) ORDER BY b.number, b.file) AS books
                            FROM lib_books b WHERE b.series_id = s.series_id AND b.pruned_at IS NULL) bk ON true
      ORDER BY x.at`, p.values as any[]);
  return Promise.all(rows.map(async (r) => {
    const books = r.here ? r.books ?? [] : [];
    // The library measures a chapter's pages when somebody first opens it, so a series of its own may not have them yet.
    const dims = (await Promise.all(books.map(async (b) => (r.linked || !b.dims?.length ? await sizesOf(v, b.id, r.linked) : b.dims)))).flat();
    // Of one they cannot open, nothing that its files tell: whether those are still here is part of the reason (listedPage).
    const here = r.here && dims.length > 0;
    return {
      id: r.id, title: r.title, author: r.author, summary: r.summary, tags: r.genres, lang: r.lang,
      source: { id: r.source_id, name: getSource(r.source_id)?.name ?? null }, url: link(r.url), publishedAt: iso(r.published_at), adult: r.adult,
      here, chapters: books.length || (r.chapters ?? 1),
      pages: dims.map((d) => [d.width, d.height]), strip: here && (r.strip ?? isStrip(dims)), rtl: here && r.direction === 'RIGHT_TO_LEFT',
      v: here ? createHash('sha256').update(books.map((b) => b.ver ?? '').join(' ') || String(r.ready_at?.getTime() ?? 0)).digest('hex').slice(0, 10) : '0',
      group: here && r.group_id ? { id: r.group_id, name: r.group_name! } : null,
      seriesId: here && r.linked ? r.series_id : null, mine: mineOf(r),
    };
  }));
}

async function sizesOf(v: Viewer, book: string, linked: boolean): Promise<Array<{ width: number | null; height: number | null }>> {
  if (linked) return (await library.bookPages(v.ctx, book).catch(() => [])) as Array<{ width: number | null; height: number | null }>;
  const b = await one<{ pages: number }>('SELECT pages FROM lib_books WHERE id = $1', [book]);
  return Array.from({ length: b?.pages ?? 0 }, () => ({ width: null, height: null }));
}
