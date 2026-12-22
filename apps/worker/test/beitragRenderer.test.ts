import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset, DeviceBeitragRenderJob, DeviceRenderStatusRequest } from '@videowand/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BeitragRenderer } from '../src/beitragRenderer.js';
import { readWorkerConfig, type WorkerConfig } from '../src/config.js';
import { DeviceApiError } from '../src/deviceClient.js';
import { runFfmpegRender } from '../src/ffmpegRunner.js';

let mediaDir: string;

beforeEach(() => {
  mediaDir = mkdtempSync(join(tmpdir(), 'worker-beitrag-'));
});

afterEach(() => {
  rmSync(mediaDir, { recursive: true, force: true });
});

function makeConfig(overrides: Partial<WorkerConfig> = {}): WorkerConfig {
  return {
    ...readWorkerConfig({ WALL_SERVER_URL: 'http://x', WALL_DEVICE_TOKEN: 't', WALL_MEDIA_DIR: mediaDir }),
    encoder: 'libx264',
    useTaskPolicy: false,
    ...overrides,
  };
}

function makeAsset(id: string, overrides: Partial<Asset> = {}): Asset {
  return {
    id,
    beitragId: 'b1',
    originalName: `${id}.png`,
    typ: 'bild',
    mimeType: 'image/png',
    breite: 1080,
    hoehe: 1920,
    groesseBytes: 1234,
    pfad: `${id}.png`,
    erstelltAm: '2026-12-09T00:00:00.000Z',
    ...overrides,
  };
}

function makeJob(overrides: Partial<DeviceBeitragRenderJob> = {}): DeviceBeitragRenderJob {
  return {
    jobType: 'beitrag',
    beitragId: 'b1',
    titel: 'Beitrag 1',
    einreicherName: 'Alice',
    assets: [makeAsset('a1'), makeAsset('a2')],
    timeline: {
      version: 1,
      clips: [
        { id: 'c1', assetId: 'a1', bereich: 1, start: 0, dauer: 2, einpassung: 'füllen' },
        { id: 'c2', assetId: 'a1', bereich: 2, start: 2, dauer: 2, einpassung: 'einpassen' },
        { id: 'c3', assetId: 'a2', bereich: 3, start: 0, dauer: 4, einpassung: 'füllen' },
      ],
    },
    bezelPx: 99,
    fps: 30,
    ...overrides,
  };
}

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

describe('BeitragRenderer', () => {
  it('delivers pending progress reports before fertig so a late laeuft cannot revert it', async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let nowMs = 10_000;
    const client = {
      reportBeitragStatus: vi.fn(async (_id: string, body: DeviceRenderStatusRequest) => {
        if (body.status === 'laeuft' && body.fortschritt === 50) await gate; // slow progress request
        order.push(`${body.status}:${body.fortschritt ?? ''}`);
        return {};
      }),
      downloadAsset: vi.fn(async (_assetId: string, targetPath: string) => { writeFileSync(targetPath, 'x'); }),
      getPlaylist: vi.fn(async () => ({ items: [], fallbackId: null, playNow: null, revision: 1, rotations: ['cw', 'cw', 'cw'], fps: 30 })),
    };
    const renderer = new BeitragRenderer({
      config: makeConfig(),
      client: client as never,
      playlistSync: { syncFromServer: vi.fn() } as never,
      now: () => new Date(nowMs),
      log: silentLog,
      runRender: async (args) => {
        args.onProgress?.(0.5);
        setTimeout(release, 20);
        return { durationSec: 4, previewBase64: 'p' };
      },
    });

    await renderer.renderJob(makeJob());
    await gate;

    expect(order).toEqual(['laeuft:0', 'laeuft:50', 'fertig:']);
  });

  it('downloads unique assets once, throttles progress every 1.5s, reports fertig and syncs playlist', async () => {
    let nowMs = 10_000;
    const reports: Array<{ id: string; body: DeviceRenderStatusRequest }> = [];
    const downloaded: Array<{ assetId: string; targetPath: string }> = [];
    const client = {
      reportBeitragStatus: vi.fn(async (id: string, body: DeviceRenderStatusRequest) => {
        reports.push({ id, body });
        return {};
      }),
      downloadAsset: vi.fn(async (assetId: string, targetPath: string) => {
        downloaded.push({ assetId, targetPath });
        writeFileSync(targetPath, `data-${assetId}`);
      }),
      getPlaylist: vi.fn(async () => ({ items: ['b1'], fallbackId: null, playNow: null, revision: 2, rotations: ['cw', 'cw', 'cw'], fps: 30 })),
    };
    const playlistSync = { syncFromServer: vi.fn() };

    const renderer = new BeitragRenderer({
      config: makeConfig(),
      client: client as never,
      playlistSync: playlistSync as never,
      now: () => new Date(nowMs),
      log: silentLog,
      runRender: async (args) => {
        expect(args.outputPath).toBe(join(mediaDir, 'b1.mp4'));
        expect(args.durationSec).toBe(4);
        args.onProgress?.(0.2);
        nowMs += 1_000;
        args.onProgress?.(0.4); // throttled (< 1.5 s)
        nowMs += 600;
        args.onProgress?.(0.75); // sent
        writeFileSync(args.outputPath, 'rendered-mp4');
        return { durationSec: 4.0, previewBase64: 'previewb64' };
      },
    });

    const local: number[] = [];
    await renderer.renderJob(makeJob(), undefined, (percent) => local.push(percent));

    expect(local).toEqual([20, 40, 75]);
    expect(downloaded.map((d) => d.assetId)).toEqual(['a1', 'a2']);
    expect(downloaded[0]!.targetPath).toBe(join(mediaDir, '.render-work', 'b1', 'a1'));
    expect(existsSync(join(mediaDir, '.render-work', 'b1'))).toBe(false);
    expect(reports).toEqual([
      { id: 'b1', body: { status: 'laeuft', fortschritt: 0 } },
      { id: 'b1', body: { status: 'laeuft', fortschritt: 20 } },
      { id: 'b1', body: { status: 'laeuft', fortschritt: 75 } },
      { id: 'b1', body: { status: 'fertig', dauer: 4.0, vorschauBildBase64: 'previewb64' } },
    ]);
    expect(playlistSync.syncFromServer).toHaveBeenCalledTimes(1);
  });

  it('retries transient and 5xx fertig errors without reporting fehler, but does not retry 4xx', async () => {
    let attempts = 0;
    const client = {
      reportBeitragStatus: vi.fn(async (_id: string, body: DeviceRenderStatusRequest) => {
        if (body.status === 'fertig') {
          attempts += 1;
          if (attempts === 1) throw new Error('network error');
          if (attempts === 2) throw new DeviceApiError(503, 'POST', '/status', 'busy');
        }
        return {};
      }),
      downloadAsset: vi.fn(async (_id: string, target: string) => writeFileSync(target, 'asset')),
      getPlaylist: vi.fn(async () => ({ items: [], fallbackId: null, playNow: null, revision: 1, rotations: ['cw', 'cw', 'cw'], fps: 30 })),
    };
    const renderer = new BeitragRenderer({
      config: makeConfig(),
      client: client as never,
      playlistSync: { syncFromServer: vi.fn() } as never,
      fertigRetryDelaysMs: [0, 0],
      log: silentLog,
      runRender: async (args) => {
        writeFileSync(args.outputPath, 'video');
        return { durationSec: 2, previewBase64: 'p' };
      },
    });

    await expect(renderer.renderJob(makeJob())).resolves.toBeUndefined();
    expect(attempts).toBe(3);
    expect(client.reportBeitragStatus.mock.calls.map((c) => c[1].status)).not.toContain('fehler');

    // Now test 4xx non-retryable and persistent failure keeping finished file
    const client4xx = {
      reportBeitragStatus: vi.fn(async (_id: string, body: DeviceRenderStatusRequest) => {
        if (body.status === 'fertig') throw new DeviceApiError(404, 'POST', '/status', 'not found');
        return {};
      }),
      downloadAsset: vi.fn(async (_id: string, target: string) => writeFileSync(target, 'asset')),
      getPlaylist: vi.fn(),
    };
    const renderer4xx = new BeitragRenderer({
      config: makeConfig(),
      client: client4xx as never,
      playlistSync: { syncFromServer: vi.fn() } as never,
      fertigRetryDelaysMs: [0, 0],
      log: silentLog,
      runRender: async (args) => {
        writeFileSync(args.outputPath, 'keep-me');
        return { durationSec: 2, previewBase64: 'p' };
      },
    });
    await expect(renderer4xx.renderJob(makeJob())).rejects.toThrow('HTTP 404');
    const statuses4xx = client4xx.reportBeitragStatus.mock.calls.map((c) => c[1].status);
    expect(statuses4xx.filter((s) => s === 'fertig')).toHaveLength(1);
    expect(statuses4xx).not.toContain('fehler');
    expect(readFileSync(join(mediaDir, 'b1.mp4'), 'utf8')).toBe('keep-me');
  });

  it('never reports fehler on abort and reports fehler on real failure while cleaning temp files', async () => {
    const controller = new AbortController();
    const clientAbort = {
      reportBeitragStatus: vi.fn(async () => ({})),
      downloadAsset: vi.fn(async (_id: string, target: string) => writeFileSync(target, 'asset')),
      getPlaylist: vi.fn(),
    };
    const rendererAbort = new BeitragRenderer({
      config: makeConfig(),
      client: clientAbort as never,
      playlistSync: { syncFromServer: vi.fn() } as never,
      log: silentLog,
      runRender: async (args) => {
        writeFileSync(`${args.outputPath}.tmp`, 'partial');
        controller.abort();
        throw new Error('ffmpeg render aborted');
      },
    });
    await expect(rendererAbort.renderJob(makeJob(), controller.signal)).rejects.toThrow('aborted');
    expect(clientAbort.reportBeitragStatus.mock.calls.map((c) => c[1].status)).toEqual(['laeuft']);
    expect(existsSync(join(mediaDir, 'b1.mp4.tmp'))).toBe(false);
    expect(existsSync(join(mediaDir, '.render-work', 'b1'))).toBe(false);

    const clientFail = {
      reportBeitragStatus: vi.fn(async () => ({})),
      downloadAsset: vi.fn(async (_id: string, target: string) => writeFileSync(target, 'asset')),
      getPlaylist: vi.fn(),
    };
    const rendererFail = new BeitragRenderer({
      config: makeConfig(),
      client: clientFail as never,
      playlistSync: { syncFromServer: vi.fn() } as never,
      log: silentLog,
      runRender: async (args) => {
        writeFileSync(`${args.outputPath}.tmp`, 'partial');
        throw new Error('ffmpeg exploded');
      },
    });
    await expect(rendererFail.renderJob(makeJob())).rejects.toThrow('ffmpeg exploded');
    expect(clientFail.reportBeitragStatus.mock.calls.map((c) => c[1].status)).toEqual(['laeuft', 'fehler']);
    expect(clientFail.reportBeitragStatus.mock.calls[1]![1].fehler).toContain('ffmpeg exploded');
    expect(existsSync(join(mediaDir, 'b1.mp4.tmp'))).toBe(false);
    expect(existsSync(join(mediaDir, '.render-work', 'b1'))).toBe(false);
  });

  it('continues gracefully when post-fertig playlist sync fails', async () => {
    const client = {
      reportBeitragStatus: vi.fn(async () => ({})),
      downloadAsset: vi.fn(async (_id: string, target: string) => writeFileSync(target, 'asset')),
      getPlaylist: vi.fn(async () => {
        throw new Error('server unreachable');
      }),
    };
    const renderer = new BeitragRenderer({
      config: makeConfig(),
      client: client as never,
      playlistSync: { syncFromServer: vi.fn() } as never,
      log: silentLog,
      runRender: async (args) => {
        writeFileSync(args.outputPath, 'video');
        return { durationSec: 2, previewBase64: 'p' };
      },
    });
    await expect(renderer.renderJob(makeJob())).resolves.toBeUndefined();
  });
});

describe('runFfmpegRender software fallback', () => {
  it('retries once with libx264 when h264_videotoolbox fails and cleans tmpPath between attempts', async () => {
    const binDir = mkdtempSync(join(tmpdir(), 'fake-ffmpeg-'));
    try {
      const logFile = join(binDir, 'calls.log');
      const fakeFfmpeg = join(binDir, 'ffmpeg.sh');
      const fakeFfprobe = join(binDir, 'ffprobe.sh');

      writeFileSync(
        fakeFfmpeg,
        `#!/bin/sh
echo "$*" >> "${logFile}"
OUT=""
for arg in "$@"; do OUT="$arg"; done
case "$*" in
  *"-frames:v 1"*)
    printf "jpegdata" > "$OUT"
    exit 0
    ;;
  *"h264_videotoolbox"*)
    printf "corrupt-vt" > "$OUT"
    echo "videotoolbox unavailable" >&2
    exit 1
    ;;
  *"libx264"*)
    if [ -e "$OUT" ]; then
      echo "stale tmp not removed" >&2
      exit 2
    fi
    printf "ok-mp4" > "$OUT"
    exit 0
    ;;
esac
exit 1
`,
      );
      writeFileSync(
        fakeFfprobe,
        `#!/bin/sh
echo "2.5"
exit 0
`,
      );
      chmodSync(fakeFfmpeg, 0o755);
      chmodSync(fakeFfprobe, 0o755);

      const outputPath = join(mediaDir, 'fallback.mp4');
      const result = await runFfmpegRender({
        ffmpegBin: fakeFfmpeg,
        ffprobeBin: fakeFfprobe,
        encoder: 'h264_videotoolbox',
        threads: 2,
        useTaskPolicy: false,
        fps: 30,
        plan: { inputs: [], filterComplex: 'color=c=black[v]', outputLabel: 'v' },
        durationSec: 2.5,
        outputPath,
      });

      expect(result.durationSec).toBe(2.5);
      expect(result.previewBase64).toBe(Buffer.from('jpegdata').toString('base64'));
      expect(readFileSync(outputPath, 'utf8')).toBe('ok-mp4');
      const calls = readFileSync(logFile, 'utf8').trim().split('\n');
      expect(calls).toHaveLength(3);
      expect(calls[0]).toContain('h264_videotoolbox');
      expect(calls[1]).toContain('libx264');

      // Now verify allowSoftwareFallback: false prevents retry
      const noFallbackOut = join(mediaDir, 'no-fallback.mp4');
      await expect(
        runFfmpegRender({
          ffmpegBin: fakeFfmpeg,
          ffprobeBin: fakeFfprobe,
          encoder: 'h264_videotoolbox',
          allowSoftwareFallback: false,
          threads: 2,
          useTaskPolicy: false,
          fps: 30,
          plan: { inputs: [], filterComplex: 'color=c=black[v]', outputLabel: 'v' },
          durationSec: 2.5,
          outputPath: noFallbackOut,
        }),
      ).rejects.toThrow(/ffmpeg beendete sich mit Code 1/);
      expect(existsSync(`${noFallbackOut}.tmp`)).toBe(false);
    } finally {
      rmSync(binDir, { recursive: true, force: true });
    }
  });
});
