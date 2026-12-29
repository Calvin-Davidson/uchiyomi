// What somebody likes, worked out from what they did with the shorts they met.
//
// Pure: rows in, numbers out. feed.ts reads the rows, deal.ts puts the scored titles in order, and this can be tuned or
// replaced without either of them knowing. Nothing is kept: the last few hundred interactions are read afresh for every
// batch, so there is no profile to fall out of step, and Reset recommendations only moves the date they count from.

/** One short somebody met, as far as liking goes. */
export interface Met {
  tags: readonly string[];
  author: string | null;
  source: string;
  /** The groups it is in that this person can see. */
  groups: readonly string[];
  pages: number;
  /** Pages that were on screen long enough to be read. */
  shown: number;
  completed: boolean;
  favorite: boolean;
  hidden: boolean;
  disliked: boolean;
  /** In their history. Reading they took out of it, or did in Incognito, says nothing here. */
  recorded: boolean;
  /** How long ago, in days. */
  days: number;
}

/** A title that could be dealt. */
export interface Candidate {
  id: string;
  tags: readonly string[];
  author: string | null;
  source: string;
  group: string;
  /** Its group is one they follow. */
  followed: boolean;
  /** Since its files arrived, in days. */
  days: number;
}

/** From -1, wants none of it, to 1, by `tag:`, `author:`, `source:` and `group:`. */
export type Taste = ReadonlyMap<string, number>;

/**
 * What one short says about its tags, its author, its source and its groups. A favourite says most and a dislike as much
 * the other way; finishing says something, putting it away unread a little less. Leaving early says least of all: covers
 * mislead and thumbs slip, and one that was on screen for under three seconds is not here at all (views.ts).
 */
export function opinion(m: Met): number {
  if (m.disliked) return -3;
  if (m.favorite) return 3;
  if (m.hidden) return -1;
  if (!m.recorded) return 0;
  if (m.completed) return 1;
  const seen = m.pages ? m.shown / m.pages : 0;
  return seen >= 0.5 ? 0.4 : seen < 0.2 || m.shown <= 1 ? -0.25 : 0;
}

/** After this long, half of what a short said is forgotten. */
const HALF_LIFE_DAYS = 45;
/** As many silent votes as this are assumed before any real one: the first short with a tag settles nothing. */
const DOUBT = 4;

const key = (kind: 'tag' | 'author' | 'source' | 'group', of: string): string => `${kind}:${of.toLowerCase()}`;

export function tasteOf(met: readonly Met[]): Taste {
  const sums = new Map<string, { said: number; weight: number }>();
  for (const m of met) {
    const said = opinion(m);
    if (!said && !m.recorded) continue;
    const weight = 0.5 ** (m.days / HALF_LIFE_DAYS);
    const about = new Set([
      ...m.tags.map((t) => key('tag', t)), ...(m.author ? [key('author', m.author)] : []),
      key('source', m.source), ...m.groups.map((g) => key('group', g)),
    ]);
    for (const k of about) {
      const s = sums.get(k) ?? { said: 0, weight: 0 };
      sums.set(k, { said: s.said + said * weight, weight: s.weight + weight });
    }
  }
  return new Map([...sums].map(([k, s]) => [k, Math.max(-1, Math.min(1, s.said / (s.weight + DOUBT)))]));
}

/** How much of this title is what they like, from -1 to 1. 0 for somebody who has not read anything yet. */
export function likingOf(c: Candidate, taste: Taste): number {
  const tags = c.tags.flatMap((t) => taste.get(key('tag', t)) ?? []);
  // Shared out over at least two: one tag they love is not a whole title they love.
  const tag = tags.reduce((a, b) => a + b, 0) / Math.max(2, tags.length);
  return 0.5 * tag + 0.25 * (c.author ? taste.get(key('author', c.author)) ?? 0 : 0)
    + 0.1 * (taste.get(key('source', c.source)) ?? 0) + 0.15 * (taste.get(key('group', c.group)) ?? 0);
}

/** Half as new after a week. */
const fresh = (days: number): number => 0.5 ** (Math.max(0, days) / 7);

/** Its place in the queue, higher first. `chance` is a throw between 0 and 1: two people never get the same feed. */
export const scoreOf = (c: Candidate, liking: number, chance: number): number =>
  liking + 0.3 * fresh(c.days) + (c.followed ? 0.1 : 0) + 0.25 * chance;

/** The same for a title dealt from outside their usual taste: how new it is, and luck. */
export const strangerScoreOf = (c: Candidate, chance: number): number => 0.3 * fresh(c.days) + 0.5 * chance;
