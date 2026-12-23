import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DevicePlaylistResponse } from '@videowand/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWorkerConfig } from '../src/config.js';
import { DeviceClient } from '../src/deviceClient.js';
import { PlaylistSyncManager } from '../src/playlistSync.js';
import { StoryExpiryStore } from '../src/storyExpiryStore.js';

const STORY = 'story_s1_abcd1234';
const STORY_FILE = `${STORY}.mp4`;

let mediaDir: string;
let expiryStore: StoryExpiryStore;
let manager: PlaylistSyncManager;

function serverPlaylist(overrides: Partial<DevicePlaylistResponse> = {}): DevicePlaylistResponse {
  return {
    items: ['b1', STORY],
    fallbackId: null,
    playNow: null,
    revision: 1,
    rotations: ['cw', 'cw', 'cw'],
    fps: 30,
    ...overrides,
  };
}

const fullLocal = (overrides: Record<string, unknown> = {}) => ({
  items: ['b1.mp4', STORY_FILE],
  fallback: null,
  playNow: null,
  revision: 1,
  rotations: ['cw', 'cw', 'cw'],
  fps: 30,
  calibration: { active: false, bezelPx: 99 },
  laufzeitbalken: true,
  ...overrides,
});

const readPlaylist = () => JSON.parse(readFileSync(join(mediaDir, 'playlist.json'), 'utf8'));
const touch = (name: string) => writeFileSync(join(mediaDir, name), 'video');

beforeEach(() => {
  mediaDir = mkdtempSync(join(tmpdir(), 'worker-sync-'));
  expiryStore = new StoryExpiryStore(mediaDir);
  manager = new PlaylistSyncManager({ mediaDir, expiryStore });
});

afterEach(() => {
  rmSync(mediaDir, { recursive: true, force: true });
});

describe('PlaylistSyncManager', () => {
  it('writes laufzeitbalken into playlist.json, defaults to on, and keeps it on local expiry', () => {
    manager.syncFromServer(serverPlaylist());
    expect(readPlaylist().laufzeitbalken).toBe(true);

    expiryStore.record(STORY_FILE, new Date('2026-01-01T12:00:00.000Z').toISOString());
    manager.syncFromServer(serverPlaylist({ laufzeitbalken: false }), new Date('2026-01-01T11:00:00.000Z'));
    expect(readPlaylist().laufzeitbalken).toBe(false);

    manager.enforceLocalExpiry(new Date('2026-01-01T13:00:00.000Z'));
    expect(readPlaylist()).toMatchObject({ items: ['b1.mp4'], laufzeitbalken: false });
  });

  it('forwards playNowRevision to the player and keeps it when expiry rewrites playlist.json', () => {
    expiryStore.record(STORY_FILE, new Date('2026-01-01T12:00:00.000Z').toISOString());
    manager.syncFromServer(
      serverPlaylist({ playNow: 'b1', playNowRevision: 4, revision: 6 }),
      new Date('2026-01-01T11:00:00.000Z'),
    );
    expect(readPlaylist()).toMatchObject({ playNow: 'b1.mp4', playNowRevision: 4, revision: 6 });

    manager.enforceLocalExpiry(new Date('2026-01-01T13:00:00.000Z'));
    expect(readPlaylist()).toMatchObject({ items: ['b1.mp4'], playNow: null, playNowRevision: 4, revision: 6 });
  });

  it('maps server item IDs, fallbackId, playNow and calibration into playlist.json atomically', () => {
    manager.syncFromServer(
      serverPlaylist({
        items: ['b1', STORY, 'b2'],
        fallbackId: 'notfall',
        playNow: 'b2',
        revision: 7,
        rotations: ['ccw', 'cw', 'ccw'],
        fps: 60,
        calibration: { active: true, bezelPx: 112 },
      }),
    );

    expect(readPlaylist()).toEqual(
      fullLocal({
        items: ['b1.mp4', STORY_FILE, 'b2.mp4'],
        fallback: 'notfall.mp4',
        playNow: 'b2.mp4',
        revision: 7,
        rotations: ['ccw', 'cw', 'ccw'],
        fps: 60,
        calibration: { active: true, bezelPx: 112 },
      }),
    );
    expect(readdirSync(mediaDir).filter((n) => n.includes('.tmp'))).toEqual([]);

    manager.syncFromServer(serverPlaylist({ items: ['b1'], playNow: null, revision: 8 }));
    expect(readPlaylist()).toEqual(fullLocal({ items: ['b1.mp4'], playNow: null, revision: 8 }));
  });

  it('Review Focus #5: removes expired stories locally from playlist.json while server is unreachable, keeping metadata/revision and setting playNow to null', () => {
    touch('b1.mp4');
    touch(STORY_FILE);
    manager.syncFromServer(
      serverPlaylist({
        fallbackId: 'notfall',
        playNow: STORY,
        revision: 42,
        rotations: ['ccw', 'cw', 'cw'],
        fps: 50,
        calibration: { active: true, bezelPx: 105 },
      }),
    );
    expect(readPlaylist()).toEqual(
      fullLocal({
        items: ['b1.mp4', STORY_FILE],
        fallback: 'notfall.mp4',
        playNow: STORY_FILE,
        revision: 42,
        rotations: ['ccw', 'cw', 'cw'],
        fps: 50,
        calibration: { active: true, bezelPx: 105 },
      }),
    );
    expiryStore.record(STORY_FILE, '2026-12-09T12:00:00.000Z');

    // Before expiry nothing happens.
    expect(manager.enforceLocalExpiry(new Date('2026-12-09T11:59:00.000Z'))).toBe(0);
    expect(readPlaylist().items).toEqual(['b1.mp4', STORY_FILE]);
    expect(existsSync(join(mediaDir, STORY_FILE))).toBe(true);

    expect(manager.enforceLocalExpiry(new Date('2026-12-09T12:01:00.000Z'))).toBe(1);

    expect(readPlaylist()).toEqual(
      fullLocal({
        items: ['b1.mp4'],
        fallback: 'notfall.mp4',
        playNow: null,
        revision: 42,
        rotations: ['ccw', 'cw', 'cw'],
        fps: 50,
        calibration: { active: true, bezelPx: 105 },
      }),
    );
    expect(existsSync(join(mediaDir, STORY_FILE))).toBe(false);
    expect(existsSync(join(mediaDir, 'b1.mp4'))).toBe(true);
    expect(expiryStore.listExpired(new Date('2026-12-09T12:01:00.000Z'))).toEqual([]);
  });

  it('keeps an expired story file while it is actively playing and deletes it once playback moved on', () => {
    touch(STORY_FILE);
    manager.syncFromServer(serverPlaylist({ items: [STORY], revision: 3 }));
    expiryStore.record(STORY_FILE, '2026-12-09T12:00:00.000Z');
    manager.markActivePlayback(STORY_FILE);
    const later = new Date('2026-12-09T12:01:00.000Z');

    manager.enforceLocalExpiry(later);
    expect(readPlaylist()).toEqual(fullLocal({ items: [], playNow: null, revision: 3 }));
    expect(existsSync(join(mediaDir, STORY_FILE))).toBe(true);

    manager.markActivePlayback(null);
    manager.enforceLocalExpiry(new Date('2026-12-09T12:02:00.000Z'));
    expect(existsSync(join(mediaDir, STORY_FILE))).toBe(false);
  });

  it('filters stories that already expired locally out of a server playlist and drops their files', () => {
    touch(STORY_FILE);
    touch('b1.mp4');
    expiryStore.record(STORY_FILE, '2026-12-09T12:00:00.000Z');

    manager.syncFromServer(
      serverPlaylist({ items: ['b1', STORY], playNow: STORY, revision: 5 }),
      new Date('2026-12-09T12:30:00.000Z'),
    );

    expect(readPlaylist()).toEqual(fullLocal({ items: ['b1.mp4'], playNow: null, revision: 5 }));
    expect(existsSync(join(mediaDir, STORY_FILE))).toBe(false);
    expect(existsSync(join(mediaDir, 'b1.mp4'))).toBe(true);
  });

  it('survives missing or corrupt .story-expiry.json and playlist.json without throwing and cleans up orphaned files', () => {
    // missing everything
    expect(() => manager.enforceLocalExpiry(new Date())).not.toThrow();

    writeFileSync(join(mediaDir, '.story-expiry.json'), '{not json');
    writeFileSync(join(mediaDir, 'playlist.json'), 'garbage');
    touch('b1.mp4');
    touch(STORY_FILE);
    touch('story_gone_00000000.mp4');
    touch('notes.txt');

    expect(() => manager.enforceLocalExpiry(new Date())).not.toThrow();
    expect(() => manager.syncFromServer(serverPlaylist({ items: ['b1', STORY], revision: 9 }))).not.toThrow();

    expect(readPlaylist()).toEqual(fullLocal({ items: ['b1.mp4', STORY_FILE], playNow: null, revision: 9 }));
    expect(existsSync(join(mediaDir, 'story_gone_00000000.mp4'))).toBe(false);
    expect(existsSync(join(mediaDir, STORY_FILE))).toBe(true);
    expect(existsSync(join(mediaDir, 'b1.mp4'))).toBe(true);
    expect(existsSync(join(mediaDir, 'notes.txt'))).toBe(true);
    // store was healed
    expiryStore.record(STORY_FILE, '2026-12-10T00:00:00.000Z');
    expect(JSON.parse(readFileSync(join(mediaDir, '.story-expiry.json'), 'utf8'))).toEqual({
      [STORY_FILE]: '2026-12-10T00:00:00.000Z',
    });
  });

  it('keeps files of queued contributions outside their play range (keepMediaIds) without playing them', () => {
    for (const name of ['b1.mp4', 'future.mp4', 'orphan.mp4']) touch(name);
    manager.syncFromServer(serverPlaylist({ items: ['b1'], keepMediaIds: ['future'] }));
    expect(readPlaylist().items).toEqual(['b1.mp4']);
    expect(existsSync(join(mediaDir, 'future.mp4'))).toBe(true);
    expect(existsSync(join(mediaDir, 'orphan.mp4'))).toBe(false);

    manager.syncFromServer(serverPlaylist({ items: ['b1'], keepMediaIds: [] }));
    expect(existsSync(join(mediaDir, 'future.mp4'))).toBe(false);
  });

  it('cleans up orphaned regular .mp4 files while sparing items, fallback, keepArchiveIds, activePlayback, dotfiles and .tmp files', () => {
    touch('b1.mp4');
    touch('old-beitrag.mp4');
    touch('notfall.mp4');
    touch('archive-pending.mp4');
    touch('playing-now.mp4');
    touch('.hidden-preview.mp4');
    touch('rendering.mp4.tmp');
    touch('notes.txt');

    manager.markActivePlayback('playing-now.mp4');
    manager.syncFromServer(
      serverPlaylist({
        items: ['b1'],
        fallbackId: 'notfall',
        keepArchiveIds: ['archive-pending'],
        revision: 2,
      }),
    );

    expect(existsSync(join(mediaDir, 'old-beitrag.mp4'))).toBe(false);
    expect(existsSync(join(mediaDir, 'b1.mp4'))).toBe(true);
    expect(existsSync(join(mediaDir, 'notfall.mp4'))).toBe(true);
    expect(existsSync(join(mediaDir, 'archive-pending.mp4'))).toBe(true);
    expect(existsSync(join(mediaDir, 'playing-now.mp4'))).toBe(true);
    expect(existsSync(join(mediaDir, '.hidden-preview.mp4'))).toBe(true);
    expect(existsSync(join(mediaDir, 'rendering.mp4.tmp'))).toBe(true);
    expect(existsSync(join(mediaDir, 'notes.txt'))).toBe(true);
  });

  it('spares orphaned .mp4 files younger than orphanGraceMs', () => {
    const graceful = new PlaylistSyncManager({ mediaDir, expiryStore, orphanGraceMs: 60_000 });
    touch('story_fresh_11111111.mp4');
    touch('story_stale_22222222.mp4');
    touch('beitrag_fresh.mp4');
    touch('beitrag_stale.mp4');
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(mediaDir, 'story_stale_22222222.mp4'), old, old);
    utimesSync(join(mediaDir, 'beitrag_stale.mp4'), old, old);

    graceful.syncFromServer(serverPlaylist({ items: ['b1'], revision: 2 }));

    expect(existsSync(join(mediaDir, 'story_fresh_11111111.mp4'))).toBe(true);
    expect(existsSync(join(mediaDir, 'story_stale_22222222.mp4'))).toBe(false);
    expect(existsSync(join(mediaDir, 'beitrag_fresh.mp4'))).toBe(true);
    expect(existsSync(join(mediaDir, 'beitrag_stale.mp4'))).toBe(false);
  });

  it('creates mediaDir on first sync', () => {
    const nested = join(mediaDir, 'nested', 'media');
    new PlaylistSyncManager({ mediaDir: nested }).syncFromServer(serverPlaylist({ items: [], revision: 0 }));
    expect(JSON.parse(readFileSync(join(nested, 'playlist.json'), 'utf8'))).toEqual(
      fullLocal({ items: [], revision: 0 }),
    );
  });
});

describe('StoryExpiryStore', () => {
  it('records, lists expired, removes and prunes atomically', () => {
    expiryStore.record('story_a_11111111.mp4', '2026-12-09T10:00:00.000Z');
    expiryStore.record('story_b_22222222.mp4', '2026-12-09T20:00:00.000Z');
    expiryStore.record('story_c_33333333.mp4', '2026-12-09T09:00:00.000Z');

    expect(expiryStore.listExpired(new Date('2026-12-09T12:00:00.000Z')).sort()).toEqual([
      'story_a_11111111.mp4',
      'story_c_33333333.mp4',
    ]);

    expiryStore.remove('story_a_11111111.mp4');
    expiryStore.pruneToSet(new Set(['story_b_22222222.mp4']));
    expect(JSON.parse(readFileSync(join(mediaDir, '.story-expiry.json'), 'utf8'))).toEqual({
      'story_b_22222222.mp4': '2026-12-09T20:00:00.000Z',
    });
    expect(readdirSync(mediaDir).filter((n) => n.includes('.tmp'))).toEqual([]);
  });

  it('ignores entries with unparseable timestamps', () => {
    writeFileSync(
      join(mediaDir, '.story-expiry.json'),
      JSON.stringify({ 'story_a_11111111.mp4': 'nope', 'story_b_22222222.mp4': '2026-12-09T10:00:00.000Z', x: 5 }),
    );
    expect(expiryStore.listExpired(new Date('2026-12-10T00:00:00.000Z'))).toEqual(['story_b_22222222.mp4']);
  });
});

describe('readWorkerConfig', () => {
  it('applies defaults and parses overrides', () => {
    const cfg = readWorkerConfig({ WALL_SERVER_URL: 'https://wall.example/', WALL_DEVICE_TOKEN: 'tok', HOME: '/Users/x' });
    expect(cfg).toMatchObject({
      serverUrl: 'https://wall.example',
      deviceToken: 'tok',
      mediaDir: '/Users/x/WallMedia',
      playlistPollMs: 12_000,
      jobPollMs: 5_000,
      expiryCheckMs: 60_000,
      heartbeatIntervalMs: 10_000,
      archivePollMs: 30_000,
      storyRenderMode: 'immediate_throttled',
      renderFensterStart: '01:00',
      renderFensterEnde: '06:00',
      ffmpegBin: 'ffmpeg',
      ffprobeBin: 'ffprobe',
      encoder: 'h264_videotoolbox',
      ffmpegThreads: 2,
      useTaskPolicy: true,
    });

    const custom = readWorkerConfig({
      WALL_SERVER_URL: 'http://s',
      WALL_DEVICE_TOKEN: 't',
      WALL_MEDIA_DIR: '/m',
      WALL_STORY_RENDER_MODE: 'window_only',
      WALL_ENCODER: 'libx264',
      WALL_FFMPEG_THREADS: '4',
      WALL_USE_TASKPOLICY: 'false',
      WALL_EXPIRY_CHECK_MS: '1000',
      WALL_HEARTBEAT_INTERVAL_MS: '2500',
      WALL_ARCHIVE_POLL_MS: '45000',
    });
    expect(custom).toMatchObject({
      mediaDir: '/m',
      storyRenderMode: 'window_only',
      encoder: 'libx264',
      ffmpegThreads: 4,
      useTaskPolicy: false,
      expiryCheckMs: 1000,
      heartbeatIntervalMs: 2500,
      archivePollMs: 45000,
    });
  });

  it('rejects missing credentials and invalid enum values', () => {
    expect(() => readWorkerConfig({})).toThrow(/WALL_SERVER_URL/);
    expect(() => readWorkerConfig({ WALL_SERVER_URL: 'http://s' })).toThrow(/WALL_DEVICE_TOKEN/);
    expect(() =>
      readWorkerConfig({ WALL_SERVER_URL: 'http://s', WALL_DEVICE_TOKEN: 't', WALL_ENCODER: 'x265' }),
    ).toThrow(/WALL_ENCODER/);
  });
});

describe('DeviceClient', () => {
  let server: Server;
  let baseUrl: string;
  const seen: Array<{ method?: string; url?: string; auth?: string; headers: Record<string, string | string[] | undefined>; body: string }> = [];
  let responder: (url: string, method?: string) => { status: number; body?: string | Buffer; headers?: Record<string, string> };

  beforeEach(async () => {
    seen.length = 0;
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({
          method: req.method,
          url: req.url,
          auth: req.headers.authorization,
          headers: req.headers,
          body: Buffer.concat(chunks).toString(),
        });
        const r = responder(req.url ?? '', req.method);
        res.writeHead(r.status, r.headers);
        res.end(r.body);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('sends the bearer token, parses the playlist and treats 204 on render-jobs/next as null', async () => {
    const playlist = serverPlaylist({ revision: 3 });
    responder = (url) =>
      url === '/api/device/playlist'
        ? { status: 200, body: JSON.stringify(playlist), headers: { 'content-type': 'application/json' } }
        : { status: 204 };
    const client = new DeviceClient({ serverUrl: baseUrl, deviceToken: 'secret' });

    expect(await client.getPlaylist()).toEqual(playlist);
    expect(await client.getNextRenderJob()).toBeNull();
    expect(seen.map((s) => [s.url, s.auth])).toEqual([
      ['/api/device/playlist', 'Bearer secret'],
      ['/api/device/render-jobs/next', 'Bearer secret'],
    ]);
  });

  it('downloads story media and contribution assets atomically and reports statuses as JSON', async () => {
    responder = (url) => {
      if (url.endsWith('/media')) {
        return { status: 200, body: Buffer.from('mediabytes'), headers: { 'content-type': 'video/mp4' } };
      }
      if (url.startsWith('/api/device/assets/')) {
        return { status: 200, body: Buffer.from('assetbytes'), headers: { 'content-type': 'image/png' } };
      }
      return { status: 200, body: '{"ignored":false}', headers: { 'content-type': 'application/json' } };
    };
    const client = new DeviceClient({ serverUrl: baseUrl, deviceToken: 'secret' });
    mkdirSync(join(mediaDir, 'dl'));
    const storyTarget = join(mediaDir, 'dl', 'story-source.bin');
    const assetTarget = join(mediaDir, 'dl', 'asset-1');

    await client.downloadStoryMedia('s1', storyTarget);
    expect(readFileSync(storyTarget, 'utf8')).toBe('mediabytes');
    await client.downloadAsset('a/1', assetTarget);
    expect(readFileSync(assetTarget, 'utf8')).toBe('assetbytes');
    expect(readdirSync(join(mediaDir, 'dl')).sort()).toEqual(['asset-1', 'story-source.bin']);
    expect(seen[0]).toMatchObject({ url: '/api/device/instagram/stories/s1/media', auth: 'Bearer secret' });
    expect(seen[1]).toMatchObject({ url: '/api/device/assets/a%2F1', auth: 'Bearer secret' });

    await client.reportStoryStatus('s1', { status: 'laeuft', fortschritt: 10, configHash: 'abc' });
    expect(seen[2]).toMatchObject({ method: 'POST', url: '/api/device/instagram/render-jobs/s1/status', auth: 'Bearer secret' });
    expect(JSON.parse(seen[2]!.body)).toEqual({ status: 'laeuft', fortschritt: 10, configHash: 'abc' });
  });

  it('sends heartbeat, polls archive uploads, streams PUT rendered video, and reports missing video', async () => {
    let archiveCall = 0;
    responder = (url, method) => {
      if (url === '/api/device/heartbeat' && method === 'POST') {
        return { status: 200, body: '{"ok":true}', headers: { 'content-type': 'application/json' } };
      }
      if (url === '/api/device/archive-uploads/next') {
        archiveCall += 1;
        return archiveCall === 1
          ? { status: 200, body: '{"beitragId":"b1"}', headers: { 'content-type': 'application/json' } }
          : { status: 204 };
      }
      if (url === '/api/device/beitraege/b1/rendered' && method === 'PUT') {
        return { status: 200, body: '{"archived":true}', headers: { 'content-type': 'application/json' } };
      }
      if (url === '/api/device/beitraege/b2/rendered-missing' && method === 'POST') {
        return { status: 204 };
      }
      return { status: 404, body: '{"error":"not found"}' };
    };
    const client = new DeviceClient({ serverUrl: baseUrl, deviceToken: 'secret' });

    await client.sendHeartbeat({
      currentBeitragId: 'b1',
      positionSeconds: 4.5,
      ndiActive: true,
      diskUsedBytes: 100,
      diskFreeBytes: 200,
    });
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/api/device/heartbeat', auth: 'Bearer secret' });
    expect(JSON.parse(seen[0]!.body)).toEqual({
      currentBeitragId: 'b1',
      positionSeconds: 4.5,
      ndiActive: true,
      diskUsedBytes: 100,
      diskFreeBytes: 200,
    });

    expect(await client.getNextArchiveUpload()).toEqual({ beitragId: 'b1' });
    expect(await client.getNextArchiveUpload()).toBeNull();

    const videoFile = join(mediaDir, 'b1.mp4');
    writeFileSync(videoFile, 'mp4-stream-payload');
    await expect(client.uploadRenderedVideo('b1', videoFile)).resolves.toEqual({ archived: true });
    expect(seen[3]).toMatchObject({
      method: 'PUT',
      url: '/api/device/beitraege/b1/rendered',
      auth: 'Bearer secret',
      body: 'mp4-stream-payload',
    });
    expect(seen[3]!.headers['content-type']).toBe('video/mp4');
    expect(seen[3]!.headers['content-length']).toBe(String(Buffer.byteLength('mp4-stream-payload')));

    await expect(client.reportRenderedVideoMissing('b2')).resolves.toBeUndefined();
    expect(seen[4]).toMatchObject({
      method: 'POST',
      url: '/api/device/beitraege/b2/rendered-missing',
      auth: 'Bearer secret',
    });
  });

  it('throws DeviceApiError on HTTP errors and leaves no partial download behind', async () => {
    responder = () => ({ status: 404, body: '{"error":"Datei nicht gefunden."}' });
    const client = new DeviceClient({ serverUrl: baseUrl, deviceToken: 'secret' });
    const target = join(mediaDir, 'x.bin');

    await expect(client.downloadStoryMedia('nope', target)).rejects.toThrow(/404/);
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(mediaDir).filter((n) => n.includes('.tmp'))).toEqual([]);

    const videoFile = join(mediaDir, 'b1.mp4');
    writeFileSync(videoFile, 'abc');
    await expect(client.uploadRenderedVideo('b1', videoFile)).rejects.toThrow(/PUT \/api\/device\/beitraege\/b1\/rendered -> HTTP 404/);
  });
});
