import type { FastifyInstance } from 'fastify';
import { isStoryRenderId, type AdminDashboardResponse, type Beitrag } from '@videowand/shared';
import type { AppContext } from '../app.js';
import type { BeitragMitAssets } from '../db/beitraegeRepo.js';
import { requireAdmin } from '../auth/guards.js';

const strip = ({ assets: _assets, ...beitrag }: BeitragMitAssets): Beitrag => beitrag;
const NOT_FOUND = { error: 'Beitrag nicht gefunden.' };

function removeFile(ctx: AppContext, path: string): void {
  try { ctx.storage.deleteFile(path); } catch { /* already missing */ }
}

export function registerAdminBeitraege(app: FastifyInstance, ctx: AppContext): void {
  const preHandler = requireAdmin(ctx.sessions);

  const detach = (id: string): void => {
    ctx.queue.remove(id);
    if (ctx.einstellungen.get().notfallBeitragId === id) ctx.einstellungen.update({ notfallBeitragId: null });
  };

  app.get('/api/admin/dashboard', { preHandler }, async (): Promise<AdminDashboardResponse> => {
    const playerStatus = ctx.playerStatus.get();
    const online = Boolean(playerStatus && (ctx.now().getTime() - new Date(playerStatus.updatedAt).getTime()) <= 90_000);
    const currentId = playerStatus?.currentBeitragId ?? null;
    const current = currentId ? ctx.beitraege.findById(currentId) : null;
    const currentStory = currentId && isStoryRenderId(currentId) ? ctx.instagram.findByActiveRenderId(currentId) : null;
    const queue: AdminDashboardResponse['queue'] = [];
    for (const id of ctx.queue.list()) {
      const b = ctx.beitraege.findById(id);
      if (b) queue.push({ position: queue.length, beitrag: strip(b) });
    }
    return {
      jetztLaeuft: {
        playerStatus,
        aktuellerBeitrag: current ? strip(current) : null,
        aktuelleStory: currentStory && currentId
          ? { storyId: currentStory.id, renderId: currentId, channelHandle: currentStory.channelHandle, dauer: currentStory.renderedDauer ?? 0 }
          : null,
        online,
      },
      eingang: ctx.beitraege.listByStatus('eingereicht').map((b) => ({ beitrag: strip(b), assets: b.assets })),
      queue,
      renderListe: ctx.beitraege.listByStatus('freigegeben').map(strip),
      archivierte: ctx.beitraege.listByStatus('archiviert').map(strip),
      abgelehnte: ctx.beitraege.listByStatus('abgelehnt').map(strip),
      einstellungen: ctx.einstellungen.get(),
      speicher: {
        serverBytes: ctx.storage.measureUsedBytes(),
        macUsedBytes: playerStatus?.diskUsedBytes ?? null,
        macFreeBytes: playerStatus?.diskFreeBytes ?? null,
      },
    };
  });

  app.get('/api/admin/player/preview', { preHandler }, async (_request, reply) => {
    const preview = ctx.storage.readPreview('__player_live__');
    if (!preview) return reply.code(404).send({ error: 'Vorschau nicht gefunden.' });
    return reply.code(200).header('Content-Type', preview.mimeType).header('Cache-Control', 'no-store').send(preview.data);
  });

  app.post('/api/admin/beitraege/:id/freigeben', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    if (existing.status !== 'eingereicht') return reply.code(409).send({ error: 'Beitrag ist nicht eingereicht.' });
    ctx.beitraege.setStatus(id, 'freigegeben');
    const updated = ctx.beitraege.setRenderState(id, { renderStatus: 'geplant', renderFehler: null, renderFortschritt: 0 });
    return { beitrag: strip(updated!) };
  });

  app.post('/api/admin/beitraege/:id/ablehnen', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!ctx.beitraege.findById(id)) return reply.code(404).send(NOT_FOUND);
    detach(id);
    return { beitrag: strip(ctx.beitraege.setStatus(id, 'abgelehnt')!) };
  });

  app.post('/api/admin/beitraege/:id/sofort-rendern', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    if (existing.status !== 'freigegeben') return reply.code(409).send({ error: 'Beitrag ist nicht freigegeben.' });
    ctx.beitraege.markSofortRendern(id, true);
    const updated = ctx.beitraege.setRenderState(id, { renderStatus: 'geplant', renderFehler: null, renderFortschritt: 0 });
    return { beitrag: strip(updated!) };
  });

  app.post('/api/admin/beitraege/:id/archivieren', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!ctx.beitraege.findById(id)) return reply.code(404).send(NOT_FOUND);
    detach(id);
    return { beitrag: strip(ctx.beitraege.setStatus(id, 'archiviert')!) };
  });

  app.delete('/api/admin/beitraege/:id', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    detach(id);
    for (const a of existing.assets) removeFile(ctx, a.pfad);
    const preview = ctx.storage.findPreview(id);
    if (preview) removeFile(ctx, preview.path);
    ctx.beitraege.deleteById(id);
    return { ok: true };
  });
}
