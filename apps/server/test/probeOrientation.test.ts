import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

function withOrientation(dir: string, value: number): string {
  const buf = readFileSync(FIXTURE);
  const tiff = buf.indexOf('Exif\0\0', 0, 'latin1') + 6;
  const le = buf.toString('latin1', tiff, tiff + 2) === 'II';
  const ifd = tiff + (le ? buf.readUInt32LE(tiff + 4) : buf.readUInt32BE(tiff + 4));
  const count = le ? buf.readUInt16LE(ifd) : buf.readUInt16BE(ifd);
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if ((le ? buf.readUInt16LE(e) : buf.readUInt16BE(e)) === 0x0112) {
      if (le) buf.writeUInt16LE(value, e + 8); else buf.writeUInt16BE(value, e + 8);
    }
  }
  const out = join(dir, `o${value}.jpg`);
  writeFileSync(out, buf);
  return out;
}

describe('probe orientation variants', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'probe-orient-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('orientation 8 swaps, orientation 3 does not', async () => {
    const prober = createFfprobeProber();
    const r8 = await prober.probe(withOrientation(dir, 8));
    expect([r8.breite, r8.hoehe]).toEqual([30, 40]);
    const r3 = await prober.probe(withOrientation(dir, 3));
    expect([r3.breite, r3.hoehe]).toEqual([40, 30]);
  });

  it('does not double-swap when ffprobe also reports a rotation side data', async () => {
    const fake = join(dir, 'fake-ffprobe.sh');
    const json = JSON.stringify({
      streams: [{ codec_type: 'video', codec_name: 'mjpeg', width: 40, height: 30, nb_frames: '1', side_data_list: [{ rotation: -90 }] }],
      format: { format_name: 'image2' },
    });
    writeFileSync(fake, `#!/bin/sh\ncat <<'EOF'\n${json}\nEOF\n`);
    chmodSync(fake, 0o755);
    const r = await createFfprobeProber(fake).probe(FIXTURE);
    expect([r.breite, r.hoehe]).toEqual([30, 40]);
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

  it('keeps the done-flag unset when probing fails and retries next run', async () => {
    const { ctx } = t.app;
    const beitrag = ctx.beitraege.createDraft({ titel: 'T', einreicherName: 'N' });
    const pfad = ctx.storage.assetPath('portrait.jpg');
    copyFileSync(FIXTURE, pfad);
    const asset = ctx.beitraege.addAsset(beitrag.id, {
      originalName: 'portrait.jpg', typ: 'bild', mimeType: 'image/jpeg',
      breite: 40, hoehe: 30, groesseBytes: 1, pfad,
    });
    const real = ctx.mediaProber;
    ctx.mediaProber = { probe: async () => { throw new Error('ffprobe missing'); } };
    expect(await runOrientationBackfill(ctx)).toEqual({ fixed: 0 });
    expect(ctx.einstellungen.isMigrationDone('migration.exifOrientation.v1')).toBe(false);
    ctx.mediaProber = real;
    expect(await runOrientationBackfill(ctx)).toEqual({ fixed: 1 });
    expect(ctx.beitraege.findAssetById(asset.id)!.breite).toBe(30);
    expect(ctx.einstellungen.isMigrationDone('migration.exifOrientation.v1')).toBe(true);
  });
});
