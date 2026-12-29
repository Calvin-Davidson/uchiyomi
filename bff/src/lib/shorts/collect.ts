// Turning a queued title into something to read: its chapters through the ordinary downloader, then the library scan.
import { createHash } from 'crypto';
import { rm, stat } from 'fs/promises';
import { join } from 'path';
import { one, q } from '../db';
import { withOrigin } from '../downloadActivity';
import { downloadChapter, DownloadPreflightError, sanitize, type ChapterShortfall, type DownloadPreflight } from '../downloader';
import { pairKey } from '../discoverIdentity';
import { cbzPageDims, DL_ROOT, persistScan, scanRefusal, setBookDates, setBookMeta } from '../library';
import { deleteSeries, deleteSeriesFiles, forgetSeries } from '../libraryAdmin';
import { longStrip } from '../longStrip';
import { pageFileVersion } from '../pageCleanupFiles';
import { realContainedPath } from '../fsGuard';
import { learnDirection } from '../readingDirection';
import { learnTypeFromSource } from '../seriesType';
import { runtime } from '../runtime';
import { blockedNow, isDisabled } from '../sourceHealth';
import type { SourceAdapter } from '../sources';
import { Params, SHARED_CTX, SHORTS_LIBRARY, visible } from '../visibility';
import { SourceRefused } from './ask';
import { chaptersOf, chargeTitle, readDetails, SHORT_COLS, type PlannedChapter, type ShortRow } from './discover';
import { ensureShortsLibrary, SHORTS_FOLDER } from './store';

/**
 * Where a title's files go. One-shots share names ("Love Letter", "Oneshot"), so the folder carries a few letters of
 * who it is beside the title: two of a name on one source never meet in one folder.
 */
export function folderFor(src: Pick<SourceAdapter, 'id' | 'name'>, t: Pick<ShortRow, 'title' | 'source_series_id'>): string {
  const mark = createHash('sha256').update(pairKey(src.id, t.source_series_id)).digest('hex').slice(0, 10);
  // Cut by bytes: a name may be 255 of them, and a Japanese title spends three on a letter.
  let name = '';
  for (const ch of sanitize(t.title)) {
    if (Buffer.byteLength(name + ch) > 180) break;
    name += ch;
  }
  return `${SHORTS_FOLDER}/${sanitize(src.name)}/${name.trim()} [${mark}]`;
}

/**
 * The shared library's own copy of this very title, when it holds every chapter of it and everybody who may use Shorts
 * may open it. Then nothing is downloaded: the short is that series. By source and id alone, never by name: a wrong
 * match here would show one story under another's title.
 *
 * A copy in a library some member is kept out of does not count. They would be left with a short that never opens.
 */
async function libraryCopy(t: ShortRow): Promise<string | null> {
  const p = new Params();
  const [src, sid, n] = [p.add(t.source_id), p.add(t.source_series_id), p.add(t.chapters ?? 1)];
  const r = await one<{ id: string }>(
    `SELECT s.id FROM lib_series s
      WHERE ((s.source_id = ${src} AND s.source_series_id = ${sid})
          OR EXISTS (SELECT 1 FROM series_sources f WHERE f.series_id = s.id AND f.source_id = ${src} AND f.source_series_id = ${sid}))
        AND ${visible('s', SHARED_CTX, p)}
        AND (SELECT count(*) FROM lib_books b WHERE b.series_id = s.id AND b.pruned_at IS NULL) >= ${n}
        AND NOT EXISTS (SELECT 1 FROM user_libraries ul WHERE ul.library_id = '${SHORTS_LIBRARY}'
                         AND NOT EXISTS (SELECT 1 FROM user_libraries x WHERE x.user_id = ul.user_id AND x.library_id = s.library_id))
      LIMIT 1`, p.values as any[]);
  return r?.id ?? null;
}

/** Titles whose files are on disk and not in the library yet, waiting for one scan between them. */
interface Landed { t: ShortRow; folder: string; chapters: PlannedChapter[] }
const landed: Landed[] = [];
let oldest = 0;
/** Titles share a scan pass where they can, because its last step touches every series row -- but none waits long for it. */
const SCAN_BATCH = 5;
const SCAN_WAIT_MS = 60_000;

/**
 * Whether the waiting titles should be indexed now. `hungry`: a group has next to nothing to read. `coming`: titles that
 * are asked for and not readable yet, these among them. When no other is on its way there is nothing to wait for: a
 * group asks for few at a time, and would ask for no more until these are in.
 */
export const scanDue = (hungry: boolean, coming: number): boolean =>
  landed.length > 0 && (hungry || landed.length >= Math.min(SCAN_BATCH, coming) || Date.now() - oldest >= SCAN_WAIT_MS);

/** Remove all shorts: what has landed and is not indexed yet goes with the folder it is in. */
export function forgetLanded(): void { landed.length = 0; }

export type Collected = 'none' | 'took' | 'failed' | 'disk_full';

/**
 * Download the next queued title of one source: the one whose group has the least to read. 'none' when nothing is
 * queued there, 'failed' when the title was charged for not working. A refusal by the source is thrown for the caller to
 * stop at.
 */
export async function collectNext(src: SourceAdapter): Promise<Collected> {
  const t = await one<ShortRow>(
    `UPDATE shorts SET lease_until = now() + interval '30 minutes' WHERE id = (
       SELECT s.id FROM shorts s
        WHERE s.source_id = $1 AND s.state = 'queued' AND COALESCE(s.retry_at <= now(), true) AND COALESCE(s.lease_until <= now(), true)
        ORDER BY (SELECT min((SELECT count(*) FROM short_group_items o JOIN shorts r ON r.id = o.short_id AND r.state = 'ready'
                               WHERE o.group_id = i.group_id AND o.released_at IS NULL))
                    FROM short_group_items i WHERE i.short_id = s.id AND i.released_at IS NULL), s.rand
        LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING ${SHORT_COLS}`, [src.id]);
  if (!t) return 'none';
  const letGo = () => q('UPDATE shorts SET lease_until = NULL WHERE id = $1', [t.id]);
  try {
    const own = await libraryCopy(t);
    if (own) {
      await q(`UPDATE shorts SET state = 'ready', linked = true, series_id = $2, bytes = NULL, ready_at = now(), lease_until = NULL,
                      attempts = 0, retry_at = NULL, error = NULL WHERE id = $1 AND state = 'queued'`, [t.id, own]);
      return 'took';
    }
    // Chosen when the title was counted. Twice failed, they are asked for again: a site may have re-posted them since.
    const chapters = t.chapter_list?.length && t.attempts < 2 ? t.chapter_list : await chaptersOf(src, t.source_series_id);
    if (!chapters.length) throw new Error('no chapter that can be read');
    const about = t.details ? t : { ...t, ...(await readDetails(src, t)) };
    const folder = folderFor(src, t);
    // Asked again the moment the source's slot opens, which behind somebody's own downloads can be minutes from now.
    const preflight: DownloadPreflight = async () =>
      runtime.stopping ? 'paused' : (await isDisabled(src.id)) ? 'disabled' : (await blockedNow(src.id)) ? 'cooldown' : null;
    for (const c of chapters) {
      await withOrigin('shorts', null, () => downloadChapter({
        sourceId: src.id, seriesFolder: folder, chapter: c,
        meta: {
          series: t.title, title: t.title, author: about.author ?? undefined, genres: about.genres, url: about.url ?? undefined,
          summary: about.details?.summary, status: about.details?.status, ...((about.age_rating ?? 0) >= 18 ? { contentRating: 'erotica' as const } : {}),
        },
      }, { preflight }));
    }
    if (!landed.length) oldest = Date.now();
    landed.push({ t: { ...t, ...about }, folder, chapters });
    return 'took';
  } catch (e) {
    if (e instanceof DownloadPreflightError || e instanceof SourceRefused) { await letGo(); throw new SourceRefused((e as Error).message); }
    if ((e as { diskFull?: boolean })?.diskFull) { await letGo(); return 'disk_full'; }
    const short = e as Partial<ChapterShortfall>;
    // Never kept with holes in it: the sweep that fills in missing pages later is the library's, and does not come here.
    short.partial?.drop?.();
    if (short.blockStatus) { await letGo(); throw new SourceRefused((e as Error).message); }
    if (await chargeTitle(t.id, e) === 'failed') await giveUp(t.id, folderFor(src, t), e);
    return 'failed';
  }
}

/**
 * A title given up on leaves the groups that waited for it. They keep it with the reason, for whoever looks why nothing
 * came of it (activity.ts), until they are refreshed. Whatever part of it had arrived goes.
 */
async function giveUp(id: string, folder: string, why: unknown): Promise<void> {
  await q('UPDATE short_group_items SET released_at = now(), failed = $2 WHERE short_id = $1 AND released_at IS NULL',
    [id, String((why as Error)?.message || why).slice(0, 300)]);
  await discard(folder);
}

/** Take back what one title put on disk, and the library row a scan may have made of it. */
async function discard(folder: string): Promise<void> {
  const s = await one<{ id: string }>('SELECT id FROM lib_series WHERE folder = $1 AND library_id = $2', [folder, SHORTS_LIBRARY]);
  if (s) {
    await deleteSeries(s.id);
    await deleteSeriesFiles(s.id, { gone: true });
    await forgetSeries(s.id);
  }
  const abs = await realContainedPath(DL_ROOT, folder);
  if (abs) await rm(abs, { recursive: true, force: true });
}

/** Tall pages, by the reader's own measure (web/lib/readerAuto.ts): these scroll inside a short rather than turn. */
export function isStrip(dims: ReadonlyArray<{ width: number | null; height: number | null }>): boolean {
  if (dims.length <= 3) return longStrip(dims);
  const ratios = dims.flatMap((d) => (d.width && d.height ? [d.height / d.width] : [])).sort((a, b) => a - b);
  return ratios.length > 0 && ratios[ratios.length >> 1] >= 2;
}

/**
 * Put what has landed in the library: one scan for all of it, then the page sizes the viewer lays a short out by. A
 * title is ready only after that, so a feed never shows one that cannot be drawn. Answers how each of them went.
 */
export async function indexLanded(): Promise<Array<{ source: string; ok: boolean }>> {
  const batch = landed.splice(0);
  if (!batch.length) return [];
  // ⚠️ The scan files a folder it has not seen under the library that holds it, and under the DEFAULT library when none
  // does -- where a private group's titles would be on everybody's shelf. So the library is there first, every time.
  await ensureShortsLibrary();
  await Promise.all(batch.map((l) => persistScan(l.folder)));
  const done: Array<{ source: string; ok: boolean }> = [];
  for (const l of batch) {
    try {
      await indexOne(l);
      done.push({ source: l.t.source_id, ok: true });
    } catch (e) {
      done.push({ source: l.t.source_id, ok: false });
      // A file nothing can read would be found on disk and kept by every later try: it goes, and the next one is new.
      const now = await chargeTitle(l.t.id, e);
      await (now === 'failed' ? giveUp(l.t.id, l.folder, e) : discard(l.folder)).catch(() => {});
    }
  }
  return done;
}

async function indexOne({ t, folder, chapters }: Landed): Promise<void> {
  const s = await one<{ id: string }>('SELECT id FROM lib_series WHERE folder = $1 AND library_id = $2', [folder, SHORTS_LIBRARY]);
  if (!s) throw new Error(`downloaded, but the library scan did not take it: ${scanRefusal(folder) ?? 'no reason given'}`);
  await setBookDates(folder, chapters);
  await setBookMeta(folder, chapters.map((c) => ({ number: c.number, scanlator: c.scanlator, source: t.source_id, title: c.title, chapterId: c.sourceId })));
  // Nothing follows it for new chapters. Its language and rating are what they would be had somebody added it.
  await q('UPDATE lib_series SET auto_update = false, lang = COALESCE(lang, $2), age_rating = GREATEST(age_rating, NULLIF($3::int, 0)) WHERE id = $1',
    [s.id, t.lang, t.age_rating]);
  await learnDirection({ id: s.id }, t.details?.readingDirection, 'source');
  await learnTypeFromSource({ id: s.id }, { genres: t.genres, originalLanguage: t.details?.originalLanguage });

  const books = await q<{ id: string; root: string; file: string }>(
    'SELECT id, root, file FROM lib_books WHERE series_id = $1 AND pruned_at IS NULL ORDER BY number, file', [s.id]);
  let bytes = 0;
  const all: Array<{ width: number | null; height: number | null }> = [];
  for (const b of books) {
    const abs = join(b.root, b.file);
    const dims = await cbzPageDims(abs);
    all.push(...dims);
    bytes += (await stat(abs)).size;
    await q('UPDATE lib_books SET pages = $2, page_dims = $3, page_dims_version = $4 WHERE id = $1',
      [b.id, dims.length, JSON.stringify(dims), await pageFileVersion(abs)]);
  }
  if (!all.length) throw new Error('its file holds no page that can be read');
  // Not queued any more: everything was removed, or its groups went, while it came in. The sweep takes its files.
  await q(
    `UPDATE shorts SET state = CASE WHEN state = 'queued' THEN 'ready' ELSE 'cleaned' END, series_id = $2, linked = false,
            chapters = $3, pages = $4, pages_exact = true, strip = $5, bytes = $6, ready_at = now(),
            lease_until = NULL, attempts = 0, retry_at = NULL, error = NULL WHERE id = $1`,
    [t.id, s.id, books.length, all.length, isStrip(all), bytes]);
}
