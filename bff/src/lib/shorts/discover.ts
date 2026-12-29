// Finding titles: reading a source's listings into the catalogue, and counting one title at a time.
//
// Two questions, kept apart because they cost so differently. A listing page is one request for two dozen titles or
// more; counting is one to three requests for a single title, and on a source that is mostly long series nearly all of
// them are spent finding that out. So pages are read only when nothing already found is worth opening, and a source
// that keeps answering "too long" is left to a trickle (mayCount).
import { one, q } from '../db';
import { adultSourceSeries } from '../ageRating';
import { canonLang } from '../lang';
import { XML_FORBIDDEN } from '../library';
import { nameKey } from '../onlineMatch';
import { chooseReleases } from '../releases';
import { effectivePrefsFor } from '../scanlatorPrefs';
import { sourceLanguage } from '../seriesLang';
import type { SourceAdapter, SourceChapter, SourceSeries } from '../sources';
import { ask, RETRY_MINUTES, SourceRefused } from './ask';
import { fitsSql, lengthSql, worthCountingSql } from './match';
import { quick } from './store';

export type Listing = 'newest' | 'popular';
export const LISTINGS: readonly Listing[] = ['newest', 'popular'];

/** The listings a source has, each as a function of the page. One-shots alone where the source can list them alone. */
export function listingsOf(src: SourceAdapter): Partial<Record<Listing, (page: number) => Promise<SourceSeries[]>>> {
  if (src.oneshots) return { newest: (p) => src.oneshots!('newest', p), popular: (p) => src.oneshots!('popular', p) };
  return {
    ...(src.latest ? { newest: (p: number) => src.latest!(p) } : {}),
    ...(src.popular ? { popular: (p: number) => src.popular!(p) } : {}),
  };
}
export const canList = (src: SourceAdapter): boolean => LISTINGS.some((l) => listingsOf(src)[l]);

/** A title on the way from a source to a row: no control characters (Postgres refuses a NUL), nothing endless. */
const tidy = (v: string | null | undefined, max: number): string | null => {
  const s = String(v ?? '').replace(XML_FORBIDDEN, '').trim().slice(0, max);
  return s || null;
};

/** What its rating says, as an age: 18 for adults only, 0 for rated and fine, NULL when the source does not rate. */
const ageOf = (s: SourceSeries): number | null => (adultSourceSeries(s) ? 18 : s.contentRating ? 0 : null);

/** How long a title with nothing to read waits before a listing that shows it again gets it opened again. */
const UNFIT_AGAIN_DAYS = 14;

/** One title as a listing has it, cleaned. */
export interface ListedTitle { id: string; title: string; key: string; author: string | null; cover: string | null; url: string | null; age: number | null; genres: string[] }
/** A page of a listing: each title once, without what names nothing. */
export function listedTitles(items: readonly SourceSeries[]): ListedTitle[] {
  const seen = new Set<string>();
  return items.flatMap((s) => {
    const id = tidy(s.sourceId, 1000);
    const title = tidy(s.title, 300);
    if (!id || !title || seen.has(id)) return [];
    seen.add(id);
    return [{
      id, title, key: nameKey(title), author: tidy(s.author, 300), cover: tidy(s.coverUrl, 2000), url: tidy(s.url, 2000), age: ageOf(s),
      genres: (s.genres ?? []).flatMap((g) => tidy(g, 60) ?? []).slice(0, 60),
    }];
  });
}

/** Put a page of titles in the catalogue. Answers how many it had not seen before. */
async function remember(src: SourceAdapter, items: readonly SourceSeries[]): Promise<number> {
  const rows = listedTitles(items);
  if (!rows.length) return 0;
  const lang = sourceLanguage(src.id);
  const out = await q<{ fresh: boolean }>(
    `INSERT INTO shorts (source_id, source_series_id, title, name_key, author, genres, lang, cover_url, url, age_rating)
     SELECT $1, x.id, x.title, x.key, x.author, COALESCE(x.genres, '{}'), $3::text, x.cover, x.url, x.age
       FROM jsonb_to_recordset($2::jsonb) AS x(id text, title text, key text, author text, genres text[], cover text, url text, age int)
     ON CONFLICT (source_id, source_series_id) DO UPDATE SET
       title = EXCLUDED.title, name_key = EXCLUDED.name_key, author = COALESCE(EXCLUDED.author, shorts.author),
       genres = CASE WHEN EXCLUDED.genres <> '{}' THEN EXCLUDED.genres ELSE shorts.genres END,
       cover_url = COALESCE(EXCLUDED.cover_url, shorts.cover_url), url = COALESCE(EXCLUDED.url, shorts.url),
       age_rating = COALESCE(EXCLUDED.age_rating, shorts.age_rating),
       state = CASE WHEN shorts.state = 'unfit' AND shorts.measured_at < now() - make_interval(days => ${UNFIT_AGAIN_DAYS})
                    THEN 'found' ELSE shorts.state END
     RETURNING (xmax = 0) AS fresh`,
    [src.id, JSON.stringify(rows), lang === 'any' ? null : lang],
  );
  return out.filter((r) => r.fresh).length;
}

/** Pages in a row with nothing new before a listing is taken as read, until its next look at page one. */
const DRY_PAGES = 5;
/** How often the popular listing is started over: what a site calls popular changes slowly. */
const POPULAR_AGAIN_HOURS = 7 * 24;

interface Walk { listing: Listing; next_page: number; head_due: boolean; done: boolean; resting: boolean }

/**
 * The page of this source to read next, or null when there is none. Page one of a listing comes round every
 * `refreshHours`, whether or not anybody is short of titles: it is where new ones appear. Further pages are read only
 * when `more` is wanted, from the listing `first` names before the other.
 */
async function nextPage(src: SourceAdapter, refreshHours: number, more: boolean, first: Listing): Promise<{ listing: Listing; page: number } | null> {
  const has = LISTINGS.filter((l) => listingsOf(src)[l]);
  const rows = new Map((await q<Walk>(
    `SELECT listing, next_page, done_at IS NOT NULL AS done, COALESCE(retry_at > now() OR lease_until > now(), false) AS resting,
            COALESCE(head_at < now() - make_interval(hours => CASE listing WHEN 'popular' THEN ${POPULAR_AGAIN_HOURS} ELSE $2::int END), true) AS head_due
       FROM short_walks WHERE source_id = $1`, [src.id, refreshHours])).map((w) => [w.listing, w]));
  const order = [...has].sort((a, b) => Number(b === first) - Number(a === first));
  // Newest is looked at on time in any case; popular only once somebody needs what is in it.
  for (const l of order) {
    const w = rows.get(l);
    if (w?.resting || !(w?.head_due ?? true)) continue;
    if (l === 'newest' || more || !has.includes('newest')) return { listing: l, page: 1 };
  }
  if (!more) return null;
  for (const l of order) {
    const w = rows.get(l);
    if (w && !w.done && !w.resting) return { listing: l, page: Math.max(2, w.next_page) };
  }
  return null;
}

/**
 * Read the next page of a source's listings into the catalogue. False when no page is due or left. A failure is written
 * on the listing and it waits longer each time; a refusal by the source is thrown on for the caller to stop at.
 */
export async function readListing(src: SourceAdapter, o: { refreshHours: number; more: boolean; first: Listing }): Promise<boolean> {
  const next = await nextPage(src, o.refreshHours, o.more, o.first);
  if (!next) return false;
  const { listing, page } = next;
  const claimed = await one(
    `INSERT INTO short_walks (source_id, listing, lease_until) VALUES ($1, $2, now() + interval '5 minutes')
     ON CONFLICT (source_id, listing) DO UPDATE SET lease_until = EXCLUDED.lease_until
      WHERE short_walks.lease_until IS NULL OR short_walks.lease_until <= now()
     RETURNING 1`, [src.id, listing]);
  if (!claimed) return false;
  try {
    const items = await ask(src, null, () => listingsOf(src)[listing]!(page));
    // An empty first page is no answer: several sites serve one with their block page (lib/sourceHealth.ts reportLatest).
    if (page === 1 && !items.length) throw new Error('the listing came back empty');
    const fresh = await remember(src, items);
    await q(
      `UPDATE short_walks SET lease_until = NULL, ok_at = now(), retry_at = NULL, fails = 0, error = NULL,
              head_at = CASE WHEN $3 = 1 THEN now() ELSE head_at END,
              -- Popular starts over with its first page; newest goes on from where it was, past what it has pushed down.
              next_page = CASE WHEN $3 = 1 AND listing = 'popular' THEN 2 ELSE GREATEST(next_page, $3 + 1) END,
              dry = CASE WHEN $3 = 1 OR $4 > 0 THEN 0 ELSE dry + 1 END,
              done_at = CASE WHEN $3 = 1 THEN NULL WHEN $5 = 0 OR ($4 = 0 AND dry + 1 >= ${DRY_PAGES}) THEN now() ELSE NULL END
        WHERE source_id = $1 AND listing = $2`, [src.id, listing, page, fresh, items.length]);
    return true;
  } catch (e) {
    await q(
      `UPDATE short_walks SET lease_until = NULL, fails = fails + 1, error = $3,
              retry_at = now() + make_interval(mins => (ARRAY[${RETRY_MINUTES.join(', ')}])[LEAST(fails + 1, ${RETRY_MINUTES.length})])
        WHERE source_id = $1 AND listing = $2`, [src.id, listing, String((e as Error)?.message || e).slice(0, 300)]);
    if (e instanceof SourceRefused) throw e;
    return true;
  }
}

/**
 * Write down for these groups which of their sources have been read as recently as each group asks. A listing is read
 * once for every group on its source, and the time of that would tell whoever looks that somebody else collects from it,
 * and how often. This is what the group would have seen had it been alone.
 */
export async function markRead(groups: readonly string[]): Promise<void> {
  if (!groups.length) return;
  await q(
    `UPDATE short_group_sources gs SET read_at = now() FROM short_groups g
      WHERE g.id = ANY($1::uuid[]) AND gs.group_id = g.id
        AND COALESCE(gs.read_at <= now() - make_interval(hours => g.refresh_hours), true)
        AND EXISTS (SELECT 1 FROM short_walks w WHERE w.source_id = gs.source_id AND w.head_at > now() - make_interval(hours => g.refresh_hours))`, [groups]);
}

// ---- counting ----------------------------------------------------------------------------------------------------

/** What is kept of a title's own page: what its files and its library entry will say about it. */
export interface Details {
  summary?: string; status?: string; readingDirection?: SourceSeries['readingDirection']; originalLanguage?: string;
}
/** A chapter as it is kept until it is downloaded. */
export type PlannedChapter = Pick<SourceChapter, 'sourceId' | 'number' | 'title' | 'pages' | 'lang' | 'publishedAt' | 'scanlator'>;

export interface ShortRow {
  id: string; source_id: string; source_series_id: string; title: string; author: string | null; genres: string[]; lang: string | null;
  url: string | null; age_rating: number | null; chapters: number | null; pages: number | null; attempts: number;
  chapter_list: PlannedChapter[] | null; details: Details | null;
}
export const SHORT_COLS = `id, source_id, source_series_id, title, author, genres, lang, url, age_rating, chapters, pages, attempts, chapter_list, details`;

/**
 * Its own page, for what its listing left out. Tags are what a group's filters go by, so the listing's stay when it had
 * any: MangaDex names more of them there than on the title.
 */
export async function readDetails(src: SourceAdapter, t: Pick<ShortRow, 'id' | 'source_series_id' | 'genres' | 'author' | 'url' | 'age_rating'>): Promise<Pick<ShortRow, 'genres' | 'author' | 'url' | 'age_rating' | 'details'>> {
  const s = await ask(src, null, () => src.getSeries(t.source_series_id)).catch((e) => {
    if (e instanceof SourceRefused) throw e;
    return null; // a title without a page of its own still has its chapters
  });
  const found = {
    genres: t.genres.length ? t.genres : (s?.genres ?? []).flatMap((g) => tidy(g, 60) ?? []).slice(0, 60),
    author: t.author ?? tidy(s?.author, 300),
    url: t.url ?? tidy(s?.url, 2000),
    age_rating: (s && ageOf(s)) ?? t.age_rating,
    details: {
      ...(tidy(s?.summary, 4000) ? { summary: tidy(s?.summary, 4000)! } : {}),
      ...(tidy(s?.status, 60) ? { status: tidy(s?.status, 60)! } : {}),
      ...(s?.readingDirection ? { readingDirection: s.readingDirection } : {}),
      ...(s?.originalLanguage ? { originalLanguage: s.originalLanguage } : {}),
    } satisfies Details,
  };
  await q(
    'UPDATE shorts SET genres = $2, author = $3, url = $4, age_rating = $5, details = $6, cover_url = COALESCE(cover_url, $7) WHERE id = $1',
    [t.id, found.genres, found.author, found.url, found.age_rating, JSON.stringify(found.details), tidy(s?.coverUrl, 2000)]);
  return found;
}

/**
 * Charge a title for a failure: later, then later still, then not again until somebody asks. Answers its state now. It
 * was opened, so it counts towards what a source may be asked in a day (mayCount).
 */
export async function chargeTitle(id: string, e: unknown): Promise<string | undefined> {
  const r = await one<{ state: string }>(
    `UPDATE shorts SET lease_until = NULL, attempts = attempts + 1, error = $2, measured_at = now(),
            state = CASE WHEN attempts + 1 > ${RETRY_MINUTES.length} THEN 'failed' ELSE state END,
            retry_at = now() + make_interval(mins => (ARRAY[${RETRY_MINUTES.join(', ')}])[LEAST(attempts + 1, ${RETRY_MINUTES.length})])
      WHERE id = $1 RETURNING state`, [id, String((e as Error)?.message || e).slice(0, 300)]);
  return r?.state;
}

/** What a title would be downloaded as: one chapter per number, by the server's own release rules as an add takes them. */
export async function chaptersOf(src: SourceAdapter, seriesId: string): Promise<PlannedChapter[]> {
  const listed = await ask(src, 'chapters', () => src.listChapters(seriesId));
  return chooseReleases(listed, await effectivePrefsFor(null, 0)).releases
    .filter((c) => c.pages !== 0) // a link to the publisher
    .map((c) => ({ sourceId: c.sourceId, number: c.number, title: c.title, pages: c.pages, lang: c.lang, publishedAt: c.publishedAt, scanlator: c.scanlator }));
}

/**
 * The pages of these chapters, no further than `cap`: longer than that and nobody wants the title, so why ask how much
 * longer. Sources that state a chapter's pages in its list (MangaDex) cost nothing here, the others a request a chapter.
 */
export async function countPages(src: SourceAdapter, chapters: PlannedChapter[], cap: { chapters: number; pages: number }): Promise<{ pages: number | null; exact: boolean }> {
  let pages = 0;
  let counted = 0;
  if (chapters.length <= cap.chapters) {
    for (const c of chapters) {
      if (!c.pages) {
        c.pages = (await ask(src, 'pages', () => src.getPageUrls(c.sourceId))).length;
        if (!c.pages) throw new Error('its page list came back empty');
      }
      pages += c.pages;
      counted++;
      if (pages > cap.pages) break;
    }
  }
  return { pages: counted ? pages : null, exact: counted === chapters.length };
}

/**
 * Open one title some of these groups may want, and count it: its chapters, then their pages, no further than the
 * longest any group on this source would take. 'none' when there is none to open, 'failed' when it could not be counted.
 */
export async function countNext(src: SourceAdapter, groups: readonly string[], adult: readonly string[]): Promise<'none' | 'took' | 'failed'> {
  const [t] = await quick<ShortRow & { wanted: string[] }>(
    `UPDATE shorts SET lease_until = now() + interval '15 minutes' WHERE id = (
       SELECT s.id FROM shorts s
        WHERE s.source_id = $1 AND s.state IN ('found', 'measured') AND NOT s.pages_exact
          AND COALESCE(s.retry_at <= now(), true) AND COALESCE(s.lease_until <= now(), true)
          AND EXISTS (SELECT 1 FROM short_groups g WHERE g.id = ANY($2::uuid[]) AND ${worthCountingSql('g', 's', '$3')})
        ORDER BY s.rand LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING ${SHORT_COLS}, ARRAY(SELECT g.id::text FROM short_groups g WHERE g.id = ANY($2::uuid[]) AND ${worthCountingSql('g', 'shorts', '$3')}) AS wanted`, [src.id, groups, adult]);
  if (!t) return 'none';
  // Told to each group it was opened for, and to no other: how many titles somebody else's had opened is theirs to know.
  const tell = () => q(
    `UPDATE short_group_sources gs SET opened = gs.opened + 1, fitted = gs.fitted + CASE WHEN ${fitsSql('g', 's', '$4')} THEN 1 ELSE 0 END
       FROM short_groups g, shorts s WHERE gs.source_id = $1 AND gs.group_id = ANY($2::uuid[]) AND g.id = gs.group_id AND s.id = $3`, [src.id, t.wanted, t.id, adult]);
  try {
    const cap = await one<{ chapters: number; pages: number }>(
      `SELECT max(g.max_chapters) AS chapters, max(g.max_pages) AS pages
         FROM short_groups g JOIN short_group_sources gs ON gs.group_id = g.id WHERE gs.source_id = $1`, [src.id]);
    const chapters = await chaptersOf(src, t.source_series_id);
    if (!chapters.length) {
      await q(`UPDATE shorts SET state = 'unfit', chapters = 0, measured_at = now(), lease_until = NULL, retry_at = NULL, attempts = 0,
                      error = $2 WHERE id = $1`, [t.id, 'no chapter that can be read']);
      await tell();
      return 'took';
    }
    const { pages, exact } = await countPages(src, chapters, { chapters: cap?.chapters ?? 0, pages: cap?.pages ?? 0 });
    const dates = chapters.map((c) => Date.parse(c.publishedAt ?? '')).filter(Number.isFinite);
    const now = await one<{ fits: boolean; tags: boolean }>(
      `UPDATE shorts s SET chapters = $2, pages = $3, pages_exact = $4, chapter_list = $5, lang = COALESCE(s.lang, $6), published_at = COALESCE($7, s.created_at)
        WHERE s.id = $1
        RETURNING s.genres <> '{}' AS tags,
          EXISTS (SELECT 1 FROM short_groups g JOIN short_group_sources gs ON gs.group_id = g.id AND gs.source_id = s.source_id
                   WHERE ${lengthSql('g', 's')}) AS fits`,
      [t.id, chapters.length, pages, exact, exact ? JSON.stringify(chapters) : null,
        canonLang(chapters[0].lang), dates.length ? new Date(Math.max(...dates)) : null]);
    // Its tags have to be known before a group may take it, or a filter would let through what it was made to keep out.
    if (now?.fits && !now.tags && !t.details) await readDetails(src, t);
    await q(`UPDATE shorts SET state = 'measured', measured_at = now(), lease_until = NULL, retry_at = NULL, attempts = 0, error = NULL WHERE id = $1`, [t.id]);
    await tell();
  } catch (e) {
    if (e instanceof SourceRefused) {
      await q('UPDATE shorts SET lease_until = NULL WHERE id = $1', [t.id]);
      throw e;
    }
    await chargeTitle(t.id, e);
    return 'failed';
  }
  return 'took';
}

/** Titles one source has opened for Shorts in a day, at most: about what following a few dozen series costs it. */
const COUNTS_A_DAY = 500;
/** After this many in a row that no group could use, only as many again per half day. */
const BARREN = 60;

/** Whether this source may have another title opened now. `barren`: it hardly has anything these groups take. */
export async function mayCount(sourceId: string, groups: readonly string[], adult: readonly string[]): Promise<{ ok: boolean; barren: boolean }> {
  const [r] = await quick<{ today: number; n: number; hits: number; spread: boolean }>(
    `WITH recent AS (SELECT * FROM shorts WHERE source_id = $1 AND measured_at IS NOT NULL ORDER BY measured_at DESC LIMIT ${BARREN})
     SELECT (SELECT count(*) FROM shorts WHERE source_id = $1 AND measured_at > now() - interval '1 day') AS today,
            count(*) AS n, COALESCE(min(measured_at) < now() - interval '12 hours', true) AS spread,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM short_groups g WHERE g.id = ANY($2::uuid[]) AND ${fitsSql('g', 's', '$3')})) AS hits
       FROM recent s`, [sourceId, groups, adult]);
  const barren = r.n >= BARREN && r.hits === 0;
  return { ok: r.today < COUNTS_A_DAY && (!barren || r.spread), barren };
}
