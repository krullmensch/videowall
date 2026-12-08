import type { FastifyInstance } from 'fastify';
import type { Beitrag, DeviceHeartbeatRequest, DevicePlaylistResponse, DeviceRenderJobResponse, DeviceRenderStatusRequest } from '@videowand/shared';
import type { AppContext } from '../app.js';
import type { BeitragMitAssets } from '../db/beitraegeRepo.js';
import { requireDevice } from '../auth/guards.js';
import { decodePreview, isWithinRenderWindow, streamAsset } from './mediaUtil.js';

const strip = ({ assets: _assets, ...beitrag }: BeitragMitAssets): Beitrag => beitrag;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const BODY_LIMIT = 4 * 1024 * 1024; // 2 MB image as base64 plus JSON overhead
const LIVE = '__player_live__';

export function registerDeviceRoutes(app: FastifyInstance, ctx: AppContext, deviceToken: string): void {
  const preHandler = requireDevice(deviceToken);

  app.get('/api/device/playlist', { preHandler }, async (): Promise<DevicePlaylistResponse> => {
    const e = ctx.einstellungen.get();
    const p = ctx.queue.getPlaylistState();
    return { items: p.items, fallbackId: e.notfallBeitragId, playNow: p.playNow, revision: p.revision, rotations: e.drehungProMonitor, fps: e.fps };
  });

  app.post('/api/device/heartbeat', { preHandler, bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const body = (request.body ?? {}) as Partial<DeviceHeartbeatRequest>;
    if (body.currentBeitragId !== null && typeof body.currentBeitragId !== 'string') return reply.code(400).send({ error: 'currentBeitragId ungültig.' });
    if (!isNum(body.positionSeconds) || body.positionSeconds < 0) return reply.code(400).send({ error: 'positionSeconds ungültig.' });
    if (typeof body.ndiActive !== 'boolean') return reply.code(400).send({ error: 'ndiActive ungültig.' });
    if (!isNum(body.diskUsedBytes) || body.diskUsedBytes < 0) return reply.code(400).send({ error: 'diskUsedBytes ungültig.' });
    if (!isNum(body.diskFreeBytes) || body.diskFreeBytes < 0) return reply.code(400).send({ error: 'diskFreeBytes ungültig.' });
    let hasPreviewImage: boolean;
    if (body.previewImageBase64 !== undefined) {
      const decoded = decodePreview(body.previewImageBase64);
      if (!decoded) return reply.code(400).send({ error: 'Vorschaubild ungültig.' });
      ctx.storage.writePreview(LIVE, decoded.data, decoded.mimeType);
      hasPreviewImage = true;
    } else {
      hasPreviewImage = Boolean(ctx.storage.findPreview(LIVE));
    }
    const status = ctx.playerStatus.saveHeartbeat({
      currentBeitragId: body.currentBeitragId ?? null, positionSeconds: body.positionSeconds, ndiActive: body.ndiActive,
      diskUsedBytes: body.diskUsedBytes, diskFreeBytes: body.diskFreeBytes, hasPreviewImage,
    });
    return { status };
  });

  app.get('/api/device/render-jobs/next', { preHandler }, async (_request, reply) => {
    const e = ctx.einstellungen.get();
    const planned = ctx.beitraege.listByStatus('freigegeben')
      .filter((b) => b.renderStatus === 'geplant')
      .sort((a, b) => a.erstelltAm.localeCompare(b.erstelltAm));
    let pick = planned.find((b) => b.sofortRendern);
    if (!pick && isWithinRenderWindow(ctx.now(), e.renderFensterStart, e.renderFensterEnde)) pick = planned[0];
    if (!pick) return reply.code(204).send();
    const response: DeviceRenderJobResponse = {
      job: { beitragId: pick.id, titel: pick.titel, einreicherName: pick.einreicherName, timeline: pick.timeline, assets: pick.assets, bezelPx: e.bezelPx, fps: e.fps },
    };
    return response;
  });

  app.post('/api/device/render-jobs/:beitragId/status', { preHandler, bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const { beitragId } = request.params as { beitragId: string };
    const existing = ctx.beitraege.findById(beitragId);
    if (!existing) return reply.code(404).send({ error: 'Beitrag nicht gefunden.' });
    const body = (request.body ?? {}) as Partial<DeviceRenderStatusRequest>;
    if (body.status !== 'laeuft' && body.status !== 'fertig' && body.status !== 'fehler') return reply.code(400).send({ error: 'status ungültig.' });
    if (body.fortschritt !== undefined && !isNum(body.fortschritt)) return reply.code(400).send({ error: 'fortschritt ungültig.' });
    if (body.fehler !== undefined && typeof body.fehler !== 'string') return reply.code(400).send({ error: 'fehler ungültig.' });
    let vorschauBild: string | undefined;
    if (body.vorschauBildBase64 !== undefined) {
      const decoded = decodePreview(body.vorschauBildBase64);
      if (!decoded) return reply.code(400).send({ error: 'Vorschaubild ungültig.' });
      ctx.storage.writePreview(beitragId, decoded.data, decoded.mimeType);
      vorschauBild = `/api/beitraege/${beitragId}/preview`;
    }
    if (body.status === 'laeuft') {
      ctx.beitraege.setRenderState(beitragId, { renderStatus: 'laeuft', renderFortschritt: body.fortschritt ?? 0, renderFehler: null, vorschauBild });
    } else if (body.status === 'fehler') {
      ctx.beitraege.setRenderState(beitragId, { renderStatus: 'fehler', renderFehler: body.fehler ?? 'Unbekannter Renderfehler', vorschauBild });
      ctx.beitraege.markSofortRendern(beitragId, false);
    } else {
      ctx.beitraege.setRenderState(beitragId, {
        renderStatus: 'fertig', renderFortschritt: 100, renderFehler: null, vorschauBild,
        ...(isNum(body.dauer) && body.dauer > 0 ? { dauer: body.dauer } : {}),
      });
      ctx.beitraege.markSofortRendern(beitragId, false);
      if (existing.status === 'freigegeben') ctx.queue.appendIfAbsent(beitragId);
    }
    return { beitrag: strip(ctx.beitraege.findById(beitragId)!) };
  });

  app.get('/api/device/assets/:assetId', { preHandler }, async (request, reply) => {
    const { assetId } = request.params as { assetId: string };
    return streamAsset(ctx, assetId, request, reply);
  });
}
