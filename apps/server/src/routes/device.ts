import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import {
  MAX_UPLOAD_BYTES,
  buildInterleavedPlaylist,
  buildStoryRenderId,
  isScheduledForDate,
  localIsoDate,
  type Beitrag,
  type DeviceArchiveUploadJobResponse,
  type DeviceHeartbeatRequest,
  type DeviceInstagramRenderStatusRequest,
  type DeviceInstagramStoryRenderJob,
  type DeviceLiveVideosResponse,
  type DevicePlaylistResponse,
  type DeviceRenderJobResponse,
  type DeviceRenderJobSummaryItem,
  type DeviceRenderJobsSummaryResponse,
  type DeviceRenderStatusRequest,
} from '@videowand/shared';
import type { AppContext } from '../app.js';
import type { BeitragMitAssets } from '../db/beitraegeRepo.js';
import type { InstagramStoryRenderJob } from '../db/instagramRepo.js';
import { requireDevice } from '../auth/guards.js';
import { exportBeitragToArchive } from '../media/archiveExport.js';
import { LIVE_ID, LIVE_VERSION, LiveUploadTooLargeError, isLiveEligible, listLiveVideos, playerStatusForClient, pruneLiveVideos, storeLiveVideo } from '../media/liveVideos.js';
import { decodePreview, isWithinRenderWindow, parseRange, streamAsset } from './mediaUtil.js';

class PayloadTooLargeError extends Error {
  statusCode = 413;
}

const strip = ({ assets: _assets, ...beitrag }: BeitragMitAssets): Beitrag => beitrag;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const BODY_LIMIT = 4 * 1024 * 1024; // 2 MB image as base64 plus JSON overhead
const LIVE = '__player_live__';
/** A story in `laeuft` without any progress ping for this long is considered abandoned and re-queued. */
const STALE_RENDER_TIMEOUT_MS = 5 * 60_000;

/**
 * Expire stories whose 24 h lifetime has elapsed, delete their files and bump the playlist revision
 * when one of them was visible on the wall. Called before every read that depends on story state.
 * Returns whether any story expired.
 */
function expireElapsedStories(ctx: AppContext): boolean {
  const expired = ctx.instagram.expireElapsedStories(ctx.now().toISOString());
  if (expired.length === 0) return false;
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
  pruneLiveVideos(ctx);
  return true;
}

function expireAndNotify(ctx: AppContext): void {
  if (expireElapsedStories(ctx)) ctx.events.emitAdmin('all');
}

/** Expire elapsed stories and re-queue renders of a worker that died or shut down mid-render. */
function refreshRenderState(ctx: AppContext): void {
  const expired = expireElapsedStories(ctx);
  // Such a worker leaves `laeuft` behind; hand those jobs out again after the timeout.
  const staleCutoff = new Date(ctx.now().getTime() - STALE_RENDER_TIMEOUT_MS).toISOString();
  const stories = ctx.instagram.requeueStaleRunningStories(staleCutoff);
  const beitraege = ctx.beitraege.requeueStaleRunningBeitraege(staleCutoff);
  if (expired || stories > 0 || beitraege > 0) ctx.events.emitAdmin('all');
  if (beitraege > 0) ctx.events.emitAllBeitraege();
}

/** Running first, then stories before contributions, urgent ones first, then oldest. */
function compareQueued(a: DeviceRenderJobSummaryItem, b: DeviceRenderJobSummaryItem): number {
  return Number(b.status === 'laeuft') - Number(a.status === 'laeuft')
    || Number(b.jobType === 'instagram_story') - Number(a.jobType === 'instagram_story')
    || Number(b.sofortRendern ?? false) - Number(a.sofortRendern ?? false)
    || (a.erstelltAm ?? '').localeCompare(b.erstelltAm ?? '');
}

function summarizeRenderJobs(ctx: AppContext): Pick<DeviceRenderJobsSummaryResponse, 'queued' | 'failed'> {
  const queued: DeviceRenderJobSummaryItem[] = [];
  const failed: DeviceRenderJobSummaryItem[] = [];
  const add = (item: DeviceRenderJobSummaryItem): void => { (item.status === 'fehler' ? failed : queued).push(item); };
  for (const b of ctx.beitraege.listByStatus('freigegeben')) {
    const status = b.renderStatus;
    if (status !== 'geplant' && status !== 'laeuft' && status !== 'fehler') continue;
    add({
      id: b.id, jobType: 'beitrag', title: b.titel || b.id, status, sofortRendern: Boolean(b.sofortRendern),
      fortschritt: b.renderFortschritt ?? 0, fehler: b.renderFehler ?? null, erstelltAm: b.erstelltAm,
    });
  }
  for (const s of ctx.instagram.listStories(false)) {
    const status = s.renderStatus;
    if (s.status !== 'active' || (status !== 'geplant' && status !== 'laeuft' && status !== 'fehler')) continue;
    add({
      id: s.id, jobType: 'instagram_story', title: `@${s.channelHandle}`, status,
      fortschritt: s.renderFortschritt ?? 0, fehler: s.renderFehler ?? null, erstelltAm: s.createdAt,
    });
  }
  queued.sort(compareQueued);
  return { queued, failed };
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
    expireAndNotify(ctx);
    const e = ctx.einstellungen.get();
    const p = ctx.queue.getPlaylistState();
    const ig = ctx.instagram.getSettings();
    const stories = ctx.instagram.listPlayableStoryRenderIds(ctx.now().toISOString());
    const todayIso = localIsoDate(ctx.now());
    const activeQueueIds: string[] = [];
    // Queued but not playable today: the Mac must keep these renders, it would delete them as orphans.
    const keepMediaIds: string[] = [];
    for (const id of p.items) {
      const b = ctx.beitraege.findById(id);
      if (!b) continue;
      (isScheduledForDate(b.abspielVon, b.abspielBis, b.abspielWochentage, todayIso) ? activeQueueIds : keepMediaIds).push(id);
    }
    const revision = ctx.queue.syncActiveItemsRevision(activeQueueIds);
    const items = buildInterleavedPlaylist(activeQueueIds, stories, ig.insertEveryNBeitraege, ig.storiesPerSlot);
    return {
      items,
      fallbackId: e.notfallBeitragId,
      playNow: p.playNow !== null && activeQueueIds.includes(p.playNow) ? p.playNow : null,
      playNowRevision: ctx.queue.getPlayNowRevision(),
      revision,
      rotations: e.drehungProMonitor,
      fps: e.fps,
      calibration: { active: ctx.queue.getCalibrationActive(), bezelPx: e.bezelPx },
      keepArchiveIds: ctx.beitraege.listPendingArchiveUploads(),
      keepMediaIds,
      laufzeitbalken: e.laufzeitbalken,
    };
  });

  // The only setting a device may change (switch in the mac-app).
  app.put('/api/device/laufzeitbalken', { preHandler }, async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (typeof body.aktiv !== 'boolean' || Object.keys(body).length !== 1) {
      return reply.code(400).send({ error: 'Erwartet wird genau { aktiv: boolean }.' });
    }
    const aktiv = ctx.einstellungen.update({ laufzeitbalken: body.aktiv }).laufzeitbalken;
    ctx.events.emitAdmin('dashboard');
    return { aktiv };
  });

  app.post('/api/device/heartbeat', { preHandler, bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const body = (request.body ?? {}) as Partial<DeviceHeartbeatRequest>;
    if (body.currentBeitragId !== null && typeof body.currentBeitragId !== 'string') return reply.code(400).send({ error: 'currentBeitragId ungültig.' });
    if (!isNum(body.positionSeconds) || body.positionSeconds < 0) return reply.code(400).send({ error: 'positionSeconds ungültig.' });
    if (typeof body.ndiActive !== 'boolean') return reply.code(400).send({ error: 'ndiActive ungültig.' });
    if (!isNum(body.diskUsedBytes) || body.diskUsedBytes < 0) return reply.code(400).send({ error: 'diskUsedBytes ungültig.' });
    if (!isNum(body.diskFreeBytes) || body.diskFreeBytes < 0) return reply.code(400).send({ error: 'diskFreeBytes ungültig.' });
    if (body.positionAgeMs !== undefined && (!isNum(body.positionAgeMs) || body.positionAgeMs < 0)) return reply.code(400).send({ error: 'positionAgeMs ungültig.' });
    if (body.simulation !== undefined && typeof body.simulation !== 'boolean') return reply.code(400).send({ error: 'simulation ungültig.' });
    let hasPreviewImage: boolean;
    if (body.previewImageBase64 !== undefined) {
      const decoded = decodePreview(body.previewImageBase64);
      if (!decoded) return reply.code(400).send({ error: 'Vorschaubild ungültig.' });
      ctx.storage.writePreview(LIVE, decoded.data, decoded.mimeType);
      hasPreviewImage = true;
    } else {
      hasPreviewImage = Boolean(ctx.storage.findPreview(LIVE));
    }
    const previous = ctx.playerStatus.get();
    const next = ctx.playerStatus.saveHeartbeat({
      currentBeitragId: body.currentBeitragId ?? null, positionSeconds: body.positionSeconds, ndiActive: body.ndiActive,
      diskUsedBytes: body.diskUsedBytes, diskFreeBytes: body.diskFreeBytes, hasPreviewImage, positionAgeMs: body.positionAgeMs ?? 0, simulation: body.simulation ?? false,
    });
    // Heartbeats arrive every few seconds; only a visible change is worth a dashboard refresh.
    if (!previous || previous.currentBeitragId !== next.currentBeitragId || previous.ndiActive !== next.ndiActive || previous.simulation !== next.simulation) {
      ctx.events.emitAdmin('dashboard');
    }
    return { status: playerStatusForClient(ctx) };
  });

  app.get('/api/device/render-jobs/next', { preHandler }, async (_request, reply) => {
    const e = ctx.einstellungen.get();
    refreshRenderState(ctx);
    // Fresh stories always go first and ignore the night render window: they expire after 24 h.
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
    if (!pick && (!e.renderFensterAktiv || isWithinRenderWindow(ctx.now(), e.renderFensterStart, e.renderFensterEnde))) pick = planned[0];
    if (!pick) return reply.code(204).send();
    const response: DeviceRenderJobResponse = {
      job: { jobType: 'beitrag', beitragId: pick.id, titel: pick.titel, einreicherName: pick.einreicherName, timeline: pick.timeline, assets: pick.assets, bezelPx: e.bezelPx, fps: e.fps },
    };
    return response;
  });

  app.get('/api/device/render-jobs/summary', { preHandler }, async (): Promise<DeviceRenderJobsSummaryResponse> => {
    refreshRenderState(ctx);
    const e = ctx.einstellungen.get();
    return {
      renderFensterAktiv: e.renderFensterAktiv, renderFensterStart: e.renderFensterStart, renderFensterEnde: e.renderFensterEnde,
      ...summarizeRenderJobs(ctx),
    };
  });

  const notifyBeitrag = (beitragId: string): void => {
    ctx.events.emitAdmin('dashboard');
    ctx.events.emitBeitrag(beitragId);
  };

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
    notifyBeitrag(beitragId);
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
    expireAndNotify(ctx);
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
      if (!result.promoted) return ignored();
      ctx.events.emitAdmin('all');
      return { story: result.story };
    }

    // A late duplicate progress/error message must not turn a finished render of the same config back into `laeuft`.
    if (story.renderStatus === 'fertig' && configHash === story.renderedConfigHash) return ignored();
    const result = body.status === 'laeuft'
      ? ctx.instagram.setStoryRenderState(storyId, { renderStatus: 'laeuft', renderFortschritt: body.fortschritt ?? 0, renderFehler: null, expectedConfigHash: configHash })
      : ctx.instagram.setStoryRenderState(storyId, { renderStatus: 'fehler', renderFortschritt: null, renderFehler: body.fehler ?? 'Unbekannter Renderfehler', expectedConfigHash: configHash });
    if (!result.updated) return ignored();
    ctx.events.emitAdmin('instagram');
    return { story: result.story };
  });

  app.get('/api/device/assets/:assetId', { preHandler }, async (request, reply) => {
    const { assetId } = request.params as { assetId: string };
    return streamAsset(ctx, assetId, request, reply);
  });

  app.get('/api/device/archive-uploads/next', { preHandler }, async (_request, reply) => {
    const beitragId = ctx.beitraege.listPendingArchiveUploads()[0];
    if (!beitragId) return reply.code(204).send();
    const response: DeviceArchiveUploadJobResponse = { beitragId };
    return response;
  });

  app.get('/api/device/live-videos', { preHandler }, async (): Promise<DeviceLiveVideosResponse> => {
    expireAndNotify(ctx);
    pruneLiveVideos(ctx);
    return { items: listLiveVideos(ctx) };
  });

  app.register(async (scope) => {
    scope.addContentTypeParser(['video/mp4', 'application/octet-stream'], (_req, payload, done) => done(null, payload));

    scope.put('/api/device/beitraege/:beitragId/rendered', { preHandler }, async (request, reply) => {
      const { beitragId } = request.params as { beitragId: string };
      const existing = ctx.beitraege.findById(beitragId);
      const payload = request.body as Readable | undefined;
      if (!existing) {
        payload?.destroy?.();
        return reply.code(404).send({ error: 'Beitrag nicht gefunden.' });
      }
      if (existing.status !== 'archiviert') {
        payload?.destroy?.();
        return reply.code(409).send({ error: 'Beitrag ist nicht archiviert.' });
      }
      if (!payload || typeof payload.pipe !== 'function') {
        return reply.code(400).send({ error: 'Video-Stream fehlt.' });
      }
      const contentLength = Number(request.headers['content-length']);
      if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BYTES) {
        payload.destroy();
        return reply.code(413).send({ error: 'Datei überschreitet das Upload-Limit.' });
      }

      const targetPath = ctx.storage.renderedPath(beitragId);
      const tmpPath = `${targetPath}.tmp.${process.pid}`;
      let totalBytes = 0;

      const limitStream = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          totalBytes += chunk.length;
          if (totalBytes > MAX_UPLOAD_BYTES) {
            callback(new PayloadTooLargeError('Datei überschreitet das Upload-Limit.'));
            return;
          }
          callback(null, chunk);
        },
      });

      try {
        await pipeline(payload, limitStream, createWriteStream(tmpPath));
        if (totalBytes === 0) {
          rmSync(tmpPath, { force: true });
          return reply.code(400).send({ error: 'Leeres Video nicht zulässig.' });
        }
        renameSync(tmpPath, targetPath);
      } catch (err) {
        rmSync(tmpPath, { force: true });
        if (err instanceof PayloadTooLargeError) {
          return reply.code(413).send({ error: err.message });
        }
        throw err;
      }

      // Admin may have exported without video while this upload was running.
      if (ctx.beitraege.findById(beitragId)?.archivStatus === 'exportiert') {
        ctx.storage.deleteFile(targetPath);
      } else {
        ctx.beitraege.setArchiveState(beitragId, { renderedPfad: targetPath });
        await exportBeitragToArchive(ctx, beitragId);
      }
      notifyBeitrag(beitragId);
      return { ok: true, beitrag: strip(ctx.beitraege.findById(beitragId)!) };
    });

    scope.put('/api/device/live-videos/:id', { preHandler }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const { version } = request.query as { version?: unknown };
      const payload = request.body as Readable | undefined;
      const reject = (code: number, error: string) => {
        payload?.destroy?.();
        return reply.code(code).send({ error });
      };
      if (!LIVE_ID.test(id)) return reject(400, 'id ungültig.');
      if (typeof version !== 'string' || !LIVE_VERSION.test(version)) return reject(400, 'version ungültig.');
      if (!isLiveEligible(ctx, id)) return reject(404, 'Beitrag nicht gefunden.');
      if (!payload || typeof payload.pipe !== 'function') return reply.code(400).send({ error: 'Video-Stream fehlt.' });
      if (Number(request.headers['content-length']) > MAX_UPLOAD_BYTES) return reject(413, 'Datei überschreitet das Upload-Limit.');
      try {
        if (!await storeLiveVideo(ctx, id, version, payload, MAX_UPLOAD_BYTES)) {
          return reply.code(400).send({ error: 'Leeres Video nicht zulässig.' });
        }
      } catch (error) {
        if (error instanceof LiveUploadTooLargeError) return reply.code(413).send({ error: error.message });
        throw error;
      }
      // The item may have been removed or blocked while the upload was running.
      if (!isLiveEligible(ctx, id)) {
        pruneLiveVideos(ctx);
        return reply.code(404).send({ error: 'Beitrag nicht gefunden.' });
      }
      return { ok: true };
    });
  });

  app.post('/api/device/beitraege/:beitragId/rendered-missing', { preHandler }, async (request, reply) => {
    const { beitragId } = request.params as { beitragId: string };
    const existing = ctx.beitraege.findById(beitragId);
    if (!existing) return reply.code(404).send({ error: 'Beitrag nicht gefunden.' });
    if (existing.status !== 'archiviert') return reply.code(409).send({ error: 'Beitrag ist nicht archiviert.' });
    await exportBeitragToArchive(ctx, beitragId, { allowWithoutVideo: true });
    notifyBeitrag(beitragId);
    return { ok: true, beitrag: strip(ctx.beitraege.findById(beitragId)!) };
  });
}
