import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    expect(plan.filterComplex).toContain("overlay=x=1179:y=0:eof_action=repeat:enable='gte(t,2.000)*lte(t,5.000)'[base3]");
  });

  it('pins JPEG EXIF orientation: -noautorotate before -i and the matching transpose filter', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const exif6 = resolve(here, '../../server/test/fixtures/portrait-exif6.jpg');
    const clip = { id: 'c1', assetId: 'a1', bereich: 1 as const, start: 0, dauer: 1, einpassung: 'füllen' as const };
    const job = makeJob({
      assets: [makeAsset({ id: 'a1', mimeType: 'image/jpeg', originalName: 'p.jpg', breite: 30, hoehe: 40 })],
      timeline: { version: 1, clips: [clip] },
    });
    const rotated = buildBeitragFilterPlan(job, new Map([['a1', exif6]]));
    const input = rotated.plan.inputs[0]!;
    expect(input.indexOf('-noautorotate')).toBeGreaterThanOrEqual(0);
    expect(input.indexOf('-noautorotate')).toBeLessThan(input.indexOf('-i'));
    expect(rotated.plan.filterComplex).toMatch(/\[0:v\]transpose=1,scale=/);

    // Orientation 1 / unreadable file: untouched.
    const plain = buildBeitragFilterPlan(job, new Map([['a1', '/tmp/does-not-exist.jpg']]));
    expect(plain.plan.inputs[0]).not.toContain('-noautorotate');
    expect(plain.plan.filterComplex).not.toContain('transpose');
  });

  it('loops GIF stills with -stream_loop instead of the image2-only -loop/-framerate', () => {
    const inputsFor = (overrides: Partial<Asset>, path: string) => buildBeitragFilterPlan(makeJob({
      assets: [makeAsset({ id: 'a1', ...overrides })],
      timeline: { version: 1, clips: [{ id: 'c1', assetId: 'a1', bereich: 'alle', start: 0, dauer: 2.5, einpassung: 'füllen' }] },
    }), new Map([['a1', path]])).plan.inputs;
    const looped = (path: string) => [['-stream_loop', '-1', '-t', '2.500', '-i', path]];

    expect(inputsFor({ mimeType: 'image/gif' }, '/tmp/a1')).toEqual(looped('/tmp/a1'));
    expect(inputsFor({ mimeType: 'image/octet-stream', originalName: 'X.GIF' }, '/tmp/a1')).toEqual(looped('/tmp/a1'));
    expect(inputsFor({ mimeType: 'image/octet-stream' }, '/tmp/a1.gif')).toEqual(looped('/tmp/a1.gif'));
    const exif6 = resolve(dirname(fileURLToPath(import.meta.url)), '../../server/test/fixtures/portrait-exif6.jpg');
    expect(inputsFor({ mimeType: 'image/jpeg', originalName: 'p.gif' }, exif6)).toEqual([['-noautorotate', ...looped(exif6)[0]!]]);
    expect(inputsFor({}, '/tmp/a1')).toEqual([['-loop', '1', '-framerate', '30', '-t', '2.500', '-i', '/tmp/a1']]);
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

  it('applies verschiebung as a wall-pixel translation and keeps legacy chains free of rotate', () => {
    const portrait = makeAsset({ id: 'p1', typ: 'bild', breite: 1080, hoehe: 1920 });
    const job = makeJob({
      assets: [portrait],
      timeline: {
        version: 1,
        clips: [
          { id: 'c1', assetId: 'p1', bereich: 1, projektion: 'monitor', start: 0, dauer: 1, einpassung: 'füllen', verschiebung: { x: 300, y: -200 } },
          { id: 'c2', assetId: 'p1', bereich: 2, projektion: 'monitor', start: 0, dauer: 1, einpassung: 'füllen', drehung: 0 },
        ],
      },
    });
    const { plan } = buildBeitragFilterPlan(job, new Map([['p1', '/tmp/p1.png']]));
    // Shifted right by 300 and up by 200: visible part is 780x1720 taken from (0,200) and placed at (300,0)
    expect(plan.filterComplex).toContain('[0:v]scale=1080:1920,format=rgba,crop=780:1720:0:200,fps=30');
    expect(plan.filterComplex).toContain('[base0][clip0]overlay=x=300:y=0');
    expect(plan.filterComplex).toContain('[1:v]scale=1080:1920,format=rgba,fps=30');
    expect(plan.filterComplex).not.toContain('rotate=');
  });

  it('inserts a transparent rotate filter and crops against the rotated bounding box', () => {
    const land = makeAsset({ id: 'l1', typ: 'bild', breite: 1000, hoehe: 500 });
    const job = makeJob({
      assets: [land],
      timeline: {
        version: 1,
        clips: [
          // einpassen on monitor 2: 1080x540 centered at (1719, 960); rotated 90° -> 540x1080 box at (1449, 420)
          { id: 'c1', assetId: 'l1', bereich: 2, projektion: 'monitor', start: 0, dauer: 1, einpassung: 'einpassen', drehung: 90 },
        ],
      },
    });
    const { plan } = buildBeitragFilterPlan(job, new Map([['l1', '/tmp/l1.png']]));
    expect(plan.filterComplex).toContain(
      '[0:v]scale=1080:540,format=rgba,rotate=a=1.570796:ow=540:oh=1080:c=black@0,fps=30',
    );
    expect(plan.filterComplex).toContain('[base0][clip0]overlay=x=1449:y=420');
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

  it('builds stream_loop for full-source looped videos and segment concat when inPunkt > 0', () => {
    const vid = makeAsset({ id: 'v1', typ: 'video', breite: 1080, hoehe: 1920, dauer: 10 });
    const fullLoop = buildBeitragFilterPlan(
      makeJob({
        assets: [vid],
        timeline: {
          version: 1,
          clips: [{ id: 'c1', assetId: 'v1', bereich: 1, projektion: 'monitor', start: 0, dauer: 25, inPunkt: 0, einpassung: 'füllen' }],
        },
      }),
      new Map([['v1', '/tmp/vid1.mp4']]),
    );
    expect(fullLoop.plan.inputs).toEqual([['-stream_loop', '-1', '-t', '25.000', '-i', '/tmp/vid1.mp4']]);
    expect(fullLoop.plan.filterComplex).not.toContain('concat=');

    const offsetLoop = buildBeitragFilterPlan(
      makeJob({
        assets: [vid],
        timeline: {
          version: 1,
          clips: [{ id: 'c1', assetId: 'v1', bereich: 1, projektion: 'monitor', start: 0, dauer: 18, inPunkt: 2, einpassung: 'füllen' }],
        },
      }),
      new Map([['v1', '/tmp/vid1.mp4']]),
    );
    expect(offsetLoop.plan.inputs).toEqual([
      ['-ss', '2.000', '-t', '8.000', '-i', '/tmp/vid1.mp4'],
      ['-ss', '2.000', '-t', '8.000', '-i', '/tmp/vid1.mp4'],
      ['-ss', '2.000', '-t', '2.000', '-i', '/tmp/vid1.mp4'],
    ]);
    expect(offsetLoop.plan.filterComplex).toContain('concat=n=3:v=1:a=0[loopsrc_0]');
  });
});

describe.skipIf(!toolsAvailable)('real ffmpeg timeline render', () => {
  it('renders an EXIF-6 portrait JPEG upright regardless of ffmpeg autorotate defaults', async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const exif6 = resolve(here, '../../server/test/fixtures/portrait-exif6.jpg');
    const job = makeJob({
      bezelPx: 0,
      assets: [makeAsset({ id: 'p', mimeType: 'image/jpeg', originalName: 'p.jpg', breite: 30, hoehe: 40 })],
      timeline: {
        version: 1,
        clips: [{ id: 'c1', assetId: 'p', bereich: 1, projektion: 'monitor', start: 0, dauer: 1, einpassung: 'einpassen' }],
      },
    });
    const { plan, durationSec } = buildBeitragFilterPlan(job, new Map([['p', exif6]]));
    const outPath = join(root, 'exif6.mp4');
    await runFfmpegRender({
      ffmpegBin: 'ffmpeg', ffprobeBin: 'ffprobe', encoder: 'libx264', threads: 2, useTaskPolicy: false,
      fps: job.fps, plan, durationSec, outputPath: outPath,
    });
    expect(existsSync(outPath)).toBe(true);
    // 30x40 fitted into the 1080x1920 monitor: full width, 1440 tall (letterbox bands top and bottom).
    const [rt, gt, bt] = samplePixel(outPath, 0.2, 540, 100);
    expect(rt + gt + bt).toBeLessThan(20);
    const [rm, gm, bm] = samplePixel(outPath, 0.2, 540, 960);
    expect(rm + gm + bm).toBeGreaterThan(20);
  });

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

  it('rotates clockwise like the canvas preview and fills uncovered corners with black', async () => {
    // 1000x500 image: left half red, right half green
    const halfPng = join(root, 'half.png');
    const w = 1000;
    const h = 500;
    const raw = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 3;
        if (x < w / 2) {
          raw[off] = 240; raw[off + 1] = 20; raw[off + 2] = 20;
        } else {
          raw[off] = 20; raw[off + 1] = 240; raw[off + 2] = 20;
        }
      }
    }
    await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toFile(halfPng);

    const job = makeJob({
      bezelPx: 99,
      fps: 30,
      assets: [makeAsset({ id: 'half', typ: 'bild', breite: w, hoehe: h })],
      timeline: {
        version: 1,
        clips: [
          // Monitor 2, einpassen: 1080x540 centered on monitor 2, rotated 90° clockwise -> red half on top
          { id: 'c1', assetId: 'half', bereich: 2, projektion: 'monitor', start: 0, dauer: 0.5, einpassung: 'einpassen', drehung: 90 },
          // Monitor 1, 45°: bounding-box corners must stay black (transparent fill)
          { id: 'c2', assetId: 'half', bereich: 1, projektion: 'monitor', start: 0, dauer: 0.5, einpassung: 'einpassen', drehung: 45 },
        ],
      },
    });
    const { plan, durationSec } = buildBeitragFilterPlan(job, new Map([['half', halfPng]]));
    const outPath = join(root, 'rotated.mp4');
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

    // Output monitor 2 spans x 1080..2160 (bezels removed); centre column x = 1620
    const [rTop, gTop] = samplePixel(outPath, 0.2, 1620, 960 - 300);
    expect(rTop).toBeGreaterThan(200);
    expect(gTop).toBeLessThan(60);
    const [rBot, gBot] = samplePixel(outPath, 0.2, 1620, 960 + 300);
    expect(gBot).toBeGreaterThan(200);
    expect(rBot).toBeLessThan(60);
    // Outside the rotated 540 px wide strip stays black
    const [rOut, gOut, bOut] = samplePixel(outPath, 0.2, 1620 + 400, 960);
    expect(rOut + gOut + bOut).toBeLessThan(30);

    // Monitor 1 at 45°: box ~1145x1145 centred at (540, 960); its top-left corner region is fill area
    const [rC, gC, bC] = samplePixel(outPath, 0.2, 540 - 450, 960 - 450);
    expect(rC + gC + bC).toBeLessThan(30);
    const [rMid, gMid] = samplePixel(outPath, 0.2, 540, 960);
    expect(Math.max(rMid, gMid)).toBeGreaterThan(200);
  }, 60_000);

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

  it('renders looped video from start (stream_loop) and with inPunkt > 0 (segment concat)', async () => {
    // 2s video: 0..1s blue, 1..2s green
    const src2s = join(root, 'loop-2s.mp4');
    const gen2 = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:r=30:d=1',
        '-f', 'lavfi', '-i', 'color=c=green:s=640x360:r=30:d=1',
        '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
        '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src2s,
      ],
      { encoding: 'utf8' },
    );
    expect(gen2.status).toBe(0);

    const jobFull = makeJob({
      bezelPx: 99,
      fps: 30,
      assets: [makeAsset({ id: 'v2', typ: 'video', breite: 640, hoehe: 360, dauer: 2 })],
      timeline: {
        version: 1,
        clips: [{ id: 'c1', assetId: 'v2', bereich: 1, projektion: 'monitor', start: 0, dauer: 4.5, inPunkt: 0, einpassung: 'füllen' }],
      },
    });
    const planFull = buildBeitragFilterPlan(jobFull, new Map([['v2', src2s]]));
    const outFull = join(root, 'loop-full.mp4');
    await runFfmpegRender({
      ffmpegBin: 'ffmpeg',
      ffprobeBin: 'ffprobe',
      encoder: 'libx264',
      threads: 2,
      useTaskPolicy: false,
      fps: 30,
      plan: planFull.plan,
      durationSec: planFull.durationSec,
      outputPath: outFull,
    });
    expect(probeVideo(outFull).duration).toBeGreaterThan(4.3);
    // Blue at 0.5s, 2.5s, 4.2s; green at 1.5s, 3.5s
    expect(samplePixel(outFull, 0.5, 540, 960)[2]).toBeGreaterThan(150);
    expect(samplePixel(outFull, 1.5, 540, 960)[1]).toBeGreaterThan(100);
    expect(samplePixel(outFull, 2.5, 540, 960)[2]).toBeGreaterThan(150);
    expect(samplePixel(outFull, 3.5, 540, 960)[1]).toBeGreaterThan(100);
    expect(samplePixel(outFull, 4.2, 540, 960)[2]).toBeGreaterThan(150);

    // 3s video: 0..1s red, 1..2s blue, 2..3s green; loop with inPunkt=1.0 -> only blue/green cycles (no red)
    const src3s = join(root, 'loop-3s.mp4');
    const gen3 = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=30:d=1',
        '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:r=30:d=1',
        '-f', 'lavfi', '-i', 'color=c=green:s=640x360:r=30:d=1',
        '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
        '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src3s,
      ],
      { encoding: 'utf8' },
    );
    expect(gen3.status).toBe(0);

    const jobIn = makeJob({
      bezelPx: 99,
      fps: 30,
      assets: [makeAsset({ id: 'v3', typ: 'video', breite: 640, hoehe: 360, dauer: 3 })],
      timeline: {
        version: 1,
        clips: [{ id: 'c1', assetId: 'v3', bereich: 1, projektion: 'monitor', start: 0, dauer: 4.5, inPunkt: 1.0, einpassung: 'füllen' }],
      },
    });
    const planIn = buildBeitragFilterPlan(jobIn, new Map([['v3', src3s]]));
    const outIn = join(root, 'loop-in.mp4');
    await runFfmpegRender({
      ffmpegBin: 'ffmpeg',
      ffprobeBin: 'ffprobe',
      encoder: 'libx264',
      threads: 2,
      useTaskPolicy: false,
      fps: 30,
      plan: planIn.plan,
      durationSec: planIn.durationSec,
      outputPath: outIn,
    });
    for (const [t, expected] of [
      [0.5, 'blue'],
      [1.5, 'green'],
      [2.5, 'blue'],
      [3.5, 'green'],
      [4.2, 'blue'],
    ] as const) {
      const [r, g, b] = samplePixel(outIn, t, 540, 960);
      expect(r).toBeLessThan(30);
      if (expected === 'blue') {
        expect(b).toBeGreaterThan(150);
        expect(g).toBeLessThan(30);
      } else {
        expect(g).toBeGreaterThan(100);
        expect(b).toBeLessThan(30);
      }
    }
  }, 60_000);

  describe('GIF stills', () => {
    const DAUER = 2.35;

    /** Extensionless like the worker's downloads (`<workDir>/<assetId>`). */
    function makeGif(name: string, args: string[]): string {
      const path = join(root, name);
      const res = spawnSync('ffmpeg', ['-y', '-v', 'error', ...args, '-f', 'gif', path], { encoding: 'utf8' });
      expect(res.stderr).toBe('');
      expect(res.status).toBe(0);
      return path;
    }

    async function renderStill(name: string, path: string, asset: Partial<Asset>): Promise<string> {
      const job = makeJob({
        bezelPx: 0,
        assets: [makeAsset({ id: 'g', breite: 64, hoehe: 64, ...asset })],
        timeline: { version: 1, clips: [{ id: 'c1', assetId: 'g', bereich: 'alle', start: 0, dauer: DAUER, einpassung: 'füllen' }] },
      });
      const { plan, durationSec } = buildBeitragFilterPlan(job, new Map([['g', path]]));
      expect(durationSec).toBeCloseTo(DAUER, 3);
      const outputPath = join(root, `${name}.mp4`);
      // Rejects when ffmpeg exits non-zero.
      const result = await runFfmpegRender({
        ffmpegBin: 'ffmpeg', ffprobeBin: 'ffprobe', encoder: 'libx264', threads: 2, useTaskPolicy: false,
        fps: job.fps, plan, durationSec, outputPath, timeoutMs: 50_000,
      });
      expect(Math.abs(result.durationSec - DAUER)).toBeLessThanOrEqual(1 / job.fps);
      expect(Math.abs(probeVideo(outputPath).duration - DAUER)).toBeLessThanOrEqual(1 / job.fps);
      return outputPath;
    }

    const expectRed = ([r, g, b]: [number, number, number]) => {
      expect(r).toBeGreaterThan(150);
      expect(g + b).toBeLessThan(80);
    };
    const expectBlue = ([r, g, b]: [number, number, number]) => {
      expect(b).toBeGreaterThan(150);
      expect(r + g).toBeLessThan(80);
    };

    it('renders a static one-frame GIF for the whole clip', async () => {
      const gif = makeGif('static-gif', ['-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=1', '-frames:v', '1']);
      const out = await renderStill('static-gif', gif, { mimeType: 'image/gif', originalName: 'static.gif' });
      for (const t of [0, 1.2, 2.25]) expectRed(samplePixel(out, t, 1620, 960));
    }, 60_000);

    // `-loop 0` = endless, `-loop -1` = play once (no loop extension): both must fill the clip.
    it.each([['endless', '0'], ['play-once', '-1']])('repeats an animated multi-frame GIF (%s) for the whole clip', async (kind, loop) => {
      const gif = makeGif(`animated-${kind}`, [
        '-f', 'lavfi', '-i', 'color=c=red:s=64x64:r=10:d=0.5',
        '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=10:d=0.5',
        '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-loop', loop,
      ]);
      const out = await renderStill(`animated-${kind}`, gif, { mimeType: 'image/gif', originalName: 'animated.gif' });
      for (const t of [0.25, 1.25, 2.25]) expectRed(samplePixel(out, t, 1620, 960));
      for (const t of [0.75, 1.75]) expectBlue(samplePixel(out, t, 1620, 960));
    }, 60_000);

    it('renders a PNG that merely carries a .gif name', async () => {
      const png = join(root, 'misnamed');
      await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 240, g: 10, b: 10 } } }).png().toFile(png);
      const out = await renderStill('misnamed', png, { mimeType: 'image/png', originalName: 'misnamed.gif' });
      for (const t of [0, 2.25]) expectRed(samplePixel(out, t, 1620, 960));
    }, 60_000);
  });
});
