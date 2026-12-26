import { existsSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { computeTimelineDuration, normalizeAbspielDatum, validateAbspielzeitraum, validateTimeline } from '@videowand/shared';
import type { Beitrag, BeitragDetailResponse, Timeline } from '@videowand/shared';
import type { AppContext } from '../app.js';
import type { BeitragMitAssets } from '../db/beitraegeRepo.js';
import { openSseStream } from '../events/eventBus.js';
import { pruneLiveVideos } from '../media/liveVideos.js';
import { streamFileWithRange } from './mediaUtil.js';

/** The weekday schedule is admin-only: submitters neither set nor see it. */
const toDetail = ({ assets, abspielWochentage: _hidden, ...beitrag }: BeitragMitAssets): BeitragDetailResponse => ({ beitrag, assets });
/** Content is frozen once submitted, so the version an admin reviews is the version that gets approved. */
const canEdit = (status: Beitrag['status']): boolean => status === 'entwurf';
const canWithdraw = (status: Beitrag['status']): boolean => status === 'entwurf' || status === 'eingereicht';
const NOT_FOUND = { error: 'Beitrag nicht gefunden.' };
const NOT_EDITABLE = { error: 'Beitrag kann nicht mehr bearbeitet werden.' };

/** Longest valid e-mail address. */
const MAX_KONTAKT = 254;

/** Error message for the first invalid text field of a request body, or `null`. */
function textFieldError(body: Record<string, unknown>): string | null {
  for (const key of ['titel', 'einreicherName', 'kontakt']) {
    if (body[key] !== undefined && typeof body[key] !== 'string') return `${key} muss ein Text sein.`;
  }
  if (typeof body.kontakt === 'string' && body.kontakt.length > MAX_KONTAKT) {
    return 'Kontakt darf höchstens 254 Zeichen lang sein.';
  }
  return null;
}

type AbspielPatch = { abspielVon?: string | null; abspielBis?: string | null };

/** Normalize the optional play dates of a request body; only fields that are present (`!== undefined`) are returned. */
function parseAbspielFields(body: Record<string, unknown>): { ok: true; patch: AbspielPatch } | { ok: false; error: string } {
  const patch: AbspielPatch = {};
  for (const key of ['abspielVon', 'abspielBis'] as const) {
    if (body[key] === undefined) continue;
    const result = normalizeAbspielDatum(body[key]);
    if (!result.ok) return { ok: false, error: result.error };
    patch[key] = result.value;
  }
  return { ok: true, patch };
}

function removeFile(ctx: AppContext, pfad: string): void {
  try { ctx.storage.deleteFile(pfad); } catch { /* already missing */ }
}

const FILMSTRIP_WAIT_MS = 1500;

export function registerPublicBeitraege(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/einstellungen/public', async () => {
    const { bezelPx, fps } = ctx.einstellungen.get();
    return { bezelPx, fps };
  });

  app.post('/api/beitraege', async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const textError = textFieldError(body);
    if (textError) return reply.code(400).send({ error: textError });
    const abspiel = parseAbspielFields(body);
    if (!abspiel.ok) return reply.code(400).send({ error: abspiel.error });
    const range = validateAbspielzeitraum(abspiel.patch.abspielVon ?? null, abspiel.patch.abspielBis ?? null);
    if (!range.valid) return reply.code(400).send({ error: range.error });
    const created = ctx.beitraege.createDraft({
      titel: body.titel as string | undefined,
      einreicherName: body.einreicherName as string | undefined,
      kontakt: body.kontakt as string | undefined,
      ...abspiel.patch,
    });
    return reply.code(201).send(toDetail(created));
  });

  app.get('/api/beitraege/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const found = ctx.beitraege.findById(id);
    if (!found) return reply.code(404).send(NOT_FOUND);
    return toDetail(found);
  });

  const notify = (id: string): void => {
    ctx.events.emitAdmin('dashboard');
    ctx.events.emitBeitrag(id);
  };

  app.get('/api/beitraege/:id/events', async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!ctx.beitraege.findById(id)) return reply.code(404).send(NOT_FOUND);
    let unsubscribe = (): void => {};
    const stream = openSseStream(request, reply, () => unsubscribe());
    unsubscribe = ctx.events.subscribeBeitrag(id, () => stream.sendEvent('update', { beitragId: id }), () => stream.close());
    return reply;
  });

  app.patch('/api/beitraege/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    if (!canEdit(existing.status)) return reply.code(409).send(NOT_EDITABLE);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const textError = textFieldError(body);
    if (textError) return reply.code(400).send({ error: textError });
    const abspiel = parseAbspielFields(body);
    if (!abspiel.ok) return reply.code(400).send({ error: abspiel.error });
    const nextVon = abspiel.patch.abspielVon !== undefined ? abspiel.patch.abspielVon : existing.abspielVon ?? null;
    const nextBis = abspiel.patch.abspielBis !== undefined ? abspiel.patch.abspielBis : existing.abspielBis ?? null;
    const range = validateAbspielzeitraum(nextVon, nextBis);
    if (!range.valid) return reply.code(400).send({ error: range.error });
    const patch: {
      titel?: string; einreicherName?: string; kontakt?: string; timeline?: Timeline; dauer?: number;
      abspielVon?: string | null; abspielBis?: string | null;
    } = { ...abspiel.patch };
    if (body.titel !== undefined) patch.titel = body.titel as string;
    if (body.einreicherName !== undefined) patch.einreicherName = body.einreicherName as string;
    if (body.kontakt !== undefined) patch.kontakt = body.kontakt as string;
    if (body.timeline !== undefined) {
      const timeline = body.timeline as Timeline;
      const result = validateTimeline(timeline, existing.assets);
      if (!result.valid) return reply.code(400).send({ error: 'Ungültige Timeline.', errors: result.errors });
      patch.timeline = timeline;
      patch.dauer = computeTimelineDuration(timeline);
    }
    const updated = ctx.beitraege.updateDraft(id, patch);
    if (!updated) return reply.code(404).send(NOT_FOUND);
    return toDetail(updated);
  });

  app.post('/api/beitraege/:id/einreichen', async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    if (!canEdit(existing.status)) return reply.code(409).send(NOT_EDITABLE);
    if (existing.titel.trim().length === 0) return reply.code(400).send({ error: 'Bitte einen Titel angeben.' });
    if (existing.einreicherName.trim().length === 0) return reply.code(400).send({ error: 'Bitte deinen Namen angeben.' });
    if (existing.timeline.clips.length === 0) return reply.code(400).send({ error: 'Die Timeline enthält keine Clips.' });
    const result = validateTimeline(existing.timeline, existing.assets);
    if (!result.valid) return reply.code(400).send({ error: 'Ungültige Timeline.', errors: result.errors });
    ctx.beitraege.updateDraft(id, { dauer: computeTimelineDuration(existing.timeline) });
    const updated = ctx.beitraege.setStatus(id, 'eingereicht');
    if (!updated) return reply.code(404).send(NOT_FOUND);
    notify(id);
    return toDetail(updated);
  });

  app.post('/api/beitraege/:id/zurueckziehen', async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    // Withdrawing deletes for good: a stale tab that still shows a draft must not delete what was submitted since.
    const { expectedStatus } = (request.body ?? {}) as { expectedStatus?: unknown };
    if (expectedStatus !== undefined) {
      if (expectedStatus !== 'entwurf' && expectedStatus !== 'eingereicht') {
        return reply.code(400).send({ error: 'expectedStatus muss "entwurf" oder "eingereicht" sein.' });
      }
      if (existing.status !== expectedStatus) {
        return reply.code(409).send({ error: 'Der Status des Beitrags hat sich inzwischen geändert.' });
      }
    }
    if (!canWithdraw(existing.status)) return reply.code(409).send(NOT_EDITABLE);
    for (const a of existing.assets) {
      removeFile(ctx, a.pfad);
      ctx.videoPreviews.cancelAndDelete(a.id);
    }
    ctx.beitraege.deleteById(id);
    pruneLiveVideos(ctx);
    notify(id);
    return { ok: true };
  });

  app.delete('/api/beitraege/:id/assets/:assetId', async (request, reply) => {
    const { id, assetId } = request.params as { id: string; assetId: string };
    const existing = ctx.beitraege.findById(id);
    if (!existing) return reply.code(404).send(NOT_FOUND);
    const asset = ctx.beitraege.findAssetById(assetId);
    if (!asset || asset.beitragId !== id) return reply.code(404).send({ error: 'Datei nicht gefunden.' });
    if (!canEdit(existing.status)) return reply.code(409).send(NOT_EDITABLE);
    if (existing.timeline.clips.some((c) => c.assetId === assetId)) {
      return reply.code(409).send({ error: 'Datei wird noch in der Timeline verwendet.' });
    }
    removeFile(ctx, asset.pfad);
    ctx.videoPreviews.cancelAndDelete(assetId);
    ctx.beitraege.deleteAsset(assetId);
    return { ok: true };
  });

  app.get('/api/assets/:assetId/file', async (request, reply) => {
    const { assetId } = request.params as { assetId: string };
    const asset = ctx.beitraege.findAssetById(assetId);
    if (!asset) return reply.code(404).send({ error: 'Datei nicht gefunden.' });
    let resolved: string;
    try { resolved = ctx.storage.resolveAssetPath(asset.pfad); } catch { return reply.code(404).send({ error: 'Datei nicht gefunden.' }); }
    return streamFileWithRange(resolved, asset.mimeType, request, reply);
  });

  app.get('/api/assets/:assetId/preview', async (request, reply) => {
    const { assetId } = request.params as { assetId: string };
    const asset = ctx.beitraege.findAssetById(assetId);
    if (!asset) return reply.code(404).send({ error: 'Datei nicht gefunden.' });
    let resolved: string;
    try { resolved = ctx.storage.resolveAssetPath(asset.pfad); } catch { return reply.code(404).send({ error: 'Datei nicht gefunden.' }); }
    if (!existsSync(resolved)) return reply.code(404).send({ error: 'Datei nicht gefunden.' });
    const state = await ctx.videoPreviews.resolvePreview(asset);
    if (state.status === 'processing') {
      const progress = ctx.videoPreviews.getProgress(asset.id);
      const phase = ctx.videoPreviews.getPhase(asset.id);
      reply.header('X-Preview-Phase', phase);
      if (progress !== undefined) reply.header('X-Preview-Progress', String(progress));
      return reply
        .code(202)
        .header('Cache-Control', 'no-store')
        .send(request.method === 'HEAD' ? undefined : { status: 'processing', phase, ...(progress !== undefined ? { progress } : {}) });
    }
    reply.header('X-Preview-Status', state.status);
    const path = state.status === 'failed' ? state.fallbackPath : state.path;
    const mimeType = state.status === 'failed' ? state.fallbackMimeType : state.mimeType;
    return streamFileWithRange(path, mimeType, request, reply, {
      cacheControl: state.status === 'failed' ? 'no-store' : 'private, max-age=3600',
    });
  });

  app.get('/api/assets/:assetId/preview/status', async (request, reply) => {
    const { assetId } = request.params as { assetId: string };
    const asset = ctx.beitraege.findAssetById(assetId);
    if (!asset) return reply.code(404).send({ error: 'Datei nicht gefunden.' });
    let resolved: string;
    try { resolved = ctx.storage.resolveAssetPath(asset.pfad); } catch { return reply.code(404).send({ error: 'Datei nicht gefunden.' }); }
    if (!existsSync(resolved)) return reply.code(404).send({ error: 'Datei nicht gefunden.' });
    const info = await ctx.videoPreviews.resolveStatus(asset);
    return reply.code(200).header('Cache-Control', 'no-store').send(info);
  });

  app.get('/api/assets/:assetId/poster', async (request, reply) => {
    const { assetId } = request.params as { assetId: string };
    const asset = ctx.beitraege.findAssetById(assetId);
    if (!asset || asset.typ !== 'video') return reply.code(404).send({ error: 'Datei nicht gefunden.' });
    const posterPath = await ctx.videoPreviews.resolvePoster(asset);
    if (!posterPath || !existsSync(posterPath)) return reply.code(404).send({ error: 'Vorschau nicht gefunden.' });
    return streamFileWithRange(posterPath, 'image/jpeg', request, reply, {
      cacheControl: 'private, max-age=3600',
    });
  });

  app.get('/api/assets/:assetId/filmstrip', async (request, reply) => {
    const { assetId } = request.params as { assetId: string };
    const asset = ctx.beitraege.findAssetById(assetId);
    if (!asset || asset.typ !== 'video') return reply.code(404).send({ error: 'Datei nicht gefunden.' });
    // Generation can take a while for long videos: wait briefly, then let the client poll via 202.
    const pending = Symbol('pending');
    const result = await Promise.race([
      ctx.videoPreviews.resolveFilmstrip(asset),
      new Promise<typeof pending>((resolve) => setTimeout(() => resolve(pending), FILMSTRIP_WAIT_MS).unref()),
    ]);
    if (result === pending) {
      return reply
        .code(202)
        .header('Cache-Control', 'no-store')
        .send(request.method === 'HEAD' ? undefined : { status: 'processing' });
    }
    if (!result || !existsSync(result)) return reply.code(404).send({ error: 'Vorschau nicht gefunden.' });
    return streamFileWithRange(result, 'image/jpeg', request, reply, {
      cacheControl: 'private, max-age=86400',
    });
  });

  app.get('/api/beitraege/:id/preview', async (request, reply) => {
    const { id } = request.params as { id: string };
    const preview = ctx.storage.readPreview(id);
    if (!preview) return reply.code(404).send({ error: 'Vorschau nicht gefunden.' });
    return reply.code(200).header('Content-Type', preview.mimeType).send(preview.data);
  });
}
