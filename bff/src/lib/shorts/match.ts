// What a group lets in, said once, as SQL over what is already known about a title.
//
// Discovery stores facts and a group is a filter over them, so changing one asks no site again: the same expressions
// decide what is worth counting (discover.ts), what a group takes next (pick.ts) and what it no longer wants after an
// edit (groups.ts). `g` and `s` are aliases of short_groups and shorts throughout. `adult` is a placeholder holding the
// ids of the sources that are adult as a whole (adultSources): that is known to the code, not to the database.
import { listSources } from '../sources';
import { adultGenreSql, sourceRatedAdult, ADULT_RATING, SHORTS_LIBRARY } from '../visibility';

/** The sources whose every title counts as 18+: their extension says so, or an admin rated them Adult only. */
export const adultSources = (): string[] => listSources().filter((s) => s.isNsfw || sourceRatedAdult(s)).map((s) => s.id);

const fromSourceSql = (g: string, s: string): string =>
  `EXISTS (SELECT 1 FROM short_group_sources gs_sh WHERE gs_sh.group_id = ${g}.id AND gs_sh.source_id = ${s}.source_id)`;

/** 18+ by its own rating, by its source, or by a genre the admin's 18+ list counts everywhere (lib/visibility.ts). */
export const adultTitleSql = (s: string, adult: string): string =>
  `(COALESCE(${s}.age_rating, 0) >= ${ADULT_RATING} OR ${s}.source_id = ANY(${adult}::text[])
    OR EXISTS (SELECT 1 FROM unnest(${s}.genres) AS g_sh WHERE ${adultGenreSql('g_sh', `'${SHORTS_LIBRARY}'`)}))`;

/** The group's own switch, and only while its owner may see 18+ at all: an age limit set later closes it too. */
const adultAllowedSql = (g: string): string =>
  `(${g}.allow_adult AND NOT EXISTS (SELECT 1 FROM users u_sh WHERE u_sh.id = ${g}.owner_user_id AND u_sh.role <> 'admin' AND u_sh.max_age_rating < ${ADULT_RATING}))`;

/**
 * Language, tags and 18+. A title whose source names no tags never matches an included one, and no excluded one removes
 * it: there is nothing to go by. "es" takes "es-419" too; a title in no stated language matches no chosen one.
 *
 * `unread`: the title has not been opened yet, and what its listing left out may still turn up. Missing tags and a
 * missing language are then no reason to pass it by.
 */
export const tasteSql = (g: string, s: string, adult: string, o: { unread?: boolean } = {}): string =>
  `(${Object.values(tasteParts(g, s, adult, o)).join(' AND ')})`;

/** The same one by one: a preview says which of them keeps titles out (preview.ts). */
export function tasteParts(g: string, s: string, adult: string, o: { unread?: boolean } = {}): Record<'lang' | 'tagsAny' | 'tagsNone' | 'adult', string> {
  // Whole arrays compared, not a subquery over each: this is asked of every counted title of a source at a time. Both
  // sides are trimmed as they are stored.
  const tagged = (col: 'tags_any' | 'tags_none') => `lower(${s}.genres::text)::text[] && lower(${g}.${col}::text)::text[]`;
  return {
    lang: `(${g}.langs = '{}'${o.unread ? ` OR ${s}.lang IS NULL` : ''} OR COALESCE(${s}.lang = ANY(${g}.langs) OR split_part(${s}.lang, '-', 1) = ANY(${g}.langs), false))`,
    tagsAny: `(${g}.tags_any = '{}'${o.unread ? ` OR ${s}.genres = '{}'` : ''} OR ${tagged('tags_any')})`,
    tagsNone: `NOT (${tagged('tags_none')})`,
    adult: `(${adultAllowedSql(g)} OR NOT ${adultTitleSql(s, adult)})`,
  };
}

/** Its chapters and pages, once they are counted. */
export const lengthSql = (g: string, s: string): string =>
  `(${s}.pages_exact AND ${s}.chapters BETWEEN 1 AND ${g}.max_chapters AND ${s}.pages BETWEEN ${g}.min_pages AND ${g}.max_pages)`;

/** Everything a group asks of a title. */
export const fitsSql = (g: string, s: string, adult: string): string =>
  `(${fromSourceSql(g, s)} AND ${lengthSql(g, s)} AND ${tasteSql(g, s, adult)})`;

/**
 * A title this group could still want that is not counted to the end: never opened, or left where it had outgrown every
 * group there was. Raising a group's limits is what makes the second kind worth opening again, and nothing else does.
 */
export const worthCountingSql = (g: string, s: string, adult: string): string =>
  `(${fromSourceSql(g, s)} AND NOT ${s}.pages_exact
    AND (${s}.chapters IS NULL OR ${s}.chapters <= ${g}.max_chapters) AND (${s}.pages IS NULL OR ${s}.pages < ${g}.max_pages)
    AND ${tasteSql(g, s, adult, { unread: true })})`;

/** A view row `v` that means the person has met this short: looked at it, or put it away unread. */
export const metSql = (v: string): string =>
  `(${v}.first_at IS NOT NULL OR ${v}.hidden_at IS NOT NULL OR ${v}.disliked_at IS NOT NULL)`;
