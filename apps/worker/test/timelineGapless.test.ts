import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset, Clip, DeviceBeitragRenderJob } from '@videowand/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildBeitragFilterPlan } from '../src/timelineFilterBuilder.js';

/**
 * Renders real timelines and looks at every frame: a monitor is black exactly when no clip covers that moment.
 * Catches single black frames at clip joins and at the end of an item.
 */
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const FPS = 30;

let root: string;
const paths = new Map<string, string>();
const assets: Asset[] = [];

function addAsset(id: string, typ: Asset['typ'], file: string, dauer?: number): void {
  paths.set(id, join(root, file));
  assets.push({
    id, beitragId: 'b1', originalName: file, typ, mimeType: typ === 'bild' ? 'image/png' : 'video/mp4',
    breite: 108, hoehe: 192, dauer, groesseBytes: 1, pfad: file, erstelltAm: '2026-12-09T00:00:00.000Z',
  });
}

function addVideo(id: string, rate: number, seconds: number): void {
  const file = `${id}.mp4`;
  const res = spawnSync('ffmpeg', [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=white:s=108x192:r=${rate}:d=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, file),
  ]);
  expect(res.status).toBe(0);
  addAsset(id, 'video', file, seconds);
}

beforeAll(async () => {
  if (!hasFfmpeg) return;
  root = mkdtempSync(join(tmpdir(), 'worker-gapless-'));
  const white = { r: 255, g: 255, b: 255, alpha: 1 };
  await sharp({ create: { width: 108, height: 192, channels: 4, background: white } }).png().toFile(join(root, 'img.png'));
  // Left half white, right half transparent.
  await sharp({ create: { width: 108, height: 192, channels: 4, background: { ...white, alpha: 0 } } })
    .composite([{ input: { create: { width: 54, height: 192, channels: 4, background: white } }, left: 0, top: 0 }])
    .png()
    .toFile(join(root, 'half.png'));
  addAsset('img', 'bild', 'img.png');
  addAsset('half', 'bild', 'half.png');
  addVideo('v25', 25, 1.04);
  addVideo('short', 25, 0.52);
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const clip = (id: string, assetId: string, start: number, dauer: number, extra: Partial<Clip> = {}): Clip => ({
  id, assetId, bereich: 'alle', start, dauer, einpassung: 'füllen', ...extra,
});

/** Mean brightness (0..255) of the left and right half of each of the three monitors, for every output frame. */
function renderFrames(clips: Clip[]): { frames: number[][]; durationSec: number } {
  const job: DeviceBeitragRenderJob = {
    jobType: 'beitrag', beitragId: 'b1', titel: 't', einreicherName: 'n',
    timeline: { version: 1, clips }, assets, bezelPx: 99, fps: FPS,
  };
  const { plan, durationSec } = buildBeitragFilterPlan(job, paths);
  const res = spawnSync('ffmpeg', [
    '-v', 'error', '-nostdin', ...plan.inputs.flat(),
    '-filter_complex', `${plan.filterComplex};[${plan.outputLabel}]scale=54:32,format=gray[m]`,
    '-map', '[m]', '-f', 'rawvideo', 'pipe:1',
  ], { maxBuffer: 64 * 1024 * 1024 });
  expect(res.status, String(res.stderr)).toBe(0);
  const frames: number[][] = [];
  for (let at = 0; at < res.stdout.length; at += 54 * 32) {
    const halves = [0, 0, 0, 0, 0, 0];
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 54; x++) halves[Math.floor(x / 9)]! += res.stdout[at + y * 54 + x]! / (9 * 32);
    }
    frames.push(halves);
  }
  return { frames, durationSec };
}

/** `frame:monitor` of every monitor picture that is black although a clip covers it, or lit although none does. */
function wrongFrames(clips: Clip[]): string[] {
  const { frames, durationSec } = renderFrames(clips);
  const wrong: string[] = [];
  const count = Math.ceil(durationSec * FPS - 1e-6);
  if (frames.length < count) wrong.push(`only ${frames.length} of ${count} frames`);
  frames.forEach((halves, n) => {
    // A surplus frame past the end is shown on the wall too, so it must still carry the last picture.
    const t = Math.min(n / FPS, (count - 1) / FPS);
    for (const monitor of [1, 2, 3] as const) {
      const covered = clips.some(
        (c) => (c.bereich === 'alle' || c.bereich === monitor) && c.start <= t + 1e-6 && t < c.start + c.dauer - 1e-6,
      );
      const lit = halves[(monitor - 1) * 2]! > 40;
      if (lit !== covered) wrong.push(`${n}:M${monitor}:${covered ? 'black' : 'lit'}`);
    }
  });
  return wrong;
}

describe.skipIf(!hasFfmpeg)('gapless timeline render', { timeout: 120_000 }, () => {
  it('images off the frame grid: no black frame at the joins or at the end', () => {
    expect(wrongFrames([clip('a', 'img', 0, 1.01), clip('b', 'img', 1.01, 1.01), clip('c', 'img', 2.02, 1.01)])).toEqual([]);
  });

  it('25 fps videos off the frame grid: no black frame at the joins or at the end', () => {
    expect(wrongFrames([clip('a', 'v25', 0, 1.04), clip('b', 'v25', 1.04, 1.04), clip('c', 'v25', 2.08, 1.04)])).toEqual([]);
  });

  it('rotated clips', () => {
    const extra = { drehung: 10 };
    expect(wrongFrames([clip('a', 'img', 0, 1.01, extra), clip('b', 'v25', 1.01, 1.03, extra)])).toEqual([]);
  });

  it('looped videos, with and without in-point', () => {
    expect(wrongFrames([clip('a', 'short', 0, 1.37), clip('b', 'short', 1.37, 1.14, { inPunkt: 0.12 })])).toEqual([]);
  });

  it('a gap between clips stays black on purpose', () => {
    expect(wrongFrames([clip('a', 'v25', 0, 1.04), clip('b', 'img', 2.02, 1.01)])).toEqual([]);
  });

  it('single-monitor clips: each monitor is black exactly while it has no clip', () => {
    expect(
      wrongFrames([
        clip('a', 'img', 0, 1.01, { bereich: 1 }),
        clip('b', 'v25', 1.01, 1.04, { bereich: 1 }),
        clip('c', 'v25', 0, 1.04, { bereich: 2 }),
        clip('d', 'img', 0.5, 0.51, { bereich: 3 }),
      ]),
    ).toEqual([]);
  });

  it('keeps transparent areas black up to the last frame', () => {
    const clips = [clip('a', 'half', 0, 1.01, { bereich: 2 }), clip('b', 'img', 1.01, 1.01, { bereich: 2 })];
    expect(wrongFrames(clips)).toEqual([]);
    const { frames } = renderFrames(clips);
    for (const n of [0, 29, 30]) {
      expect(frames[n]![2], `frame ${n} opaque half`).toBeGreaterThan(150);
      expect(frames[n]![3], `frame ${n} transparent half`).toBeLessThan(10);
    }
  });
});
