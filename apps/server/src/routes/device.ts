import { createReadStream, existsSync, statSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import {
  buildInterleavedPlaylist,
  buildStoryRenderId,
  type Beitrag,
  type DeviceHeartbeatRequest,
  type DeviceInstagramRenderStatusRequest,
  type DeviceInstagramStoryRenderJob,
  type DevicePlaylistResponse,
  type DeviceRenderJobResponse,
  type DeviceRenderStatusRequest,
} from '@videowand/shared';
import type { AppContext } from '../app.js';
import type { BeitragMitAssets } from '../db/beitraegeRepo.js';
import type { InstagramStoryRenderJob } from '../db/instagramRepo.js';
import { requireDevice } from '../auth/guards.js';
import { decodePreview, isWithinRenderWindow, parseRange, streamAsset } from './mediaUtil.js';

const strip = ({ assets: _assets, ...beitrag }: BeitragMitAssets): Beitrag => beitrag;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const BODY_LIMIT = 4 * 1024 * 1024; // 2 MB image as base64 plus JSON overhead
const LIVE = '__player_live__';
/** A story in `laeuft` without any progress ping for this long is considered abandoned and re-queued. */
const STALE_RENDER_TIMEOUT_MS = 5 * 60_000;

/**
 * Expire stories whose 24 h lifetime has elapsed, delete their files and bump the playlist revision
 * when one of them was visible on the wall. Called before every read that depends on story state.
 */
function expireElapsedStories(ctx: AppContext): void {
  const expired = ctx.instagram.expireElapsedStories(ctx.now().toISOString());
  if (expired.length === 0) return;
  const remove = (path: string): void => {
    try { ctx.storage.deleteFile(path); } catch { /* already missing or not removable: best effort */ }
  };
  for (const info of expired) {
    if (info.localMediaPath) remove(info.localMediaPath);
    for (const previewId of new Set([`story_${info.id}`, info.activeRenderId])) {
      if (!previewId) continue;
      try {
        const preview = ctx.storage.findPreview(previewId);
        if (preview) remove(preview.path);
      } catch { /* invalid id: nothing to delete */ }
    }
  }
  if (expired.some((info) => info.hadActiveRender)) ctx.instagram.bumpPlaylistRevision();
}

function toStoryJob(job: InstagramStoryRenderJob, bezelPx: number, fps: number, minVideoDurationSec: number, imageDurationSec: number): DeviceInstagramStoryRenderJob {
  return {
    jobType: 'instagram_story',
    storyId: job.id,
    outputId: buildStoryRenderId(job.id, job.targetConfigHash),
    channelHandle: job.channelHandle,
    profileUrl: job.profileUrl,
    mediaType: job.mediaType,
    sourceKind: job.sourceKind,
    presetId: job.presetId,
    presetConfig: job.presetConfig,
    targetConfigHash: job.targetConfigHash,
    minVideoDurationSec,
    imageDurationSec,
    bezelPx,
    fps,
    expiresAt: job.expiresAt,
  };
}

export function registerDeviceRoutes(app: FastifyInstance, ctx: AppContext, deviceToken: string): void {
  const preHandler = requireDevice(deviceToken);

  app.get('/api/device/playlist', { preHandler }, async (): Promise<DevicePlaylistResponse> => {
    expireElapsedStories(ctx);
    const e = ctx.einstellungen.get();
    const p = ctx.queue.getPlaylistState();
    const ig = ctx.instagram.getSettings();
    const stories = ctx.instagram.listPlayableStoryRenderIds(ctx.now().toISOString());
    const items = buildInterleavedPlaylist(p.items, stories, ig.insertEveryNBeitraege, ig.storiesPerSlot);
    return { items, fallbackId: e.notfallBeitragId, playNow: p.playNow, revision: p.revision, rotations: e.drehungProMonitor, fps: e.fps };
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
    // Fresh stories always go first and ignore the night render window: they expire after 24 h.
    expireElapsedStories(ctx);
    // A worker that died/shut down mid-render leaves `laeuft` behind; hand such stories out again after the timeout.
    ctx.instagram.requeueStaleRunningStories(new Date(ctx.now().getTime() - STALE_RENDER_TIMEOUT_MS).toISOString());
    const storyJob = ctx.instagram.listPendingStoryRenderJobs()[0];
    if (storyJob) {
      const ig = ctx.instagram.getSettings();
      const response: DeviceRenderJobResponse = { job: toStoryJob(storyJob, e.bezelPx, e.fps, ig.minVideoDurationSec, ig.imageDurationSec) };
      return response;
    }
    const planned = ctx.beitraege.listByStatus('freigegeben')
      .filter((b) => b.renderStatus === 'geplant')
      .sort((a, b) => a.erstelltAm.localeCompare(b.erstelltAm));
    let pick = planned.find((b) => b.sofortRendern);
    if (!pick && isWithinRenderWindow(ctx.now(), e.renderFensterStart, e.renderFensterEnde)) pick = planned[0];
    if (!pick) return reply.code(204).send();
    const response: DeviceRenderJobResponse = {
      job: { jobType: 'beitrag', beitragId: pick.id, titel: pick.titel, einreicherName: pick.einreicherName, timeline: pick.timeline, assets: pick.assets, bezelPx: e.bezelPx, fps: e.fps },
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

  app.get('/api/device/instagram/stories/:storyId/media', { preHandler }, async (request, reply) => {
    const { storyId } = request.params as { storyId: string };
    const notFound = () => reply.code(404).send({ error: 'Datei nicht gefunden.' });
    const record = ctx.instagram.getStoryRecord(storyId);
    if (!record?.localMediaPath) return notFound();
    let resolved: string;
    try { resolved = ctx.storage.resolveInstagramPath(record.localMediaPath); } catch { return notFound(); }
    if (!existsSync(resolved)) return notFound();
    const size = statSync(resolved).size;
    reply.header('Accept-Ranges', 'bytes').header('Content-Type', record.mimeType ?? 'application/octet-stream');
    const rangeHeader = request.headers.range;
    if (rangeHeader) {
      const range = parseRange(rangeHeader, size);
      if (!range) return reply.code(416).header('Content-Range', `bytes */${size}`).send();
      return reply.code(206)
        .header('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
        .header('Content-Length', range.end - range.start + 1)
        .send(createReadStream(resolved, { start: range.start, end: range.end }));
    }
    return reply.code(200).header('Content-Length', size).send(createReadStream(resolved));
  });

  app.post('/api/device/instagram/render-jobs/:storyId/status', { preHandler, bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const { storyId } = request.params as { storyId: string };
    expireElapsedStories(ctx);
    const story = ctx.instagram.getStoryRecord(storyId);
    if (!story) return reply.code(404).send({ error: 'Story nicht gefunden.' });
    const body = (request.body ?? {}) as Partial<DeviceInstagramRenderStatusRequest>;
    if (body.status !== 'laeuft' && body.status !== 'fertig' && body.status !== 'fehler') return reply.code(400).send({ error: 'status ungültig.' });
    if (typeof body.configHash !== 'string' || body.configHash === '') return reply.code(400).send({ error: 'configHash ungültig.' });
    if (body.fortschritt !== undefined && !isNum(body.fortschritt)) return reply.code(400).send({ error: 'fortschritt ungültig.' });
    if (body.fehler !== undefined && typeof body.fehler !== 'string') return reply.code(400).send({ error: 'fehler ungültig.' });
    const configHash = body.configHash;
    /** The report concerns a render that is no longer current (re-planned, blocked, expired or already done). */
    const ignored = () => ({ story: ctx.instagram.getStoryById(storyId), ignored: true as const });

    if (body.status === 'fertig') {
      if (typeof body.outputId !== 'string' || body.outputId !== buildStoryRenderId(storyId, configHash)) {
        return reply.code(400).send({ error: 'outputId ungültig.' });
      }
      if (!isNum(body.dauer) || body.dauer <= 0) return reply.code(400).send({ error: 'dauer ungültig.' });
      let decoded: ReturnType<typeof decodePreview> = null;
      if (body.vorschauBildBase64 !== undefined) {
        decoded = decodePreview(body.vorschauBildBase64);
        if (!decoded) return reply.code(400).send({ error: 'Vorschaubild ungültig.' });
      }
      // Check before touching the preview file: a stale or blocked render must not overwrite the live preview.
      if (story.status !== 'active' || configHash !== story.targetConfigHash) return ignored();
      if (decoded) ctx.storage.writePreview(`story_${storyId}`, decoded.data, decoded.mimeType);
      const hasPreview = decoded !== null || ctx.storage.findPreview(`story_${storyId}`) !== null;
      const result = ctx.instagram.promoteRenderedStory(storyId, {
        outputId: body.outputId, configHash, dauer: body.dauer,
        vorschauBild: hasPreview ? `/api/admin/instagram/stories/${storyId}/preview` : '',
      });
      return result.promoted ? { story: result.story } : ignored();
    }

    // A late duplicate progress/error message must not turn a finished render of the same config back into `laeuft`.
    if (story.renderStatus === 'fertig' && configHash === story.renderedConfigHash) return ignored();
    const result = body.status === 'laeuft'
      ? ctx.instagram.setStoryRenderState(storyId, { renderStatus: 'laeuft', renderFortschritt: body.fortschritt ?? 0, renderFehler: null, expectedConfigHash: configHash })
      : ctx.instagram.setStoryRenderState(storyId, { renderStatus: 'fehler', renderFortschritt: null, renderFehler: body.fehler ?? 'Unbekannter Renderfehler', expectedConfigHash: configHash });
    return result.updated ? { story: result.story } : ignored();
  });

  app.get('/api/device/assets/:assetId', { preHandler }, async (request, reply) => {
    const { assetId } = request.params as { assetId: string };
    return streamAsset(ctx, assetId, request, reply);
  });
}
