import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Asset } from '@videowand/shared';
import { MediaStorage } from '../src/media/storage.js';
import { isDirectBrowserSafe, isFastRemuxable, parseProgressSeconds, progressPercent, VideoPreviewService } from '../src/media/videoPreview.js';

describe('ffmpeg progress parsing', () => {
  it('reads the latest out_time_us / out_time_ms value in seconds', () => {
    expect(parseProgressSeconds('frame=10\nout_time_us=1500000\nprogress=continue\n')).toBe(1.5);
    expect(parseProgressSeconds('out_time_ms=1000000\nout_time_us=2000000\n')).toBe(2);
    expect(parseProgressSeconds('out_time_us=N/A\nprogress=continue\n')).toBeNull();
    expect(parseProgressSeconds('')).toBeNull();
  });

  it('clamps percentages and ignores unknown duration', () => {
    expect(progressPercent(2.5, 10)).toBe(25);
    expect(progressPercent(20, 10)).toBe(99);
    expect(progressPercent(1, undefined)).toBeUndefined();
    expect(progressPercent(1, 0)).toBeUndefined();
  });
});

describe('bitrate limit for originals', () => {
  const meta = { codecName: 'h264', pixFmt: 'yuv420p', rotation: 0, ext: '.mp4' };

  it('streams or remuxes originals only up to 12 Mbit/s, unknown bitrates included', () => {
    for (const check of [isDirectBrowserSafe, isFastRemuxable]) {
      expect(check(meta)).toBe(true);
      expect(check({ ...meta, bitrate: 12_000_000 })).toBe(true);
      expect(check({ ...meta, bitrate: 17_000_000 })).toBe(false);
    }
  });
});

describe('VideoPreviewService progress', () => {
  let dir: string;
  let storage: MediaStorage;
  let service: VideoPreviewService;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vw-progress-'));
    storage = new MediaStorage(join(dir, 'data'));
  });
  afterEach(() => {
    service?.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reports processing progress from ffmpeg -progress output, then ready', async () => {
    // Fake ffmpeg: emits progress (2.5 s of 10 s), waits for the gate file, then writes the output file (last argument).
    const fake = join(dir, 'fake-ffmpeg.sh');
    const gate = join(dir, 'gate');
    writeFileSync(
      fake,
      [
        '#!/bin/sh',
        'for a in "$@"; do out="$a"; done',
        'case "$out" in *.jpg) printf x > "$out"; exit 0;; esac',
        'printf "frame=1\\nout_time_us=2500000\\nprogress=continue\\n"',
        // At most 100 × 0.05 s, so a failed test leaves no process behind; without the gate this is an error.
        'i=0',
        `while [ ! -e "${gate}" ]; do`,
        '  i=$((i + 1))',
        '  [ "$i" -gt 100 ] && exit 1',
        '  sleep 0.05',
        'done',
        'printf x > "$out"',
        'printf "out_time_us=10000000\\nprogress=end\\n"',
        'exit 0',
      ].join('\n'),
    );
    chmodSync(fake, 0o755);
    service = new VideoPreviewService({ storage, ffmpegBin: fake });

    const srcName = 'clip.mov';
    writeFileSync(storage.assetPath(srcName), 'not really a video');
    const asset: Asset = {
      id: 'a1',
      beitragId: 'b1',
      originalName: 'clip.mov',
      typ: 'video',
      mimeType: 'video/quicktime',
      breite: 320,
      hoehe: 240,
      dauer: 10,
      groesseBytes: 18,
      pfad: storage.assetPath(srcName),
      erstelltAm: new Date().toISOString(),
    };
    service.registerProbed(asset, {
      typ: 'video',
      breite: 320,
      hoehe: 240,
      dauer: 10,
      mimeType: 'video/quicktime',
      codecName: 'hevc',
      pixFmt: 'yuv420p',
      rotation: 0,
    });

    let seen: number | undefined;
    for (let i = 0; i < 100 && seen === undefined; i++) {
      const info = await service.resolveStatus(asset);
      expect(info.status).toBe('processing');
      expect(info.phase).toBe('converting');
      if (info.progress !== undefined && info.progress > 0) seen = info.progress;
      else await new Promise((r) => setTimeout(r, 25));
    }
    expect(seen).toBe(25);
    expect(service.getProgress('a1')).toBe(25);
    writeFileSync(gate, '');

    let final = await service.resolveStatus(asset);
    for (let i = 0; i < 60 && final.status === 'processing'; i++) {
      await new Promise((r) => setTimeout(r, 50));
      final = await service.resolveStatus(asset);
    }
    expect(final).toEqual({ status: 'ready' });
    expect(service.getProgress('a1')).toBeUndefined();
  });
});
