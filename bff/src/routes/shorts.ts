// Shorts: the groups that decide what is collected, and the server's limits on them. Registered only while SHORTS is on
// (server.ts), so without it every address here is unknown.
//
// ⚠️ Nothing answered here may be kept by a cache on the way: a group can turn private, or go, between two requests.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import { actsAsAdmin, authenticate, requireAdmin, roleOf, userIdOf } from '../lib/auth';
import { logAudit } from '../lib/audit';
import { one, q } from '../lib/db';
import { freeBytes } from '../lib/downloader';
import { mayUseShorts, type Viewer } from '../lib/shorts/access';
import {
  clearGroup, deleteGroup, duplicateGroup, followGroup, groupPatchBody, groupViews, GroupRefused, newGroupBody, refreshGroup, saveGroup,
} from '../lib/shorts/groups';
import { diskUse } from '../lib/shorts/storage';
import { ensureShortsLibrary, GB, saveShortsSettings, shortsSettings } from '../lib/shorts/store';
import { kickShorts, serverWait } from '../lib/shorts/worker';
import { viewCtxFor } from '../lib/visibility';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = { error: 'not_found' } as const;

const settingsBody = z.object({
  paused: z.boolean(),
  maxGb: z.number().int().min(1).max(100_000),
  memberGb: z.number().int().min(1).max(100_000),
  memberGroups: z.number().int().min(0).max(100),
  perDay: z.number().int().min(1).max(10_000),
}).partial().strict();

export default async function shortsRoutes(app: FastifyInstance) {
  // server.ts registers the limiter at the root; a test that mounts this plugin bare gets it here (comments.ts's way).
  if (!app.hasDecorator('createRateLimit')) await app.register(rateLimit, { global: false });
  app.addHook('preHandler', authenticate);
  app.addHook('preHandler', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await viewCtxFor(userIdOf(req), roleOf(req));
    (req as any).viewCtx = ctx;
    (req as any).shortsViewer = { userId: userIdOf(req), admin: actsAsAdmin(req), ctx } satisfies Viewer;
    if (!mayUseShorts(ctx)) return reply.code(403).send({ error: 'forbidden', message: 'Your account has no access to Shorts.' });
  });
  const viewer = (req: FastifyRequest): Viewer => (req as any).shortsViewer as Viewer;
  const idOf = (req: FastifyRequest): string | null => {
    const { id } = req.params as { id: string };
    return UUID.test(id) ? id : null;
  };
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

  app.get('/api/shorts/groups', async (req) => ({ content: await groupViews(viewer(req)) }));

  app.get('/api/shorts/groups/:id', async (req, reply) => {
    const id = idOf(req);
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
    const id = idOf(req);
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
    const id = idOf(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    try {
      const g = await deleteGroup(id, viewer(req));
      if (g.visibility === 'public') await logAudit('shorts.group_delete', { userId: userIdOf(req), detail: { group: id, name: g.name }, req });
      return { ok: true };
    } catch (e) { return refused(reply, e); }
  });

  app.post('/api/shorts/groups/:id/duplicate', perAccount('save', 30), async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    const b = z.object({ name: newGroupBody.shape.name.optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    try {
      const v = viewer(req);
      return reply.code(201).send(await answer(await duplicateGroup(id, b.data.name, v), v));
    } catch (e) { return refused(reply, e); }
  });

  app.post('/api/shorts/groups/:id/refresh', perAccount('refresh', 10), async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    try {
      await refreshGroup(id, viewer(req));
      return { ok: true };
    } catch (e) { return refused(reply, e); }
  });

  app.post('/api/shorts/groups/:id/clear', perAccount('save', 30), async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(404).send(NOT_FOUND);
    try {
      return { ok: true, released: await clearGroup(id, viewer(req)) };
    } catch (e) { return refused(reply, e); }
  });

  app.put('/api/shorts/groups/:id/follow', async (req, reply) => {
    const id = idOf(req);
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
    kickShorts();
    return { settings: (({ removing: _r, ...s }) => s)(await shortsSettings()) };
  });

  /**
   * Remove everything Shorts has collected, for everyone, and stop collecting. In the background: GET says how far it is.
   * What to do before going back to a release that does not know Shorts, which would show its library to everybody.
   */
  app.delete('/api/admin/shorts', { preHandler: requireAdmin }, async (req, reply) => {
    await saveShortsSettings({ paused: true, removing: true });
    await logAudit('shorts.remove_all', { userId: userIdOf(req), detail: { gb: Math.round(((await diskUse()).total / GB) * 10) / 10 }, req });
    kickShorts();
    return reply.code(202).send({ ok: true, removing: true });
  });
}
