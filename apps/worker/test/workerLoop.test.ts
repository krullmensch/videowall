import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeviceInstagramStoryRenderJob, DeviceRenderJobResponse } from '@videowand/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readWorkerConfig, type WorkerConfig } from '../src/config.js';
import { DeviceApiError } from '../src/deviceClient.js';
import { StoryRenderer } from '../src/storyRenderer.js';
import { StoryExpiryStore } from '../src/storyExpiryStore.js';
import { WorkerLoop } from '../src/workerLoop.js';

let mediaDir: string;

beforeEach(() => {
  mediaDir = mkdtempSync(join(tmpdir(), 'worker-loop-'));
});
afterEach(() => {
  rmSync(mediaDir, { recursive: true, force: true });
});

function config(overrides: Partial<WorkerConfig> = {}): WorkerConfig {
  return {
    ...readWorkerConfig({ WALL_SERVER_URL: 'http://x', WALL_DEVICE_TOKEN: 't', WALL_MEDIA_DIR: mediaDir }),
    encoder: 'libx264',
    useTaskPolicy: false,
    ...overrides,
  };
}

function storyJob(overrides: Partial<DeviceInstagramStoryRenderJob> = {}): DeviceInstagramStoryRenderJob {
  return {
    jobType: 'instagram_story',
    storyId: 's1',
    outputId: 'story_s1_abcd1234',
    channelHandle: 'digital_hsbi',
    profileUrl: 'https://www.instagram.com/digital_hsbi/',
    mediaType: 'IMAGE',
    sourceKind: 'image',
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

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeLoop(opts: {
  jobs: Array<DeviceRenderJobResponse | null>;
  renderJob: (job: DeviceInstagramStoryRenderJob) => Promise<void>;
  config?: Partial<WorkerConfig>;
  now?: Date;
}) {
  const queue = [...opts.jobs];
  const client = {
    getNextRenderJob: vi.fn(async () => (queue.length > 1 ? queue.shift()! : (queue[0] ?? null))),
    getPlaylist: vi.fn(async () => ({ items: [], fallbackId: null, playNow: null, revision: 1, rotations: [0, 0, 0], fps: 30 })),
  };
  const renderer = { renderJob: vi.fn(opts.renderJob) };
  const playlistSync = { syncFromServer: vi.fn(), enforceLocalExpiry: vi.fn(() => 0) };
  const loop = new WorkerLoop({
    config: config(opts.config),
    client: client as never,
    renderer: renderer as never,
    playlistSync: playlistSync as never,
    now: () => opts.now ?? new Date(),
    log: silentLog,
  });
  return { loop, client, renderer, playlistSync };
}

describe('WorkerLoop', () => {
  it('runs one render job at a time: a second tickJob during a running render starts nothing', async () => {
    const gate = deferred();
    const { loop, client, renderer } = makeLoop({
      jobs: [{ job: storyJob() }],
      renderJob: () => gate.promise,
    });

    const first = loop.tickJob();
    await vi.waitFor(() => expect(renderer.renderJob).toHaveBeenCalledTimes(1));
    await loop.tickJob();
    await loop.tickJob();
    expect(renderer.renderJob).toHaveBeenCalledTimes(1);
    expect(client.getNextRenderJob).toHaveBeenCalledTimes(1);

    gate.resolve();
    await first;
    await loop.tickJob();
    expect(renderer.renderJob).toHaveBeenCalledTimes(2);
  });

  it('skips non-story jobs without crashing', async () => {
    const { loop, renderer } = makeLoop({
      jobs: [{ job: { jobType: 'beitrag', beitragId: 'b1', titel: 't', einreicherName: 'n', timeline: {} as never, assets: [], bezelPx: 99, fps: 30 } }],
      renderJob: async () => {},
    });
    await expect(loop.tickJob()).resolves.toBeUndefined();
    expect(renderer.renderJob).not.toHaveBeenCalled();
  });

  it("window_only skips story jobs outside the render window; immediate_throttled renders right away", async () => {
    const outside = new Date(2026, 11, 9, 14, 30); // 14:30, window 01:00-06:00
    const inside = new Date(2026, 11, 9, 2, 30);

    const windowOutside = makeLoop({ jobs: [{ job: storyJob() }], renderJob: async () => {}, config: { storyRenderMode: 'window_only' }, now: outside });
    await windowOutside.loop.tickJob();
    expect(windowOutside.renderer.renderJob).not.toHaveBeenCalled();

    const windowInside = makeLoop({ jobs: [{ job: storyJob() }], renderJob: async () => {}, config: { storyRenderMode: 'window_only' }, now: inside });
    await windowInside.loop.tickJob();
    expect(windowInside.renderer.renderJob).toHaveBeenCalledTimes(1);

    const immediate = makeLoop({ jobs: [{ job: storyJob() }], renderJob: async () => {}, now: outside });
    await immediate.loop.tickJob();
    expect(immediate.renderer.renderJob).toHaveBeenCalledTimes(1);
  });

  it('keeps running when the renderer throws and frees the slot for the next job', async () => {
    const { loop, renderer } = makeLoop({
      jobs: [{ job: storyJob() }],
      renderJob: async () => {
        throw new Error('boom');
      },
    });
    await expect(loop.tickJob()).resolves.toBeUndefined();
    await expect(loop.tickJob()).resolves.toBeUndefined();
    expect(renderer.renderJob).toHaveBeenCalledTimes(2);
  });

  it('reports status fehler to the server (with configHash) when the real renderer fails, without throwing from the loop', async () => {
    const reports: Array<{ storyId: string; body: Record<string, unknown> }> = [];
    const job = storyJob();
    const client = {
      getNextRenderJob: vi.fn(async () => ({ job }) as DeviceRenderJobResponse),
      getPlaylist: vi.fn(),
      reportStoryStatus: vi.fn(async (storyId: string, body: Record<string, unknown>) => {
        reports.push({ storyId, body });
        return {};
      }),
      downloadStoryMedia: vi.fn(async () => {}),
    };
    const playlistSync = { syncFromServer: vi.fn(), enforceLocalExpiry: vi.fn(() => 0) };
    const renderer = new StoryRenderer({
      config: config(),
      client: client as never,
      expiryStore: new StoryExpiryStore(mediaDir),
      playlistSync: playlistSync as never,
      runRender: async () => {
        throw new Error('ffmpeg exploded');
      },
      probeDurationSec: async () => 3,
    });
    const loop = new WorkerLoop({
      config: config(),
      client: client as never,
      renderer,
      playlistSync: playlistSync as never,
      log: silentLog,
    });

    await expect(loop.tickJob()).resolves.toBeUndefined();

    const fehler = reports.find((r) => r.body.status === 'fehler');
    expect(fehler).toBeDefined();
    expect(fehler!.storyId).toBe('s1');
    expect(fehler!.body.configHash).toBe(job.targetConfigHash);
    expect(String(fehler!.body.fehler)).toContain('ffmpeg exploded');
    expect(playlistSync.syncFromServer).not.toHaveBeenCalled();
    expect(new StoryExpiryStore(mediaDir).listExpired(new Date(Date.parse(job.expiresAt) + 1000))).toEqual([]);
  });

  it('does not render stories that already expired and reports fehler instead', async () => {
    const reports: Array<Record<string, unknown>> = [];
    const client = {
      reportStoryStatus: vi.fn(async (_id: string, body: Record<string, unknown>) => {
        reports.push(body);
        return {};
      }),
      downloadStoryMedia: vi.fn(async () => {}),
      getPlaylist: vi.fn(),
    };
    const runRender = vi.fn();
    const renderer = new StoryRenderer({
      config: config(),
      client: client as never,
      expiryStore: new StoryExpiryStore(mediaDir),
      playlistSync: { syncFromServer: vi.fn() } as never,
      runRender,
    });
    await expect(renderer.renderJob(storyJob({ expiresAt: new Date(Date.now() - 1000).toISOString() }))).resolves.toBeUndefined();
    expect(runRender).not.toHaveBeenCalled();
    expect(client.downloadStoryMedia).not.toHaveBeenCalled();
    expect(reports.map((r) => r.status)).toEqual(['fehler']);
    expect(reports[0]!.configHash).toBe('abcd1234ef567890');
  });

  it('tickPlaylist syncs the server playlist; tickExpiry enforces local expiry', async () => {
    const { loop, client, playlistSync } = makeLoop({ jobs: [null], renderJob: async () => {} });
    await loop.tickPlaylist();
    expect(client.getPlaylist).toHaveBeenCalledTimes(1);
    expect(playlistSync.syncFromServer).toHaveBeenCalledTimes(1);
    await loop.tickExpiry();
    expect(playlistSync.enforceLocalExpiry).toHaveBeenCalledTimes(1);
  });

  it('survives a failing playlist fetch', async () => {
    const { loop, client } = makeLoop({ jobs: [null], renderJob: async () => {} });
    client.getPlaylist.mockRejectedValueOnce(new Error('offline'));
    await expect(loop.tickPlaylist()).resolves.toBeUndefined();
  });

  it('start() schedules ticks and stop() ends them', async () => {
    vi.useFakeTimers();
    try {
      const { loop, client } = makeLoop({ jobs: [null], renderJob: async () => {}, config: { jobPollMs: 1000, playlistPollMs: 1000, expiryCheckMs: 1000 } });
      loop.start();
      await vi.advanceTimersByTimeAsync(3100);
      const calls = client.getNextRenderJob.mock.calls.length;
      expect(calls).toBeGreaterThanOrEqual(3);
      loop.stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(client.getNextRenderJob.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('StoryRenderer reporting', () => {
  function setup(opts: { reportStoryStatus: (id: string, body: Record<string, unknown>) => Promise<unknown>; runRender?: never; fertigRetryDelaysMs?: number[]; job?: DeviceInstagramStoryRenderJob }) {
    const client = {
      reportStoryStatus: vi.fn(opts.reportStoryStatus),
      downloadStoryMedia: vi.fn(async () => {}),
      getPlaylist: vi.fn(async () => ({ items: [], fallbackId: null, playNow: null, revision: 1, rotations: [0, 0, 0], fps: 30 })),
    };
    const expiryStore = new StoryExpiryStore(mediaDir);
    const playlistSync = { syncFromServer: vi.fn() };
    const job = opts.job ?? storyJob();
    const okRender = async () => {
      writeFileSync(join(mediaDir, `${job.outputId}.mp4`), 'video');
      return { durationSec: 2, previewBase64: 'abc' };
    };
    const renderer = new StoryRenderer({
      config: config(),
      client: client as never,
      expiryStore,
      playlistSync: playlistSync as never,
      runRender: (opts.runRender ?? okRender) as never,
      probeDurationSec: async () => 3,
      log: silentLog,
      fertigRetryDelaysMs: opts.fertigRetryDelaysMs ?? [0, 0],
    });
    return { renderer, client, expiryStore, playlistSync, job };
  }

  it('retries a transient fertig failure and then succeeds without reporting fehler', async () => {
    let fertigCalls = 0;
    const { renderer, client, playlistSync } = setup({
      reportStoryStatus: async (_id, body) => {
        if (body.status === 'fertig' && ++fertigCalls < 3) throw new Error('network down');
        return {};
      },
    });
    await expect(renderer.renderJob(storyJob())).resolves.toBeUndefined();
    const statuses = client.reportStoryStatus.mock.calls.map((c) => c[1].status);
    expect(statuses.filter((s) => s === 'fertig')).toHaveLength(3);
    expect(statuses).not.toContain('fehler');
    expect(playlistSync.syncFromServer).toHaveBeenCalledTimes(1);
  });

  it('never reports fehler when fertig keeps failing; keeps the rendered file and expiry record', async () => {
    const { renderer, client, expiryStore, job } = setup({
      reportStoryStatus: async (_id, body) => {
        if (body.status === 'fertig') throw new Error('network down');
        return {};
      },
    });
    await expect(renderer.renderJob(job)).rejects.toThrow('network down');
    const statuses = client.reportStoryStatus.mock.calls.map((c) => c[1].status);
    expect(statuses.filter((s) => s === 'fertig')).toHaveLength(3);
    expect(statuses).not.toContain('fehler');
    expect(existsSync(join(mediaDir, `${job.outputId}.mp4`))).toBe(true);
    expect(expiryStore.listExpired(new Date(Date.parse(job.expiresAt) + 1000))).toEqual([`${job.outputId}.mp4`]);
  });

  it('does not retry a fertig report the server rejects with HTTP 4xx', async () => {
    const { renderer, client, job } = setup({
      reportStoryStatus: async (_id, body) => {
        if (body.status === 'fertig') throw new DeviceApiError(404, 'POST', '/api/device/instagram/render-jobs/x/status', 'Story nicht gefunden.');
        return {};
      },
    });
    await expect(renderer.renderJob(job)).rejects.toThrow('HTTP 404');
    const statuses = client.reportStoryStatus.mock.calls.map((c) => c[1].status);
    expect(statuses.filter((s) => s === 'fertig')).toHaveLength(1);
    expect(statuses).not.toContain('fehler');
  });

  it('does not report fehler when the render is aborted (normal shutdown)', async () => {
    const controller = new AbortController();
    const { renderer, client } = setup({
      reportStoryStatus: async () => ({}),
      runRender: (async () => {
        controller.abort();
        throw new Error('ffmpeg render aborted');
      }) as never,
    });
    await expect(renderer.renderJob(storyJob(), controller.signal)).rejects.toThrow('ffmpeg render aborted');
    const statuses = client.reportStoryStatus.mock.calls.map((c) => c[1].status);
    expect(statuses).not.toContain('fehler');
    expect(statuses).not.toContain('fertig');
  });

  it('treats a music-fallback story (mediaType VIDEO, sourceKind music_thumbnail_fallback) as a still image: no ffprobe', async () => {
    const probe = vi.fn(async () => 99);
    let ctxSeen: { sourceDurationSec: number | null; durationSec: number; loops: number } | undefined;
    const job = storyJob({ mediaType: 'VIDEO', sourceKind: 'music_thumbnail_fallback', imageDurationSec: 4 });
    const { client } = (() => {
      const client = {
        reportStoryStatus: vi.fn(async () => ({})),
        downloadStoryMedia: vi.fn(async () => {}),
        getPlaylist: vi.fn(async () => ({ items: [], fallbackId: null, playNow: null, revision: 1, rotations: [0, 0, 0], fps: 30 })),
      };
      return { client };
    })();
    const renderer = new StoryRenderer({
      config: config(),
      client: client as never,
      expiryStore: new StoryExpiryStore(mediaDir),
      playlistSync: { syncFromServer: vi.fn() } as never,
      probeDurationSec: probe,
      runRender: (async (o: { durationSec: number }) => {
        ctxSeen = { sourceDurationSec: null, durationSec: o.durationSec, loops: 1 };
        return { durationSec: o.durationSec, previewBase64: 'abc' };
      }) as never,
      log: silentLog,
    });
    await renderer.renderJob(job);
    expect(probe).not.toHaveBeenCalled();
    expect(ctxSeen!.durationSec).toBe(4);
  });
});
