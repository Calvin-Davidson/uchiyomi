// Putting scored titles in an order worth scrolling: the best first, and never the same thing over and over.
//
// Pure, like taste.ts. The rules look back over what the feed has already dealt, so they hold across its batches.
import { likingOf, scoreOf, strangerScoreOf, type Candidate, type Taste } from './taste';

/** What the rules need to know of a title that was dealt. */
export type Dealt = Pick<Candidate, 'author' | 'source' | 'group'>;

/** The rules look at this many in a row. */
export const WINDOW = 10;
/** Of those, at most this many from one source, and from one group, while there are others to be had. */
const PER_SOURCE = 3;
const PER_GROUP = 5;
/** Every so many, one from outside what they usually like. */
const STRANGER_EVERY = 6;

/**
 * The next `n` of `pool`. `before` is the end of what the feed has dealt, latest last, and `at` how much that was in all.
 *
 * A rule that nothing left can keep is let go of, the least important first: a household with one source still gets its
 * feed, and two by one author in a row come before an empty screen.
 */
export function deal(pool: readonly Candidate[], taste: Taste, before: readonly Dealt[], at: number, n: number, random: () => number = Math.random): Candidate[] {
  const rated = pool.map((c) => {
    const liking = likingOf(c, taste);
    return { c, liking, score: scoreOf(c, liking, random()), stranger: strangerScoreOf(c, random()) };
  });
  const byScore = [...rated].sort((a, b) => b.score - a.score);
  // Outside their taste is not against it: the half they are least drawn to, without what they turned down.
  const usual = [...rated].sort((a, b) => a.liking - b.liking)[Math.floor(rated.length / 2)]?.liking ?? 0;
  const strangers = rated.filter((r) => r.liking <= usual && r.liking > -0.15).sort((a, b) => b.stranger - a.stranger);

  const out: Candidate[] = [];
  const taken = new Set<string>();
  const past: Dealt[] = before.slice(-(WINDOW - 1));
  const count = (of: 'source' | 'group', value: string) => past.slice(-(WINDOW - 1)).filter((d) => d[of] === value).length;
  const keeps = (c: Candidate, lax: number): boolean => {
    const last = past[past.length - 1];
    return (lax >= 3 || !c.author || c.author.toLowerCase() !== last?.author?.toLowerCase())
      && (lax >= 2 || count('source', c.source) < PER_SOURCE)
      && (lax >= 1 || count('group', c.group) < PER_GROUP);
  };
  const best = (list: typeof rated, laxest: number): Candidate | null => {
    for (let lax = 0; lax <= laxest; lax++) {
      const hit = list.find((r) => !taken.has(r.c.id) && keeps(r.c, lax));
      if (hit) return hit.c;
    }
    return null;
  };
  while (out.length < n) {
    const surprise = (at + out.length) % STRANGER_EVERY === STRANGER_EVERY - 1;
    const next = (surprise ? best(strangers, 0) : null) ?? best(byScore, 3);
    if (!next) break;
    taken.add(next.id);
    past.push(next);
    out.push(next);
  }
  return out;
}
