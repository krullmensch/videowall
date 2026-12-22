import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeviceHeartbeatRequest } from '@videowand/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeartbeatReporter } from '../src/heartbeat.js';

let mediaDir: string;

beforeEach(() => {
  mediaDir = mkdtempSync(join(tmpdir(), 'worker-hb-'));
});

afterEach(() => {
  rmSync(mediaDir, { recursive: true, force: true });
});

describe('HeartbeatReporter', () => {
  it('reports a simulated output only while the fresh status says so', async () => {
    let now = new Date('2026-12-09T12:00:05.000Z');
    const client = { sendHeartbeat: vi.fn(async (_body: DeviceHeartbeatRequest) => ({})) };
    const reporter = new HeartbeatReporter({ mediaDir, client, playlistSync: { markActivePlayback: vi.fn() }, now: () => now });
    const report = async (sinkKind?: string) => {
      writeFileSync(join(mediaDir, '.player-status.json'), JSON.stringify({
        currentFile: 'b1.mp4', positionSeconds: 1, ndiActive: true, sinkKind, updatedAt: '2026-12-09T12:00:00.000Z',
      }));
      await reporter.report();
      return client.sendHeartbeat.mock.lastCall![0];
    };

    expect((await report('simulation')).simulation).toBe(true);
    expect(await report('ndi')).not.toHaveProperty('simulation');
    expect(await report()).not.toHaveProperty('simulation');
    now = new Date('2026-12-09T12:01:00.000Z');
    expect(await report('simulation')).not.toHaveProperty('simulation');
  });

  it('reads fresh player status, strips .mp4 for currentBeitragId, marks active playback, and sums disk usage', async () => {
    const now = new Date('2026-12-09T12:00:25.000Z');
    writeFileSync(
      join(mediaDir, '.player-status.json'),
      JSON.stringify({
        currentFile: 'b42.mp4',
        positionSeconds: 12.4,
        ndiActive: true,
        calibrationActive: false,
        updatedAt: '2026-12-09T12:00:00.000Z', // 25s old <= 30s
      }),
    );
    writeFileSync(join(mediaDir, 'b42.mp4'), '1234567890'); // 10 bytes
    writeFileSync(join(mediaDir, 'b42.mp4.tmp'), 'ignored-temp-bytes');
    mkdirSync(join(mediaDir, '.render-work'));
    writeFileSync(join(mediaDir, '.render-work', 'nested.bin'), 'ignored-subdir');

    const sent: DeviceHeartbeatRequest[] = [];
    const client = { sendHeartbeat: vi.fn(async (body: DeviceHeartbeatRequest) => { sent.push(body); return {}; }) };
    const playlistSync = { markActivePlayback: vi.fn() };
    const reporter = new HeartbeatReporter({ mediaDir, client, playlistSync, now: () => now });

    await reporter.report();

    expect(playlistSync.markActivePlayback).toHaveBeenCalledWith('b42.mp4');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      currentBeitragId: 'b42',
      positionSeconds: 12.4,
      ndiActive: true,
    });
    expect(sent[0]!.diskUsedBytes).toBeGreaterThanOrEqual(10);
    expect(sent[0]!.diskFreeBytes).toBeGreaterThan(0);
    expect(sent[0]!.previewImageBase64).toBeUndefined();
  });

  it('sets currentBeitragId to null when calibrationActive is true or currentFile is not .mp4', async () => {
    const now = new Date('2026-12-09T12:00:10.000Z');
    const client = { sendHeartbeat: vi.fn(async () => ({})) };
    const playlistSync = { markActivePlayback: vi.fn() };
    const reporter = new HeartbeatReporter({ mediaDir, client, playlistSync, now: () => now });

    writeFileSync(
      join(mediaDir, '.player-status.json'),
      JSON.stringify({
        currentFile: 'calibration.mp4',
        positionSeconds: 3,
        ndiActive: false,
        calibrationActive: true,
        updatedAt: '2026-12-09T12:00:05.000Z',
      }),
    );
    await reporter.report();
    expect(playlistSync.markActivePlayback).toHaveBeenLastCalledWith('calibration.mp4');
    expect(client.sendHeartbeat).toHaveBeenLastCalledWith(
      expect.objectContaining({ currentBeitragId: null, positionSeconds: 3, ndiActive: false }),
    );

    writeFileSync(
      join(mediaDir, '.player-status.json'),
      JSON.stringify({
        currentFile: 'fallback.mov',
        positionSeconds: 2,
        ndiActive: false,
        calibrationActive: false,
        updatedAt: '2026-12-09T12:00:05.000Z',
      }),
    );
    await reporter.report();
    expect(playlistSync.markActivePlayback).toHaveBeenLastCalledWith('fallback.mov');
    expect(client.sendHeartbeat).toHaveBeenLastCalledWith(
      expect.objectContaining({ currentBeitragId: null }),
    );
  });

  it('treats missing, corrupt, or stale (> 30 s) player status as inactive and survives missing mediaDir', async () => {
    let now = new Date('2026-12-09T12:00:31.000Z');
    const client = { sendHeartbeat: vi.fn(async () => ({})) };
    const playlistSync = { markActivePlayback: vi.fn() };
    const reporter = new HeartbeatReporter({ mediaDir, client, playlistSync, now: () => now });

    // Stale (31 s old)
    writeFileSync(
      join(mediaDir, '.player-status.json'),
      JSON.stringify({
        currentFile: 'b1.mp4',
        positionSeconds: 9,
        ndiActive: true,
        updatedAt: '2026-12-09T12:00:00.000Z',
      }),
    );
    await reporter.report();
    expect(playlistSync.markActivePlayback).toHaveBeenLastCalledWith(null);
    expect(client.sendHeartbeat).toHaveBeenLastCalledWith(
      expect.objectContaining({ currentBeitragId: null, positionSeconds: 0, ndiActive: false }),
    );

    // Corrupt JSON
    writeFileSync(join(mediaDir, '.player-status.json'), '{bad');
    await reporter.report();
    expect(playlistSync.markActivePlayback).toHaveBeenLastCalledWith(null);
    expect(client.sendHeartbeat).toHaveBeenLastCalledWith(
      expect.objectContaining({ currentBeitragId: null, positionSeconds: 0, ndiActive: false }),
    );

    // Missing mediaDir returns 0/0 disk bytes cleanly
    const missingReporter = new HeartbeatReporter({
      mediaDir: join(mediaDir, 'does-not-exist'),
      client,
      playlistSync,
      now: () => now,
    });
    await missingReporter.report();
    expect(client.sendHeartbeat).toHaveBeenLastCalledWith({
      currentBeitragId: null,
      positionSeconds: 0,
      ndiActive: false,
      diskUsedBytes: 0,
      diskFreeBytes: 0,
    });
  });

  it('sends previewImageBase64 only when mtime changes, and retries if sendHeartbeat fails', async () => {
    const previewPath = join(mediaDir, '.player-preview.jpg');
    writeFileSync(previewPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    utimesSync(previewPath, new Date('2026-12-09T12:00:00.000Z'), new Date('2026-12-09T12:00:00.000Z'));

    let shouldFail = true;
    const sent: DeviceHeartbeatRequest[] = [];
    const client = {
      sendHeartbeat: vi.fn(async (body: DeviceHeartbeatRequest) => {
        if (shouldFail) throw new Error('offline');
        sent.push(body);
        return {};
      }),
    };
    const reporter = new HeartbeatReporter({
      mediaDir,
      client,
      playlistSync: { markActivePlayback: vi.fn() },
    });

    // 1. Failed attempt must not record lastSentPreviewMtime
    await expect(reporter.report()).rejects.toThrow('offline');

    // 2. Retry succeeds and includes previewImageBase64
    shouldFail = false;
    await reporter.report();
    expect(sent[0]!.previewImageBase64).toBe(Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'));

    // 3. Same mtime -> preview omitted
    await reporter.report();
    expect(sent[1]!.previewImageBase64).toBeUndefined();

    // 4. Updated preview with new mtime -> preview sent again
    writeFileSync(previewPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    utimesSync(previewPath, new Date('2026-12-09T12:00:10.000Z'), new Date('2026-12-09T12:00:10.000Z'));
    await reporter.report();
    expect(sent[2]!.previewImageBase64).toBe(Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64'));
  });
});

describe('HeartbeatReporter position age and playback changes', () => {
  const statusPath = () => join(mediaDir, '.player-status.json');
  function write(currentFile: string | null, positionSeconds: number, updatedAt: string, mtime = updatedAt): void {
    writeFileSync(statusPath(), JSON.stringify({ currentFile, positionSeconds, updatedAt }));
    utimesSync(statusPath(), new Date(mtime), new Date(mtime));
  }
  function setup(now = new Date('2026-12-22T12:00:05.000Z')) {
    const sent: DeviceHeartbeatRequest[] = [];
    const client = { sendHeartbeat: vi.fn(async (body: DeviceHeartbeatRequest) => { sent.push(body); }) };
    const reporter = new HeartbeatReporter({ mediaDir, client, playlistSync: { markActivePlayback: vi.fn() }, now: () => now });
    return { reporter, sent, client };
  }

  it('sends the age of the position', async () => {
    write('a.mp4', 3, '2026-12-22T12:00:03Z', '2026-12-22T12:00:20Z');
    const { reporter, sent } = setup();
    await reporter.report();
    expect(sent[0]!.positionAgeMs).toBe(2000);
  });

  it('uses the file time when it refines the second-precision timestamp of the player', async () => {
    write('a.mp4', 3, '2026-12-22T12:00:03Z', '2026-12-22T12:00:03.700Z');
    const { reporter, sent } = setup();
    await reporter.report();
    expect(sent[0]!.positionAgeMs).toBe(1300);
  });

  it('omits the age without a fresh status', async () => {
    const { reporter, sent } = setup();
    await reporter.report();
    expect(sent[0]!.positionAgeMs).toBeUndefined();
  });

  it('reports a change of title, a jump back and a repeat, but not steady playback', async () => {
    const { reporter } = setup();
    write('a.mp4', 3, '2026-12-22T12:00:01Z');
    expect(reporter.playbackChanged()).toBe(false);
    await reporter.report();
    expect(reporter.playbackChanged()).toBe(false);
    write('a.mp4', 4, '2026-12-22T12:00:02Z');
    expect(reporter.playbackChanged()).toBe(false);
    write('b.mp4', 4, '2026-12-22T12:00:03Z');
    expect(reporter.playbackChanged()).toBe(true);
    await reporter.report();
    expect(reporter.playbackChanged()).toBe(false);
    write('b.mp4', 0.1, '2026-12-22T12:00:04Z');
    expect(reporter.playbackChanged()).toBe(true);
    await reporter.report();
    expect(reporter.playbackChanged()).toBe(false);
    write('b.mp4', 0.1, '2026-12-22T12:00:05Z');
    expect(reporter.playbackChanged()).toBe(true);
    write(null, 0, '2026-12-22T12:00:05Z');
    expect(reporter.playbackChanged()).toBe(true);
    await reporter.report();
    write(null, 0, '2026-12-22T12:00:06Z');
    expect(reporter.playbackChanged()).toBe(false);
  });

  it('reports a repeat although its start position is a few ms later than the previous one', async () => {
    const { reporter } = setup();
    write('a.mp4', 0.0098, '2026-12-22T12:00:01Z');
    await reporter.report();
    write('a.mp4', 0.0101, '2026-12-22T12:00:13Z');
    expect(reporter.playbackChanged()).toBe(true);
  });

  it('does not repeat the extra heartbeat for one change while the server is unreachable', async () => {
    const { reporter, client } = setup();
    write('a.mp4', 3, '2026-12-22T12:00:01Z');
    await reporter.report();
    write('b.mp4', 0, '2026-12-22T12:00:02Z');
    client.sendHeartbeat.mockRejectedValueOnce(new Error('offline'));
    await expect(reporter.report()).rejects.toThrow('offline');
    expect(reporter.playbackChanged()).toBe(false);
  });
});
