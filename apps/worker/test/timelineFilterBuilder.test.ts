import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset, DeviceBeitragRenderJob } from '@videowand/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runFfmpegRender } from '../src/ffmpegRunner.js';
import { buildBeitragFilterPlan } from '../src/timelineFilterBuilder.js';

const hasTool = (bin: string): boolean => spawnSync(bin, ['-version'], { stdio: 'ignore' }).status === 0;
const toolsAvailable = hasTool('ffmpeg') && hasTool('ffprobe');

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'worker-timeline-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: 'a1',
    beitragId: 'b1',
    originalName: 'img.png',
    typ: 'bild',
    mimeType: 'image/png',
    breite: 1080,
    hoehe: 1920,
    groesseBytes: 1024,
    pfad: 'a1.png',
    erstelltAm: '2026-12-09T00:00:00.000Z',
    ...overrides,
  };
}

function makeJob(overrides: Partial<DeviceBeitragRenderJob> = {}): DeviceBeitragRenderJob {
  return {
    jobType: 'beitrag',
    beitragId: 'b1',
    titel: 'Test',
    einreicherName: 'Tester',
    timeline: { version: 1, clips: [] },
    assets: [],
    bezelPx: 99,
    fps: 30,
    ...overrides,
  };
}

function probeVideo(path: string) {
  const res = spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path], {
    encoding: 'utf8',
  });
  const json = JSON.parse(res.stdout) as {
    streams: Array<{ codec_type: string; width?: number; height?: number; pix_fmt?: string }>;
    format: { duration: string };
  };
  const video = json.streams.find((s) => s.codec_type === 'video')!;
  return {
    width: video.width!,
    height: video.height!,
    pixFmt: video.pix_fmt!,
    audioStreams: json.streams.filter((s) => s.codec_type === 'audio').length,
    duration: Number(json.format.duration),
  };
}

function samplePixel(videoPath: string, timeSec: number, x: number, y: number): [number, number, number] {
  const res = spawnSync(
    'ffmpeg',
    [
      '-v', 'error',
      '-ss', timeSec.toFixed(3),
      '-i', videoPath,
      '-frames:v', '1',
      '-vf', `format=rgb24,crop=1:1:${x}:${y}`,
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      'pipe:1',
    ],
  );
  expect(res.status).toBe(0);
  return [res.stdout[0]!, res.stdout[1]!, res.stdout[2]!];
}

describe('buildBeitragFilterPlan', () => {
  it('handles empty clips gracefully with 0.1 s black canvas and bezel slicing', () => {
    const withBezel = buildBeitragFilterPlan(makeJob({ bezelPx: 99 }), new Map());
    expect(withBezel.durationSec).toBe(0.1);
    expect(withBezel.plan.inputs).toEqual([]);
    expect(withBezel.plan.outputLabel).toBe('v');
    expect(withBezel.plan.filterComplex).toContain('color=c=black:s=3438x1920:r=30:d=0.100,format=yuv420p[base0]');
    expect(withBezel.plan.filterComplex).toContain('split=3[m0][m1][m2]');
    expect(withBezel.plan.filterComplex).toContain('[m1]crop=1080:1920:1179:0[s1]');
    expect(withBezel.plan.filterComplex).toContain('[s0][s1][s2]hstack=inputs=3,format=yuv420p[v]');

    const noBezel = buildBeitragFilterPlan(makeJob({ bezelPx: 0 }), new Map());
    expect(noBezel.plan.filterComplex).toContain('color=c=black:s=3240x1920:r=30:d=0.100,format=yuv420p[base0]');
    expect(noBezel.plan.filterComplex).toContain('[base0]format=yuv420p[v]');
    expect(noBezel.plan.filterComplex).not.toContain('hstack');
  });

  it('sorts clips by start then id and generates fill/contain + video/image inputs correctly', () => {
    const img = makeAsset({ id: 'img1', typ: 'bild', breite: 1000, hoehe: 1000 });
    const vid = makeAsset({ id: 'vid1', typ: 'video', breite: 1920, hoehe: 1080, dauer: 10 });
    const job = makeJob({
      assets: [img, vid],
      bezelPx: 99,
      fps: 30,
      timeline: {
        version: 1,
        clips: [
          {
            id: 'c-late',
            assetId: 'vid1',
            bereich: 2,
            start: 2,
            dauer: 3,
            inPunkt: 1.5,
            einpassung: 'füllen',
            versatz: { x: 1, y: 0 },
          },
          {
            id: 'c-b',
            assetId: 'img1',
            bereich: 1,
            start: 0,
            dauer: 2,
            einpassung: 'einpassen',
          },
          {
            id: 'c-a',
            assetId: 'img1',
            bereich: 'alle',
            start: 0,
            dauer: 1,
            einpassung: 'füllen',
            versatz: { x: 0, y: -1 },
          },
        ],
      },
    });
    const paths = new Map([
      ['img1', '/tmp/img1.png'],
      ['vid1', '/tmp/vid1.mp4'],
    ]);

    const { plan, durationSec } = buildBeitragFilterPlan(job, paths);
    expect(durationSec).toBe(5);
    expect(plan.inputs).toEqual([
      ['-loop', '1', '-framerate', '30', '-t', '1.000', '-i', '/tmp/img1.png'],
      ['-loop', '1', '-framerate', '30', '-t', '2.000', '-i', '/tmp/img1.png'],
      ['-ss', '1.500', '-t', '3.000', '-i', '/tmp/vid1.mp4'],
    ]);
    // c-a ends at 1 < 5 -> lt; c-late ends at 5 >= 5 -> lte
    expect(plan.filterComplex).toContain("enable='gte(t,0.000)*lt(t,1.000)'[base1]");
    // c-b (einpassen 1000x1000 into 1080x1920 at x=0): scale=1080:1080, y=(1920-1080)/2=420
    expect(plan.filterComplex).toContain('[1:v]scale=1080:1080,format=rgba,fps=30,setsar=1,setpts=PTS-STARTPTS+0.000/TB[clip1]');
    expect(plan.filterComplex).toContain('[base1][clip1]overlay=x=0:y=420');
    // c-late (1920x1080 into 1080x1920 füllen, versatz x=+1 -> full right crop; overlay at monitor 2 x=1179)
    expect(plan.filterComplex).toContain('[2:v]scale=3413:1920,format=rgba,crop=1080:1920:2333:0');
    expect(plan.filterComplex).toContain("overlay=x=1179:y=0:eof_action=pass:enable='gte(t,2.000)*lte(t,5.000)'[base3]");
  });

  it('throws clear errors when an asset or local file path is missing', () => {
    const asset = makeAsset({ id: 'a1' });
    const clip = { id: 'c1', assetId: 'a1', bereich: 1 as const, start: 0, dauer: 1, einpassung: 'füllen' as const };
    expect(() =>
      buildBeitragFilterPlan(makeJob({ assets: [], timeline: { version: 1, clips: [clip] } }), new Map([['a1', '/tmp/a1']])),
    ).toThrow(/Asset "a1" fehlt/);
    expect(() =>
      buildBeitragFilterPlan(makeJob({ assets: [asset], timeline: { version: 1, clips: [clip] } }), new Map()),
    ).toThrow(/Lokaler Dateipfad für Asset "a1"/);
  });

  it('builds full-wall scale and per-monitor crop for single-monitor clips with projektion=wand', () => {
    const vid = makeAsset({ id: 'vid1', typ: 'video', breite: 1920, hoehe: 1080, dauer: 10 });
    const job = makeJob({
      assets: [vid],
      bezelPx: 99,
      fps: 30,
      timeline: {
        version: 1,
        clips: [
          { id: 'c1', assetId: 'vid1', bereich: 1, projektion: 'wand', start: 0, dauer: 2, einpassung: 'füllen' },
          { id: 'c2', assetId: 'vid1', bereich: 2, projektion: 'wand', start: 2, dauer: 2, einpassung: 'füllen' },
          { id: 'c3', assetId: 'vid1', bereich: 3, projektion: 'wand', start: 4, dauer: 2, einpassung: 'füllen' },
        ],
      },
    });
    const { plan } = buildBeitragFilterPlan(job, new Map([['vid1', '/tmp/vid1.mp4']]));
    expect(plan.filterComplex).toContain('[0:v]scale=3438:1934,format=rgba,crop=1080:1920:0:7');
    expect(plan.filterComplex).toContain('[base0][clip0]overlay=x=0:y=0');
    expect(plan.filterComplex).toContain('[1:v]scale=3438:1934,format=rgba,crop=1080:1920:1179:7');
    expect(plan.filterComplex).toContain('[base1][clip1]overlay=x=1179:y=0');
    expect(plan.filterComplex).toContain('[2:v]scale=3438:1934,format=rgba,crop=1080:1920:2358:7');
    expect(plan.filterComplex).toContain('[base2][clip2]overlay=x=2358:y=0');
  });

  it('skips input and filter when a wand contain clip is completely outside the target monitor', () => {
    const portrait = makeAsset({ id: 'p1', typ: 'bild', breite: 1080, hoehe: 1920 });
    const job = makeJob({
      assets: [portrait],
      bezelPx: 99,
      timeline: {
        version: 1,
        clips: [
          { id: 'c1', assetId: 'p1', bereich: 1, projektion: 'wand', start: 0, dauer: 3, einpassung: 'einpassen' },
        ],
      },
    });
    const { plan } = buildBeitragFilterPlan(job, new Map([['p1', '/tmp/p1.png']]));
    expect(plan.inputs).toEqual([]);
    expect(plan.filterComplex).not.toContain('crop=0');
    expect(plan.filterComplex).toContain('[base0]split=3[m0][m1][m2]');
  });
});

describe.skipIf(!toolsAvailable)('real ffmpeg timeline render', () => {
  it('renders multi-clip timeline with image, trimmed video, bezel=99 and outputs 3240x1920 MP4', async () => {
    const redPng = join(root, 'red.png');
    await sharp({ create: { width: 800, height: 800, channels: 3, background: { r: 240, g: 20, b: 20 } } })
      .png()
      .toFile(redPng);

    // 3 s video: 0..1.5 s blue, 1.5..3 s green (1280x720)
    const srcVid = join(root, 'vid.mp4');
    const gen = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=blue:s=1280x720:r=30:d=1.5',
        '-f', 'lavfi', '-i', 'color=c=green:s=1280x720:r=30:d=1.5',
        '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
        '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', srcVid,
      ],
      { encoding: 'utf8' },
    );
    expect(gen.status).toBe(0);

    const job = makeJob({
      bezelPx: 99,
      fps: 30,
      assets: [
        makeAsset({ id: 'img', typ: 'bild', breite: 800, hoehe: 800 }),
        makeAsset({ id: 'vid', typ: 'video', breite: 1280, hoehe: 720, dauer: 3 }),
      ],
      timeline: {
        version: 1,
        clips: [
          { id: 'c1', assetId: 'img', bereich: 1, start: 0, dauer: 1.5, einpassung: 'einpassen' },
          { id: 'c2', assetId: 'vid', bereich: 2, start: 0, dauer: 1.5, inPunkt: 1.6, einpassung: 'füllen' },
          { id: 'c3', assetId: 'img', bereich: 'alle', start: 1.5, dauer: 1.0, einpassung: 'füllen' },
        ],
      },
    });
    const { plan, durationSec } = buildBeitragFilterPlan(
      job,
      new Map([
        ['img', redPng],
        ['vid', srcVid],
      ]),
    );
    const outPath = join(root, 'rendered.mp4');
    const result = await runFfmpegRender({
      ffmpegBin: 'ffmpeg',
      ffprobeBin: 'ffprobe',
      encoder: 'libx264',
      threads: 2,
      useTaskPolicy: false,
      fps: job.fps,
      plan,
      durationSec,
      outputPath: outPath,
    });

    expect(existsSync(outPath)).toBe(true);
    expect(result.durationSec).toBeGreaterThan(2.3);
    expect(result.durationSec).toBeLessThan(2.7);
    expect(Buffer.from(result.previewBase64, 'base64').length).toBeGreaterThan(100);

    const info = probeVideo(outPath);
    expect(info.width).toBe(3240);
    expect(info.height).toBe(1920);
    expect(info.pixFmt).toBe('yuv420p');
    expect(info.audioStreams).toBe(0);

    // At t = 0.5 s: monitor 1 top is black letterbox, center is red; monitor 2 is green (inPunkt=1.6); monitor 3 is black
    const [r1Top, g1Top, b1Top] = samplePixel(outPath, 0.5, 540, 100);
    expect(r1Top + g1Top + b1Top).toBeLessThan(20);
    const [r1Mid, g1Mid] = samplePixel(outPath, 0.5, 540, 960);
    expect(r1Mid).toBeGreaterThan(200);
    expect(g1Mid).toBeLessThan(50);

    const [r2, g2, b2] = samplePixel(outPath, 0.5, 1080 + 540, 960);
    expect(g2).toBeGreaterThan(100);
    expect(r2).toBeLessThan(30);
    expect(b2).toBeLessThan(30);

    const [r3, g3, b3] = samplePixel(outPath, 0.5, 2160 + 540, 960);
    expect(r3 + g3 + b3).toBeLessThan(20);

    // At t = 2.0 s: full-wall red image covers all three monitors
    const [rAll, gAll] = samplePixel(outPath, 2.0, 2160 + 540, 960);
    expect(rAll).toBeGreaterThan(200);
    expect(gAll).toBeLessThan(50);
  }, 120_000);

  it('renders an empty timeline with bezelPx=0 to 3240x1920 black video', async () => {
    const job = makeJob({ bezelPx: 0, timeline: { version: 1, clips: [] } });
    const { plan, durationSec } = buildBeitragFilterPlan(job, new Map());
    const outPath = join(root, 'empty.mp4');
    await runFfmpegRender({
      ffmpegBin: 'ffmpeg',
      ffprobeBin: 'ffprobe',
      encoder: 'libx264',
      threads: 2,
      useTaskPolicy: false,
      fps: job.fps,
      plan,
      durationSec,
      outputPath: outPath,
    });
    const info = probeVideo(outPath);
    expect(info.width).toBe(3240);
    expect(info.height).toBe(1920);
    expect(info.duration).toBeGreaterThan(0.08);
    expect(info.duration).toBeLessThan(0.25);
  }, 60_000);

  it('renders single-monitor clip with projektion=wand showing only the monitor 1 slice of a 3-band image', async () => {
    const wallImg = join(root, 'bands.png');
    const width = 3438;
    const height = 1920;
    const raw = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const off = (y * width + x) * 3;
        if (x < 1080) {
          raw[off] = 240; raw[off + 1] = 20; raw[off + 2] = 20;
        } else if (x < 2259) {
          raw[off] = 20; raw[off + 1] = 240; raw[off + 2] = 20;
        } else {
          raw[off] = 20; raw[off + 1] = 20; raw[off + 2] = 240;
        }
      }
    }
    await sharp(raw, { raw: { width, height, channels: 3 } }).png().toFile(wallImg);

    const job = makeJob({
      bezelPx: 99,
      fps: 30,
      assets: [makeAsset({ id: 'bands', typ: 'bild', breite: width, hoehe: height })],
      timeline: {
        version: 1,
        clips: [
          { id: 'c1', assetId: 'bands', bereich: 1, projektion: 'wand', start: 0, dauer: 0.5, einpassung: 'füllen' },
        ],
      },
    });
    const { plan, durationSec } = buildBeitragFilterPlan(job, new Map([['bands', wallImg]]));
    const outPath = join(root, 'wand-m1.mp4');
    await runFfmpegRender({
      ffmpegBin: 'ffmpeg',
      ffprobeBin: 'ffprobe',
      encoder: 'libx264',
      threads: 2,
      useTaskPolicy: false,
      fps: job.fps,
      plan,
      durationSec,
      outputPath: outPath,
    });

    const [r1, g1] = samplePixel(outPath, 0.2, 540, 960);
    expect(r1).toBeGreaterThan(200);
    expect(g1).toBeLessThan(50);

    const [r2, g2, b2] = samplePixel(outPath, 0.2, 1080 + 540, 960);
    expect(r2 + g2 + b2).toBeLessThan(20);

    const [r3, g3, b3] = samplePixel(outPath, 0.2, 2160 + 540, 960);
    expect(r3 + g3 + b3).toBeLessThan(20);
  }, 60_000);
});
