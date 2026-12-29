// What a group's settings would let in, tried before anything is saved or downloaded.
//
// The sources themselves are asked, for the first page of what they list, as anybody browsing them would ask. What this
// server already knows of their titles is not used, and that is on purpose.
//
// ⚠️ That a source's titles are in the catalogue, and that they have been counted, says that somebody here collects from
// it (access.ts), and a preview needs no more than a guess at a source to be a question about that. So it answers the
// same, and takes as long, whether nobody has ever looked at a source or half the household does. What this person asked
// for in the last few minutes is remembered, for them alone.
import { sourceLanguage } from '../seriesLang';
import { getSource, listSources, type SourceAdapter, type SourceSeries } from '../sources';
import { standingsOf, type Standing } from '../sourceStanding';
import { under18, type Viewer } from './access';
import { ask } from './ask';
import { chaptersOf, countPages, listedTitles, listingsOf, LISTINGS, type ListedTitle, type Listing } from './discover';
import { adultSource, mayBe, mayPick, refuseAdult, rightsOf, type GroupFields } from './groups';
import { adultSources, adultTitleSql, tasteParts } from './match';
import { quick, shortsSettings } from './store';
import { one } from '../db';

/** Sources one preview asks: each is a request to its site, and a dozen titles from each of six is a picture already. */
const ASKED = 6;
/** Titles it shows. */
const SHOWN = 24;
/** How long an answer is good for, so that trying another filter asks nobody again. */
const FRESH_MS = 10 * 60_000;
/** A source behind a slow solver is not waited for longer; its answer is there for the next try. */
const WAIT_MS = 25_000;
/** People times sources whose answers are held at once. */
const HELD = 200;

export interface Length { chapters: number; pages: number | null; exact: boolean }
interface Look { at: number; items: Promise<ListedTitle[]>; lengths: Map<string, { cap: { chapters: number; pages: number }; length: Promise<Length> }> }
const looks = new Map<string, Look>();
const keyOf = (v: Viewer, source: string): string => `${v.userId}\u0000${source}`;

/** The first page of what a source lists, most read first unless the group is about what is new. */
function look(v: Viewer, src: SourceAdapter, first: Listing): Look {
  const key = `${keyOf(v, src.id)}\u0000${first}`;
  const had = looks.get(key);
  if (had && Date.now() - had.at < FRESH_MS) return had;
  const has = listingsOf(src);
  const listing = has[first] ? first : LISTINGS.find((l) => has[l])!;
  const now: Look = { at: Date.now(), items: ask(src, null, () => has[listing]!(1) as Promise<SourceSeries[]>).then(listedTitles), lengths: new Map() };
  // One that failed is asked again the next time. Its error is the caller's, who is waiting on the same promise.
  now.items.catch(() => { if (looks.get(key) === now) looks.delete(key); });
  looks.delete(key);
  looks.set(key, now);
  for (const k of looks.keys()) { if (looks.size <= HELD) break; looks.delete(k); }
  return now;
}

export interface PreviewTitle {
  id: string; source: { id: string; name: string }; title: string; author: string | null; cover: string | null; url: string | null;
  lang: string | null; tags: string[]; adult: boolean;
}
export interface PreviewSource {
  id: string; name: string;
  /** Titles on the page it answered with, how many of them the filters let through, and how many name a tag at all. */
  looked: number; could: number; tagged: number;
  /** Why there is nothing from it: it cannot be asked now, took too long, or answered with an error. */
  problem: 'unavailable' | 'slow' | 'failed' | null;
}
export interface Preview {
  looked: number; could: number;
  /** How many each filter keeps out, by itself: a title can fall to more than one. */
  out: { lang: number; tagsAny: number; tagsNone: number; adult: number };
  sources: PreviewSource[];
  /** Sources of the group beyond the ones a preview asks. */
  notAsked: number;
  /** Titles from each in turn. Their length is known once one is opened: previewLength. */
  content: PreviewTitle[];
  /** 18+ titles are left out of what is shown because Show 18+ is off. */
  adultHidden?: true;
}

const later = (ms: number) => new Promise<'slow'>((r) => { setTimeout(() => r('slow'), ms).unref(); });

/** Try these settings. The same refusals as saving them, so a preview never shows what could not be had. */
export async function previewGroup(b: GroupFields & { sources: string[] }, v: Viewer): Promise<Preview> {
  mayBe(b, v, await rightsOf(v));
  if (!b.allowAdult) refuseAdult(b.sources);
  const ids = [...new Set(b.sources)];
  const asked = ids.slice(0, ASKED);
  const standing = await standingsOf(asked);
  const first: Listing = b.sort === 'newest' ? 'newest' : 'popular';
  const got = await Promise.all(asked.map(async (id): Promise<{ id: string; name: string; items: ListedTitle[]; problem: PreviewSource['problem'] }> => {
    const src = getSource(id);
    const as = { id, name: src?.name ?? id, items: [] as ListedTitle[] };
    if (!src || !mayPick(id, v) || standing.get(id) !== 'usable') return { ...as, problem: 'unavailable' };
    try {
      const items = await Promise.race([look(v, src, first).items, later(WAIT_MS)]);
      return items === 'slow' ? { ...as, problem: 'slow' } : { ...as, items, problem: items.length ? null : 'failed' };
    } catch { return { ...as, problem: 'failed' }; }
  }));

  const lang = new Map(asked.map((id) => { const l = sourceLanguage(id); return [id, l === 'any' ? null : l]; }));
  const all = got.flatMap((g) => g.items.map((t) => ({ t, source: g })));
  const parts = tasteParts('g', 's', '$6', { unread: true });
  const judged = all.length ? await quick<{ n: number; lang: boolean; tagsAny: boolean; tagsNone: boolean; adult: boolean; is18: boolean }>(
    `SELECT s.n, ${parts.lang} AS lang, ${parts.tagsAny} AS "tagsAny", ${parts.tagsNone} AS "tagsNone", ${parts.adult} AS adult, ${adultTitleSql('s', '$6')} AS is18
       FROM jsonb_to_recordset($1::jsonb) AS s(n int, source_id text, genres text[], lang text, age_rating int)
      CROSS JOIN (SELECT $2::text[] AS langs, $3::text[] AS tags_any, $4::text[] AS tags_none, $5::boolean AS allow_adult, $7::uuid AS owner_user_id) g
      ORDER BY s.n`,
    [JSON.stringify(all.map(({ t, source }, n) => ({ n, source_id: source.id, genres: t.genres, lang: lang.get(source.id) ?? null, age_rating: t.age }))),
      b.langs ?? [], b.tagsAny ?? [], b.tagsNone ?? [], b.allowAdult ?? false, adultSources(), v.userId]) : [];
  const fits = judged.map((j) => j.lang && j.tagsAny && j.tagsNone && j.adult);

  const hide = v.ctx.hideAdultLibraries;
  let adultHidden = false;
  const rows = got.map((g) => all.flatMap(({ t, source }, n) => {
    if (source !== g || !fits[n]) return [];
    if (hide && judged[n].is18) { adultHidden = true; return []; }
    return [{ id: t.id, source: { id: g.id, name: g.name }, title: t.title, author: t.author, cover: t.cover, url: t.url, lang: lang.get(g.id) ?? null, tags: t.genres, adult: judged[n].is18 }];
  }));
  const content: PreviewTitle[] = [];
  for (let i = 0; content.length < SHOWN && rows.some((r) => r.length > i); i++) for (const r of rows) if (r[i] && content.length < SHOWN) content.push(r[i]);
  const count = (of: (n: number) => boolean) => judged.filter((_, n) => of(n)).length;
  return {
    looked: all.length, could: fits.filter(Boolean).length,
    out: { lang: count((n) => !judged[n].lang), tagsAny: count((n) => !judged[n].tagsAny), tagsNone: count((n) => !judged[n].tagsNone), adult: count((n) => !judged[n].adult) },
    sources: got.map((g) => ({
      id: g.id, name: g.name, looked: g.items.length, could: count((n) => all[n].source === g && fits[n]), tagged: g.items.filter((t) => t.genres.length).length, problem: g.problem,
    })),
    notAsked: ids.length - asked.length, content, ...(adultHidden ? { adultHidden: true as const } : {}),
  };
}

/**
 * How long one title of a preview is, counted as the collector counts it: a request, or one more for each chapter where
 * the source does not say. Null when it is none this person has just been shown -- an id is only ever one its source
 * listed for them, never whatever a caller puts in its place.
 */
export async function previewLength(source: string, title: string, cap: { chapters: number; pages: number }, v: Viewer): Promise<Length | null> {
  const src = getSource(source);
  if (!src || !mayPick(source, v)) return null;
  for (const l of LISTINGS) {
    const seen = looks.get(`${keyOf(v, source)}\u0000${l}`);
    if (!seen || !(await seen.items.catch(() => [])).some((t) => t.id === title)) continue;
    const had = seen.lengths.get(title);
    // Counted no further than was asked then: enough when it was counted to its end, or is asked no further now.
    if (had && ((await had.length.catch(() => null))?.exact || (had.cap.chapters >= cap.chapters && had.cap.pages >= cap.pages))) return had.length;
    const length = chaptersOf(src, title).then(async (chapters): Promise<Length> => ({ chapters: chapters.length, ...(await countPages(src, chapters, cap)) }));
    length.catch(() => { if (seen.lengths.get(title)?.length === length) seen.lengths.delete(title); });
    seen.lengths.set(title, { cap, length });
    return length;
  }
  return null;
}

// ---- what a group can be made of ----------------------------------------------------------------------------------

export interface GroupOptions {
  sources: Array<{
    id: string; name: string;
    /** Null: titles in any language. */
    lang: string | null;
    adult: boolean;
    /** It can list its one-shots by themselves. Any other is read title by title for the few that are short. */
    alone: boolean;
    standing: Standing;
  }>;
  /** 18+ sources left out because Show 18+ is off. */
  adultHidden: number;
  /** Whether they may make another group, and why not. `max` null: as many as they like. */
  make: { ok: boolean; why: 'downloads_off' | 'groups_off' | 'too_many_groups' | null; have: number; max: number | null };
  publish: boolean;
  /** Whether a group of theirs may take 18+ titles. */
  adult: boolean;
}

/** Everything the editor has to know before anybody can choose. */
export async function groupOptions(v: Viewer): Promise<GroupOptions> {
  const pick = listSources().filter((s) => mayPick(s.id, v));
  const shown = pick.filter((s) => !v.ctx.hideAdultLibraries || !adultSource(s));
  const [rights, set, mine, standing] = await Promise.all([
    rightsOf(v), shortsSettings(), one<{ n: number }>('SELECT count(*) AS n FROM short_groups WHERE owner_user_id = $1', [v.userId]), standingsOf(shown.map((s) => s.id)),
  ]);
  const have = mine?.n ?? 0;
  const max = v.admin ? null : set.memberGroups;
  const why = !rights.collect ? 'downloads_off' as const : max === 0 ? 'groups_off' as const : max !== null && have >= max ? 'too_many_groups' as const : null;
  return {
    sources: shown.map((s) => {
      const lang = sourceLanguage(s.id);
      return { id: s.id, name: s.name, lang: lang === 'any' ? null : lang, adult: adultSource(s), alone: !!s.oneshots, standing: standing.get(s.id) ?? 'not_loaded' };
    }),
    adultHidden: pick.length - shown.length,
    make: { ok: !why, why, have, max }, publish: rights.publish, adult: !under18(v.ctx),
  };
}
