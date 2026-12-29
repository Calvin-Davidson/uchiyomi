// Short Groups on the screen (docs/design/shorts.md): how one stands, in words; what its form holds, and what is wrong
// with it. Plain functions, as lib/shorts.ts is for reading.
import { numberText, relativeTime, untilText } from './format';
import { t as tr } from './i18n';
import { refusalBody, requestFailure } from './refusals';
import { standingMark, type Tone } from './status';

export type ShortSort = 'random' | 'newest' | 'oldest' | 'shortest' | 'longest';
export type Standing = 'usable' | 'cooling' | 'failing' | 'off' | 'not_loaded';

/** What a group can be set to besides its name, its words and who sees it (bff lib/shorts/groups.ts). */
export interface GroupSettings {
  enabled: boolean; collect: boolean; sources: string[];
  minPages: number; maxPages: number; maxChapters: number;
  langs: string[]; tagsAny: string[]; tagsNone: string[]; allowAdult: boolean;
  refreshHours: number; buffer: number; maxItems: number; maxBytes: number | null; keepDays: number | null; dropReadDays: number | null;
}
export interface GroupSource {
  id: string; name: string; standing: Standing; readAt: string | null; held: number; opened: number; fitted: number;
  idle: 'dry' | 'barren' | 'failing' | null; error: string | null;
}
export type Doing = 'collecting' | 'stocked' | 'dry' | 'group_full' | 'member_full' | 'off' | 'asleep' | 'not_allowed'
  | 'starting' | 'paused' | 'removing' | 'sweep' | 'repair' | 'check' | 'disk' | 'full' | 'daily';
export interface GroupStatus { doing: Doing; pending: number; bytes: number; sources: GroupSource[] }

/** A Short Group as anybody who can see it is told of it; those who may change it get its settings and its status too. */
export interface ShortGroup {
  id: string; name: string; description: string | null; visibility: 'public' | 'private'; mine: boolean; manage: boolean; followed: boolean;
  sort: ShortSort; ready: number; unread: number; sources: number; readAt: string | null;
  /** When it was given a cover of its own; else `art`, its newest shorts, stands for it. */
  cover: number | null;
  art: Array<{ id: string; v: number }>;
  settings?: GroupSettings;
  status?: GroupStatus;
}

export interface GroupOptions {
  sources: Array<{ id: string; name: string; lang: string | null; adult: boolean; alone: boolean; standing: Standing }>;
  adultHidden: number;
  make: { ok: boolean; why: 'downloads_off' | 'groups_off' | 'too_many_groups' | null; have: number; max: number | null };
  publish: boolean;
  adult: boolean;
}

export type TitleState = 'waiting' | 'loading' | 'retrying' | 'ready' | 'failed' | 'gone';
export interface GroupTitle {
  id: string; title: string; author: string | null; url: string | null; source: { id: string; name: string }; state: TitleState; at: string;
  chapters: number | null; pages: number | null; bytes: number | null; error: string | null; retryAt: string | null; kept: boolean;
}
export interface GroupActivity { coming: GroupTitle[]; content: GroupTitle[]; next: string | null }

export interface PreviewTitle {
  id: string; source: { id: string; name: string }; title: string; author: string | null; cover: string | null; url: string | null; lang: string | null; tags: string[]; adult: boolean;
}
export interface GroupPreview {
  looked: number; could: number; out: { lang: number; tagsAny: number; tagsNone: number; adult: number };
  sources: Array<{ id: string; name: string; looked: number; could: number; tagged: number; problem: 'unavailable' | 'slow' | 'failed' | null }>;
  notAsked: number; content: PreviewTitle[]; adultHidden?: boolean;
}
export interface PreviewLength { chapters: number; pages: number | null; exact: boolean }

export const groupHref = (id: string): string => `/shorts/groups/?id=${id}`;
export const groupEditHref = (id: string): string => `/shorts/groups/?edit=${id}`;
export const NEW_GROUP_HREF = '/shorts/groups/?new=1';
export const groupCoverUrl = (g: Pick<ShortGroup, 'id' | 'cover'>): string => `/img/shorts/groups/${g.id}/cover?v=${g.cover}`;

/** A name inside a sentence, isolated: in Arabic a Latin one would reorder the words around it. */
export const iso = (s: string): string => `\u2068${s}\u2069`;
export const shortsText = (n: number): string => (n === 1 ? tr('1 short') : tr('{n} shorts', { n: numberText(n) }));
export const unreadText = (n: number): string => (n === 1 ? tr('1 unread') : tr('{n} unread', { n: numberText(n) }));

// ---- how a group stands -------------------------------------------------------------------------------------------

export interface Said { tone: Tone; label: string; hint?: string; working?: boolean }

/** What it is doing, in a few words, and a sentence for whoever wonders why. */
export function doingText(g: Pick<ShortGroup, 'settings' | 'status'>): Said {
  const { doing, pending } = g.status!;
  switch (doing) {
    case 'collecting': return { tone: 'accent', working: true, label: pending ? tr('Collecting · {n} on their way', { n: pending }) : tr('Collecting') };
    case 'stocked': return { tone: 'ok', label: tr('Well stocked'), hint: tr('It has as many unread shorts ready as it should, and fetches more as they are read.') };
    case 'dry': return { tone: 'info', label: tr('Nothing more to find for now'), hint: tr('It has been through everything its sources list. It checks for new titles again by itself.') };
    case 'group_full': return { tone: 'info', label: tr('Full'), hint: tr('It holds as much as you let it keep, and nothing in it has been read to make room.') };
    case 'member_full': return { tone: 'warn', label: tr('No space left for your groups'), hint: tr('Together they hold as much as this server lets a member keep. Read or remove some, and it continues.') };
    case 'off': return g.settings?.enabled === false
      ? { tone: 'off', label: tr('Switched off'), hint: tr('It is in no feed, and nothing is collected for it.') }
      : { tone: 'off', label: tr('Downloads are stopped'), hint: tr('What it holds can still be read.') };
    case 'asleep': return { tone: 'off', label: tr('Asleep'), hint: tr('Nobody has opened it for two weeks. It continues as soon as somebody does.') };
    case 'not_allowed': return { tone: 'warn', label: tr('Not collecting'), hint: tr('Whoever made it may not download any more.') };
    case 'starting': return { tone: 'info', label: tr('About to start'), hint: tr('The server looks at it within a minute.') };
    case 'paused': return { tone: 'off', label: tr('Collecting is paused'), hint: tr('An admin paused it for the whole server.') };
    case 'removing': return { tone: 'info', working: true, label: tr('Shorts are being removed') };
    case 'sweep': return { tone: 'info', label: tr('Waiting its turn'), hint: tr('The server is checking for new chapters first.') };
    case 'repair': return { tone: 'info', label: tr('Waiting its turn'), hint: tr('The server is repairing the library first.') };
    case 'check': return { tone: 'info', label: tr('Waiting its turn'), hint: tr('The server is checking its sources first.') };
    case 'disk': return { tone: 'warn', label: tr('The disk is full'), hint: tr('Nothing is downloaded until there is room again.') };
    case 'full': return { tone: 'warn', label: tr('Shorts has used up its space'), hint: tr('It holds as much as an admin lets it keep. What has been read makes room.') };
    case 'daily': return { tone: 'info', label: tr('Today’s limit is reached'), hint: tr('Shorts has downloaded as many titles as it may in 24 hours. It continues by itself.') };
  }
}
/** Whether to look again soon: something is on its way, or about to be. */
export const isBusy = (g: ShortGroup): boolean => !!g.status && (g.status.pending > 0 || g.status.doing === 'collecting' || g.status.doing === 'starting' || g.status.doing === 'removing');

/** One source of a group: how it stands and what was found there. Trouble first; else when it was last read. */
export function sourceText(s: GroupSource): Said {
  const mark = s.standing === 'usable' ? null : standingMark(s.standing);
  if (mark) return mark;
  if (s.idle === 'failing') return { tone: 'warn', label: tr('Its last titles could not be downloaded. It rests for an hour.') };
  if (s.error) return { tone: 'warn', label: tr('Its list could not be loaded. It is tried again automatically.') };
  if (s.idle === 'barren') return { tone: 'warn', label: tr('Hardly anything there fits this group.') };
  if (s.idle === 'dry') return { tone: 'info', label: tr('Nothing more there for now') };
  return s.readAt ? { tone: 'ok', label: tr('Checked {when}', { when: relativeTime(s.readAt) }) } : { tone: 'info', label: tr('Not looked at yet') };
}

/** What became of a title. */
export function titleText(t: GroupTitle): Said {
  switch (t.state) {
    case 'loading': return { tone: 'accent', working: true, label: tr('Downloading') };
    case 'waiting': return { tone: 'info', label: tr('Waiting its turn') };
    case 'retrying': return { tone: 'warn', label: t.retryAt ? tr('Failed. Next try {when}.', { when: untilText(Date.parse(t.retryAt) - Date.now()) }) : tr('Failed. Next try soon.') };
    case 'failed': return { tone: 'problem', label: tr('Could not be downloaded') };
    case 'gone': return { tone: 'off', label: tr('Removed {when}', { when: relativeTime(t.at) }) };
    case 'ready': return { tone: 'ok', label: tr('Added {when}', { when: relativeTime(t.at) }) };
  }
}
export const lengthText = (t: Pick<GroupTitle, 'chapters' | 'pages'>): string => [
  t.chapters && t.chapters > 1 ? tr('{n} chapters', { n: t.chapters }) : null, t.pages ? (t.pages === 1 ? tr('1 page') : tr('{n} pages', { n: t.pages })) : null,
].filter(Boolean).join(' · ');

/** What the server would not do, in the reader's language where it has a code of its own. */
export function groupRefusal(e: unknown, fallback = tr('Could not save')): string {
  switch (refusalBody(e)?.error) {
    case 'downloads_off': return tr('Your account may not download, so it cannot collect shorts.');
    case 'groups_off': return tr('Only admins make Short Groups on this server.');
    case 'too_many_groups': return tr('You have as many Short Groups as this server allows.');
    case 'publish_off': return tr('An admin has to allow your account to make a group public.');
    case 'age_limit': return tr('Your account has an age limit, so its groups take no 18+ titles.');
    case 'source_unavailable': return tr('One of its sources cannot be collected from. Take it out and try again.');
    case 'adult_source': return tr('One of its sources is for adults only, and this group takes no 18+ titles.');
    case 'pages_range': return tr('The fewest pages cannot be more than the most.');
    case 'buffer_range': return tr('It cannot keep more unread shorts ready than it may hold.');
    case 'bad_image': return tr('That file is not an image this server can read.');
    case 'not_found': return tr('That Short Group is not available to you.');
  }
  return requestFailure(e) ?? fallback;
}
/** Why somebody cannot make a group, before they try. */
export const cannotMake = (o: GroupOptions | undefined): string | null => (!o || o.make.ok ? null
  : o.make.why === 'downloads_off' ? tr('Your account may not download, so it cannot collect shorts.')
    : o.make.why === 'groups_off' ? tr('Only admins make Short Groups on this server.') : tr('You have as many Short Groups as this server allows.'));

// ---- the form -----------------------------------------------------------------------------------------------------

export interface Draft extends GroupSettings { name: string; description: string; visibility: 'public' | 'private'; sort: ShortSort }

/** A new group before anybody has touched it: the server's own defaults (bff lib/shortsSchema.ts), said once more. */
export const NEW_DRAFT: Draft = {
  name: '', description: '', visibility: 'private', sort: 'random', enabled: true, collect: true, sources: [], minPages: 1, maxPages: 60, maxChapters: 1,
  langs: [], tagsAny: [], tagsNone: [], allowAdult: false, refreshHours: 12, buffer: 30, maxItems: 300, maxBytes: null, keepDays: null, dropReadDays: null,
};
export const draftOf = (g: ShortGroup): Draft => ({ ...NEW_DRAFT, ...g.settings, name: g.name, description: g.description ?? '', visibility: g.visibility, sort: g.sort });

/** Where a first group looks: a source that can list its short titles alone, in the reader's language where there is one. */
export function firstSource(o: GroupOptions, ui: string): string | undefined {
  const alone = o.sources.filter((s) => s.alone && !s.adult && s.standing === 'usable');
  const base = (l: string | null) => l?.split('-')[0];
  return (alone.find((s) => s.lang === ui) ?? alone.find((s) => s.lang && base(s.lang) === base(ui)) ?? alone.find((s) => s.lang === 'en') ?? alone[0])?.id;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** Only what was changed goes to the server: a field nobody touched keeps what somebody else may have set meanwhile. */
export function changesOf(d: Draft, was: Draft): Partial<Draft> {
  return Object.fromEntries((Object.keys(d) as Array<keyof Draft>).filter((k) => !same(d[k], was[k])).map((k) => [k, d[k]])) as Partial<Draft>;
}
/** The fields that decide which titles belong in it: changed, and what no longer fits leaves (bff groups.ts FILTERS). */
const FILTERS: ReadonlyArray<keyof Draft> = ['sources', 'minPages', 'maxPages', 'maxChapters', 'langs', 'tagsAny', 'tagsNone', 'allowAdult'];
export const filtersChanged = (c: Partial<Draft>): boolean => FILTERS.some((k) => k in c);
/** What a preview depends on, and nothing else: another name asks nobody. */
export const previewOf = (d: Draft): Partial<Draft> => ({ sources: d.sources, langs: d.langs, tagsAny: d.tagsAny, tagsNone: d.tagsNone, allowAdult: d.allowAdult, sort: d.sort });

/** What keeps it from being saved, field by field. */
export function problemsOf(d: Draft, sources: GroupOptions['sources']): Partial<Record<keyof Draft, string>> {
  const adult = d.allowAdult ? undefined : sources.find((s) => s.adult && d.sources.includes(s.id));
  return {
    ...(d.name.trim() ? {} : { name: tr('Give it a name.') }),
    ...(!d.sources.length ? { sources: tr('Choose at least one source.') }
      : adult ? { sources: tr('{name} is for adults only, and this group takes no 18+ titles.', { name: iso(adult.name) }) } : {}),
    ...(d.minPages > d.maxPages ? { minPages: tr('The fewest pages cannot be more than the most.') } : {}),
    ...(d.buffer > d.maxItems ? { buffer: tr('It cannot keep more unread shorts ready than it may hold.') } : {}),
  };
}

/** Whether a title counted for the preview would be taken, and how long it is. */
export function lengthVerdict(l: PreviewLength, d: Pick<Draft, 'minPages' | 'maxPages' | 'maxChapters'>): { ok: boolean; text: string } {
  if (l.chapters > d.maxChapters) return { ok: false, text: tr('{n} chapters', { n: l.chapters }) };
  if (!l.exact || l.pages === null) return { ok: false, text: tr('Too long') };
  return { ok: l.pages >= d.minPages && l.pages <= d.maxPages, text: l.pages === 1 ? tr('1 page') : tr('{n} pages', { n: l.pages }) };
}

/** Tags to offer while typing: what MangaDex calls them, which most sites do too. Any other can be typed. */
export const KNOWN_TAGS: readonly string[] = [
  'Action', 'Adventure', 'Aliens', 'Animals', "Boys' Love", 'Comedy', 'Cooking', 'Crime', 'Delinquents', 'Demons', 'Drama', 'Fantasy', 'Full Color', '4-Koma',
  'Ghosts', "Girls' Love", 'Gore', 'Harem', 'Historical', 'Horror', 'Isekai', 'Long Strip', 'Mafia', 'Magic', 'Magical Girls', 'Martial Arts', 'Mecha', 'Medical',
  'Military', 'Monsters', 'Music', 'Mystery', 'Ninja', 'Office Workers', 'Philosophical', 'Police', 'Post-Apocalyptic', 'Psychological', 'Reincarnation', 'Romance',
  'Samurai', 'School Life', 'Sci-Fi', 'Sexual Violence', 'Slice of Life', 'Sports', 'Superhero', 'Supernatural', 'Survival', 'Thriller', 'Time Travel', 'Tragedy',
  'Vampires', 'Video Games', 'Villainess', 'Virtual Reality', 'Wuxia', 'Zombies',
];

/** Languages offered for sources that have several, besides what the sources themselves name. */
export const COMMON_LANGS: readonly string[] = ['en', 'ja', 'es', 'es-419', 'fr', 'de', 'it', 'pt', 'pt-BR', 'ru', 'uk', 'zh-Hans', 'zh-Hant', 'ko', 'ar', 'id', 'pl', 'tr', 'vi', 'th'];
