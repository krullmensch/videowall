import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeviceInstagramStoryRenderJob } from '@videowand/shared';
import type { InstagramServerConfig } from '../src/config.js';
import type { InstagramStoryProvider, RemoteInstagramStory } from '../src/instagram/provider.js';
import { DeviceClient } from '../../worker/src/deviceClient.js';
import { StoryExpiryStore } from '../../worker/src/storyExpiryStore.js';
import { PlaylistSyncManager } from '../../worker/src/playlistSync.js';
import { StoryRenderer } from '../../worker/src/storyRenderer.js';
import type { WorkerConfig } from '../../worker/src/config.js';
import { createTestApp, TEST_DEVICE_TOKEN } from './helpers.js';

/**
 * Full Instagram Stories pipeline across process boundaries: wall-server over real HTTP, the real
 * wall-worker classes rendering with real ffmpeg/ffprobe (libx264), and the Mac's playlist.json.
 */

const hasTool = (bin: string): boolean => spawnSync(bin, ['-version'], { stdio: 'ignore' }).status === 0;
const toolsAvailable = hasTool('ffmpeg') && hasTool('ffprobe');
if (!toolsAvailable) console.warn('Instagram-E2E: ffmpeg/ffprobe fehlen - Test wird übersprungen.');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CONFIG: InstagramServerConfig = {
  encryptionKey: 'c'.repeat(64),
  meta: { appId: 'test-app-id', appSecret: 'test-app-secret', publicBaseUrl: 'https://wall.example.org' },
};
const IG_MEDIA_ID = 'ig-story-e2e-1';
const SILENT = { info: () => undefined, warn: () => undefined, error: () => undefined };

type T = Awaited<ReturnType<typeof createTestApp>>;

function probeVideo(path: string): { width: number; height: number; duration: number } {
  const out = execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path], {
    encoding: 'utf8',
  });
  const json = JSON.parse(out) as {
    streams: Array<{ codec_type: string; width?: number; height?: number }>;
    format: { duration: string };
  };
  const video = json.streams.find((s) => s.codec_type === 'video')!;
  return { width: video.width!, height: video.height!, duration: Number(json.format.duration) };
}

/**
 * Grayscale pixels of the left monitor (x 0..1079) of one frame. With a flat gray source the left
 * monitor is a uniform blurred gray, so near-black *and* near-white pixels can only come from the QR card.
 */
function leftMonitorContrast(path: string): { dark: number; bright: number } {
  const raw = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-ss', '1', '-i', path, '-frames:v', '1', '-vf', 'crop=1080:1920:0:0,format=gray', '-f', 'rawvideo', '-'],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  let dark = 0;
  let bright = 0;
  for (const value of raw) {
    if (value < 40) dark += 1;
    else if (value > 215) bright += 1;
  }
  return { dark, bright };
}

describe.skipIf(!toolsAvailable)('Instagram Stories end-to-end (server → worker → playlist.json)', () => {
  let t: T;
  let base: string;
  let current: Date;
  let sourceMp4: string;
  let mediaDir: string;
  let cookie: string;
  let client: DeviceClient;
  let expiryStore: StoryExpiryStore;
  let playlistSync: PlaylistSyncManager;
  let renderer: StoryRenderer;
  let remoteStories: RemoteInstagramStory[];

  const now = () => current;
  const readLocalPlaylist = () =>
    JSON.parse(readFileSync(join(mediaDir, 'playlist.json'), 'utf8')) as { items: string[]; playNow: string | null; revision: number };
  const admin = async (method: 'GET' | 'POST' | 'PATCH', path: string, body?: object) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  };
  /** One worker job tick: fetch the next job over HTTP and render it with the real StoryRenderer. */
  const workerRenderNext = async (): Promise<DeviceInstagramStoryRenderJob> => {
    const next = await client.getNextRenderJob();
    expect(next, 'server should hand out a story render job').not.toBeNull();
    expect(next!.job.jobType).toBe('instagram_story');
    const job = next!.job as DeviceInstagramStoryRenderJob;
    await renderer.renderJob(job);
    return job;
  };

  beforeAll(async () => {
    current = new Date(2026, 11, 9, 12, 0, 0);
    remoteStories = [];

    const provider: InstagramStoryProvider = {
      buildAuthorizeUrl: () => 'https://example.invalid/authorize',
      exchangeCodeForLongLivedToken: async () => { throw new Error('not used'); },
      refreshLongLivedToken: async () => { throw new Error('not used'); },
      fetchActiveStories: async () => remoteStories.map((story) => ({ ...story })),
      downloadMedia: async (_url, targetPath) => { copyFileSync(sourceMp4, targetPath); },
    };

    t = await createTestApp({ now, instagram: CONFIG, instagramProvider: provider });
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = t.app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    cookie = await t.loginAdmin();

    // A real 1080×1920 portrait story video (flat gray, 5 s) as the "Instagram CDN" source.
    sourceMp4 = join(t.tempDir, 'ig-source.mp4');
    execFileSync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'color=c=0x808080:s=1080x1920:d=5:r=30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', sourceMp4,
    ], { stdio: 'ignore' });

    mediaDir = join(t.tempDir, 'wall-media');
    mkdirSync(mediaDir, { recursive: true });
    const workerConfig: WorkerConfig = {
      serverUrl: base,
      deviceToken: TEST_DEVICE_TOKEN,
      mediaDir,
      playlistPollMs: 1000,
      jobPollMs: 1000,
      expiryCheckMs: 1000,
      heartbeatIntervalMs: 1000,
      archivePollMs: 1000,
      storyRenderMode: 'immediate_throttled',
      renderFensterStart: '01:00',
      renderFensterEnde: '06:00',
      ffmpegBin: 'ffmpeg',
      ffprobeBin: 'ffprobe',
      encoder: 'libx264',
      ffmpegThreads: 4,
      useTaskPolicy: false, // no taskpolicy throttling wrapper in tests
    };
    client = new DeviceClient({ serverUrl: base, deviceToken: TEST_DEVICE_TOKEN });
    expiryStore = new StoryExpiryStore(mediaDir);
    // orphanGraceMs 0: a story file that left the server playlist is removed on the very next sync (deterministic).
    playlistSync = new PlaylistSyncManager({ mediaDir, expiryStore, orphanGraceMs: 0 });
    renderer = new StoryRenderer({
      config: workerConfig,
      client,
      expiryStore,
      playlistSync,
      now,
      log: SILENT,
      fertigRetryDelaysMs: [],
    });
  }, 60_000);

  afterAll(async () => {
    await t?.cleanup();
  });

  it('syncs, renders 3240×1920 with QR, swaps seamlessly on preset change and expires locally and via server', async () => {
    const ig = t.app.ctx.instagram;
    const channel = ig.findChannelByHandle('design_hsbi')!;

    // ---- 2. Admin enables design_hsbi with center_blur_qr, token is connected, sync is triggered.
    const settings = await admin('PATCH', '/api/admin/instagram/settings', { minVideoDurationSec: 5 });
    expect(settings.status).toBe(200);
    const enabled = await admin('PATCH', `/api/admin/instagram/channels/${channel.id}`, { enabled: true, presetId: 'center_blur_qr' });
    expect(enabled.status).toBe(200);
    expect(enabled.json.channel).toMatchObject({ enabled: true, presetId: 'center_blur_qr', presetConfig: { showQr: true, qrPlacement: 'both' } });
    ig.setChannelToken(channel.id, {
      igUserId: '17841400000000',
      accessTokenEnc: t.app.ctx.instagramTokenCrypto!.encrypt('IGAAe2eTOKEN1234567890abcdefXYZ'),
      tokenExpiresAt: new Date(current.getTime() + 50 * DAY).toISOString(),
      tokenRefreshedAt: current.toISOString(),
    });

    const posted = new Date(current.getTime() - HOUR);
    remoteStories = [{
      id: IG_MEDIA_ID,
      mediaType: 'VIDEO',
      mediaUrl: 'https://cdn.example/ig-story-e2e-1.mp4',
      thumbnailUrl: 'https://cdn.example/ig-story-e2e-1.jpg',
      timestamp: posted.toISOString().replace(/\.\d{3}Z$/, '+0000'),
    }];
    const sync = await admin('POST', '/api/admin/instagram/sync');
    expect(sync.status).toBe(200);

    const overview = await admin('GET', '/api/admin/instagram');
    expect(overview.json.stories).toHaveLength(1);
    const story = overview.json.stories[0] as { id: string; renderStatus: string; expiresAt: string };
    expect(story).toMatchObject({ renderStatus: 'geplant', expiresAt: new Date(posted.getTime() + DAY).toISOString() });
    // Not playable before it is rendered.
    expect((await client.getPlaylist()).items).toEqual([]);

    // ---- 3. Worker: job → media download → 3240×1920 render with QR → fertig → playlist.json.
    const firstJob = await workerRenderNext();
    expect(firstJob).toMatchObject({ storyId: story.id, presetId: 'center_blur_qr', channelHandle: 'design_hsbi', sourceKind: 'video' });
    const firstFile = `${firstJob.outputId}.mp4`;

    // ---- 4. Output file and playlist.json.
    const firstPath = join(mediaDir, firstFile);
    expect(existsSync(firstPath)).toBe(true);
    const firstProbe = probeVideo(firstPath);
    expect(firstProbe).toMatchObject({ width: 3240, height: 1920 });
    expect(firstProbe.duration).toBeGreaterThan(4.5);
    const qr = leftMonitorContrast(firstPath);
    expect(qr.dark, 'QR modules (dark) on the left monitor').toBeGreaterThan(5000);
    expect(qr.bright, 'QR card (bright) on the left monitor').toBeGreaterThan(5000);

    expect(readLocalPlaylist().items).toEqual([firstFile]);
    expect(ig.getStoryById(story.id)).toMatchObject({ renderStatus: 'fertig', activeRenderId: firstJob.outputId });
    expect(existsSync(join(mediaDir, '.render-work', firstJob.outputId))).toBe(false);
    // Nothing left to render.
    expect(await client.getNextRenderJob()).toBeNull();

    // ---- 5. Preset switch to sync_3x: old render stays live while the new one is rendered.
    const switched = await admin('PATCH', `/api/admin/instagram/channels/${channel.id}`, { presetId: 'sync_3x' });
    expect(switched.status).toBe(200);
    expect(switched.json.channel).toMatchObject({ presetId: 'sync_3x', presetConfig: {} });

    const during = await client.getPlaylist();
    expect(during.items).toEqual([firstJob.outputId]);
    playlistSync.syncFromServer(during, current);
    expect(readLocalPlaylist().items).toEqual([firstFile]);
    expect(existsSync(firstPath)).toBe(true);

    const secondJob = await workerRenderNext();
    expect(secondJob).toMatchObject({ storyId: story.id, presetId: 'sync_3x' });
    expect(secondJob.outputId).not.toBe(firstJob.outputId);
    const secondFile = `${secondJob.outputId}.mp4`;
    const secondPath = join(mediaDir, secondFile);

    expect(probeVideo(secondPath)).toMatchObject({ width: 3240, height: 1920 });
    // sync_3x shows the flat gray story on all monitors: no QR card any more.
    expect(leftMonitorContrast(secondPath)).toEqual({ dark: 0, bright: 0 });
    // Seamless swap: playlist.json points to the new render only, the old file is cleaned up.
    expect(readLocalPlaylist().items).toEqual([secondFile]);
    expect(existsSync(firstPath)).toBe(false);
    expect(ig.getStoryById(story.id)).toMatchObject({ renderStatus: 'fertig', activeRenderId: secondJob.outputId });
    expect(await client.getNextRenderJob()).toBeNull();

    // ---- 6. Expiry: past expiresAt both the offline check and the server sync remove the story.
    const playlistBefore = readFileSync(join(mediaDir, 'playlist.json'), 'utf8');
    current = new Date(Date.parse(story.expiresAt) + 60_000);

    // 6a. Offline (server unreachable): local expiry store alone clears playlist.json and the file.
    expect(playlistSync.enforceLocalExpiry(current)).toBe(1);
    const offline = readLocalPlaylist();
    expect(offline.items).toEqual([]);
    expect(offline.playNow).toBeNull();
    expect(offline.revision).toBe(JSON.parse(playlistBefore).revision);
    expect(existsSync(secondPath)).toBe(false);
    expect(expiryStore.listExpired(current)).toEqual([]);

    // 6b. Server path, independent of the local expiry store: the server expires the story itself and the
    //     worker's sync (with an empty expiry store) mirrors that into playlist.json.
    const freshDir = mkdtempSync(join(tmpdir(), 'ig-e2e-expiry-'));
    try {
      copyFileSync(sourceMp4, secondPath); // pretend the stale render is still on disk
      const serverOnlySync = new PlaylistSyncManager({ mediaDir, expiryStore: new StoryExpiryStore(freshDir), orphanGraceMs: 0 });
      const serverPlaylist = await client.getPlaylist();
      expect(serverPlaylist.items).toEqual([]);
      expect(serverPlaylist.revision).toBeGreaterThan(JSON.parse(playlistBefore).revision);
      serverOnlySync.syncFromServer(serverPlaylist, current);
      expect(readLocalPlaylist()).toMatchObject({ items: [], revision: serverPlaylist.revision });
      expect(existsSync(secondPath)).toBe(false);
    } finally {
      rmSync(freshDir, { recursive: true, force: true });
    }
    expect(ig.getStoryById(story.id)!.status).toBe('expired');
    expect(await client.getNextRenderJob()).toBeNull();
  }, 300_000);
});
