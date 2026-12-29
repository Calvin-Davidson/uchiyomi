// What somebody did with a short: how far they read, for how long, and whether they liked it.
//
// The one record of it (short_views), and it is theirs alone: nothing here reaches read_progress, reading_events or a
// tracker, and no other account reads a row of it. The app reports what was on the screen; what that amounts to is
// decided here, so every app that shows shorts means the same by "read".
import { one, q, tx } from '../db';
import { incognitoOn } from '../incognito';
import { Params } from '../visibility';
import { heldSql, openableSql, under18, type Viewer } from './access';
import { adultSources, adultTitleSql } from './match';
import { mayCollectSql } from './pick';
import { tidySoon } from './worker';

/** What somebody has done with a short, as the app is told it. */
export interface Mine {
  /** Where they were, counted over the whole short; 0 when they have not started, or start over. */
  page: number;
  completed: boolean;
  favorite: boolean;
  hidden: boolean;
  disliked: boolean;
  /** When they last looked at it; null when they never did. */
  seenAt: string | null;
}
type Stamps = 'first_at' | 'last_at' | 'completed_at' | 'favorited_at' | 'hidden_at' | 'disliked_at';
export const mineOf = (r: { page: number | null } & Record<Stamps, Date | null>): Mine => ({
  page: r.completed_at ? 0 : r.page ?? 0, completed: !!r.completed_at, favorite: !!r.favorited_at, hidden: !!r.hidden_at, disliked: !!r.disliked_at,
  seenAt: r.first_at && r.last_at ? r.last_at.toISOString() : null,
});

/** One stretch of looking at a short, since the last report of it. */
export interface Report {
  /** The page on screen now, and how many have been reached, counted over the whole short. A tall page is reached at its end. */
  page: number;
  top: number;
  /** Pages that were on screen long enough to be read, since the last report. */
  shown: number;
  /** Time it was on screen since the last report. The app does not count a hidden tab, or a page left lying open. */
  ms: number;
  /** Not the first report of this look at it. */
  more?: boolean;
}

interface Row {
  first_at: Date | null; last_at: Date | null; history_at: Date | null; views: number; page: number; max_page: number; shown: number; time_ms: number;
  passed_at: Date | null; completed_at: Date | null; favorited_at: Date | null; hidden_at: Date | null; disliked_at: Date | null;
}
const COLS = 'first_at, last_at, history_at, views, page, max_page, shown, time_ms, passed_at, completed_at, favorited_at, hidden_at, disliked_at';
const NONE: Row = {
  first_at: null, last_at: null, history_at: null, views: 0, page: 0, max_page: 0, shown: 0, time_ms: 0,
  passed_at: null, completed_at: null, favorited_at: null, hidden_at: null, disliked_at: null,
};

/** Less than this, and no further than one page, is a glance: a thumb slipped, or the cover did not ask for more. */
const LOOK_MS = 3000;

/** How long a short is, and whether its pages are tall ones that scroll. */
export interface Length { pages: number; strip: boolean }

/** Back within this long is the same visit. */
const VISIT_GAP_MS = 10 * 60_000;

/**
 * Whether a short has been read: its last page reached, most of its pages on screen long enough to read, and time spent
 * that fits its length -- a second a page, four for a tall one that scrolls, never under three or over a minute. Flicking
 * through to the end is none of that, and neither is a page that was only loaded.
 */
export const isRead = (of: Length, r: Pick<Row, 'max_page' | 'shown' | 'time_ms'>): boolean =>
  of.pages > 0 && r.max_page >= of.pages && r.shown >= Math.ceil(of.pages * 0.6)
    && r.time_ms >= Math.min(60_000, Math.max(LOOK_MS, of.pages * (of.strip ? 4000 : 1000)));

/** The row after a report. Pure: `now` and whether they read in Incognito are the caller's to say. */
export function afterReport(was: Row, r: Report, of: Length, now: Date, incognito: boolean): Row {
  const { pages } = of;
  // Swiped past: only that it went by, which keeps it away for a few days. Not a view, no history, no opinion.
  if (r.ms < LOOK_MS && r.shown < 2 && !r.more) return { ...was, passed_at: now };
  const page = Math.min(pages, Math.max(1, r.page));
  const next: Row = {
    ...was,
    first_at: was.first_at ?? now,
    // Incognito keeps the place and nothing else, as it does everywhere (lib/incognito.ts). A short already in their
    // history keeps its old date there: at the top of it, it would say what they read just now.
    last_at: incognito ? was.last_at : now,
    passed_at: incognito ? now : was.passed_at,
    history_at: incognito ? was.history_at : was.history_at ?? now,
    views: was.views + (!incognito && (!was.last_at || now.getTime() - was.last_at.getTime() > VISIT_GAP_MS) ? 1 : 0),
    page,
    max_page: Math.max(was.max_page, Math.min(pages, r.top)),
    shown: Math.min(pages, was.shown + r.shown),
    time_ms: was.time_ms + r.ms,
  };
  if (!next.completed_at && isRead(of, next)) next.completed_at = now;
  return next;
}

/** How long a short is, for this viewer: null when it is not theirs to open now, whatever the reason. */
async function lengthFor(v: Viewer, id: string): Promise<Length | null> {
  const p = new Params();
  return one<Length>(
    `SELECT COALESCE((SELECT sum(b.pages) FROM lib_books b WHERE b.series_id = s.series_id AND b.pruned_at IS NULL), s.pages, 0)::int AS pages, COALESCE(s.strip, false) AS strip
       FROM shorts s LEFT JOIN lib_series l ON l.id = s.series_id
      WHERE s.id = ${p.add(id)}::uuid AND ${heldSql('s', v, p)} AND ${openableSql('s', 'l', v, p)}`, p.values as any[]);
}

/** Change somebody's row for a short, made when there is none. */
async function change(v: Viewer, id: string, to: (was: Row, now: Date) => Row): Promise<Mine> {
  return tx(async (qq) => {
    const [row] = await qq<Row>(`SELECT ${COLS} FROM short_views WHERE user_id = $1 AND short_id = $2 FOR UPDATE`, [v.userId, id]);
    const next = to(row ?? NONE, new Date());
    const cols = COLS.split(', ') as Array<keyof Row>;
    await qq(
      `INSERT INTO short_views (user_id, short_id, ${COLS}) VALUES ($1, $2, ${cols.map((_, i) => `$${i + 3}`).join(', ')})
       ON CONFLICT (user_id, short_id) DO UPDATE SET ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`, [v.userId, id, ...cols.map((c) => next[c])]);
    return mineOf(next);
  });
}

/** Take in what was on somebody's screen. Null when the short is not theirs to open: as for one that never was. */
export async function recordView(v: Viewer, id: string, r: Report): Promise<Mine | null> {
  const of = await lengthFor(v, id);
  if (!of?.pages) return null;
  const incognito = await incognitoOn(v.userId);
  return change(v, id, (was, now) => afterReport(was, r, of, now, incognito));
}

export interface Marks { favorite?: boolean; hidden?: boolean; disliked?: boolean; read?: boolean }

/**
 * Whether somebody may have a short back that they met before and cannot open now: they may make this server download,
 * and no age limit keeps it from them. Their own group on its source would get them the same.
 */
async function mayHaveBack(v: Viewer, id: string): Promise<boolean> {
  const p = new Params();
  return !!(await one(
    `SELECT 1 FROM short_views v JOIN shorts s ON s.id = v.short_id JOIN users u ON u.id = v.user_id
      WHERE v.short_id = ${p.add(id)}::uuid AND v.user_id = ${p.add(v.userId)}::uuid AND v.first_at IS NOT NULL AND ${mayCollectSql('u')}
        ${under18(v.ctx) ? `AND NOT ${adultTitleSql('s', p.add(adultSources()))}` : ''}`, p.values as any[]));
}

/**
 * Say something about a short. Marking takes a short they may open now; taking a mark away only takes having made it. The
 * heart can also be put on one from their history whose files are gone: a favourite is always here, so it is fetched
 * again (storage.ts restoreFavorites).
 */
export async function markShort(v: Viewer, id: string, m: Marks): Promise<Mine | null> {
  const pages = (await lengthFor(v, id))?.pages ?? null;
  const back = pages === null && !!m.favorite;
  if (pages === null) {
    if (m.hidden || m.disliked || m.read || (back && !(await mayHaveBack(v, id)))) return null;
    if (!(await one('SELECT 1 FROM short_views WHERE user_id = $1 AND short_id = $2', [v.userId, id]))) return null;
  }
  const incognito = m.read ? await incognitoOn(v.userId) : false;
  const mine = await change(v, id, (was, now) => {
    const at = (on: boolean | undefined, had: Date | null) => (on === undefined ? had : on ? had ?? now : null);
    const next: Row = { ...was, favorited_at: at(m.favorite, was.favorited_at), hidden_at: at(m.hidden, was.hidden_at), disliked_at: at(m.disliked, was.disliked_at) };
    if (m.read) {
      Object.assign(next, { first_at: was.first_at ?? now, completed_at: was.completed_at ?? now, max_page: Math.max(was.max_page, pages ?? 0) });
      if (!incognito) Object.assign(next, { last_at: now, history_at: was.history_at ?? now });
    }
    // Unread again: from its first page, and it has to be read again to count.
    if (m.read === false) Object.assign(next, { completed_at: null, page: 0, max_page: 0, shown: 0, time_ms: 0 });
    return next;
  });
  if (back) tidySoon();
  return mine;
}

/**
 * Take one short, or all of them, out of somebody's history. What was recorded of the reading goes with it, and with that
 * what it said about their taste (taste.ts). That they have met the short stays: it does not come back as a new one.
 */
export async function forget(v: Viewer, id?: string): Promise<number> {
  const rows = await q(
    `UPDATE short_views SET history_at = NULL, views = 0, time_ms = 0 WHERE user_id = $1 AND history_at IS NOT NULL${id ? ' AND short_id = $2' : ''} RETURNING 1`,
    id ? [v.userId, id] : [v.userId]);
  return rows.length;
}

/** Recommendations start over: what they did until now is no longer read for taste. Nothing else about it changes. */
export async function resetTaste(v: Viewer): Promise<void> {
  await q(
    `INSERT INTO app_settings (user_id, data) VALUES ($1, jsonb_build_object('shortsTasteFrom', $2::text))
     ON CONFLICT (user_id) DO UPDATE SET data = app_settings.data || EXCLUDED.data`, [v.userId, new Date().toISOString()]);
}
