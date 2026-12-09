import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeviceInstagramStoryRenderJob } from '@videowand/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateQrCardPng } from '../src/qrCard.js';
import { buildFfmpegCommand } from '../src/ffmpegRunner.js';
import { STORY_RENDER_PRESETS } from '../src/presets/index.js';
import { StoryRenderer } from '../src/storyRenderer.js';
import { readWorkerConfig } from '../src/config.js';
import { StoryExpiryStore } from '../src/storyExpiryStore.js';

const hasTool = (bin: string): boolean => spawnSync(bin, ['-version'], { stdio: 'ignore' }).status === 0;
const toolsAvailable = hasTool('ffmpeg') && hasTool('ffprobe');

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'worker-presets-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function probe(path: string): {
  width: number;
  height: number;
  duration: number;
  audioStreams: number;
  fps: number;
  pixFmt: string;
} {
  const res = spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path], {
    encoding: 'utf8',
  });
  const json = JSON.parse(res.stdout) as {
    streams: Array<{ codec_type: string; width?: number; height?: number; r_frame_rate?: string; pix_fmt?: string }>;
    format: { duration: string };
  };
  const video = json.streams.find((s) => s.codec_type === 'video')!;
  const [num, den] = video.r_frame_rate!.split('/').map(Number);
  return {
    width: video.width!,
    height: video.height!,
    duration: Number(json.format.duration),
    audioStreams: json.streams.filter((s) => s.codec_type === 'audio').length,
    fps: num! / den!,
    pixFmt: video.pix_fmt!,
  };
}

function baseJob(overrides: Partial<DeviceInstagramStoryRenderJob>): DeviceInstagramStoryRenderJob {
  return {
    jobType: 'instagram_story',
    storyId: 's1',
    outputId: 'story_s1_abcd1234',
    channelHandle: 'digital_hsbi',
    profileUrl: 'https://www.instagram.com/digital_hsbi/',
    mediaType: 'VIDEO',
    sourceKind: 'video',
    presetId: 'sync_3x',
    presetConfig: {},
    targetConfigHash: 'abcd1234ef567890',
    minVideoDurationSec: 6,
    imageDurationSec: 2,
    bezelPx: 99,
    fps: 30,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...overrides,
  };
}

/** Renders through the real StoryRenderer with a fake DeviceClient that "downloads" `sourcePath`. */
function makeRenderer(mediaDir: string, sourcePath: string) {
  const reports: Array<{ storyId: string; body: Record<string, unknown> }> = [];
  const client = {
    reportStoryStatus: async (storyId: string, body: Record<string, unknown>) => {
      reports.push({ storyId, body });
      return {};
    },
    downloadStoryMedia: async (_storyId: string, target: string) => {
      writeFileSync(target, readFileSync(sourcePath));
    },
    getPlaylist: async () => ({ items: [], fallbackId: null, playNow: null, revision: 1, rotations: [0, 0, 0], fps: 30 }),
  };
  const synced: unknown[] = [];
  const playlistSync = { syncFromServer: (p: unknown) => synced.push(p) };
  const expiryStore = new StoryExpiryStore(mediaDir);
  const config = {
    ...readWorkerConfig({ WALL_SERVER_URL: 'http://x', WALL_DEVICE_TOKEN: 't', WALL_MEDIA_DIR: mediaDir }),
    encoder: 'libx264' as const,
    useTaskPolicy: false,
  };
  const renderer = new StoryRenderer({
    config,
    client: client as never,
    expiryStore,
    playlistSync: playlistSync as never,
  });
  return { renderer, reports, synced, expiryStore };
}

describe('generateQrCardPng', () => {
  it('creates a valid white card PNG without handle label', async () => {
    const { buffer, width, height } = await generateQrCardPng({
      url: 'https://www.instagram.com/digital_hsbi/',
      handle: 'digital_hsbi',
      showHandleLabel: false,
    });
    expect(width).toBeGreaterThanOrEqual(260);
    expect(height).toBeGreaterThanOrEqual(260);
    const meta = await sharp(buffer).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(width);
    expect(meta.height).toBe(height);
    // quiet zone: the corner pixel must be white
    const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
    expect([data[0], data[1], data[2]]).toEqual([255, 255, 255]);
    expect(info.width).toBe(width);
  });

  it('adds a taller card with visible label text when showHandleLabel is true', async () => {
    const plain = await generateQrCardPng({ url: 'https://www.instagram.com/a/', handle: 'a', showHandleLabel: false });
    const labelled = await generateQrCardPng({
      url: 'https://www.instagram.com/photography_hsbi/',
      handle: 'photography_hsbi',
      showHandleLabel: true,
    });
    expect(labelled.width).toBeGreaterThanOrEqual(260);
    expect(labelled.height).toBeGreaterThan(plain.height);
    const meta = await sharp(labelled.buffer).metadata();
    expect(meta.format).toBe('png');
    // label band at the bottom contains dark glyph pixels
    const band = await sharp(labelled.buffer)
      .extract({ left: 0, top: labelled.height - 90, width: labelled.width, height: 80 })
      .greyscale()
      .raw()
      .toBuffer();
    expect(Math.min(...band)).toBeLessThan(80);
  });

  it('escapes XML special characters in the handle', async () => {
    const result = await generateQrCardPng({ url: 'https://x.test/', handle: 'a<&>"b', showHandleLabel: true });
    expect((await sharp(result.buffer).metadata()).format).toBe('png');
  });
});

describe('STORY_RENDER_PRESETS', () => {
  it('registers both presets by id', () => {
    expect([...STORY_RENDER_PRESETS.keys()].sort()).toEqual(['center_blur_qr', 'sync_3x']);
    for (const [id, preset] of STORY_RENDER_PRESETS) expect(preset.id).toBe(id);
  });

  it('centerBlurQr uses even intermediate dimensions for arbitrary bezelPx and exact crop offsets', async () => {
    const workDir = mkdtempSync(join(root, 'plan-'));
    const preset = STORY_RENDER_PRESETS.get('center_blur_qr')!;
    for (const bezelPx of [0, 1, 99, 101, 137]) {
      const plan = await preset.buildFilterComplex({
        job: baseJob({
          presetId: 'center_blur_qr',
          mediaType: 'IMAGE',
          bezelPx,
          presetConfig: { showQr: false, qrPlacement: 'both', showHandleLabel: false, blurStrength: 'medium', zoomFactor: 2.2 },
        }),
        sourcePath: join(workDir, 'src.jpg'),
        sourceDurationSec: null,
        loops: 1,
        durationSec: 2,
        workDir,
      });
      const w4 = Math.round((3 * 1080 + 2 * bezelPx) / 4 / 2) * 2;
      expect(w4 % 2).toBe(0);
      expect(plan.filterComplex).toContain(`crop=${w4}:480`);
      expect(plan.filterComplex).toContain(`scale=${3 * 1080 + 2 * bezelPx}:1920`);
      expect(plan.filterComplex).toContain(`crop=1080:1920:${2 * (1080 + bezelPx)}:0`);
    }
  });
});

describe('buildFfmpegCommand', () => {
  it('wraps ffmpeg in taskpolicy -b nice -n 15 on darwin when enabled and available', () => {
    const cmd = buildFfmpegCommand({
      ffmpegBin: 'ffmpeg',
      ffmpegArgs: ['-i', 'x'],
      useTaskPolicy: true,
      platform: 'darwin',
      taskpolicyAvailable: true,
    });
    expect(cmd.command).toBe('taskpolicy');
    expect(cmd.args).toEqual(['-b', 'nice', '-n', '15', 'ffmpeg', '-i', 'x']);
  });

  it('falls back to plain ffmpeg when taskpolicy is disabled, missing or not on darwin', () => {
    const base = { ffmpegBin: 'ffmpeg', ffmpegArgs: ['-i', 'x'] };
    for (const opts of [
      { useTaskPolicy: false, platform: 'darwin' as const, taskpolicyAvailable: true },
      { useTaskPolicy: true, platform: 'darwin' as const, taskpolicyAvailable: false },
      { useTaskPolicy: true, platform: 'linux' as const, taskpolicyAvailable: true },
    ]) {
      expect(buildFfmpegCommand({ ...base, ...opts })).toEqual({ command: 'ffmpeg', args: ['-i', 'x'] });
    }
  });
});

describe.skipIf(!toolsAvailable)('real ffmpeg story renders', () => {
  it('renders a 2 s video story with sync_3x to 3240x1920, 3 loops (6 s), no audio', async () => {
    const mediaDir = mkdtempSync(join(root, 'media-'));
    const source = join(root, 'src-video.mp4');
    const gen = spawnSync(
      'ffmpeg',
      [
        '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30:duration=2',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', source,
      ],
      { encoding: 'utf8' },
    );
    expect(gen.status).toBe(0);

    const { renderer, reports, synced, expiryStore } = makeRenderer(mediaDir, source);
    const job = baseJob({ presetId: 'sync_3x', mediaType: 'VIDEO', sourceKind: 'video', minVideoDurationSec: 6 });
    await renderer.renderJob(job);

    const out = join(mediaDir, 'story_s1_abcd1234.mp4');
    expect(existsSync(out)).toBe(true);
    const info = probe(out);
    expect(info.width).toBe(3240);
    expect(info.height).toBe(1920);
    expect(info.audioStreams).toBe(0);
    expect(info.duration).toBeGreaterThan(5.8);
    expect(info.duration).toBeLessThan(6.3);
    expect(info.pixFmt).toBe('yuv420p');
    expect(info.fps).toBe(30);

    // no stray temp files, source copy or work dirs next to the output
    expect(readdirSync(mediaDir).filter((n) => n.endsWith('.tmp'))).toEqual([]);

    // hand-offs: expiry recorded before `fertig`, configHash + outputId passed, playlist synced
    expect(reports.map((r) => r.body.status)).toEqual(expect.arrayContaining(['laeuft', 'fertig']));
    for (const r of reports) expect(r.body.configHash).toBe(job.targetConfigHash);
    const fertig = reports.find((r) => r.body.status === 'fertig')!;
    expect(fertig.body.outputId).toBe(job.outputId);
    expect(fertig.body.dauer as number).toBeGreaterThan(5.8);
    expect(typeof fertig.body.vorschauBildBase64).toBe('string');
    expect(expiryStore.listExpired(new Date(Date.parse(job.expiresAt) + 1000))).toEqual([`${job.outputId}.mp4`]);
    expect(synced).toHaveLength(1);
  }, 120_000);

  it('renders a photo story with center_blur_qr (QR both sides) to 3240x1920, 2 s, sharp center, visible sides', async () => {
    const mediaDir = mkdtempSync(join(root, 'media-'));
    // High-detail checkerboard so the sharp center differs clearly from the blurred sides.
    const tile = 6;
    const raw = Buffer.alloc(1080 * 1920 * 3);
    for (let y = 0; y < 1920; y++) {
      for (let x = 0; x < 1080; x++) {
        const on = (Math.floor(x / tile) + Math.floor(y / tile)) % 2 === 0;
        const i = (y * 1080 + x) * 3;
        raw[i] = on ? 230 : 40;
        raw[i + 1] = on ? 190 : 90;
        raw[i + 2] = on ? 60 : 200;
      }
    }
    const source = join(root, 'src-photo.jpg');
    await sharp(raw, { raw: { width: 1080, height: 1920, channels: 3 } }).jpeg({ quality: 95 }).toFile(source);

    const { renderer, reports } = makeRenderer(mediaDir, source);
    const job = baseJob({
      presetId: 'center_blur_qr',
      mediaType: 'IMAGE',
      sourceKind: 'image',
      imageDurationSec: 2,
      presetConfig: { showQr: true, qrPlacement: 'both', showHandleLabel: true, blurStrength: 'strong', zoomFactor: 2.2 },
    });
    await renderer.renderJob(job);

    const out = join(mediaDir, 'story_s1_abcd1234.mp4');
    const info = probe(out);
    expect(info.width).toBe(3240);
    expect(info.height).toBe(1920);
    expect(info.audioStreams).toBe(0);
    expect(info.duration).toBeGreaterThan(1.8);
    expect(info.duration).toBeLessThan(2.3);

    const fertig = reports.find((r) => r.body.status === 'fertig')!;
    const preview = Buffer.from(fertig.body.vorschauBildBase64 as string, 'base64');
    const pm = await sharp(preview).metadata();
    expect(pm.format).toBe('jpeg');
    expect(pm.width).toBeLessThanOrEqual(640);

    // grab a frame and analyse regions
    const framePath = join(root, 'frame.png');
    const grab = spawnSync('ffmpeg', ['-y', '-ss', '0.5', '-i', out, '-frames:v', '1', framePath], { encoding: 'utf8' });
    expect(grab.status).toBe(0);
    // NB: sharp's stats() ignores extract(), so pull the region out as raw pixels and measure it ourselves.
    const region = async (left: number, top: number, width: number, height: number) => {
      const px = await sharp(framePath).extract({ left, top, width, height }).greyscale().raw().toBuffer();
      const mean = px.reduce((a, b) => a + b, 0) / px.length;
      const variance = px.reduce((a, b) => a + (b - mean) ** 2, 0) / px.length;
      return { mean, stdev: Math.sqrt(variance) };
    };
    const stdev = async (l: number, t: number, w: number, h: number) => (await region(l, t, w, h)).stdev;
    const mean = async (l: number, t: number, w: number, h: number) => (await region(l, t, w, h)).mean;

    // center monitor (x 1080..2160) is sharp checkerboard; left side (x 0..1080, away from QR card) is blurred & smooth
    const centerDetail = await stdev(1080 + 100, 100, 400, 400);
    const sideDetail = await stdev(20, 20, 300, 300);
    expect(centerDetail).toBeGreaterThan(40);
    expect(sideDetail).toBeLessThan(centerDetail / 4);
    // sides are visible (not black)
    expect(await mean(20, 20, 300, 300)).toBeGreaterThan(25);
    expect(await mean(2160 + 760, 20, 300, 300)).toBeGreaterThan(25);

    // QR card in the middle of left and right monitor: white quiet zone near its top-left corner
    const card = await generateQrCardPng({ url: job.profileUrl, handle: job.channelHandle, showHandleLabel: true });
    const cardLeft = Math.round((1080 - card.width) / 2);
    const cardTop = Math.round((1920 - card.height) / 2);
    expect(await mean(cardLeft + 2, cardTop + 2, 8, 8)).toBeGreaterThan(240);
    expect(await mean(2160 + cardLeft + 2, cardTop + 2, 8, 8)).toBeGreaterThan(240);
    // and not on the center monitor
    expect(await mean(1080 + cardLeft + 2, cardTop + 2, 8, 8)).toBeLessThan(240);
  }, 120_000);

  it('renders a music-fallback story (mediaType VIDEO, sourceKind music_thumbnail_fallback, JPEG source) as a 4 s still image', async () => {
    const mediaDir = mkdtempSync(join(root, 'media-'));
    const source = join(root, 'src-music-thumb.jpg');
    await sharp({ create: { width: 640, height: 640, channels: 3, background: { r: 200, g: 60, b: 90 } } }).jpeg().toFile(source);

    const { renderer, reports } = makeRenderer(mediaDir, source);
    const job = baseJob({ presetId: 'sync_3x', mediaType: 'VIDEO', sourceKind: 'music_thumbnail_fallback', imageDurationSec: 4 });
    await renderer.renderJob(job);

    const out = join(mediaDir, 'story_s1_abcd1234.mp4');
    expect(existsSync(out)).toBe(true);
    const info = probe(out);
    expect(info.width).toBe(3240);
    expect(info.height).toBe(1920);
    expect(info.duration).toBeGreaterThan(3.8);
    expect(info.duration).toBeLessThan(4.3);
    expect(reports.map((r) => r.body.status)).not.toContain('fehler');
    expect(reports.map((r) => r.body.status)).toContain('fertig');
  }, 120_000);

  it('removes temp files and reports fehler when ffmpeg fails on a corrupt source', async () => {
    const mediaDir = mkdtempSync(join(root, 'media-'));
    const source = join(root, 'corrupt.jpg');
    writeFileSync(source, 'not an image');
    const { renderer, reports } = makeRenderer(mediaDir, source);
    const job = baseJob({ presetId: 'sync_3x', mediaType: 'IMAGE', sourceKind: 'image' });
    await expect(renderer.renderJob(job)).rejects.toThrow();
    expect(reports.map((r) => r.body.status)).toContain('fehler');
    expect(reports.find((r) => r.body.status === 'fehler')!.body.configHash).toBe(job.targetConfigHash);
    const leftovers = readdirSync(mediaDir).filter((n) => n.startsWith('story_') || n.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  }, 60_000);
});
