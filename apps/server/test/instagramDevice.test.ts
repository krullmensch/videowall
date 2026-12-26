import { existsSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildStoryRenderId, type InstagramStory } from '@videowand/shared';
import { buildApp } from '../src/app.js';
import type { InstagramStoryProvider } from '../src/instagram/provider.js';
import { TokenCrypto, computeStoryConfigHash } from '../src/instagram/tokenCrypto.js';
import { createTestApp, TEST_ADMIN_PASSWORD, TEST_DEVICE_TOKEN } from './helpers.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake')]);
const auth = { authorization: `Bearer ${TEST_DEVICE_TOKEN}` };
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const MEDIA_BYTES = 100;
const HOUR = 3_600_000;

describe('instagram device routes', () => {
  let t: T;
  let current: Date;
  let counter = 0;

  beforeEach(async () => {
    current = new Date(2026, 11, 9, 12, 0, 0);
    counter = 0;
    t = await createTestApp({ now: () => current });
  });
  afterEach(async () => { await t.cleanup(); });

  const ig = () => t.app.ctx.instagram;
  const dev = (method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = {}) =>
    t.app.inject({ method, url, payload, headers: { ...auth, ...headers } });
  const revision = () => (t.app.ctx.db.prepare('SELECT revision FROM playlist_meta WHERE singleton = 1').get() as { revision: number }).revision;
  const channel = () => {
    const c = ig().findChannelByHandle('design_hsbi')!;
    ig().updateChannel(c.id, { enabled: true });
    return c;
  };

  /** Active story with a downloaded media file, still waiting for its render (`geplant`). */
  function seedStory(opts: { hash?: string; expiresInMs?: number; withMedia?: boolean } = {}): InstagramStory {
    counter += 1;
    const c = channel();
    const igMediaId = `ig-media-${counter}`;
    let localMediaPath: string | null = null;
    if (opts.withMedia !== false) {
      localMediaPath = t.app.ctx.storage.instagramMediaPath(c.id, `${igMediaId}.mp4`);
      writeFileSync(localMediaPath, Buffer.alloc(MEDIA_BYTES, 7));
    }
    return ig().upsertDiscoveredStory({
      channelId: c.id,
      igMediaId,
      mediaType: 'VIDEO',
      sourceKind: 'video',
      postedAt: new Date(current.getTime() - HOUR).toISOString(),
      expiresAt: new Date(current.getTime() + (opts.expiresInMs ?? 23 * HOUR)).toISOString(),
      seenAt: current.toISOString(),
      localMediaPath,
      mimeType: 'video/mp4',
      breite: 1080,
      hoehe: 1920,
      sourceDauer: 5,
      targetConfigHash: opts.hash ?? HASH_A,
    }).story;
  }

  /** Story that is already rendered and playing. */
  function seedLiveStory(opts: { hash?: string; expiresInMs?: number } = {}): InstagramStory & { renderId: string } {
    const story = seedStory(opts);
    const hash = opts.hash ?? HASH_A;
    const renderId = buildStoryRenderId(story.id, hash);
    ig().promoteRenderedStory(story.id, { outputId: renderId, configHash: hash, dauer: 20, vorschauBild: `/api/admin/instagram/stories/${story.id}/preview` });
    return { ...ig().getStoryById(story.id)!, renderId };
  }

  function freigegebenerBeitrag(sofort = false): string {
    const b = t.app.ctx.beitraege.createDraft({ titel: 'T', einreicherName: 'N' });
    t.app.ctx.beitraege.setStatus(b.id, 'freigegeben');
    t.app.ctx.beitraege.setRenderState(b.id, { renderStatus: 'geplant' });
    if (sofort) t.app.ctx.beitraege.markSofortRendern(b.id, true);
    return b.id;
  }

  function queuedBeitrag(): string {
    const id = freigegebenerBeitrag();
    t.app.ctx.beitraege.setRenderState(id, { renderStatus: 'fertig' });
    t.app.ctx.queue.appendIfAbsent(id);
    return id;
  }

  const status = (storyId: string, payload: object) => dev('POST', `/api/device/instagram/render-jobs/${storyId}/status`, payload);
  const fertigPayload = (storyId: string, hash: string, extra: object = {}) => ({
    status: 'fertig', outputId: buildStoryRenderId(storyId, hash), configHash: hash, dauer: 20,
    vorschauBildBase64: PNG.toString('base64'), ...extra,
  });

  it('rejects unauthenticated requests (401) on new device story endpoints', async () => {
    const routes: Array<['GET' | 'POST', string]> = [
      ['GET', '/api/device/instagram/stories/x/media'],
      ['POST', '/api/device/instagram/render-jobs/x/status'],
    ];
    for (const [method, url] of routes) {
      expect((await t.app.inject({ method, url, payload: method === 'POST' ? {} : undefined })).statusCode, url).toBe(401);
      const wrong = await t.app.inject({ method, url, payload: method === 'POST' ? {} : undefined, headers: { authorization: 'Bearer nope' } });
      expect(wrong.statusCode, url).toBe(401);
    }
  });

  it('interleaves ready active stories into /api/device/playlist and ignores unrendered or blocked stories', async () => {
    const regular = queuedBeitrag();
    const live = seedLiveStory();
    seedStory(); // not rendered yet
    const blocked = seedLiveStory();
    ig().blockStory(blocked.id);

    const res = await dev('GET', '/api/device/playlist');
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([regular, live.renderId]);
  });

  it('serves the plain queue when there are no playable stories', async () => {
    const regular = queuedBeitrag();
    seedStory();
    const res = await dev('GET', '/api/device/playlist');
    expect(res.json().items).toEqual([regular]);
  });

  it('drops elapsed stories from the playlist, deletes their files and bumps the revision', async () => {
    queuedBeitrag();
    const live = seedLiveStory({ expiresInMs: HOUR });
    const record = ig().getStoryRecord(live.id)!;
    t.app.ctx.storage.writePreview(`story_${live.id}`, PNG, 'image/png');
    expect(existsSync(record.localMediaPath!)).toBe(true);
    const before = (await dev('GET', '/api/device/playlist')).json();
    expect(before.items).toContain(live.renderId);

    current = new Date(current.getTime() + 2 * HOUR);
    const after = (await dev('GET', '/api/device/playlist')).json();
    expect(after.items).not.toContain(live.renderId);
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(ig().getStoryById(live.id)!.status).toBe('expired');
    expect(existsSync(record.localMediaPath!)).toBe(false);
    expect(t.app.ctx.storage.findPreview(`story_${live.id}`)).toBeNull();
  });

  it('does not bump the revision when an expired story never went live', async () => {
    seedStory({ expiresInMs: HOUR });
    const before = revision();
    current = new Date(current.getTime() + 2 * HOUR);
    await dev('GET', '/api/device/playlist');
    expect(revision()).toBe(before);
  });

  it('prioritizes story render jobs over regular sofortRendern and night-window jobs', async () => {
    t.app.ctx.einstellungen.update({ renderFensterAktiv: true, renderFensterStart: '02:00', renderFensterEnde: '05:00' });
    const urgent = freigegebenerBeitrag(true);
    const story = seedStory();
    const c = channel();

    const res = await dev('GET', '/api/device/render-jobs/next');
    expect(res.statusCode).toBe(200);
    const settings = t.app.ctx.einstellungen.get();
    const igSettings = ig().getSettings();
    expect(res.json().job).toEqual({
      jobType: 'instagram_story',
      storyId: story.id,
      outputId: buildStoryRenderId(story.id, HASH_A),
      channelHandle: 'design_hsbi',
      profileUrl: c.profileUrl,
      mediaType: 'VIDEO',
      sourceKind: 'video',
      presetId: c.presetId,
      presetConfig: c.presetConfig,
      targetConfigHash: HASH_A,
      minVideoDurationSec: igSettings.minVideoDurationSec,
      imageDurationSec: igSettings.imageDurationSec,
      bezelPx: settings.bezelPx,
      fps: settings.fps,
      expiresAt: story.expiresAt,
    });

    // Once the story is rendered the regular sofortRendern job follows, tagged as `beitrag`.
    ig().promoteRenderedStory(story.id, { outputId: buildStoryRenderId(story.id, HASH_A), configHash: HASH_A, dauer: 20, vorschauBild: '/x' });
    const next = await dev('GET', '/api/device/render-jobs/next');
    expect(next.statusCode).toBe(200);
    expect(next.json().job).toMatchObject({ jobType: 'beitrag', beitragId: urgent });
  });

  it('keeps stories first while the render window is off', async () => {
    const planned = freigegebenerBeitrag();
    const story = seedStory();
    expect((await dev('GET', '/api/device/render-jobs/next')).json().job).toMatchObject({ jobType: 'instagram_story', storyId: story.id });
    ig().promoteRenderedStory(story.id, { outputId: buildStoryRenderId(story.id, HASH_A), configHash: HASH_A, dauer: 20, vorschauBild: '/x' });
    expect((await dev('GET', '/api/device/render-jobs/next')).json().job).toMatchObject({ jobType: 'beitrag', beitragId: planned });
  });

  it('hands out story jobs outside the night window and returns 204 without any job', async () => {
    t.app.ctx.einstellungen.update({ renderFensterAktiv: true, renderFensterStart: '02:00', renderFensterEnde: '05:00' });
    expect((await dev('GET', '/api/device/render-jobs/next')).statusCode).toBe(204);
    seedStory({ withMedia: false }); // no local media → not renderable
    expect((await dev('GET', '/api/device/render-jobs/next')).statusCode).toBe(204);
    const story = seedStory();
    const res = await dev('GET', '/api/device/render-jobs/next');
    expect(res.statusCode).toBe(200);
    expect(res.json().job.storyId).toBe(story.id);
  });

  describe('stale running story recovery', () => {
    const MIN = 60_000;

    it('re-queues a story stuck in laeuft for >= 5 minutes and hands it out again', async () => {
      const story = seedStory();
      expect((await dev('GET', '/api/device/render-jobs/next')).json().job.storyId).toBe(story.id);
      expect((await status(story.id, { status: 'laeuft', configHash: HASH_A, fortschritt: 40 })).statusCode).toBe(200);
      // A running story is not handed out again while it is fresh.
      expect((await dev('GET', '/api/device/render-jobs/next')).statusCode).toBe(204);

      current = new Date(current.getTime() + 5 * MIN); // exactly at the boundary: updated_at <= now - 5m
      const res = await dev('GET', '/api/device/render-jobs/next');
      expect(res.statusCode).toBe(200);
      expect(res.json().job).toMatchObject({ storyId: story.id, targetConfigHash: HASH_A });
      expect(ig().getStoryById(story.id)).toMatchObject({ renderStatus: 'geplant', renderFortschritt: 0 });
    });

    it('does not re-queue or hand out a story with recent laeuft progress (< 5 minutes)', async () => {
      const story = seedStory();
      await status(story.id, { status: 'laeuft', configHash: HASH_A, fortschritt: 10 });
      current = new Date(current.getTime() + 4 * MIN);
      await status(story.id, { status: 'laeuft', configHash: HASH_A, fortschritt: 60 }); // progress ping refreshes updated_at
      current = new Date(current.getTime() + 4 * MIN + 59_000); // 8 min after start, < 5 min after last ping

      expect((await dev('GET', '/api/device/render-jobs/next')).statusCode).toBe(204);
      expect(ig().getStoryById(story.id)).toMatchObject({ renderStatus: 'laeuft', renderFortschritt: 60 });
    });

    it('only re-queues active laeuft stories', async () => {
      const blocked = seedStory();
      await status(blocked.id, { status: 'laeuft', configHash: HASH_A, fortschritt: 5 });
      ig().blockStory(blocked.id);
      current = new Date(current.getTime() + 10 * MIN);
      expect(ig().requeueStaleRunningStories(new Date(current.getTime() - 5 * MIN).toISOString())).toBe(0);
      expect(ig().getStoryById(blocked.id)).toMatchObject({ renderStatus: 'laeuft' });
    });
  });

  it('streams story media with Range 206 support', async () => {
    const story = seedStory();
    const url = `/api/device/instagram/stories/${story.id}/media`;

    const full = await dev('GET', url);
    expect(full.statusCode).toBe(200);
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(full.headers['content-type']).toContain('video/mp4');
    expect(full.rawPayload.length).toBe(MEDIA_BYTES);

    const part = await dev('GET', url, undefined, { range: 'bytes=10-19' });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 10-19/${MEDIA_BYTES}`);
    expect(part.rawPayload.length).toBe(10);

    const open = await dev('GET', url, undefined, { range: 'bytes=90-' });
    expect(open.statusCode).toBe(206);
    expect(open.headers['content-range']).toBe(`bytes 90-99/${MEDIA_BYTES}`);

    const bad = await dev('GET', url, undefined, { range: 'bytes=500-600' });
    expect(bad.statusCode).toBe(416);
    expect(bad.headers['content-range']).toBe(`bytes */${MEDIA_BYTES}`);

    expect((await dev('GET', '/api/device/instagram/stories/unknown/media')).statusCode).toBe(404);
    const noMedia = seedStory({ withMedia: false });
    expect((await dev('GET', `/api/device/instagram/stories/${noMedia.id}/media`)).statusCode).toBe(404);
  });

  describe('render status', () => {
    it('validates the request body', async () => {
      const story = seedStory();
      expect((await status('nope', { status: 'laeuft', configHash: HASH_A })).statusCode).toBe(404);
      expect((await status(story.id, { status: 'x', configHash: HASH_A })).statusCode).toBe(400);
      expect((await status(story.id, { status: 'laeuft' })).statusCode).toBe(400);
      expect((await status(story.id, { status: 'laeuft', configHash: '' })).statusCode).toBe(400);
      expect((await status(story.id, { status: 'laeuft', configHash: HASH_A, fortschritt: 'x' })).statusCode).toBe(400);
      expect((await status(story.id, { status: 'fehler', configHash: HASH_A, fehler: 5 })).statusCode).toBe(400);
      expect((await status(story.id, fertigPayload(story.id, HASH_A, { outputId: 'story_other_aaaaaaaa' }))).statusCode).toBe(400);
      expect((await status(story.id, fertigPayload(story.id, HASH_A, { outputId: undefined }))).statusCode).toBe(400);
      expect((await status(story.id, fertigPayload(story.id, HASH_A, { dauer: 0 }))).statusCode).toBe(400);
      expect((await status(story.id, fertigPayload(story.id, HASH_A, { vorschauBildBase64: 'not-an-image' }))).statusCode).toBe(400);
      expect(ig().getStoryById(story.id)!.renderStatus).toBe('geplant');
      expect(t.app.ctx.storage.findPreview(`story_${story.id}`)).toBeNull();
    });

    it('tracks progress, errors and completion of the current render', async () => {
      const story = seedStory();
      const run = await status(story.id, { status: 'laeuft', configHash: HASH_A, fortschritt: 40 });
      expect(run.statusCode).toBe(200);
      expect(run.json().story).toMatchObject({ renderStatus: 'laeuft', renderFortschritt: 40 });

      const err = await status(story.id, { status: 'fehler', configHash: HASH_A, fehler: 'kaputt' });
      expect(err.json().story).toMatchObject({ renderStatus: 'fehler', renderFehler: 'kaputt' });

      const before = revision();
      const done = await status(story.id, fertigPayload(story.id, HASH_A));
      expect(done.statusCode).toBe(200);
      const renderId = buildStoryRenderId(story.id, HASH_A);
      expect(done.json().story).toMatchObject({
        renderStatus: 'fertig', activeRenderId: renderId, renderedDauer: 20,
        vorschauBild: `/api/admin/instagram/stories/${story.id}/preview`,
      });
      expect(revision()).toBe(before + 1);
      expect(t.app.ctx.storage.findPreview(`story_${story.id}`)).not.toBeNull();
      expect((await dev('GET', '/api/device/playlist')).json().items).toContain(renderId);
    });

    it('accepts fertig without a preview image', async () => {
      const story = seedStory();
      const res = await status(story.id, fertigPayload(story.id, HASH_A, { vorschauBildBase64: undefined }));
      expect(res.statusCode).toBe(200);
      expect(res.json().story).toMatchObject({ renderStatus: 'fertig', activeRenderId: buildStoryRenderId(story.id, HASH_A) });
      expect(t.app.ctx.storage.findPreview(`story_${story.id}`)).toBeNull();
    });

    it('Review Focus #2: ignores stale fertig completion when configHash mismatches targetConfigHash', async () => {
      const story = seedStory({ hash: HASH_A });
      expect((await status(story.id, { status: 'laeuft', configHash: HASH_A, fortschritt: 10 })).statusCode).toBe(200);

      // Admin changes the channel preset while the render of HASH_A is running.
      t.app.ctx.db.prepare('UPDATE instagram_stories SET target_config_hash = ?, render_status = ? WHERE id = ?').run(HASH_B, 'geplant', story.id);
      const before = revision();

      const stale = await status(story.id, fertigPayload(story.id, HASH_A));
      expect(stale.statusCode).toBe(200);
      expect(stale.json().ignored).toBe(true);
      const after = ig().getStoryRecord(story.id)!;
      expect(after.activeRenderId).toBeNull();
      expect(after.renderStatus).toBe('geplant');
      expect(after.targetConfigHash).toBe(HASH_B);
      expect(revision()).toBe(before);
      expect(t.app.ctx.storage.findPreview(`story_${story.id}`)).toBeNull();
      expect((await dev('GET', '/api/device/playlist')).json().items).toEqual([]);

      // Late progress / errors of the stale job must not overwrite the new plan either.
      await status(story.id, { status: 'laeuft', configHash: HASH_A, fortschritt: 90 });
      await status(story.id, { status: 'fehler', configHash: HASH_A, fehler: 'alt' });
      expect(ig().getStoryById(story.id)).toMatchObject({ renderStatus: 'geplant' });
      expect(ig().getStoryById(story.id)!.renderFehler).toBeUndefined();

      // The job for the new hash is still offered and can complete normally.
      const job = await dev('GET', '/api/device/render-jobs/next');
      expect(job.json().job).toMatchObject({ storyId: story.id, targetConfigHash: HASH_B, outputId: buildStoryRenderId(story.id, HASH_B) });
      expect((await status(story.id, fertigPayload(story.id, HASH_B))).json().story.activeRenderId).toBe(buildStoryRenderId(story.id, HASH_B));
    });

    it('Review Focus #2: ignores a later fertig for blocked or expired stories', async () => {
      const blocked = seedStory();
      ig().blockStory(blocked.id);
      const expired = seedStory({ expiresInMs: HOUR });
      current = new Date(current.getTime() + 2 * HOUR);
      ig().expireElapsedStories(current.toISOString());
      const before = revision();

      for (const story of [blocked, expired]) {
        expect((await status(story.id, { status: 'laeuft', configHash: HASH_A })).json().ignored).toBe(true);
        const res = await status(story.id, fertigPayload(story.id, HASH_A));
        expect(res.statusCode).toBe(200);
        expect(res.json().ignored).toBe(true);
        const record = ig().getStoryRecord(story.id)!;
        expect(record.activeRenderId).toBeNull();
        expect(record.renderStatus).toBe('geplant');
        expect(t.app.ctx.storage.findPreview(`story_${story.id}`)).toBeNull();
      }
      expect(revision()).toBe(before);
      expect((await dev('GET', '/api/device/playlist')).json().items).toEqual([]);
    });

    it('does not overwrite the preview of an active story with a stale render result', async () => {
      const story = seedLiveStory({ hash: HASH_A });
      t.app.ctx.storage.writePreview(`story_${story.id}`, PNG, 'image/png');
      const original = t.app.ctx.storage.readPreview(`story_${story.id}`)!.data;
      t.app.ctx.db.prepare('UPDATE instagram_stories SET target_config_hash = ?, render_status = ? WHERE id = ?').run(HASH_B, 'geplant', story.id);

      const other = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('other-image')]);
      const res = await status(story.id, fertigPayload(story.id, 'c'.repeat(64), { vorschauBildBase64: other.toString('base64') }));
      expect(res.json().ignored).toBe(true);
      expect(t.app.ctx.storage.readPreview(`story_${story.id}`)!.data.equals(original)).toBe(true);
      expect(ig().getStoryRecord(story.id)!.activeRenderId).toBe(story.renderId);
    });

    it('does not regress a finished render when a late progress message arrives', async () => {
      const story = seedStory();
      await status(story.id, fertigPayload(story.id, HASH_A));
      const late = await status(story.id, { status: 'laeuft', configHash: HASH_A, fortschritt: 80 });
      expect(late.statusCode).toBe(200);
      expect(late.json().ignored).toBe(true);
      expect(ig().getStoryById(story.id)).toMatchObject({ renderStatus: 'fertig', activeRenderId: buildStoryRenderId(story.id, HASH_A) });
    });

    it('lets a re-render for a new hash start while the old render keeps playing', async () => {
      const story = seedLiveStory({ hash: HASH_A });
      t.app.ctx.db.prepare('UPDATE instagram_stories SET target_config_hash = ?, render_status = ? WHERE id = ?').run(HASH_B, 'geplant', story.id);
      const res = await status(story.id, { status: 'laeuft', configHash: HASH_B, fortschritt: 5 });
      expect(res.json().story).toMatchObject({ renderStatus: 'laeuft', activeRenderId: story.renderId });
      expect((await dev('GET', '/api/device/playlist')).json().items).toContain(story.renderId);
    });
  });

  describe('admin dashboard and settings', () => {
    it('resolves active story render id in /api/admin/dashboard jetztLaeuft.aktuelleStory', async () => {
      const cookie = await t.loginAdmin();
      const dashboard = () => t.app.inject({ method: 'GET', url: '/api/admin/dashboard', headers: { cookie } });
      const heartbeat = (id: string | null) => t.app.ctx.playerStatus.saveHeartbeat({
        currentBeitragId: id, positionSeconds: 1, ndiActive: true, diskUsedBytes: 1, diskFreeBytes: 1, hasPreviewImage: false,
      });

      expect((await dashboard()).json().jetztLaeuft.aktuelleStory).toBeNull();

      const story = seedLiveStory();
      heartbeat(story.renderId);
      const res = await dashboard();
      expect(res.json().jetztLaeuft).toMatchObject({
        aktuellerBeitrag: null,
        aktuelleStory: { storyId: story.id, renderId: story.renderId, channelHandle: 'design_hsbi', dauer: 20 },
      });

      const regular = queuedBeitrag();
      heartbeat(regular);
      const regularRes = await dashboard();
      expect(regularRes.json().jetztLaeuft.aktuelleStory).toBeNull();
      expect(regularRes.json().jetztLaeuft.aktuellerBeitrag.id).toBe(regular);

      heartbeat(`story_unknown_${'0'.repeat(8)}`);
      expect((await dashboard()).json().jetztLaeuft.aktuelleStory).toBeNull();
    });

    it('triggers a story re-render when bezelPx or fps change, but not for other settings', async () => {
      const cookie = await t.loginAdmin();
      const patch = (payload: object) => t.app.inject({ method: 'PATCH', url: '/api/admin/einstellungen', headers: { cookie }, payload });
      const c = channel();
      const settings = t.app.ctx.einstellungen.get();
      const igSettings = ig().getSettings();
      const hash = computeStoryConfigHash({
        presetId: c.presetId, presetConfig: c.presetConfig,
        minVideoDurationSec: igSettings.minVideoDurationSec, imageDurationSec: igSettings.imageDurationSec,
        bezelPx: settings.bezelPx, fps: settings.fps,
      });
      const story = seedLiveStory({ hash });
      const state = () => ig().getStoryRecord(story.id)!;
      expect(state()).toMatchObject({ renderStatus: 'fertig', targetConfigHash: hash });

      expect((await patch({ archivZiel: '/tmp/x', bezelPx: settings.bezelPx })).statusCode).toBe(200);
      expect(state()).toMatchObject({ renderStatus: 'fertig', targetConfigHash: hash });

      expect((await patch({ bezelPx: settings.bezelPx + 4 })).statusCode).toBe(200);
      const afterBezel = state();
      expect(afterBezel.renderStatus).toBe('geplant');
      expect(afterBezel.targetConfigHash).not.toBe(hash);
      expect(afterBezel.activeRenderId).toBe(story.renderId); // old render keeps playing meanwhile

      // Complete the re-render, then change fps.
      await status(story.id, fertigPayload(story.id, afterBezel.targetConfigHash));
      expect(state().renderStatus).toBe('fertig');
      const settled = state().targetConfigHash;
      expect((await patch({ fps: settings.fps === 30 ? 25 : 30 })).statusCode).toBe(200);
      expect(state().renderStatus).toBe('geplant');
      expect(state().targetConfigHash).not.toBe(settled);
    });

    it('rejects invalid settings without touching stories', async () => {
      const cookie = await t.loginAdmin();
      const story = seedLiveStory();
      const res = await t.app.inject({ method: 'PATCH', url: '/api/admin/einstellungen', headers: { cookie }, payload: { bezelPx: -1 } });
      expect(res.statusCode).toBe(400);
      expect(ig().getStoryRecord(story.id)!.renderStatus).toBe('fertig');
    });
  });
});

describe('instagram background schedulers', () => {
  const ENC_KEY = 'a'.repeat(64);
  const instagram = { encryptionKey: ENC_KEY, meta: { appId: 'app', appSecret: 'secret', publicBaseUrl: 'https://wall.example.org' } };

  function makeProvider() {
    const provider = {
      buildAuthorizeUrl: vi.fn(() => 'https://example/authorize'),
      exchangeCodeForLongLivedToken: vi.fn(),
      refreshLongLivedToken: vi.fn(async () => ({ accessToken: 'IGAAnew', expiresInSec: 60 * 86_400 })),
      fetchActiveStories: vi.fn(async () => []),
      downloadMedia: vi.fn(),
    };
    return provider satisfies InstagramStoryProvider;
  }

  afterEach(() => { vi.useRealTimers(); });

  async function setup(enableInstagramSchedulers: boolean | undefined) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const provider = makeProvider();
    let current = new Date('2026-12-09T12:00:00.000Z');
    const t = await createTestApp({
      now: () => current, instagram, instagramProvider: provider,
      ...(enableInstagramSchedulers === undefined ? {} : { enableInstagramSchedulers }),
    });
    const ig = t.app.ctx.instagram;
    const channel = ig.findChannelByHandle('design_hsbi')!;
    ig.updateChannel(channel.id, { enabled: true });
    ig.setChannelToken(channel.id, {
      igUserId: '1784', accessTokenEnc: new TokenCrypto(ENC_KEY).encrypt('IGAAtoken'),
      tokenExpiresAt: new Date(current.getTime() + 10 * 86_400_000).toISOString(),
      tokenRefreshedAt: new Date(current.getTime() - 5 * 86_400_000).toISOString(),
    });
    return { t, provider, advance: async (ms: number) => { current = new Date(current.getTime() + ms); await vi.advanceTimersByTimeAsync(ms); } };
  }

  it('starts no timers without Instagram configuration even when enabled', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const provider = makeProvider();
    const t = await createTestApp({ instagramProvider: provider, enableInstagramSchedulers: true });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(vi.getTimerCount()).toBe(0);
    await t.cleanup();
  });

  it('does not start timers by default', async () => {
    const { t, provider, advance } = await setup(undefined);
    await advance(10 * 60_000);
    expect(provider.fetchActiveStories).not.toHaveBeenCalled();
    expect(provider.refreshLongLivedToken).not.toHaveBeenCalled();
    await t.cleanup();
  });

  it('syncs honoring pollIntervalMinutes, refreshes tokens, and stops on close', async () => {
    const { t, provider, advance } = await setup(true);
    t.app.ctx.instagram.updateSettings({ pollIntervalMinutes: 5 });
    await advance(60_000);
    expect(provider.fetchActiveStories).toHaveBeenCalledTimes(1);
    expect(provider.refreshLongLivedToken).toHaveBeenCalledTimes(1);
    await advance(3 * 60_000);
    expect(provider.fetchActiveStories).toHaveBeenCalledTimes(1); // not yet due
    await advance(2 * 60_000);
    expect(provider.fetchActiveStories).toHaveBeenCalledTimes(2);
    expect(provider.refreshLongLivedToken).toHaveBeenCalledTimes(1); // only every 6 h

    await t.cleanup();
    const calls = provider.fetchActiveStories.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(provider.fetchActiveStories.mock.calls.length).toBe(calls);
  });

  it('never lets a failing sync escape the timer', async () => {
    const { t, provider, advance } = await setup(true);
    provider.fetchActiveStories.mockRejectedValue(new Error('boom'));
    provider.refreshLongLivedToken.mockRejectedValue(new Error('boom'));
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', onRejection);
    try {
      await advance(60_000);
      await advance(10 * 60_000);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
    expect(rejections).toEqual([]);
    await t.cleanup();
  });

  it('exposes the Instagram wiring on the app context', async () => {
    const t = await createTestApp();
    expect(t.app.ctx.instagramConfig).toBeNull();
    expect(t.app.ctx.instagramTokenCrypto).toBeNull();
    expect(t.app.ctx.instagramOAuthStates).toBeInstanceOf(Map);
    expect(t.app.ctx.instagram.listChannels().length).toBeGreaterThan(0);
    const dataDir = t.tempDir;
    const configured = await buildApp({
      dataDir, dbPath: ':memory:', adminPassword: TEST_ADMIN_PASSWORD, deviceToken: TEST_DEVICE_TOKEN, instagram,
    });
    expect(configured.ctx.instagramConfig).toEqual(instagram);
    expect(configured.ctx.instagramTokenCrypto).toBeInstanceOf(TokenCrypto);
    await configured.close();
    await t.cleanup();
  });
});
