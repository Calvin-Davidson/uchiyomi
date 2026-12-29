// Shorts' own clock: what each group is short of, and the cheapest step on each source that helps.
//
// One look a minute, and another as soon as a step is done. A look reads how every group stands (pick.ts stocks), lets
// each take titles that are already known to fit, and then gives every source with something to do ONE step, in this
// order, stopping at the first that finds work: download what a group is waiting for, count a title nobody has opened,
// read a listing page. So a source is asked for more only while a group somebody reads is short, and never for two
// things at once.
//
// Everything it knows is in the database, claimed row by row with a lease, so a restart loses nothing and a second
// process takes other titles. What is in memory here is only who is being asked right now and what to tell a person.
import { AsyncLocalStorage } from 'node:async_hooks';
import { one, q } from '../db';
import { gateDepth } from '../gate';
import { rateKeyOf, refusedLately } from '../pace';
import { runtime } from '../runtime';
import { getSource, type SourceAdapter } from '../sources';
import { standingsOf } from '../sourceStanding';
import { checkRunning } from '../sourceWatchdog';
import { SourceRefused } from './ask';
import { collectNext, forgetLanded, indexLanded, scanDue } from './collect';
import { canList, countNext, markRead, mayCount, readListing } from './discover';
import { adultSources } from './match';
import { dropUnwanted, owed, pickFor, shortBy, stocks, type Stock } from './pick';
import { diskUse, makeRoom, makeRoomOnDisk, releaseByAge, removeAllStep, restoreFavorites, settleLinks, sweepFiles } from './storage';
import { GB, shortsSettings, type ShortsSettings } from './store';

export type ShortsLog = { info(m: string): void; warn(m: string): void; error(e: unknown): void };

const MIN = 60_000;
/** Test and e2e knobs, as the slow archive has them (lib/archive.ts): how often to look, and how long after a start. */
const tickMs = () => Math.max(50, Number(process.env.SHORTS_TICK_MS) || MIN);
const firstRunMs = () => {
  const raw = Number(process.env.SHORTS_FIRST_RUN_MS);
  return process.env.SHORTS_FIRST_RUN_MS?.trim() && Number.isFinite(raw) ? Math.max(0, raw) : MIN;
};
/** Sources being asked at the same time. */
const MAX_SOURCES = 3;
/** How long a source that refused is left alone here, whatever its own cooldown says. */
const REST_MS = MIN;
/** After this many titles in a row that failed, a source rests, and one more failure afterwards rests it again. */
const STUMBLES = 5;
const STUMBLE_REST_MS = 60 * MIN;
const DISK_WAIT_MS = 30 * MIN;
const TIDY_MS = 10 * MIN;
/** Titles whose files one look removes, at most: it is meant to stay a look. */
const SWEEP = 50;

/** Why nothing is being collected for anybody. */
export type ServerWait = 'starting' | 'paused' | 'removing' | 'sweep' | 'repair' | 'check' | 'disk' | 'full' | 'daily';
/** How one group stands while the rest go on. */
export type GroupState = 'collecting' | 'stocked' | 'dry' | 'group_full' | 'member_full';
/**
 * Why a source has nothing to offer the groups that are short: read to its end, hardly anything on it fits, or its last
 * titles could not be had and it is resting. What went wrong with those is not said: they can be somebody else's.
 */
export type SourceIdle = 'dry' | 'barren' | 'failing';

let log: ShortsLog = { info: () => {}, warn: () => {}, error: () => {} };
let started = false;
let firstLookAt = 0;
let timer: NodeJS.Timeout | null = null;
let looking: Promise<void> | null = null;
let again = false;
let tidiedAt = 0;
let diskWaitUntil = 0;
/** Adding up every title is no work for a look that comes round after each download: a few of those old is near enough. */
let disk: { at: number; use: Awaited<ReturnType<typeof diskUse>> } | null = null;
let indexing: Promise<void> | null = null;
let wait: ServerWait | null = 'starting';
/** Being asked now, by rate key: several sources can be one site to its limit (lib/pace.ts). */
const flights = new Map<string, string>();
const restUntil = new Map<string, number>();
const askedAt = new Map<string, number>();
/** What was tried on a title. Counted apart: a site can go on listing what it no longer hands over. */
type Tried = 'count' | 'fetch';
/** Titles in a row that could not be had, by source and what was tried. */
const stumbles = new Map<string, number>();
/** What a source has nothing left for, by source and group: another group's filters may still find something there. */
const idle = new Map<string, SourceIdle>();
const pair = (source: string, other: string) => `${source}\u0000${other}`;
const failing = (source: string) => (['count', 'fetch'] as Tried[]).some((t) => (stumbles.get(pair(source, t)) ?? 0) >= STUMBLES);
/** As of the last look, swapped whole: a page that asks during one gets the answers of the one before. */
let states: ReadonlyMap<string, GroupState> = new Map();

/** What a person is told about collecting: the server's own reason first, then the group's. */
export const collectingNow = (groupId: string): { wait: ServerWait | null; state: GroupState | null } =>
  ({ wait, state: states.get(groupId) ?? null });
export const serverWait = (): ServerWait | null => wait;
export const sourceIdle = (sourceId: string, groupId: string): SourceIdle | null =>
  failing(sourceId) ? 'failing' : idle.get(pair(sourceId, groupId)) ?? null;

/** What everything else on this server comes before: the same jobs the slow archive stands aside for. */
function standAside(set: ShortsSettings): ServerWait | null {
  if (set.paused) return 'paused';
  if (runtime.updating && !runtime.finishing) return 'sweep';
  if (runtime.repairing) return 'repair';
  if (checkRunning()) return 'check';
  if (diskWaitUntil > Date.now()) return 'disk';
  return null;
}

/** One look at everything. Never throws for one source's sake; what it starts runs on by itself. */
async function look(): Promise<void> {
  if (runtime.stopping) return;
  const set = await shortsSettings();
  if (set.removing) {
    wait = 'removing';
    // Nothing may land behind it: with its library gone, a late scan would have nowhere of Shorts' to file a title.
    // On again at once while files are going; a disk that cannot be written is tried once a minute.
    if (!flights.size && !indexing) {
      forgetLanded();
      if ((await removeAllStep(log)).gone > 0) kickShorts();
    }
    return;
  }
  if (Date.now() - tidiedAt > TIDY_MS) {
    tidiedAt = Date.now();
    await settleLinks();
    await releaseByAge();
    if (await sweepFiles(SWEEP, log) === SWEEP) tidySoon(); // more where those came from
    await restoreFavorites();
    await q(`DELETE FROM short_feeds WHERE used_at < now() - interval '2 days'`);
  }
  wait = standAside(set);
  if (wait) { index(false, 0); return; }

  await dropUnwanted();
  const groups = await stocks();
  await markRead(groups.map((g) => g.id));
  const adult = adultSources();
  // A favourite can be waiting on a source no group reads any more.
  const waiting = await q<{ source_id: string }>(`SELECT DISTINCT source_id FROM shorts WHERE state = 'queued'`);
  const sources = [...new Set([...groups.flatMap((g) => g.sources), ...waiting.map((w) => w.source_id)])];
  const standing = await standingsOf(sources);
  // One that asked for room within the hour is not asked for a group's share either, or the group would wait for it.
  const up = sources.filter((id) => standing.get(id) === 'usable' && (restUntil.get(id) ?? 0) <= Date.now() && !refusedLately(id) && canList(getSource(id)!));

  // The bounds that are the server's: its disk, and how much it fetches in a day. Reached, a group may still take what
  // is already here, and nothing is asked of anybody.
  if (!disk || Date.now() - disk.at > tickMs() / 2) disk = { at: Date.now(), use: await diskUse() };
  if (disk.use.total >= set.maxGb * GB && await makeRoomOnDisk(20)) {
    await sweepFiles(SWEEP, log);
    disk = { at: Date.now(), use: await diskUse() };
  }
  const { use } = disk;
  const today = (await one<{ n: number }>(`SELECT count(*) AS n FROM shorts WHERE ready_at > now() - interval '1 day' AND NOT linked`))?.n ?? 0;
  wait = use.total >= set.maxGb * GB ? 'full' : today >= set.perDay ? 'daily' : null;

  /** Per source, the groups it owes titles that nothing known fits: whose sake it is worth asking for. */
  const hungry = new Map<string, Stock[]>();
  const now = new Map<string, GroupState>();
  for (const g of groups) {
    const room = await roomFor(g, groups, use.byMember, set);
    const open = wait ? [] : up;
    let want = room.want;
    let taken = 0;
    let asking = false;
    if (want > 0) {
      for (const { source, n } of owed(g, g.sources.filter((id) => open.includes(id) && !idle.has(pair(id, g.id))))) {
        const ask = Math.min(n, want);
        if (ask <= 0) break;
        const got = await pickFor(g, ask, source, true, adult);
        want -= got;
        taken += got;
        if (got < ask) { asking = true; hungry.set(source, [...(hungry.get(source) ?? []), g]); }
      }
      // Every source that can still give has been asked for its share and gave it, or there is none: the rest may come
      // from whichever has it, the ones read to their end included.
      if (!asking && taken + g.pending === 0) {
        for (const id of g.sources) taken += await pickFor(g, want - taken, id, open.includes(id), adult);
      }
    }
    now.set(g.id, room.held ?? (asking || taken + g.pending > 0 ? 'collecting' : want > 0 ? 'dry' : 'stocked'));
  }
  states = now;
  const coming = (await one<{ n: number }>(`SELECT count(*) AS n FROM shorts WHERE state = 'queued' AND attempts = 0`))?.n ?? 0;
  index(groups.some((g) => g.unread < Math.min(10, g.buffer)), coming);
  if (wait) return;

  // The one left alone longest first, or three busy ones would keep a fourth from ever being asked.
  for (const id of up.sort((a, b) => (askedAt.get(a) ?? 0) - (askedAt.get(b) ?? 0))) {
    const key = rateKeyOf(id);
    if (flights.size >= MAX_SOURCES) break;
    const gate = gateDepth(key);
    // Somebody's own download is on it: this can wait.
    if (flights.has(key) || gate.active + gate.queued > 0) continue;
    start(getSource(id)!, key, groups.filter((g) => g.sources.includes(id)), hungry.get(id) ?? [], adult);
  }
}

/**
 * How many titles this group may take now, after making the room its own bounds and its owner's ask for. `held`: it is
 * at one of them and has nothing to let go of.
 */
async function roomFor(g: Stock, all: Stock[], byMember: Map<string, number>, set: ShortsSettings): Promise<{ want: number; held?: GroupState }> {
  // A few at a time: room is made by letting go of what was read, and that should not run ahead of what replaces it.
  let want = Math.min(shortBy(g), 5);
  if (!want) return { want: 0 };
  const over = g.ready + g.pending + want - g.maxItems;
  if (over > 0) {
    want -= over - await makeRoom([g.id], over);
    if (want <= 0) return { want: 0, held: 'group_full' };
  }
  if (g.maxBytes !== null && g.bytes >= g.maxBytes) {
    want = await makeRoom([g.id], want);
    if (!want) return { want: 0, held: 'group_full' };
  }
  if (g.member && (byMember.get(g.member) ?? 0) >= set.memberGb * GB) {
    want = await makeRoom(all.filter((x) => x.member === g.member).map((x) => x.id), want);
    if (!want) return { want: 0, held: 'member_full' };
  }
  return { want };
}

/** Give one source its step, in the background, and look again when it did something. */
function start(src: SourceAdapter, key: string, groups: Stock[], hungry: Stock[], adult: string[]): void {
  flights.set(key, src.id);
  askedAt.set(src.id, Date.now());
  void step(src, groups, hungry, adult)
    .catch((e) => {
      restUntil.set(src.id, Date.now() + REST_MS);
      if (!(e instanceof SourceRefused)) log.error(e);
      return false;
    })
    .then((did) => {
      flights.delete(key);
      if (!did) return;
      // Something new is known of it, which any of its groups may want.
      for (const k of idle.keys()) if (k.startsWith(pair(src.id, ''))) idle.delete(k);
      kickShorts();
    });
}

/**
 * How trying one title went. Several in a row that failed are the source's trouble, whatever each of them said: a site
 * that changed its pages refuses nobody and breaks on every title, and would be walked from end to end.
 */
function tried(source: string, what: Tried, ok: boolean): void {
  const key = pair(source, what);
  if (ok) { stumbles.delete(key); return; }
  stumbles.set(key, (stumbles.get(key) ?? 0) + 1);
  if (failing(source)) restUntil.set(source, Date.now() + STUMBLE_REST_MS);
}

/** The first of these that finds work: a download, a title to count, a page to read. */
async function step(src: SourceAdapter, groups: Stock[], hungry: Stock[], adult: string[]): Promise<boolean> {
  const got = await collectNext(src);
  if (got === 'disk_full') { diskWaitUntil = Date.now() + DISK_WAIT_MS; return false; }
  // One that came in is judged when it can be read (index).
  if (got === 'failed') tried(src.id, 'fetch', false);
  if (got !== 'none') return true;
  if (!groups.length) return false;

  const ids = hungry.map((g) => g.id);
  const may = ids.length ? await mayCount(src.id, ids, adult) : { ok: false, barren: false };
  const counted = may.ok ? await countNext(src, ids, adult) : 'none';
  if (counted !== 'none') { tried(src.id, 'count', counted === 'took'); return true; }
  // What people read most is the better start, except for a group that is about what is new.
  const first = hungry.length && hungry.every((g) => g.sort === 'newest') ? 'newest' : 'popular';
  if (await readListing(src, { refreshHours: Math.min(...groups.map((g) => g.refreshHours)), more: may.ok, first })) return true;
  for (const id of ids) idle.set(pair(src.id, id), may.barren ? 'barren' : 'dry');
  return false;
}

/** Index what has landed, one pass at a time, when it is due (collect.ts scanDue). */
function index(hungry: boolean, coming: number): void {
  if (indexing || !scanDue(hungry, coming)) return;
  indexing = indexLanded().then((done) => { for (const d of done) tried(d.source, 'fetch', d.ok); })
    .catch((e) => log.error(e)).finally(() => { indexing = null; kickShorts(); });
}

// ---- the loop ----------------------------------------------------------------------------------------------------

/** Timers armed from a request would carry that request's context along (who pressed what): these start clean. */
const atRoot = AsyncLocalStorage.snapshot();

function arm(delay: number): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    if (looking) { again = true; return; }
    looking = look().catch((e) => log.error(e)).finally(() => {
      looking = null;
      const soon = again;
      again = false;
      if (!timer) arm(soon ? 250 : tickMs());
    });
  }, delay);
  timer.unref?.();
}

/** Look again soon: a step finished, or somebody made, changed or refreshed a group. */
export function kickShorts(): void {
  if (!started || runtime.stopping) return;
  if (looking) { again = true; return; }
  atRoot(() => arm(Math.max(250, firstLookAt - Date.now())));
}

/** An admin's switch, said at once: the look that acts on it comes a moment later, and a page asking meanwhile is told this. */
export function shortsSwitched(set: Pick<ShortsSettings, 'paused' | 'removing'>): void {
  wait = set.removing ? 'removing' : set.paused ? 'paused' : wait === 'paused' || wait === 'removing' ? 'starting' : wait;
  kickShorts();
}

/** Look again soon, and see what can go first: a group was cleared or deleted. */
export function tidySoon(): void {
  tidiedAt = 0;
  kickShorts();
}

/** The same after a group was made, changed or refreshed: what its sources had nothing left for may be different now. */
export function startAnew(): void {
  idle.clear();
  restUntil.clear();
  tidySoon();
}

/** server.ts, while SHORTS is on. A minute after a start, so a restart loop is not a burst and readers come first. */
export function startShorts(l: ShortsLog): void {
  log = l;
  started = true;
  const first = firstRunMs();
  firstLookAt = Date.now() + first;
  l.info(`shorts: first look in ${Math.round(first / 1000)} s`);
  atRoot(() => arm(first));
}
