import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_UPLOAD_BYTES } from '@videowand/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PlayerStatusRepo } from '../src/db/playerStatusRepo.js';
import { openDatabase } from '../src/db/schema.js';
import { pruneLiveVideos } from '../src/media/liveVideos.js';
import { createTestApp, TEST_DEVICE_TOKEN } from './helpers.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

const auth = { authorization: `Bearer ${TEST_DEVICE_TOKEN}` };

describe('live preview copies', () => {
  let t: T;
  let current: Date;
  let cookie: string;
  beforeEach(async () => {
    current = new Date('2026-12-22T12:00:00.000Z');
    t = await createTestApp({ now: () => current });
    cookie = await t.loginAdmin();
  });
  afterEach(async () => { await t.cleanup(); });

  const ctx = () => t.app.ctx;
  const dir = () => join(t.tempDir, 'live-videos');
  const files = () => readdirSync(dir()).sort();

  /** Approved, rendered and queued contribution. */
  function approved(): string {
    const b = ctx().beitraege.createDraft({ titel: 'T', einreicherName: 'N' });
    ctx().beitraege.setStatus(b.id, 'freigegeben');
    ctx().beitraege.setRenderState(b.id, { renderStatus: 'fertig' });
    ctx().queue.appendIfAbsent(b.id);
    return b.id;
  }

  /** Rendered, visible story; returns story id and render id. */
  function story(expiresInMs = 3_600_000): { storyId: string; renderId: string; channelId: string } {
    const channel = ctx().instagram.createChannel({ handle: `c${Math.random().toString(36).slice(2, 8)}`, presetId: 'sync_3x', presetConfig: {}, enabled: true });
    const { story: created } = ctx().instagram.upsertDiscoveredStory({
      channelId: channel.id, igMediaId: `m-${channel.id}`, mediaType: 'IMAGE', sourceKind: 'image',
      postedAt: current.toISOString(), expiresAt: new Date(current.getTime() + expiresInMs).toISOString(),
      seenAt: current.toISOString(), targetConfigHash: 'abcdef1234567890',
    });
    const renderId = `story_${created.id}_abcdef12`;
    ctx().instagram.promoteRenderedStory(created.id, { outputId: renderId, configHash: 'abcdef1234567890', dauer: 5, vorschauBild: '' });
    return { storyId: created.id, renderId, channelId: channel.id };
  }

  const upload = (id: string, version: string, body = 'video-bytes', headers: Record<string, string> = {}) =>
    t.app.inject({
      method: 'PUT', url: `/api/device/live-videos/${id}?version=${version}`, payload: Buffer.from(body),
      headers: { ...auth, 'content-type': 'video/mp4', ...headers },
    });
  const fetchVideo = (id: string, headers: Record<string, string> = {}) =>
    t.app.inject({ url: `/api/admin/live-videos/${id}`, headers: { cookie, ...headers } });
  const admin = (method: 'POST' | 'DELETE' | 'PATCH', url: string, payload?: object) =>
    t.app.inject({ method, url, payload, headers: { cookie } });
  const list = async () => (await t.app.inject({ url: '/api/device/live-videos', headers: auth })).json();

  it('uploads and serves a copy with range support', async () => {
    const id = approved();
    expect((await upload(id, '11-1000')).statusCode).toBe(200);
    const full = await fetchVideo(id);
    expect(full.statusCode).toBe(200);
    expect(full.body).toBe('video-bytes');
    expect(full.headers['content-type']).toBe('video/mp4');
    expect(full.headers['cache-control']).toBe('private');
    const part = await fetchVideo(id, { range: 'bytes=0-4' });
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe('video');
    expect(await list()).toEqual({ items: [{ id, version: '11-1000' }] });
  });

  it('requires a session for admin routes and the token for device routes', async () => {
    const id = approved();
    for (const url of [`/api/admin/live-videos/${id}`, '/api/admin/player/status']) {
      expect((await t.app.inject({ url })).statusCode, url).toBe(401);
      expect((await t.app.inject({ url, headers: auth })).statusCode, url).toBe(401);
    }
    for (const headers of [{}, { authorization: 'Bearer nope' }, { cookie }] as Array<Record<string, string>>) {
      expect((await t.app.inject({ url: '/api/device/live-videos', headers })).statusCode).toBe(401);
      const put = await t.app.inject({ method: 'PUT', url: `/api/device/live-videos/${id}?version=1-1`, payload: Buffer.from('x'), headers: { ...headers, 'content-type': 'video/mp4' } });
      expect(put.statusCode).toBe(401);
    }
    expect(files()).toEqual([]);
  });

  it('rejects path tricks, bad versions, unknown ids and oversized uploads', async () => {
    const id = approved();
    for (const bad of ['..%2F..%2Fwall', 'a%2Fb', 'a%5Cb', 'a~b', '%00', '.hidden']) {
      expect((await upload(bad, '1-1')).statusCode, bad).toBe(400);
      expect((await fetchVideo(bad)).statusCode, bad).toBe(400);
    }
    for (const version of ['', 'abc', '..%2Fx', '1.2', '1~2']) {
      expect((await upload(id, version)).statusCode, version).toBe(400);
    }
    expect((await t.app.inject({ method: 'PUT', url: `/api/device/live-videos/${id}`, payload: Buffer.from('x'), headers: { ...auth, 'content-type': 'video/mp4' } })).statusCode).toBe(400);
    expect((await upload('nope', '1-1')).statusCode).toBe(404);
    expect((await fetchVideo('nope')).statusCode).toBe(404);
    expect((await fetchVideo(id)).statusCode).toBe(404);
    expect((await upload(id, '1-1', 'x', { 'content-length': String(MAX_UPLOAD_BYTES + 1) })).statusCode).toBe(413);
    expect((await upload(id, '1-1', '')).statusCode).toBe(400);
    expect(files()).toEqual([]);
  });

  it('replaces the old version only after a complete upload', async () => {
    const id = approved();
    await upload(id, '3-1', 'old');
    expect((await upload(id, '3-2', '')).statusCode).toBe(400);
    expect(files()).toEqual([`${id}~3-1.mp4`]);
    expect((await fetchVideo(id)).body).toBe('old');
    await upload(id, '3-2', 'new');
    expect(files()).toEqual([`${id}~3-2.mp4`]);
    expect((await fetchVideo(id)).body).toBe('new');
  });

  it('counts copies as used storage', async () => {
    const before = ctx().storage.measureUsedBytes();
    await upload(approved(), '5-1', 'abcde');
    expect(ctx().storage.measureUsedBytes()).toBe(before + 5);
  });

  describe('removal and blocking', () => {
    async function withCopy(): Promise<string> {
      const id = approved();
      expect((await upload(id, '1-1')).statusCode).toBe(200);
      return id;
    }
    async function expectGone(id: string): Promise<void> {
      expect((await fetchVideo(id)).statusCode).toBe(404);
      expect((await upload(id, '1-2')).statusCode).toBe(404);
      expect(files()).toEqual([]);
    }
    /** The running title must not keep a removed item alive. */
    const playing = (id: string) => ctx().playerStatus.saveHeartbeat({
      currentBeitragId: id, positionSeconds: 1, positionAgeMs: 0, ndiActive: true,
      diskUsedBytes: 0, diskFreeBytes: 0, hasPreviewImage: false,
    });

    it.each([
      ['delete', (id: string) => admin('DELETE', `/api/admin/beitraege/${id}`)],
      ['reject', (id: string) => admin('POST', `/api/admin/beitraege/${id}/ablehnen`)],
      ['archive', (id: string) => admin('POST', `/api/admin/beitraege/${id}/archivieren`, {})],
      ['archive cleanup', async (id: string) => {
        ctx().queue.remove(id);
        ctx().beitraege.setStatus(id, 'archiviert');
        return admin('POST', '/api/admin/archiv/cleanup');
      }],
    ])('%s removes the copy', async (_name, act) => {
      const id = await withCopy();
      playing(id);
      expect((await act(id)).statusCode).toBe(200);
      await expectGone(id);
    });

    it('keeps the copy of the running and the emergency contribution after queue removal', async () => {
      const running = await withCopy();
      const emergency = approved();
      await upload(emergency, '1-1');
      ctx().einstellungen.update({ notfallBeitragId: emergency });
      playing(running);
      ctx().queue.remove(running);
      ctx().queue.remove(emergency);
      pruneLiveVideos(ctx());
      expect((await list()).items.map((i: { id: string }) => i.id).sort()).toEqual([running, emergency].sort());
      expect((await fetchVideo(running)).statusCode).toBe(200);
    });

    it('drops copies that are no longer in the playlist when the device lists them', async () => {
      const id = await withCopy();
      ctx().queue.remove(id);
      expect(await list()).toEqual({ items: [] });
      expect(files()).toEqual([]);
    });

    it('blocking a story removes its copy', async () => {
      const s = story();
      expect((await upload(s.renderId, '1-1')).statusCode).toBe(200);
      playing(s.renderId);
      expect((await admin('POST', `/api/admin/instagram/stories/${s.storyId}/block`)).statusCode).toBe(200);
      await expectGone(s.renderId);
    });

    it('an elapsed story is not retrievable, even before any sweep, and is deleted by the sweep', async () => {
      const s = story();
      await upload(s.renderId, '1-1');
      playing(s.renderId);
      current = new Date(current.getTime() + 3_600_000);
      expect((await fetchVideo(s.renderId)).statusCode).toBe(404);
      expect(await list()).toEqual({ items: [] });
      expect(files()).toEqual([]);
    });

    it.each([
      ['deleting the channel', (channelId: string) => admin('DELETE', `/api/admin/instagram/channels/${channelId}`)],
      ['disabling the channel', (channelId: string) => admin('PATCH', `/api/admin/instagram/channels/${channelId}`, { enabled: false })],
      ['disconnecting the channel', (channelId: string) => admin('POST', `/api/admin/instagram/channels/${channelId}/disconnect`)],
    ])('%s removes the copy', async (_name, act) => {
      const s = story();
      await upload(s.renderId, '1-1');
      playing(s.renderId);
      expect((await act(s.channelId)).statusCode).toBe(200);
      await expectGone(s.renderId);
    });

    it('the maintenance cleanup prunes orphaned copies', async () => {
      const id = await withCopy();
      ctx().beitraege.deleteById(id);
      writeFileSync(join(dir(), 'leftover'), 'x');
      expect((await admin('POST', '/api/admin/cleanup')).statusCode).toBe(200);
      expect(existsSync(join(dir(), `${id}~1-1.mp4`))).toBe(false);
    });
  });

  describe('player status', () => {
    const beat = (extra: object, id: string | null = null) => t.app.inject({
      method: 'POST', url: '/api/device/heartbeat', headers: auth,
      payload: { currentBeitragId: id, positionSeconds: 3, ndiActive: true, diskUsedBytes: 1, diskFreeBytes: 2, ...extra },
    });
    const status = async () => (await t.app.inject({ url: '/api/admin/player/status', headers: { cookie } })).json();

    it('ages the reported position by the server time since receipt', async () => {
      expect(await status()).toEqual({ status: null, online: false, laufzeitbalken: true, bezelPx: 99 });
      expect((await beat({ positionAgeMs: 400 })).statusCode).toBe(200);
      current = new Date(current.getTime() + 2000);
      const res = await status();
      expect(res.online).toBe(true);
      expect(res.status).toMatchObject({ positionSeconds: 3, positionAgeMs: 2400, liveVideoVersion: null });
      const dashboard = (await t.app.inject({ url: '/api/admin/dashboard', headers: { cookie } })).json();
      expect(dashboard.jetztLaeuft.playerStatus.positionAgeMs).toBe(2400);
      current = new Date(current.getTime() + 100_000);
      expect((await status()).online).toBe(false);
    });

    it('starts at 0 without the field (old worker) and rejects negative values', async () => {
      expect((await beat({ positionAgeMs: -1 })).statusCode).toBe(400);
      expect((await beat({ positionAgeMs: 'x' })).statusCode).toBe(400);
      expect((await beat({})).statusCode).toBe(200);
      expect((await status()).status.positionAgeMs).toBe(0);
    });

    it('stores the simulation flag and treats a missing field as real output', async () => {
      expect((await beat({ simulation: 'yes' })).statusCode).toBe(400);
      expect((await beat({ simulation: true })).statusCode).toBe(200);
      expect((await status()).status.simulation).toBe(true);
      const dashboard = (await t.app.inject({ url: '/api/admin/dashboard', headers: { cookie } })).json();
      expect(dashboard.jetztLaeuft.playerStatus.simulation).toBe(true);
      expect((await beat({})).statusCode).toBe(200);
      expect((await status()).status.simulation).toBe(false);
    });

    it('reports the copy version of the current item and the progress bar switch', async () => {
      const id = approved();
      await upload(id, '11-77');
      await beat({}, id);
      ctx().einstellungen.update({ laufzeitbalken: false });
      expect(await status()).toMatchObject({ laufzeitbalken: false, status: { currentBeitragId: id, liveVideoVersion: '11-77' } });
    });
  });

  it('adds the simulation column to an existing database without losing the stored status', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'videowand-sim-db-'));
    try {
      const path = join(tmp, 'wall.sqlite');
      let db = openDatabase(path, 'secret');
      db.exec('ALTER TABLE player_status DROP COLUMN simulation');
      db.prepare("INSERT INTO player_status VALUES (1, 'b1', 4.5, 1, 10, 20, 0, ?, 0)").run('2026-12-22T11:59:58.000Z');
      db.close();
      db = openDatabase(path, 'secret');
      const stored = new PlayerStatusRepo(db).get();
      db.close();
      expect(stored).toMatchObject({ currentBeitragId: 'b1', positionSeconds: 4.5, simulation: false });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('adds the position age column to an existing database without losing the stored status', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'videowand-live-db-'));
    try {
      const path = join(tmp, 'wall.sqlite');
      let db = openDatabase(path, 'secret');
      db.exec('ALTER TABLE player_status DROP COLUMN position_age_ms');
      db.exec('ALTER TABLE player_status DROP COLUMN simulation');
      db.prepare("INSERT INTO player_status VALUES (1, 'b1', 4.5, 1, 10, 20, 0, ?)").run('2026-12-22T11:59:58.000Z');
      db.close();
      db = openDatabase(path, 'secret');
      const stored = new PlayerStatusRepo(db, () => new Date('2026-12-22T12:00:00.000Z')).get();
      db.close();
      expect(stored).toMatchObject({ currentBeitragId: 'b1', positionSeconds: 4.5, positionAgeMs: 2000 });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
