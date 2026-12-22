import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceApiError } from '../src/deviceClient.js';
import { buildLiveVideoCommand } from '../src/ffmpegRunner.js';
import { LiveVideoSync } from '../src/liveVideoSync.js';

let mediaDir: string;
const NOW = new Date('2026-12-22T12:00:00.000Z');

beforeEach(() => { mediaDir = mkdtempSync(join(tmpdir(), 'worker-live-')); });
afterEach(() => { rmSync(mediaDir, { recursive: true, force: true }); });

function media(name: string, content = 'abc', mtime = 1_000_000): string {
  const path = join(mediaDir, name);
  writeFileSync(path, content);
  utimesSync(path, mtime / 1000, mtime / 1000);
  return `${content.length}-${mtime}`;
}

function playlist(items: string[], fallback: string | null = null): void {
  writeFileSync(join(mediaDir, 'playlist.json'), JSON.stringify({ items, fallback, revision: 1, fps: 25 }));
}

function playing(currentFile: string): void {
  writeFileSync(join(mediaDir, '.player-status.json'), JSON.stringify({ currentFile, updatedAt: NOW.toISOString() }));
}

function setup(server: Array<{ id: string; version: string }> = []) {
  const uploads: Array<{ id: string; version: string; path: string }> = [];
  const temps: string[] = [];
  const client = {
    getLiveVideos: vi.fn(async () => ({ items: server })),
    uploadLiveVideo: vi.fn(async (id: string, version: string, path: string) => {
      uploads.push({ id, version, path });
      server.push({ id, version });
    }),
  };
  const transcode = vi.fn(async (_input: string, output: string, _fps: number, _signal?: AbortSignal) => {
    temps.push(output);
    writeFileSync(output, 'small');
  });
  const sync = new LiveVideoSync({ mediaDir, client, transcode, now: () => NOW });
  return { sync, client, transcode, uploads, temps };
}

describe('LiveVideoSync', () => {
  it('converts exactly one missing copy per tick, the running title first, and cleans up the temp file', async () => {
    const v1 = media('a.mp4');
    const v2 = media('story_b.mp4', 'bbbb', 2_000_000);
    const v3 = media('emergency.mp4', 'cc', 3_000_000);
    media('not-listed.mp4');
    playlist(['a.mp4', 'story_b.mp4', 'a.mp4'], 'emergency.mp4');
    playing('story_b.mp4');
    const s = setup();

    await s.sync.tick();
    expect(s.uploads.map((u) => [u.id, u.version])).toEqual([['story_b', v2]]);
    expect(s.transcode.mock.calls[0]!.slice(0, 3)).toEqual([join(mediaDir, 'story_b.mp4'), s.temps[0], 25]);
    expect(dirname(dirname(s.temps[0]!))).toBe(tmpdir());
    expect(existsSync(dirname(s.temps[0]!))).toBe(false);

    await s.sync.tick();
    await s.sync.tick();
    await s.sync.tick();
    expect(s.uploads.map((u) => [u.id, u.version])).toEqual([['story_b', v2], ['a', v1], ['emergency', v3]]);
    expect(s.transcode).toHaveBeenCalledTimes(3);
    expect(readdirSync(mediaDir).sort()).toEqual(['.player-status.json', 'a.mp4', 'emergency.mp4', 'not-listed.mp4', 'playlist.json', 'story_b.mp4']);
  });

  it('does nothing for a current version and replaces a changed one', async () => {
    const version = media('a.mp4');
    playlist(['a.mp4', 'missing-on-disk.mp4']);
    const s = setup([{ id: 'a', version }]);
    await s.sync.tick();
    expect(s.transcode).not.toHaveBeenCalled();

    const next = media('a.mp4', 'changed', 5_000_000);
    await s.sync.tick();
    expect(s.uploads).toMatchObject([{ id: 'a', version: next }]);
    expect(statSync(join(mediaDir, 'a.mp4')).size).toBe(7);
  });

  it('removes the temp file after failures and lets other copies proceed', async () => {
    media('a.mp4');
    media('b.mp4');
    playlist(['a.mp4', 'b.mp4']);
    const s = setup();
    s.transcode.mockImplementationOnce(async (_i, output) => {
      s.temps.push(output);
      writeFileSync(output, 'half');
      throw new Error('ffmpeg kaputt');
    });
    await expect(s.sync.tick()).rejects.toThrow('ffmpeg kaputt');
    expect(existsSync(dirname(s.temps[0]!))).toBe(false);
    await s.sync.tick();
    expect(s.uploads.map((u) => u.id)).toEqual(['b']);

    media('a.mp4', 'rerendered', 9_000_000);
    s.client.uploadLiveVideo.mockRejectedValueOnce(new Error('offline'));
    await expect(s.sync.tick()).rejects.toThrow('offline');
    expect(existsSync(dirname(s.temps.at(-1)!))).toBe(false);
  });

  it('retries an aborted conversion on the next tick', async () => {
    media('a.mp4');
    playlist(['a.mp4']);
    const s = setup();
    const abort = new AbortController();
    s.transcode.mockImplementationOnce(async () => { abort.abort(); throw new Error('ffmpeg render aborted'); });
    await s.sync.tick(abort.signal);
    await s.sync.tick();
    expect(s.uploads.map((u) => u.id)).toEqual(['a']);
  });

  it('skips silently on a server without the route', async () => {
    media('a.mp4');
    playlist(['a.mp4']);
    const s = setup();
    s.client.getLiveVideos.mockRejectedValue(new DeviceApiError(404, 'GET', '/api/device/live-videos', ''));
    await expect(s.sync.tick()).resolves.toBeUndefined();
    expect(s.transcode).not.toHaveBeenCalled();
  });

  it('does nothing without a playlist', async () => {
    const s = setup();
    await s.sync.tick();
    expect(s.client.getLiveVideos).not.toHaveBeenCalled();
  });
});

describe('buildLiveVideoCommand', () => {
  const ffmpegArgs = [
    '-hide_banner', '-nostdin', '-y', '-i', 'in.mp4',
    '-vf', 'scale=960:-2', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p',
    '-g', '30', '-movflags', '+faststart', '-threads', '2', '-f', 'mp4', 'out.mp4',
  ];
  const options = { ffmpegBin: 'ffmpeg', input: 'in.mp4', output: 'out.mp4', fps: 30 };

  it('always lowers the priority with nice -n 15', () => {
    expect(buildLiveVideoCommand({ ...options, useTaskPolicy: false })).toEqual({ command: 'nice', args: ['-n', '15', 'ffmpeg', ...ffmpegArgs] });
    expect(buildLiveVideoCommand({ ...options, useTaskPolicy: true, platform: 'darwin', taskpolicyAvailable: true }))
      .toEqual({ command: 'taskpolicy', args: ['-b', 'nice', '-n', '15', 'ffmpeg', ...ffmpegArgs] });
  });
});
