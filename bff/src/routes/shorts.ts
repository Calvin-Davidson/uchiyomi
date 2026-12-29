// Shorts: the feeds and their pages, the groups that decide what is collected, and the server's limits on them.
// Registered only while SHORTS is on (server.ts), so without it every address here is unknown.
//
// ⚠️ Nothing answered here may be kept by a cache on the way: a group can turn private, or go, between two requests.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import { actsAsAdmin, authenticate, requireAdmin, roleOf, userIdOf } from '../lib/auth';
import { logAudit } from '../lib/audit';
import { one, q } from '../lib/db';
import { freeBytes } from '../lib/downloader';
import { ART_BODY_LIMIT } from '../lib/seriesArt';
import { mayUseShorts, type Viewer } from '../lib/shorts/access';
import { dropTitle, groupActivity, keepTitle } from '../lib/shorts/activity';
import { groupCover, setCover } from '../lib/shorts/cover';
import { cards, DEALT, dealtPage, LISTED, listedPage, type DealtKind, type ListedKind } from '../lib/shorts/feed';
import {
  clearGroup, deleteGroup, duplicateGroup, followGroup, groupPatchBody, groupViews, GroupRefused, newGroupBody, refreshGroup, saveGroup,
} from '../lib/shorts/groups';
import { coverAddress, pageFile } from '../lib/shorts/pages';
import { groupOptions, previewGroup, previewLength } from '../lib/shorts/preview';
import { diskUse } from '../lib/shorts/storage';
import { ensureShortsLibrary, GB, saveShortsSettings, shortsSettings } from '../lib/shorts/store';
import { forget, markShort, recordView, resetTaste } from '../lib/shorts/views';
import { serverWait, shortsSwitched } from '../lib/shorts/worker';
import { hideAdult, viewCtxFor, type ViewCtx } from '../lib/visibility';
import { authorizeImageRequest, fitOf, serveBookFilePage, serveSourceCover } from './images';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = { error: 'not_found' } as const;
const idIn = (req: FastifyRequest, of: 'id' | 'short' = 'id'): string | null => {
  const id = (req.params as Record<string, string>)[of];
  return UUID.test(id) ? id : null;
};

const settingsBody = z.object({
  paused: z.boolean(),
  maxGb: z.number().int().min(1).max(100_000),
  memberGb: z.number().int().min(1).max(100_000),
  memberGroups: z.number().int().min(0).max(100),
  perDay: z.number().int().min(1).max(10_000),
}).partial().strict();

const feedQuery = z.object({
  feed: z.enum([...DEALT, ...LISTED]).default('forYou'),
  group: z.string().regex(UUID).optional(),
  cursor: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(20).default(8),
}).refine((b) => (b.feed === 'group') === !!b.group, { path: ['group'] });

const viewBody = z.object({
  page: z.number().int().min(1).max(10_000),
  top: z.number().int().min(0).max(10_000),
  shown: z.number().int().min(0).max(10_000),
  ms: z.number().int().min(0).max(600_000),
  more: z.boolean().optional(),
}).strict();

/** What a preview tries: the settings as they would be saved, of which only the sources have to be there. */
const previewBody = groupPatchBody.required({ sources: true });
const lengthBody = z.object({
  source: z.string().min(1).max(200), title: z.string().min(1).max(1000),
  maxPages: groupPatchBody.shape.maxPages.unwrap(), maxChapters: groupPatchBody.shape.maxChapters.unwrap(),
}).strict();
const coverBody = z.union([z.object({ dataUrl: z.string() }).strict(), z.object({ short: z.string().regex(UUID) }).strict(), z.object({ reset: z.literal(true) }).strict()]);

const markBody = z.object({ favorite: z.boolean(), hidden: z.boolean(), disliked: z.boolean(), read: z.boolean() }).partial().strict()
  .refine((b) => Object.keys(b).length > 0);

/** Two plugins, for the two ways of knowing who is asking: an <img> brings a cookie, everything else a token. */
export default async function shortsRoutes(app: FastifyInstance) {
  await app.register(shortsApi);
  await app.register(shortsImages);
}

/**
 * The pages and covers. ⚠️ Who may open one is asked for every image (lib/shorts/pages.ts), and every no is the same 404:
 * an address of a short in somebody else's private group answers as one that never was. As in imageRoutes, the prefix
 * is guarded at the root, and here again for a plugin mounted by itself.
 */
async function shortsImages(app: FastifyInstance) {
  app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(req as any).viewCtx) {
      await authorizeImageRequest(app, req, reply);
      if (reply.sent) return reply;
    }
    const ctx = (req as any).viewCtx as ViewCtx;
    if (!ctx.userId || !mayUseShorts(ctx)) return gone(reply);
    (req as any).shortsViewer = { userId: ctx.userId, admin: false, ctx } satisfies Viewer;
  });
  const gone = (reply: FastifyReply) => reply.code(404).header('cache-control', 'private, no-store').send(NOT_FOUND);
  // What is theirs alone no browser keeps, as with a private library (privateLibrary.ts privateResponseHeaders). Vary: a
  // service worker from before Shorts would put it away unasked.
  const alone = (req: FastifyRequest) => { (req as any).shortIsTheirs = true; };
  app.addHook('onSend', async (req, reply, payload) => {
    if ((req as any).shortIsTheirs) reply.header('cache-control', 'private, no-store').header('vary', '*');
    return payload;
  });

  /** Page n, counted over all its chapters. `fit`: the width it is shown at, as the reader asks (images.ts pageForScreen). */
  app.get('/img/shorts/:id/page/:n', async (req, reply) => {
    const id = idIn(req);
    const n = Number((req.params as { n: string }).n);
    const f = id && Number.isInteger(n) && n > 0 ? await pageFile((req as any).shortsViewer, id, n) : null;
    if (!f) return gone(reply);
    if (!f.shared) alone(req);
    return serveBookFilePage(req, reply, f.book, f.abs, f.page, 0, fitOf((req.query as Record<string, unknown>).fit));
  });

  /** Its first page; for one in the viewer's own lists whose pages are not here, the cover its source has. */
  app.get('/img/shorts/:id/cover', async (req, reply) => {
    const id = idIn(req);
    if (!id) return gone(reply);
    const v = (req as any).shortsViewer as Viewer;
    const f = await pageFile(v, id, 1);
    if (!f?.shared) alone(req);
    if (f) return serveBookFilePage(req, reply, f.book, f.abs, f.page, 400);
    const far = await coverAddress(v, id);
    return far ? serveSourceCover(req, reply, far.url, far.source, 400) : gone(reply);
  });

  /** The cover somebody gave a group. `v` in its address changes with it (groups.ts `cover`). */
  app.get('/img/shorts/groups/:id/cover', async (req, reply) => {
    const id = idIn(req);
    const c = id ? await groupCover(id, (req as any).shortsViewer) : null;
    if (!c) return gone(reply);
    if (!c.shared) alone(req);
    return reply.type('image/webp').header('cache-control', 'private, max-age=31536000, immutable').header('x-content-type-options', 'nosniff').send(c.webp);
  });
}

async function shortsApi(app: FastifyInstance) {
  // server.ts registers the limiter at the root; a test that mounts this plugin bare gets it here (comments.ts's way).
  if (!app.hasDecorator('createRateLimit')) await app.register(rateLimit, { global: false });
  app.addHook('preHandler', authenticate);
  app.addHook('preHandler', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    // Show 18+ (`?adult=1`) decides what a feed offers unasked, and nothing else here: opening a short asks other rules.
    const ctx = await viewCtxFor(userIdOf(req), roleOf(req), { hideAdult: hideAdult(req) });
    (req as any).viewCtx = ctx;
    (req as any).shortsViewer = { userId: userIdOf(req), admin: actsAsAdmin(req), ctx } satisfies Viewer;
    if (!mayUseShorts(ctx)) return reply.code(403).send({ error: 'forbidden', message: 'Your account has no access to Shorts.' });
  });
  const viewer = (req: FastifyRequest): Viewer => (req as any).shortsViewer as Viewer;
  /** A refusal is an answer; anything else is for the server's error handler. */
  const refused = (reply: FastifyReply, e: unknown) => {
    if (!(e instanceof GroupRefused)) throw e;
    return reply.code(e.status).send({ error: e.code, message: e.message });
  };
  const bad = (reply: FastifyReply, e: z.ZodError) =>
    reply.code(400).send({ error: 'bad_request', fields: [...new Set(e.issues.map((i) => i.path.join('.') || (i as { keys?: string[] }).keys?.join(', ') || ''))].filter(Boolean) });
  /** Per account, so one household behind one address is not one budget (comments.ts). */
  const perAccount = (name: string, max: number) => ({
    config: { rateLimit: { max, timeWindow: '1 minute', hook: 'preHandler' as const, keyGenerator: (req: FastifyRequest) => `shorts-${name}:${userIdOf(req)}` } },
  });
  const answer = async (id: string, v: Viewer) => (await groupViews(v, id))[0] ?? null;

  // ---- reading ----------------------------------------------------------------------------------------------------

  app.get('/api/shorts/feed', perAccount('feed', 120), async (req, reply) => {
    const b = feedQuery.safeParse(req.query ?? {});
    if (!b.success) return bad(reply, b.error);
    const { feed, group, cursor, limit } = b.data;
    const page = (LISTED as readonly string[]).includes(feed)
      ? await listedPage(viewer(req), feed as ListedKind, cursor, limit)
      : await dealtPage(viewer(req), feed as DealtKind, group ?? null, cursor, limit);
    return page ?? reply.code(404).send(NOT_FOUND);
  });

  app.get('/api/shorts/:id', async (req, reply) => {
    const id = idIn(req);
    const [card] = id ? await cards(viewer(req), [id]) : [];
    return card?.here ? card : reply.code(404).send(NOT_FOUND);
  });

  app.put('/api/shorts/:id/view', perAccount('view', 240), async (req, reply) => {
    const id = idIn(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    const b = viewBody.safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    return (await recordView(viewer(req), id, b.data)) ?? reply.code(404).send(NOT_FOUND);
  });

  app.put('/api/shorts/:id/mark', perAccount('mark', 120), async (req, reply) => {
    const id = idIn(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    const b = markBody.safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    return (await markShort(viewer(req), id, b.data)) ?? reply.code(404).send(NOT_FOUND);
  });

  app.delete('/api/shorts/history', async (req) => ({ ok: true, removed: await forget(viewer(req)) }));

  app.delete('/api/shorts/history/:id', async (req, reply) => {
    const id = idIn(req);
    if (!id || !(await forget(viewer(req), id))) return reply.code(404).send(NOT_FOUND);
    return { ok: true };
  });

  app.post('/api/shorts/reset', async (req) => {
    await resetTaste(viewer(req));
    return { ok: true };
  });

  // ---- groups -----------------------------------------------------------------------------------------------------

  app.get('/api/shorts/groups', async (req) => ({ content: await groupViews(viewer(req)) }));

  /** What a group can be made of, and whether this account may make one: all the editor has to know first. */
  app.get('/api/shorts/options', async (req) => groupOptions(viewer(req)));

  app.post('/api/shorts/groups/preview', perAccount('preview', 20), async (req, reply) => {
    const b = previewBody.safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    try { return await previewGroup(b.data, viewer(req)); } catch (e) { return refused(reply, e); }
  });

  app.post('/api/shorts/groups/preview/length', perAccount('length', 60), async (req, reply) => {
    const b = lengthBody.safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    const { source, title, maxPages, maxChapters } = b.data;
    // The site did not say, or refused: nothing is known, and that is the answer.
    const length = await previewLength(source, title, { pages: maxPages, chapters: maxChapters }, viewer(req)).catch(() => 'failed' as const);
    if (length === 'failed') return reply.code(502).send({ error: 'unavailable', message: 'The source did not say how long it is.' });
    return length ?? reply.code(404).send(NOT_FOUND);
  });

  app.get('/api/shorts/groups/:id', async (req, reply) => {
    const id = idIn(req);
    const g = id && await answer(id, viewer(req));
    return g || reply.code(404).send(NOT_FOUND);
  });

  app.post('/api/shorts/groups', perAccount('save', 30), async (req, reply) => {
    const b = newGroupBody.safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    try {
      const id = await saveGroup(null, b.data, viewer(req));
      const g = await answer(id, viewer(req));
      // Only a public group is anybody else's to read about, the audit log included.
      if (g?.visibility === 'public') await logAudit('shorts.group_create', { userId: userIdOf(req), detail: { group: id, name: g.name }, req });
      return reply.code(201).send(g);
    } catch (e) { return refused(reply, e); }
  });

  app.patch('/api/shorts/groups/:id', perAccount('save', 30), async (req, reply) => {
    const id = idIn(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    const b = groupPatchBody.safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    try {
      const v = viewer(req);
      const was = await answer(id, v);
      await saveGroup(id, b.data, v);
      const g = await answer(id, v);
      if (was?.visibility === 'public' || g?.visibility === 'public') {
        await logAudit('shorts.group_update', {
          userId: v.userId, req,
          detail: { group: id, name: was?.visibility === 'public' ? was.name : g!.name, visibility: b.data.visibility ?? was?.visibility, ...(b.data.enabled !== undefined ? { enabled: b.data.enabled } : {}) },
        });
      }
      // An admin who made a member's group private has just stopped seeing it.
      return g ?? { id, visibility: 'private' };
    } catch (e) { return refused(reply, e); }
  });

  app.delete('/api/shorts/groups/:id', async (req, reply) => {
    const id = idIn(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    try {
      const g = await deleteGroup(id, viewer(req));
      if (g.visibility === 'public') await logAudit('shorts.group_delete', { userId: userIdOf(req), detail: { group: id, name: g.name }, req });
      return { ok: true };
    } catch (e) { return refused(reply, e); }
  });

  app.post('/api/shorts/groups/:id/duplicate', perAccount('save', 30), async (req, reply) => {
    const id = idIn(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    const b = z.object({ name: newGroupBody.shape.name.optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    try {
      const v = viewer(req);
      return reply.code(201).send(await answer(await duplicateGroup(id, b.data.name, v), v));
    } catch (e) { return refused(reply, e); }
  });

  app.post('/api/shorts/groups/:id/refresh', perAccount('refresh', 10), async (req, reply) => {
    const id = idIn(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    try {
      await refreshGroup(id, viewer(req));
      return { ok: true };
    } catch (e) { return refused(reply, e); }
  });

  app.post('/api/shorts/groups/:id/clear', perAccount('save', 30), async (req, reply) => {
    const id = idIn(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    try {
      return { ok: true, released: await clearGroup(id, viewer(req)) };
    } catch (e) { return refused(reply, e); }
  });

  /** What became of its titles. Lines, not settings: read again and again while somebody looks on. */
  app.get('/api/shorts/groups/:id/activity', perAccount('activity', 120), async (req, reply) => {
    const id = idIn(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    const b = z.object({ cursor: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }).safeParse(req.query ?? {});
    if (!b.success) return bad(reply, b.error);
    try { return await groupActivity(id, b.data.cursor, b.data.limit, viewer(req)); } catch (e) { return refused(reply, e); }
  });

  app.put('/api/shorts/groups/:id/titles/:short', perAccount('title', 120), async (req, reply) => {
    const [id, short] = [idIn(req), idIn(req, 'short')];
    if (!id || !short) return reply.code(404).send(NOT_FOUND);
    const b = z.object({ kept: z.boolean() }).strict().safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    try { return await keepTitle(id, short, b.data.kept, viewer(req)) ? { ok: true, kept: b.data.kept } : reply.code(404).send(NOT_FOUND); } catch (e) { return refused(reply, e); }
  });

  app.delete('/api/shorts/groups/:id/titles/:short', perAccount('title', 120), async (req, reply) => {
    const [id, short] = [idIn(req), idIn(req, 'short')];
    if (!id || !short) return reply.code(404).send(NOT_FOUND);
    try { return await dropTitle(id, short, viewer(req)) ? { ok: true } : reply.code(404).send(NOT_FOUND); } catch (e) { return refused(reply, e); }
  });

  /** An uploaded picture comes as a data URL, as every picture the app takes does; the body limit is theirs. */
  app.put('/api/shorts/groups/:id/cover', { ...perAccount('cover', 20), bodyLimit: ART_BODY_LIMIT }, async (req, reply) => {
    const id = idIn(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    const b = coverBody.safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    try {
      const v = viewer(req);
      await setCover(id, 'reset' in b.data ? null : b.data, v);
      const g = await answer(id, v);
      if (g?.visibility === 'public') await logAudit('shorts.group_update', { userId: v.userId, detail: { group: id, name: g.name, cover: !('reset' in b.data) }, req });
      return g ?? reply.code(404).send(NOT_FOUND);
    } catch (e) { return refused(reply, e); }
  });

  app.put('/api/shorts/groups/:id/follow', async (req, reply) => {
    const id = idIn(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    const b = z.object({ on: z.boolean() }).strict().safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    try {
      await followGroup(id, b.data.on, viewer(req));
      return { ok: true, followed: b.data.on };
    } catch (e) { return refused(reply, e); }
  });

  // ---- the server's side ------------------------------------------------------------------------------------------

  /**
   * The limits, what is in use, and per member how many groups they have and how much those hold. ⚠️ A count and a size,
   * and no more: which groups, and what is in them, is the member's own.
   */
  app.get('/api/admin/shorts', { preHandler: requireAdmin }, async () => {
    const [settings, use, free, titles, today, members] = await Promise.all([
      shortsSettings(), diskUse(), freeBytes(),
      q<{ state: string; n: number }>('SELECT state, count(*) AS n FROM shorts GROUP BY state'),
      one<{ n: number }>(`SELECT count(*) AS n FROM shorts WHERE ready_at > now() - interval '1 day' AND NOT linked`),
      q<{ id: string; name: string; groups: number }>(
        `SELECT u.id, COALESCE(NULLIF(u.display_name, ''), u.username, '') AS name, count(*) AS groups
           FROM short_groups g JOIN users u ON u.id = g.owner_user_id GROUP BY u.id ORDER BY 2, u.id`),
    ]);
    const { removing, ...limits } = settings;
    const count = new Map(titles.map((t) => [t.state, t.n]));
    return {
      settings: limits, removing, wait: serverWait(),
      bytes: use.total, freeBytes: free, downloadedToday: today?.n ?? 0,
      titles: { known: titles.reduce((n, t) => n + t.n, 0), queued: count.get('queued') ?? 0, ready: count.get('ready') ?? 0 },
      members: members.map((m) => ({ ...m, bytes: use.byMember.get(m.id) ?? 0 })),
    };
  });

  app.patch('/api/admin/shorts', { preHandler: requireAdmin }, async (req, reply) => {
    const b = settingsBody.safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    if (b.data.paused === false) {
      if ((await shortsSettings()).removing) return reply.code(409).send({ error: 'removing', message: 'Shorts are still being removed.' });
      // Remove all shorts took the library along; collecting needs it back before anything lands.
      await ensureShortsLibrary();
    }
    await saveShortsSettings(b.data);
    await logAudit('shorts.settings', { userId: userIdOf(req), detail: b.data, req });
    const { removing, ...settings } = await shortsSettings();
    shortsSwitched({ paused: settings.paused, removing });
    return { settings };
  });

  /**
   * Remove everything Shorts has collected, for everyone, and stop collecting. In the background: GET says how far it is.
   * What to do before going back to a release that does not know Shorts, which would show its library to everybody.
   */
  app.delete('/api/admin/shorts', { preHandler: requireAdmin }, async (req, reply) => {
    await saveShortsSettings({ paused: true, removing: true });
    await logAudit('shorts.remove_all', { userId: userIdOf(req), detail: { gb: Math.round(((await diskUse()).total / GB) * 10) / 10 }, req });
    shortsSwitched({ paused: true, removing: true });
    return reply.code(202).send({ ok: true, removing: true });
  });
}
