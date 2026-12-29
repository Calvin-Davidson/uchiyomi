// One question to a source on Shorts' behalf: spaced, bounded, and with a refusal told apart from a bad title.
import { withTimeout, type SourceAdapter } from '../sources';
import { budgetFor } from '../sources/budget';
import { withSolverDeadline } from '../sources/flaresolverr';
import { classify, noteStage, reportFail } from '../sourceHealth';
import { noteRateLimited, paceLevel, rateKeyOf } from '../pace';
import type { Stage } from '../sourceEvidence';

/**
 * The source said no, or is not there: it refused, asked for room, or is down. Its cooldown has been recorded where
 * every other job looks (source_health), and the title or page being asked about is not to blame.
 */
export class SourceRefused extends Error {}

/** The same pause the downloader leaves between two chapters of one source, and stretched with it after a 429. */
const GAP_MS = Number(process.env.DOWNLOAD_MIN_GAP_MS || 1200);
const ASK_MS = 20_000;
/** When each rate key may be asked again. In memory: a restart is a longer pause than any of these. */
const nextAt = new Map<string, number>();

export async function ask<T>(src: SourceAdapter, stage: Stage | null, fn: () => Promise<T>): Promise<T> {
  const key = rateKeyOf(src.id);
  const at = Math.max(Date.now(), nextAt.get(key) ?? 0);
  nextAt.set(key, at + GAP_MS * 2 ** paceLevel(src.id));
  const wait = at - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));

  const budget = budgetFor(src, ASK_MS);
  try {
    const out = await withTimeout(withSolverDeadline(budget, fn), budget);
    if (stage) void noteStage(src.id, stage, 'ok');
    return out;
  } catch (e) {
    const said = (e as Error)?.message || String(e);
    const why = classify(e);
    if ((e as { selfTimeout?: boolean })?.selfTimeout) {
      // Our own patience, not the site's word, so its health record hears nothing. Two of these are about the source as
      // a whole: MangaDex's shared limiter sitting out a 429 somebody else earned, and a Cloudflare solver with no slot
      // free. Anything else was this one question taking too long.
      throw why === 'rate_limited' || (e as { busy?: boolean }).busy ? new SourceRefused(said) : e;
    }
    if (stage) void noteStage(src.id, stage, 'fail', { error: said });
    if (!why) throw e;
    await reportFail(src.id, why, said);
    if (why === 'rate_limited') noteRateLimited(src.id);
    throw new SourceRefused(said);
  }
}

/** Minutes until the next try, by how many have failed: then only when somebody asks for it. */
export const RETRY_MINUTES = [15, 60, 240, 960] as const;
