// Who may use Shorts, and what of it a person may know about.
//
// ⚠️ An admin is no exception here. A private group is its owner's business: that it exists, what it is called, which
// sources and tags it names, what it found. An admin is told how many groups a member has and how much disk they take
// (GET /api/admin/shorts), because those are the server's, and nothing else.
import { ADULT_RATING, SHORTS_LIBRARY, visible, type Params, type ViewCtx } from '../visibility';
import { adultSources, adultTitleSql } from './match';

export interface Viewer {
  userId: string;
  /** Acting as an admin: an admin's API token without the admin scope does not. */
  admin: boolean;
  ctx: ViewCtx;
}

/**
 * Whether an account may use Shorts at all. The grant on its library decides, as on any other: a member limited to
 * certain libraries needs this one among them, and one with no limit has it.
 */
export const mayUseShorts = (ctx: ViewCtx): boolean =>
  ctx.libraryIds === null || ctx.libraryIds.includes(SHORTS_LIBRARY);

/** An age limit that rules out 18+. */
export const under18 = (ctx: ViewCtx): boolean => ctx.maxAgeRating !== null && ctx.maxAgeRating < ADULT_RATING;

/**
 * SQL: this viewer may know the group `g` (a short_groups alias) exists: their own, and every public one that is on. A
 * public group switched off is left to those who can switch it on again, and one that takes 18+ is kept from an account
 * too young for it, name and all.
 */
export function groupSeenSql(g: string, v: Viewer, p: Params): string {
  return `(${g}.owner_user_id = ${p.add(v.userId)}::uuid OR (${g}.visibility = 'public'${v.admin ? '' : ` AND ${g}.enabled`}${under18(v.ctx) ? ` AND NOT ${g}.allow_adult` : ''}))`;
}

/** Whether somebody may change a group they can see: its owner, and an admin when it is everybody's. */
export const mayManage = (g: { owner_user_id: string | null; visibility: string }, v: Viewer): boolean =>
  g.owner_user_id === v.userId || (v.admin && g.visibility === 'public');

/**
 * SQL: the short `s` is there to be opened by this viewer, as far as the short itself goes: its files are here, it is
 * within their age limit, and when it is the library's own series `l` (a LEFT JOIN of lib_series), the library's rules
 * let them in. Which group shows it to them is a separate question, and both have to be answered.
 */
export function openableSql(s: string, l: string, v: Viewer, p: Params): string {
  return `(${s}.state = 'ready' AND (NOT ${s}.linked OR ${visible(l, v.ctx, p)})${under18(v.ctx) ? ` AND NOT ${adultTitleSql(s, p.add(adultSources()))}` : ''})`;
}
