import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFfprobeProber } from '../src/media/probe.js';
import { runOrientationBackfill } from '../src/media/orientationBackfill.js';
import { createTestApp } from './helpers.js';

const FIXTURE = resolve(import.meta.dirname, 'fixtures/portrait-exif6.jpg');

describe('probe orientation', () => {
  it('probe returns portrait dims for EXIF-6 jpeg', async () => {
    const r = await createFfprobeProber().probe(FIXTURE);
    expect(r.typ).toBe('bild');
    expect(r.breite).toBe(30);
    expect(r.hoehe).toBe(40);
  });

  it('landscape jpeg without EXIF keeps dims', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'probe-orient-'));
    try {
      const plain = join(dir, 'plain.jpg');
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=40x30', '-frames:v', '1', plain]);
      const r = await createFfprobeProber().probe(plain);
      expect(r.typ).toBe('bild');
      expect(r.breite).toBe(40);
      expect(r.hoehe).toBe(30);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('runOrientationBackfill', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeEach(async () => { t = await createTestApp(); });
  afterEach(async () => { await t.cleanup(); });

  it('fixes stored landscape dims of EXIF-6 image once', async () => {
    const { ctx } = t.app;
    const beitrag = ctx.beitraege.createDraft({ titel: 'T', einreicherName: 'N' });
    const pfad = ctx.storage.assetPath('portrait.jpg');
    copyFileSync(FIXTURE, pfad);
    const asset = ctx.beitraege.addAsset(beitrag.id, {
      originalName: 'portrait.jpg', typ: 'bild', mimeType: 'image/jpeg',
      breite: 40, hoehe: 30, groesseBytes: 1, pfad,
    });

    expect(await runOrientationBackfill(ctx)).toEqual({ fixed: 1 });
    const fixed = ctx.beitraege.findAssetById(asset.id)!;
    expect([fixed.breite, fixed.hoehe]).toEqual([30, 40]);
    expect(await runOrientationBackfill(ctx)).toEqual({ fixed: 0 });
    expect(ctx.beitraege.findAssetById(asset.id)!.breite).toBe(30);
  });
});
