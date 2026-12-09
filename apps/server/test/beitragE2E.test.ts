import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFullWallClip, type AdminDashboardResponse } from '@videowand/shared';
import { BeitragRenderer } from '../../worker/src/beitragRenderer.js';
import type { WorkerConfig } from '../../worker/src/config.js';
import { DeviceClient } from '../../worker/src/deviceClient.js';
import { HeartbeatReporter } from '../../worker/src/heartbeat.js';
import { PlaylistSyncManager } from '../../worker/src/playlistSync.js';
import { WorkerLoop } from '../../worker/src/workerLoop.js';
import { createTestApp, TEST_DEVICE_TOKEN } from './helpers.js';

/**
 * Full life cycle of a contribution across process boundaries: wall-server over real HTTP (tus upload,
 * admin API, device API), the real wall-worker classes rendering with real ffmpeg/ffprobe (libx264),
 * the files exchanged with wall-player, and the archive export.
 */

const hasTool = (bin: string): boolean => spawnSync(bin, ['-version'], { stdio: 'ignore' }).status === 0;
const toolsAvailable = hasTool('ffmpeg') && hasTool('ffprobe');
if (!toolsAvailable) console.warn('Beitrag-E2E: ffmpeg/ffprobe fehlen - Test wird übersprungen.');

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

const b64 = (value: string): string => Buffer.from(value).toString('base64');

describe.skipIf(!toolsAvailable)('Beitrag end-to-end (upload → render → wall → archive)', () => {
  let t: T;
  let base: string;
  let cookie: string;
  let archiveRoot: string;
  let mediaDir: string;
  let sourceMp4: string;
  let client: DeviceClient;
  let playlistSync: PlaylistSyncManager;
  let heartbeat: HeartbeatReporter;
  let loop: WorkerLoop;
  const problems: string[] = [];

  const log = {
    info: () => undefined,
    warn: (message: string) => { problems.push(message); },
    error: (message: string) => { problems.push(message); },
  };

  const call = async (method: 'GET' | 'POST' | 'PATCH', path: string, body?: object) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  };

  const readLocalPlaylist = () =>
    JSON.parse(readFileSync(join(mediaDir, 'playlist.json'), 'utf8')) as {
      items: string[];
      revision: number;
      rotations: string[];
      fps: number;
      calibration: { active: boolean; bezelPx: number };
    };

  /** What wall-player writes to `<mediaDir>/.player-status.json` every stats interval. */
  const writePlayerStatus = (currentFile: string | null, positionSeconds: number): void => {
    writeFileSync(
      join(mediaDir, '.player-status.json'),
      JSON.stringify({
        updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        currentFile,
        positionSeconds,
        ndiActive: true,
        calibrationActive: false,
        sent: 100,
        repeated: 0,
        skippedFiles: 0,
        blackFrames: 0,
      }),
    );
  };

  const uploadWithTus = async (beitragId: string, filename: string, data: Buffer): Promise<string> => {
    const created = await fetch(`${base}/api/uploads`, {
      method: 'POST',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Upload-Length': String(data.length),
        'Upload-Metadata': `beitragId ${b64(beitragId)},filename ${b64(filename)}`,
      },
    });
    expect(created.status).toBe(201);
    const patched = await fetch(new URL(created.headers.get('location')!, base), {
      method: 'PATCH',
      headers: { 'Tus-Resumable': '1.0.0', 'Upload-Offset': '0', 'Content-Type': 'application/offset+octet-stream' },
      body: new Uint8Array(data),
    });
    expect(patched.status).toBe(204);
    return patched.headers.get('x-asset-id')!;
  };

  beforeAll(async () => {
    archiveRoot = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'videowand-beitrag-e2e-archive-'));
    t = await createTestApp({ archiveRoot });
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = t.app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    cookie = await t.loginAdmin();

    sourceMp4 = join(t.tempDir, 'source.mp4');
    execFileSync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=1.5:r=30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', sourceMp4,
    ], { stdio: 'ignore' });

    mediaDir = join(t.tempDir, 'wall-media');
    mkdirSync(mediaDir, { recursive: true });
    const config: WorkerConfig = {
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
      useTaskPolicy: false,
    };
    client = new DeviceClient({ serverUrl: base, deviceToken: TEST_DEVICE_TOKEN });
    // orphanGraceMs 0: a file that left the server playlist is removed on the very next sync.
    playlistSync = new PlaylistSyncManager({ mediaDir, orphanGraceMs: 0 });
    heartbeat = new HeartbeatReporter({ mediaDir, client, playlistSync });
    const beitragRenderer = new BeitragRenderer({ config, client, playlistSync, log, fertigRetryDelaysMs: [] });
    loop = new WorkerLoop({
      config,
      client,
      renderer: { renderJob: async () => { throw new Error('no story job expected'); } },
      beitragRenderer,
      heartbeat,
      playlistSync,
      log,
    });
  }, 60_000);

  afterAll(async () => {
    await t?.cleanup();
    if (archiveRoot) rmSync(archiveRoot, { recursive: true, force: true });
  });

  it('plays a submitted contribution on the wall and moves it into the archive afterwards', async () => {
    // ---- 1. Draft → tus upload → timeline → submit.
    const draft = await call('POST', '/api/beitraege', { titel: 'Sommer Ausstellung', einreicherName: 'Alex Beispiel' });
    expect(draft.status).toBe(201);
    const id = draft.json.beitrag.id as string;
    const fileName = `${id}.mp4`;
    const assetId = await uploadWithTus(id, 'clip.mp4', readFileSync(sourceMp4));

    const detail = await call('GET', `/api/beitraege/${id}`);
    const asset = detail.json.assets[0];
    expect(asset).toMatchObject({ id: assetId, typ: 'video', breite: 640, hoehe: 360 });
    const patched = await call('PATCH', `/api/beitraege/${id}`, {
      timeline: { version: 1, clips: [createFullWallClip(asset, 0)] },
    });
    expect(patched.status).toBe(200);
    expect((await call('POST', `/api/beitraege/${id}/einreichen`)).json.beitrag.status).toBe('eingereicht');

    // ---- 2. Admin approves and asks for an immediate render.
    expect((await call('POST', `/api/admin/beitraege/${id}/freigeben`)).status).toBe(200);
    const sofort = await call('POST', `/api/admin/beitraege/${id}/sofort-rendern`);
    expect(sofort.json.beitrag).toMatchObject({ renderStatus: 'geplant', sofortRendern: true });

    // ---- 3. Worker renders, reports fertig with preview and syncs playlist.json.
    await loop.tickJob();
    expect(problems).toEqual([]);

    // ---- 4. Rendered file, server state and playlist.json.
    const renderedLocal = join(mediaDir, fileName);
    const probe = probeVideo(renderedLocal);
    expect(probe).toMatchObject({ width: 3240, height: 1920 });
    expect(probe.duration).toBeGreaterThan(1.2);
    expect(t.app.ctx.beitraege.findById(id)).toMatchObject({ renderStatus: 'fertig', renderFortschritt: 100 });
    const preview = await fetch(`${base}/api/beitraege/${id}/preview`);
    expect(preview.headers.get('content-type')).toBe('image/jpeg');
    expect(readLocalPlaylist()).toMatchObject({
      items: [fileName],
      rotations: ['cw', 'cw', 'cw'],
      fps: 30,
      calibration: { active: false, bezelPx: 99 },
    });

    // ---- 5. Player status and preview → heartbeat → admin dashboard.
    writePlayerStatus(fileName, 1.2);
    const livePreview = join(mediaDir, '.player-preview.jpg');
    execFileSync('ffmpeg', ['-y', '-i', renderedLocal, '-frames:v', '1', '-vf', 'scale=640:-2', livePreview], { stdio: 'ignore' });
    await loop.tickHeartbeat();
    expect(problems).toEqual([]);

    const dashboard = (await call('GET', '/api/admin/dashboard')).json as AdminDashboardResponse;
    expect(dashboard.jetztLaeuft.online).toBe(true);
    expect(dashboard.jetztLaeuft.aktuellerBeitrag?.id).toBe(id);
    expect(dashboard.jetztLaeuft.playerStatus).toMatchObject({ positionSeconds: 1.2, ndiActive: true, hasPreviewImage: true });
    const live = await fetch(`${base}/api/admin/player/preview`, { headers: { cookie } });
    expect(live.status).toBe(200);
    expect(live.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await live.arrayBuffer()).equals(readFileSync(livePreview))).toBe(true);

    // ---- 6. Calibration test pattern on and off again.
    expect((await call('POST', '/api/admin/kalibrierung', { active: true })).status).toBe(200);
    await loop.tickPlaylist();
    expect(readLocalPlaylist().calibration).toEqual({ active: true, bezelPx: 99 });
    expect((await call('POST', '/api/admin/kalibrierung', { active: false })).status).toBe(200);
    await loop.tickPlaylist();
    expect(readLocalPlaylist().calibration.active).toBe(false);

    // ---- 7. Archive: gone from the wall, but the Mac keeps the file until it is uploaded.
    const archived = await call('POST', `/api/admin/beitraege/${id}/archivieren`);
    expect(archived.json.beitrag).toMatchObject({ status: 'archiviert', archivStatus: 'warte_auf_video' });
    // The player moved on; otherwise the active-playback guard alone would keep the file.
    writePlayerStatus(null, 0);
    await loop.tickHeartbeat();
    const serverPlaylist = await client.getPlaylist();
    expect(serverPlaylist.items).toEqual([]);
    expect(serverPlaylist.keepArchiveIds).toEqual([id]);
    await loop.tickPlaylist();
    expect(readLocalPlaylist().items).toEqual([]);
    expect(existsSync(renderedLocal)).toBe(true);

    // ---- 8. Archive upload → export folder → server and Mac copies removed.
    const assetPath = t.app.ctx.beitraege.findById(id)!.assets[0]!.pfad;
    const previewPath = t.app.ctx.storage.findPreview(id)!.path;
    const renderedBytes = readFileSync(renderedLocal);
    expect(existsSync(assetPath)).toBe(true);

    await loop.tickArchive();
    expect(problems).toEqual([]);

    const exported = t.app.ctx.beitraege.findById(id)!;
    expect(exported.archivStatus).toBe('exportiert');
    const folder = join(archiveRoot, exported.archivPfad!);
    expect(readFileSync(join(folder, 'video.mp4')).equals(renderedBytes)).toBe(true);
    expect(readdirSync(join(folder, 'originale'))).toEqual(['clip.mp4']);
    expect(readFileSync(join(folder, 'originale', 'clip.mp4')).equals(readFileSync(sourceMp4))).toBe(true);
    expect(existsSync(join(folder, 'vorschau.jpg'))).toBe(true);
    expect(JSON.parse(readFileSync(join(folder, 'beitrag.json'), 'utf8'))).toMatchObject({
      id,
      titel: 'Sommer Ausstellung',
      einreicherName: 'Alex Beispiel',
      enthaeltGerendertesVideo: true,
    });

    expect(existsSync(assetPath)).toBe(false);
    expect(existsSync(previewPath)).toBe(false);
    expect(readdirSync(t.app.ctx.storage.renderedDir)).toEqual([]);
    expect(await client.getNextArchiveUpload()).toBeNull();

    await loop.tickPlaylist();
    expect(existsSync(renderedLocal)).toBe(false);
    expect(problems).toEqual([]);
  }, 300_000);
});
