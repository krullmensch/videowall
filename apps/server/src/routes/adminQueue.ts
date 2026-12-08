import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { requireAdmin } from '../auth/guards.js';

export function registerAdminQueue(app: FastifyInstance, ctx: AppContext): void {
  const preHandler = requireAdmin(ctx.sessions);

  app.put('/api/admin/queue', { preHandler }, async (request, reply) => {
    const ids = ((request.body ?? {}) as { beitragIds?: unknown }).beitragIds;
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) {
      return reply.code(400).send({ error: 'beitragIds muss eine Liste von Texten sein.' });
    }
    if (new Set(ids).size !== ids.length) return reply.code(400).send({ error: 'Doppelte Einträge.' });
    for (const id of ids as string[]) {
      const b = ctx.beitraege.findById(id);
      if (!b || b.status !== 'freigegeben' || b.renderStatus !== 'fertig') {
        return reply.code(400).send({ error: `Beitrag ${id} ist nicht freigegeben und fertig gerendert.` });
      }
    }
    ctx.queue.replaceOrder(ids as string[]);
    return { playlist: ctx.queue.getPlaylistState() };
  });

  app.post('/api/admin/queue/play-now', { preHandler }, async (request, reply) => {
    const id = ((request.body ?? {}) as { beitragId?: unknown }).beitragId;
    if (typeof id !== 'string' || !ctx.queue.list().includes(id)) {
      return reply.code(400).send({ error: 'Beitrag ist nicht in der Warteschlange.' });
    }
    ctx.queue.setPlayNow(id);
    return { playlist: ctx.queue.getPlaylistState() };
  });

  app.delete('/api/admin/queue/:beitragId', { preHandler }, async (request) => {
    const { beitragId } = request.params as { beitragId: string };
    ctx.queue.remove(beitragId);
    return { playlist: ctx.queue.getPlaylistState() };
  });
}
