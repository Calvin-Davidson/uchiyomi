// Shorts on the screen (docs/design/shorts.md): what the server answers, the addresses of things, and the rules the
// screen goes by. Everything here is plain functions, so it can be held to its word without a browser.
import { api } from './api';

/** What somebody has done with a short (bff lib/shorts/views.ts Mine). */
export interface Mine { page: number; completed: boolean; favorite: boolean; hidden: boolean; disliked: boolean; seenAt: string | null }

/** One short, as a feed or a list answers it (bff lib/shorts/feed.ts ShortCard). */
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
  /** False only in a list: they met it, and it cannot be opened now. */
  here: boolean;
  chapters: number;
  pages: Array<[number | null, number | null]>;
  strip: boolean;
  rtl: boolean;
  v: string;
  group: { id: string; name: string } | null;
  seriesId: string | null;
  mine: Mine;
}
export interface FeedPage { content: ShortCard[]; next: string | null; adultHidden?: boolean }

export type FeedKind = 'forYou' | 'following' | 'discover' | 'group' | 'favorites' | 'history' | 'hidden';
export interface Feed { kind: FeedKind; group?: string }
const KINDS: readonly FeedKind[] = ['forYou', 'following', 'discover', 'favorites', 'history', 'hidden'];

/** Somebody's own lists. They open as a shelf of covers rather than on the first of them, and entries can be taken out. */
export const isShelf = (f: Feed): boolean => f.kind === 'favorites' || f.kind === 'history' || f.kind === 'hidden';
export const feedKey = (f: Feed): string => (f.kind === 'group' ? `group:${f.group}` : f.kind);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: string | null): string | undefined => (v && UUID.test(v) ? v : undefined);

/**
 * What the address asks for: `?feed=`, `?group=` for one Short Group's, and `?short=`, the one to start with: a link
 * somebody shared, or the cover they opened from a shelf. Anything else is For you.
 */
export function readAddress(p: { get(k: string): string | null }): { feed: Feed; short?: string } {
  const group = uuid(p.get('group'));
  const kind = p.get('feed') as FeedKind;
  return { feed: group ? { kind: 'group', group } : { kind: KINDS.includes(kind) ? kind : 'forYou' }, short: uuid(p.get('short')) };
}
export function shortsHref(f: Feed, short?: string): string {
  const q = new URLSearchParams();
  if (f.kind === 'group') q.set('group', f.group!); else if (f.kind !== 'forYou') q.set('feed', f.kind);
  if (short) q.set('short', short);
  return `/shorts/${q.size ? `?${q}` : ''}`;
}

export function feedPath(f: Feed, cursor: string | null, limit: number): string {
  const q = new URLSearchParams({ feed: f.kind, limit: String(limit) });
  if (f.group) q.set('group', f.group);
  if (cursor) q.set('cursor', cursor);
  return `/api/shorts/feed?${q}`;
}

/** `fit`: the width it is drawn at (lib/readerFit.ts); 0 is the page as scanned. `v` changes with the short's files. */
export const shortPage = (c: Pick<ShortCard, 'id' | 'v'>, n: number, fit: number): string => `/img/shorts/${c.id}/page/${n}?v=${c.v}${fit ? `&fit=${fit}` : ''}`;
export const shortCover = (c: { id: string; v: string | number }): string => `/img/shorts/${c.id}/cover?v=${c.v}`;

// ---- what was read ------------------------------------------------------------------------------------------------

/** What was on the screen since the last report (bff lib/shorts/views.ts Report). The server says what it amounts to. */
export interface ViewReport { page: number; top: number; shown: number; ms: number; more?: boolean }

/** A page this long on screen, its picture drawn, was there to be read. */
const PAGE_SEEN_MS = 400;
/** A look: this long, or a second page. Until then nothing is said, unless they leave: it may be a thumb that slipped. */
const LOOK_MS = 3000;
/** Under this on the way past, it was never really there. */
const PASS_MS = 500;
/** One page counts for no more than this. Past it, somebody put the phone down. */
const PAGE_MAX_MS = 60_000;
/** While they read on, the server hears about it this often, and this soon after a page was turned. */
const EVERY_MS = 10_000;
const SETTLED_MS = 1500;

/**
 * How one short is being looked at, from when it takes the screen until it leaves it. Time runs only while its page is
 * drawn and nothing covers it: a slow connection, a hidden tab and an open sheet are not reading.
 */
export class ViewMeter {
  private at = 1;
  private top = 0;
  private drawn = new Set<number>();
  private seen = new Set<number>();
  /** Seen and not reported yet, and time likewise. */
  private shown = 0;
  private ms = 0;
  /** On this page since they turned to it. */
  private here = 0;
  private running = false;
  private since: number;
  private turnedAt: number;
  private saidAt = 0;
  private saidPage = 0;
  private saidTop = 0;
  private said = false;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.since = this.turnedAt = this.now();
  }

  /** Take in the time since the last call. */
  private tick(): void {
    const t = this.now();
    const spent = t - this.since;
    this.since = t;
    if (!this.running || !this.drawn.has(this.at)) return;
    const counts = Math.min(spent, Math.max(0, PAGE_MAX_MS - this.here));
    this.here += counts;
    this.ms += counts;
    if (this.here >= PAGE_SEEN_MS && !this.seen.has(this.at)) { this.seen.add(this.at); this.shown++; }
  }
  run(on: boolean): void { this.tick(); this.running = on; }
  /** `reached`: how many pages they have got to, which is not this one yet while its end has not shown (a tall page). */
  turn(page: number, reached = page): void {
    this.top = Math.max(this.top, reached);
    if (page === this.at) return;
    this.tick();
    this.at = page;
    this.here = 0;
    this.turnedAt = this.now();
  }
  draw(page: number): void { if (!this.drawn.has(page)) { this.tick(); this.drawn.add(page); } }

  /** What to tell the server now, or null for nothing yet. `leaving`: this is the last chance. */
  take(leaving = false): ViewReport | null {
    this.tick();
    const looked = this.said || this.ms >= LOOK_MS || this.shown >= 2;
    if (!looked) { if (!leaving || this.ms < PASS_MS) return null; } else if (!leaving) {
      const t = this.now();
      const turned = (this.at !== this.saidPage || this.top !== this.saidTop) && t - this.turnedAt >= SETTLED_MS;
      if (this.said && !turned && t - this.saidAt < EVERY_MS) return null;
    }
    if (this.said && !this.shown && this.ms < 250 && this.at === this.saidPage && this.top === this.saidTop) return null;
    const r: ViewReport = { page: this.at, top: this.top, shown: this.shown, ms: Math.round(this.ms), ...(this.said ? { more: true } : {}) };
    this.said = this.said || looked;
    this.saidAt = this.now();
    this.saidPage = this.at;
    this.saidTop = this.top;
    this.shown = 0;
    this.ms = 0;
    return r;
  }
}

export const sendView = (id: string, r: ViewReport, leaving: boolean): Promise<Mine> =>
  api<Mine>(`/api/shorts/${id}/view`, { method: 'PUT', json: r, keepalive: leaving });
export const markShort = (id: string, m: Partial<Record<'favorite' | 'hidden' | 'disliked' | 'read', boolean>>): Promise<Mine> =>
  api<Mine>(`/api/shorts/${id}/mark`, { method: 'PUT', json: m });

// ---- the wheel ----------------------------------------------------------------------------------------------------

/** Where a run of wheel events stands. */
export interface Wheel { sum: number; at: number; size: number; until: number; spent: boolean }
export const WHEEL_AT_REST: Wheel = { sum: 0, at: -1e9, size: 0, until: 0, spent: false };

/** Quiet for this long, and the next event is a new push. */
const PUSH_GAP_MS = 180;
/** From one step to the next, at least: about what the glide takes. */
const STEP_MS = 420;

/**
 * One short per notch of a mouse's wheel, and one per push on a trackpad, however far the push coasts: a trackpad goes on
 * sending for a second after the fingers have left it, and without this a flick ran through half the feed. A new push is
 * told by the pause before it, by its strength growing where a coasting one only fades, or by being a wheel's own click:
 * big, apart from the last and exactly as big, which nothing that fades ever is.
 */
export function wheelStep(w: Wheel, dy: number, now: number): { wheel: Wheel; step: -1 | 0 | 1 } {
  const size = Math.abs(dy);
  const gap = now - w.at;
  const click = size >= 80 && gap >= 40 && size === w.size;
  const push = gap > PUSH_GAP_MS || click || (size > 24 && size > w.size * 1.3);
  const next: Wheel = { sum: push ? dy : w.sum + dy, at: now, size, until: w.until, spent: push ? false : w.spent };
  if (now < w.until) return { wheel: { ...next, sum: 0, spent: true }, step: 0 };
  if (next.spent || Math.abs(next.sum) < 30) return { wheel: next, step: 0 };
  return { wheel: { ...next, sum: 0, spent: true, until: now + STEP_MS }, step: next.sum > 0 ? 1 : -1 };
}

// ---- how somebody reads -------------------------------------------------------------------------------------------

/** Their own choices, on the account (app_settings `shorts`). What nobody chose is not stored, and is as below. */
export interface ShortsPrefs {
  /** As the library's reader has them (lib/readerPrefs.ts): a page at a time, or everything in one column that is scrolled. */
  mode: 'paged' | 'vertical';
  /**
   * Paged: the side the next page is on. To the right, whatever the series says of itself, unless somebody wants `series`.
   * ⚠️ Not called `direction`: the first build stored that as `series` along with any other choice, so read again it
   * would put the next page on the left for people who never asked for that.
   */
  turn: 'ltr' | 'rtl' | 'series';
  /** Paged: after the last page, go on to the next short by itself. */
  advance: boolean;
}
export function prefsOf(settings: Record<string, unknown> | null | undefined): ShortsPrefs {
  const s = (settings?.shorts ?? {}) as Partial<ShortsPrefs>;
  return { mode: s.mode === 'vertical' ? 'vertical' : 'paged', turn: s.turn === 'rtl' || s.turn === 'series' ? s.turn : 'ltr', advance: s.advance === true };
}
export const isRtl = (c: Pick<ShortCard, 'rtl' | 'strip'>, p: ShortsPrefs): boolean =>
  p.mode === 'paged' && !c.strip && (p.turn === 'series' ? c.rtl : p.turn === 'rtl');

/** Time on the last page before it goes on by itself. */
export const ADVANCE_MS = 5000;

/** Where a short opens: at the page they left it on, else at its first. */
export const startPage = (c: Pick<ShortCard, 'pages' | 'mine'>): number =>
  (!c.mine.completed && c.mine.page > 1 && c.mine.page < c.pages.length ? c.mine.page : 1);
