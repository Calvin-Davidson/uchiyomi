// Where Shorts keeps its files, and the limits an admin set for it.
//
// The files are ordinary chapters of ordinary series, in a library of their own (lib/visibility.ts SHORTS_LIBRARY). Its
// folder starts with a dot, which the library scan never enters (lib/library.ts SKIP_DIR), so nothing in it turns up in
// a full scan, the missing-files report or a library an admin declares: only the pass Shorts asks for, by folder.
import { one, q, tx } from '../db';
import { SHORTS_LIBRARY } from '../visibility';

/** Relative to the downloads root. */
export const SHORTS_FOLDER = '.shorts';

/**
 * The library row its series belong to. Made when the feature starts rather than by the migration: a server that never
 * turned Shorts on has nothing for an older release to trip over, and Remove all shorts takes the row away again
 * (lib/shorts/storage.ts). The folder's row is what files a new `.shorts/...` folder here (lib/library.ts libraryIdFor).
 * AniList is never asked about it: hundreds of collected one-shots would be hundreds of lookups nobody wanted.
 */
export async function ensureShortsLibrary(): Promise<void> {
  await tx(async (qq) => {
    await qq(`INSERT INTO libraries (id, name, path, anilist_lookup) VALUES ($1, 'Shorts', $2, false) ON CONFLICT (id) DO NOTHING`,
      [SHORTS_LIBRARY, SHORTS_FOLDER]);
    await qq('INSERT INTO library_paths (library_id, path) VALUES ($1, $2) ON CONFLICT (path) DO UPDATE SET library_id = EXCLUDED.library_id',
      [SHORTS_LIBRARY, SHORTS_FOLDER]);
  });
}

export interface ShortsSettings {
  /** An admin stopped all collecting. What is there stays readable. */
  paused: boolean;
  /** Remove all shorts was asked for, and files are still going. */
  removing: boolean;
  /** Everything Shorts may keep on disk, in GB. */
  maxGb: number;
  /** What one member's groups may hold together, in GB. Admins and the server's own groups are not held to it. */
  memberGb: number;
  /** How many groups a member may have; 0 keeps group making to admins. */
  memberGroups: number;
  /** Titles downloaded in 24 hours, over all groups. */
  perDay: number;
}

export async function shortsSettings(): Promise<ShortsSettings> {
  const r = await one<{ paused: boolean; removing: boolean; max_gb: number; member_gb: number; member_groups: number; per_day: number }>(
    `SELECT shorts_paused AS paused, shorts_removing AS removing, shorts_max_gb AS max_gb, shorts_member_gb AS member_gb,
            shorts_member_groups AS member_groups, shorts_per_day AS per_day
       FROM server_settings WHERE id = 1`);
  if (!r) throw new Error('the server settings row is missing');
  return { paused: r.paused, removing: r.removing, maxGb: r.max_gb, memberGb: r.member_gb, memberGroups: r.member_groups, perDay: r.per_day };
}

const COLUMN: Record<keyof ShortsSettings, string> = {
  paused: 'shorts_paused', removing: 'shorts_removing', maxGb: 'shorts_max_gb', memberGb: 'shorts_member_gb',
  memberGroups: 'shorts_member_groups', perDay: 'shorts_per_day',
};

export async function saveShortsSettings(patch: Partial<ShortsSettings>): Promise<void> {
  const keys = (Object.keys(COLUMN) as Array<keyof ShortsSettings>).filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  await q(`UPDATE server_settings SET ${keys.map((k, i) => `${COLUMN[k]} = $${i + 1}`).join(', ')}, updated_at = now() WHERE id = 1`,
    keys.map((k) => patch[k]));
}

export const GB = 2 ** 30;

/**
 * One statement, without Postgres' JIT. These filters are many small subqueries that each touch a row or two; the
 * planner prices them as if every row came through, crosses jit_above_cost and compiles the plan first -- 2.4 s of
 * compiling for 2 ms of work, measured with 300,000 titles on the official image, which has it on.
 */
export const quick = <T = any>(text: string, params: any[] = []): Promise<T[]> =>
  tx(async (qq) => { await qq('SET LOCAL jit = off'); return qq<T>(text, params); });
