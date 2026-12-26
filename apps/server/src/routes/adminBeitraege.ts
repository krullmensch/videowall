import type { FastifyInstance } from 'fastify';
import {
  isStoryRenderId,
  normalizeAbspielDatum,
  normalizeAbspielWochentage,
  validateAbspielzeitraum,
  type AdminArchiveCleanupResult,
  type AdminDashboardResponse,
  type AdminPlayerStatusResponse,
  type Beitrag,
} from '@videowand/shared';
import type { AppContext } from '../app.js';
import type { BeitragMitAssets } from '../db/beitraegeRepo.js';
import { ADMIN_COOKIE_NAME, requireAdmin } from '../auth/guards.js';
import { openSseStream } from '../events/eventBus.js';
import { exportBeitragToArchive } from '../media/archiveExport.js';
import { purgeArchivedAndRejected } from '../media/cleanupService.js';
import { LIVE_ID, findLiveVideo, isLiveEligible, isPlayerOnline, playerStatusForClient, pruneLiveVideos } from '../media/liveVideos.js';
import { streamFileWithRange } from './mediaUtil.js';

const strip = ({ assets: _assets, ...beitrag }: BeitragMitAssets): Beitrag => beitrag;
const NOT_FOUND = { error: 'Beitrag nicht gefunden.' };

const CHANGED_MEANWHILE = { error: 'Der Beitrag wurde zwischenzeitlich geändert. Bitte Ansicht aktualisieren und erneut prüfen.' };
const MAX_ABLEHNUNGSGRUND = 500;

type AbspielPatch = { abspielVon?: string | null; abspielBis?: string | null; abspielWochentage?: number[] | null };

const scheduleKey = (b: Beitrag): string => JSON.stringify([b.abspielVon, b.abspielBis, b.abspielWochentage]);

/** Normalize the play dates and weekdays present in `body` and check the range that results together with the stored dates. */
function parseAbspielPatch(
  body: Record<string, unknown>,
  existing: Beitrag,
): { ok: true; patch: AbspielPatch } | { ok: false; error: string } {
  const patch: AbspielPatch = {};
  for (const key of ['abspielVon', 'abspielBis'] as const) {
    if (body[key] === undefined) continue;
    const result = normalizeAbspielDatum(body[key]);
    if (!result.ok) return { ok: false, error: result.error };
    patch[key] = result.value;
  }
  if (body.abspielWochentage !== undefined) {
    const result = normalizeAbspielWochentage(body.abspielWochentage);
    if (!result.ok) return { ok: false, error: result.error };
    patch.abspielWochentage = result.value;
  }
  const nextVon = patch.abspielVon !== undefined ? patch.abspielVon : existing.abspielVon ?? null;
  const nextBis = patch.abspielBis !== undefined ? patch.abspielBis : existing.abspielBis ?? null;
  const range = validateAbspielzeitraum(nextVon, nextBis);
  return range.valid ? { ok: true, patch } : { ok: false, error: range.error };
}

function removeFile(ctx: AppContext, path: string): void {
  try { ctx.storage.deleteFile(path); } catch { /* already missing */ }
}

export function registerAdminBeitraege(app: FastifyInstance, ctx: AppContext): void {
  const preHandler = requireAdmin(ctx.sessions);

  const detach = (id: string): void => {
    ctx.queue.remove(id);
    if (ctx.einstellungen.get().notfallBeitragId === id) ctx.einstellungen.update({ notfallBeitragId: null });
  };

  const notify = (id: string): void => {
    ctx.events.emitAdmin('dashboard');
    ctx.events.emitBeitrag(id);
  };

  app.get('/api/admin/events', { preHandler }, async (request, reply) => {
    let unsubscribe = (): void => {};
    const token = request.cookies[ADMIN_COOKIE_NAME]!;
    const stream = openSseStream(request, reply, () => unsubscribe(), () => ctx.sessions.isValid(token));
    unsubscribe = ctx.events.subscribeAdmin((scope) => stream.sendEvent('update', { scope }), () => stream.close(), token);
    return reply;
  });

  app.get('/api/admin/dashboard', { preHandler }, async (): Promise<AdminDashboardResponse> => {
    const playerStatus = playerStatusForClient(ctx);
    const online = isPlayerOnline(ctx, playerStatus);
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
      kalibrierungAktiv: ctx.queue.getCalibrationActive(),
      archiveConfigured: Boolean(ctx.archiveRoot),
    };
  });

  app.get('/api/admin/player/preview', { preHandler }, async (_request, reply) => {
    const preview = ctx.storage.readPreview('__player_live__');
    if (!preview) return reply.code(404).send({ error: 'Vorschau nicht gefunden.' });
    return reply.code(200).header('Content-Type', preview.mimeType).header('Cache-Control', 'no-store').send(preview.data);
  });

  app.get('/api/admin/player/status', { preHandler }, async (): Promise<AdminPlayerStatusResponse> => {
    const status = playerStatusForClient(ctx);
    const { laufzeitbalken, bezelPx } = ctx.einstellungen.get();
    return { status, online: isPlayerOnline(ctx, status), laufzeitbalken, bezelPx };
  });

  app.get('/api/admin/live-videos/:id', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!LIVE_ID.test(id)) return reply.code(400).send({ error: 'id ungültig.' });
    // Checked on every request: a removed or blocked item is never served, whichever path removed it.
    const video = isLiveEligible(ctx, id) ? findLiveVideo(ctx, id) : null;
    if (!video) return reply.code(404).send({ error: 'Datei nicht gefunden.' });
    return streamFileWithRange(video.path, 'video/mp4', request, reply, { cacheControl: 'private' });
  });

  app.patch('/api/admin/beitraege/:id', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    const abspiel = parseAbspielPatch((request.body ?? {}) as Record<string, unknown>, existing);
    if (!abspiel.ok) return reply.code(400).send({ error: abspiel.error });
    const updated = ctx.beitraege.updateDraft(id, abspiel.patch);
    if (!updated) return reply.code(404).send(NOT_FOUND);
    if (scheduleKey(updated) !== scheduleKey(existing) && ctx.queue.list().includes(id)) ctx.queue.bumpRevision();
    notify(id);
    return { beitrag: strip(updated) };
  });

  app.post('/api/admin/archiv/cleanup', { preHandler }, async (): Promise<AdminArchiveCleanupResult> => {
    const result = await purgeArchivedAndRejected(ctx);
    ctx.events.emitAdmin('dashboard');
    return result;
  });

  app.post('/api/admin/beitraege/:id/freigeben', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    if (existing.status !== 'eingereicht') return reply.code(409).send({ error: 'Beitrag ist nicht eingereicht.' });
    // Guards against approving a version the admin has not seen; older clients send no body.
    const body = (request.body ?? {}) as Record<string, unknown>;
    const { expectedUpdatedAt } = body;
    if (expectedUpdatedAt !== undefined) {
      if (typeof expectedUpdatedAt !== 'string') return reply.code(400).send({ error: 'expectedUpdatedAt muss ein Text sein.' });
      if (existing.aktualisiertAm !== expectedUpdatedAt) return reply.code(409).send(CHANGED_MEANWHILE);
    }
    let patch: AbspielPatch = {};
    if (body.abspielVon !== undefined || body.abspielBis !== undefined || body.abspielWochentage !== undefined) {
      const abspiel = parseAbspielPatch(body, existing);
      if (!abspiel.ok) return reply.code(400).send({ error: abspiel.error });
      patch = abspiel.patch;
    }
    const updated = ctx.db.transaction(() => {
      ctx.beitraege.updateDraft(id, patch);
      ctx.beitraege.setStatus(id, 'freigegeben');
      return ctx.beitraege.setRenderState(id, { renderStatus: 'geplant', renderFehler: null, renderFortschritt: 0 });
    })();
    notify(id);
    return { beitrag: strip(updated!) };
  });

  app.post('/api/admin/beitraege/:id/ablehnen', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    const { grund, expectedUpdatedAt } = (request.body ?? {}) as { grund?: unknown; expectedUpdatedAt?: unknown };
    if (grund !== undefined && grund !== null && typeof grund !== 'string') {
      return reply.code(400).send({ error: 'grund muss ein Text oder null sein.' });
    }
    const ablehnungsgrund = grund?.trim() || null;
    if (ablehnungsgrund && ablehnungsgrund.length > MAX_ABLEHNUNGSGRUND) {
      return reply.code(400).send({ error: 'Ablehnungsgrund darf höchstens 500 Zeichen lang sein.' });
    }
    // Guards against rejecting a version the admin has not seen, or one another admin has already decided on.
    if (expectedUpdatedAt !== undefined) {
      if (typeof expectedUpdatedAt !== 'string') return reply.code(400).send({ error: 'expectedUpdatedAt muss ein Text sein.' });
      if (existing.status !== 'eingereicht') return reply.code(409).send({ error: 'Beitrag ist nicht mehr im Eingang.' });
      if (existing.aktualisiertAm !== expectedUpdatedAt) return reply.code(409).send(CHANGED_MEANWHILE);
    }
    detach(id);
    const beitrag = strip(ctx.beitraege.setStatus(id, 'abgelehnt', { ablehnungsgrund })!);
    pruneLiveVideos(ctx);
    notify(id);
    return { beitrag };
  });

  app.post('/api/admin/beitraege/:id/wiederherstellen', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    if (existing.status !== 'abgelehnt') return reply.code(409).send({ error: 'Beitrag ist nicht abgelehnt.' });
    // The cleanup deletes the media of aged rejected contributions but keeps the row.
    if (existing.timeline.clips.length > 0 && existing.assets.length === 0) {
      return reply.code(409).send({ error: 'Die Mediendateien wurden bereits bereinigt.' });
    }
    const beitrag = strip(ctx.beitraege.setStatus(id, 'eingereicht', { preserveEingereichtAm: true })!);
    notify(id);
    return { beitrag };
  });

  app.post('/api/admin/beitraege/neu-rendern', { preHandler }, async () => {
    const count = ctx.beitraege.replanAllApproved();
    ctx.events.emitAdmin('dashboard');
    ctx.events.emitAllBeitraege();
    return { count };
  });

  app.post('/api/admin/beitraege/:id/sofort-rendern', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    if (existing.status !== 'freigegeben') return reply.code(409).send({ error: 'Beitrag ist nicht freigegeben.' });
    ctx.beitraege.markSofortRendern(id, true);
    const updated = ctx.beitraege.setRenderState(id, { renderStatus: 'geplant', renderFehler: null, renderFortschritt: 0 });
    notify(id);
    return { beitrag: strip(updated!) };
  });

  app.post('/api/admin/beitraege/:id/archivieren', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    const body = (request.body ?? {}) as { ohneVideo?: unknown };
    if (body.ohneVideo !== undefined && typeof body.ohneVideo !== 'boolean') {
      return reply.code(400).send({ error: 'ohneVideo muss ein Boolean sein.' });
    }
    if (existing.archivStatus === 'exportiert') return reply.code(409).send({ error: 'Beitrag ist bereits exportiert.' });
    const ohneVideo = body.ohneVideo === true;
    // A queued Beitrag has a finished render on the Mac, even while it is re-planned or re-rendering.
    const hatRender = existing.renderStatus === 'fertig' || ctx.queue.list().includes(id);
    detach(id);
    ctx.beitraege.setStatus(id, 'archiviert');
    pruneLiveVideos(ctx);
    if (ctx.archiveRoot) {
      if (hatRender && !ohneVideo && !ctx.beitraege.getRenderedPath(id)) {
        ctx.beitraege.setArchiveState(id, { archivStatus: 'warte_auf_video', archivFehler: null });
      } else {
        await exportBeitragToArchive(ctx, id, { allowWithoutVideo: true });
      }
    }
    notify(id);
    return { beitrag: strip(ctx.beitraege.findById(id)!) };
  });

  app.post('/api/admin/beitraege/:id/archiv-export', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    if (existing.status !== 'archiviert') return reply.code(409).send({ error: 'Beitrag ist nicht archiviert.' });
    if (!ctx.archiveRoot) return reply.code(400).send({ error: 'Archiv-Verzeichnis ist nicht konfiguriert.' });
    const body = (request.body ?? {}) as { ohneVideo?: unknown };
    if (body.ohneVideo !== undefined && typeof body.ohneVideo !== 'boolean') {
      return reply.code(400).send({ error: 'ohneVideo muss ein Boolean sein.' });
    }
    const ohneVideo = body.ohneVideo === true;
    const erwartetVideo = existing.renderStatus === 'fertig' || existing.archivStatus === 'warte_auf_video';
    if (ohneVideo || !erwartetVideo || ctx.beitraege.getRenderedPath(id)) {
      await exportBeitragToArchive(ctx, id, { allowWithoutVideo: true });
    } else {
      ctx.beitraege.setArchiveState(id, { archivStatus: 'warte_auf_video', archivFehler: null });
    }
    notify(id);
    return { beitrag: strip(ctx.beitraege.findById(id)!) };
  });

  app.delete('/api/admin/beitraege/:id', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    detach(id);
    for (const a of existing.assets) {
      removeFile(ctx, a.pfad);
      ctx.videoPreviews.cancelAndDelete(a.id);
    }
    const preview = ctx.storage.findPreview(id);
    if (preview) removeFile(ctx, preview.path);
    const renderedPath = ctx.beitraege.getRenderedPath(id);
    if (renderedPath) removeFile(ctx, renderedPath);
    ctx.beitraege.deleteById(id);
    pruneLiveVideos(ctx);
    notify(id);
    return { ok: true };
  });
}
