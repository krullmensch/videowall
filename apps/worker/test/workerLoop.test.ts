import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeviceBeitragRenderJob, DeviceInstagramStoryRenderJob, DeviceRenderJobResponse } from '@videowand/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readWorkerConfig, type WorkerConfig } from '../src/config.js';
import { DeviceApiError } from '../src/deviceClient.js';
import { StoryRenderer } from '../src/storyRenderer.js';
import { StoryExpiryStore } from '../src/storyExpiryStore.js';
import { WorkerLoop } from '../src/workerLoop.js';
import { WorkerStatusStore } from '../src/workerStatusStore.js';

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

function beitragJob(overrides: Partial<DeviceBeitragRenderJob> = {}): DeviceBeitragRenderJob {
  return {
    jobType: 'beitrag',
    beitragId: 'b1',
    titel: 'Titel',
    einreicherName: 'Name',
    timeline: { version: 1, clips: [] },
    assets: [],
    bezelPx: 99,
    fps: 30,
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
  renderBeitragJob?: (job: DeviceBeitragRenderJob) => Promise<void>;
  heartbeatReport?: () => Promise<void>;
  getNextArchiveUpload?: () => Promise<{ beitragId: string } | null>;
  uploadRenderedVideo?: (beitragId: string, filePath: string) => Promise<unknown>;
  reportRenderedVideoMissing?: (beitragId: string) => Promise<unknown>;
  config?: Partial<WorkerConfig>;
  now?: Date;
}) {
  const queue = [...opts.jobs];
  const client = {
    getNextRenderJob: vi.fn(async () => (queue.length > 1 ? queue.shift()! : (queue[0] ?? null))),
    getPlaylist: vi.fn(async () => ({ items: [], fallbackId: null, playNow: null, revision: 1, rotations: ['cw', 'cw', 'cw'], fps: 30 })),
    ...(opts.getNextArchiveUpload ? { getNextArchiveUpload: vi.fn(opts.getNextArchiveUpload) } : {}),
    ...(opts.uploadRenderedVideo ? { uploadRenderedVideo: vi.fn(opts.uploadRenderedVideo) } : {}),
    ...(opts.reportRenderedVideoMissing ? { reportRenderedVideoMissing: vi.fn(opts.reportRenderedVideoMissing) } : {}),
  };
  const renderer = { renderJob: vi.fn(opts.renderJob) };
  const beitragRenderer = opts.renderBeitragJob ? { renderJob: vi.fn(opts.renderBeitragJob) } : undefined;
  const heartbeat = opts.heartbeatReport ? { report: vi.fn(opts.heartbeatReport) } : undefined;
  const playlistSync = { syncFromServer: vi.fn(), enforceLocalExpiry: vi.fn(() => 0) };
  const loop = new WorkerLoop({
    config: config(opts.config),
    client: client as never,
    renderer: renderer as never,
    beitragRenderer: beitragRenderer as never,
    heartbeat: heartbeat as never,
    playlistSync: playlistSync as never,
    now: () => opts.now ?? new Date(),
    log: silentLog,
  });
  return { loop, client, renderer, beitragRenderer, heartbeat, playlistSync };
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

  it('routes beitrag jobs (even without explicit jobType) to beitragRenderer regardless of storyRenderMode', async () => {
    const outside = new Date(2026, 11, 9, 14, 30);
    const { loop, renderer, beitragRenderer } = makeLoop({
      jobs: [{ job: beitragJob() }, { job: beitragJob({ jobType: undefined, beitragId: 'b2' }) }],
      renderJob: async () => {},
      renderBeitragJob: async () => {},
      config: { storyRenderMode: 'window_only' },
      now: outside,
    });

    await loop.tickJob();
    await loop.tickJob();
    expect(renderer.renderJob).not.toHaveBeenCalled();
    expect(beitragRenderer!.renderJob).toHaveBeenCalledTimes(2);
    expect(beitragRenderer!.renderJob.mock.calls[0]![0].beitragId).toBe('b1');
    expect(beitragRenderer!.renderJob.mock.calls[1]![0].beitragId).toBe('b2');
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

  it.each([
    ['off', { renderFensterAktiv: false }, true],
    ['on', { renderFensterAktiv: true }, false],
    ['missing (older server)', {}, false],
  ])('window_only follows the render window of the server: %s', async (_name, field, renders) => {
    vi.useFakeTimers();
    try {
      const { loop, client, renderer } = makeLoop({
        jobs: [{ job: storyJob() }],
        renderJob: async () => {},
        config: { storyRenderMode: 'window_only', jobPollMs: 1000 },
        now: new Date(2026, 11, 9, 14, 30),
      });
      const getRenderJobsSummary = vi.fn(async () => ({ renderFensterStart: '02:00', renderFensterEnde: '05:00', queued: [], failed: [], ...field }));
      Object.assign(client, { getRenderJobsSummary });
      loop.start();
      await vi.advanceTimersByTimeAsync(1100);
      loop.stop();
      expect(getRenderJobsSummary).toHaveBeenCalled();
      expect(renderer.renderJob.mock.calls.length > 0).toBe(renders);
    } finally {
      vi.useRealTimers();
    }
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
    await expect(renderer.renderJob(storyJob({ expiresAt: new Date(Date.now() - 1000).toISOString() }))).rejects.toThrow('abgelaufen');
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

  it('tickHeartbeat guards overlap and swallows failures', async () => {
    const gate = deferred();
    const { loop, heartbeat } = makeLoop({
      jobs: [null],
      renderJob: async () => {},
      heartbeatReport: () => gate.promise,
    });

    const first = loop.tickHeartbeat();
    await vi.waitFor(() => expect(heartbeat!.report).toHaveBeenCalledTimes(1));
    await loop.tickHeartbeat();
    expect(heartbeat!.report).toHaveBeenCalledTimes(1);

    gate.resolve();
    await first;

    heartbeat!.report.mockRejectedValueOnce(new Error('net err'));
    await expect(loop.tickHeartbeat()).resolves.toBeUndefined();
  });

  it('tickArchive uploads existing rendered MP4, reports missing MP4, and guards overlap', async () => {
    const gate = deferred();
    writeFileSync(join(mediaDir, 'b-present.mp4'), 'mp4data');

    const uploadGate = makeLoop({
      jobs: [null],
      renderJob: async () => {},
      getNextArchiveUpload: async () => ({ beitragId: 'b-present' }),
      uploadRenderedVideo: () => gate.promise,
      reportRenderedVideoMissing: async () => ({}),
    });

    const first = uploadGate.loop.tickArchive();
    await vi.waitFor(() => expect(uploadGate.client.uploadRenderedVideo).toHaveBeenCalledTimes(1));
    await uploadGate.loop.tickArchive();
    expect(uploadGate.client.getNextArchiveUpload).toHaveBeenCalledTimes(1);
    expect(uploadGate.client.uploadRenderedVideo).toHaveBeenCalledWith('b-present', join(mediaDir, 'b-present.mp4'));
    expect(uploadGate.client.reportRenderedVideoMissing).not.toHaveBeenCalled();
    gate.resolve();
    await first;

    const missingCase = makeLoop({
      jobs: [null],
      renderJob: async () => {},
      getNextArchiveUpload: async () => ({ beitragId: 'b-missing' }),
      uploadRenderedVideo: async () => ({}),
      reportRenderedVideoMissing: async () => ({}),
    });
    await missingCase.loop.tickArchive();
    expect(missingCase.client.uploadRenderedVideo).not.toHaveBeenCalled();
    expect(missingCase.client.reportRenderedVideoMissing).toHaveBeenCalledWith('b-missing');

    missingCase.client.getNextArchiveUpload!.mockRejectedValueOnce(new Error('offline'));
    await expect(missingCase.loop.tickArchive()).resolves.toBeUndefined();
  });

  it('updatesWorkerStatusOnHeartbeatAndJobs', async () => {
    const readStatus = () => JSON.parse(readFileSync(join(mediaDir, '.worker-status.json'), 'utf8'));
    const statusStore = new WorkerStatusStore(mediaDir);
    const gate = deferred();
    const queue: DeviceRenderJobResponse[] = [{ job: beitragJob() }, { job: storyJob() }, { job: beitragJob({ beitragId: 'b2' }) }];
    const client = {
      getNextRenderJob: vi.fn(async () => queue.shift() ?? null),
      getPlaylist: vi.fn(),
    };
    const heartbeat = { report: vi.fn(async () => {}) };
    const beitragRenderer = {
      renderJob: vi.fn(async (job: DeviceBeitragRenderJob) => {
        if (job.beitragId === 'b2') throw new Error('render kaputt');
        await gate.promise;
      }),
    };
    const renderer = { renderJob: vi.fn(async () => {}) };
    const loop = new WorkerLoop({
      config: config(),
      client: client as never,
      renderer: renderer as never,
      beitragRenderer: beitragRenderer as never,
      heartbeat: heartbeat as never,
      playlistSync: { syncFromServer: vi.fn(), enforceLocalExpiry: vi.fn(() => 0) } as never,
      statusStore,
      log: silentLog,
    });

    heartbeat.report.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await loop.tickHeartbeat();
    expect(readStatus()).toMatchObject({ serverReachable: false, lastHeartbeatOkAt: null });
    expect(readStatus().lastServerError).toContain('ECONNREFUSED');
    await loop.tickHeartbeat();
    expect(readStatus()).toMatchObject({ serverReachable: true, lastServerError: null });
    expect(readStatus().lastHeartbeatOkAt).not.toBeNull();

    const running = loop.tickJob();
    await vi.waitFor(() => expect(beitragRenderer.renderJob).toHaveBeenCalledTimes(1));
    expect(readStatus().activeJob).toMatchObject({ id: 'b1', jobType: 'beitrag' });
    gate.resolve();
    await running;
    expect(readStatus().activeJob).toBeNull();
    expect(readStatus().lastCompletedJob).toMatchObject({ id: 'b1', jobType: 'beitrag', ok: true });

    await loop.tickJob();
    expect(readStatus().lastCompletedJob).toMatchObject({ id: 's1', jobType: 'instagram_story', ok: true });

    await loop.tickJob();
    expect(readStatus().activeJob).toBeNull();
    expect(readStatus().lastCompletedJob).toMatchObject({ id: 'b2', jobType: 'beitrag', ok: false });
  });

  it('start() schedules all ticks including heartbeat and archive, and stop() ends them', async () => {
    vi.useFakeTimers();
    try {
      const { loop, client, heartbeat } = makeLoop({
        jobs: [null],
        renderJob: async () => {},
        heartbeatReport: async () => {},
        getNextArchiveUpload: async () => null,
        uploadRenderedVideo: async () => ({}),
        reportRenderedVideoMissing: async () => ({}),
        config: { jobPollMs: 1000, playlistPollMs: 1000, expiryCheckMs: 1000, heartbeatIntervalMs: 1000, archivePollMs: 1000 },
      });
      loop.start();
      await vi.advanceTimersByTimeAsync(3100);
      const jobCalls = client.getNextRenderJob.mock.calls.length;
      const hbCalls = heartbeat!.report.mock.calls.length;
      const archiveCalls = client.getNextArchiveUpload!.mock.calls.length;
      expect(jobCalls).toBeGreaterThanOrEqual(3);
      expect(hbCalls).toBeGreaterThanOrEqual(3);
      expect(archiveCalls).toBeGreaterThanOrEqual(3);
      loop.stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(client.getNextRenderJob.mock.calls.length).toBe(jobCalls);
      expect(heartbeat!.report.mock.calls.length).toBe(hbCalls);
      expect(client.getNextArchiveUpload!.mock.calls.length).toBe(archiveCalls);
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
      getPlaylist: vi.fn(async () => ({ items: [], fallbackId: null, playNow: null, revision: 1, rotations: ['cw', 'cw', 'cw'], fps: 30 })),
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
        getPlaylist: vi.fn(async () => ({ items: [], fallbackId: null, playNow: null, revision: 1, rotations: ['cw', 'cw', 'cw'], fps: 30 })),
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

describe('WorkerLoop live copies', () => {
  function liveLoop(opts: {
    renderJob?: () => Promise<void>;
    tick?: (signal?: AbortSignal) => Promise<void>;
    playbackChanged?: () => boolean;
  }) {
    const report = vi.fn(async () => {});
    const tick = vi.fn(opts.tick ?? (async () => {}));
    const renderer = { renderJob: vi.fn(opts.renderJob ?? (async () => {})) };
    const loop = new WorkerLoop({
      config: config({ jobPollMs: 100_000, playlistPollMs: 100_000, expiryCheckMs: 100_000, heartbeatIntervalMs: 10_000, archivePollMs: 100_000, liveVideoPollMs: 100_000 }),
      client: {
        getNextRenderJob: vi.fn(async () => (opts.renderJob ? { job: storyJob() } : null)),
        getPlaylist: vi.fn(async () => ({ items: [], fallbackId: null, playNow: null, revision: 1, rotations: ['cw', 'cw', 'cw'], fps: 30 })),
      } as never,
      renderer: renderer as never,
      heartbeat: { report, ...(opts.playbackChanged ? { playbackChanged: opts.playbackChanged } : {}) },
      playlistSync: { syncFromServer: vi.fn(), enforceLocalExpiry: vi.fn(() => 0) } as never,
      liveVideos: { tick },
      log: silentLog,
    });
    return { loop, tick, renderer, report };
  }

  it('does not convert while a render job runs', async () => {
    const gate = deferred();
    const { loop, tick, renderer } = liveLoop({ renderJob: () => gate.promise });
    const job = loop.tickJob();
    await vi.waitFor(() => expect(renderer.renderJob).toHaveBeenCalled());
    await loop.tickLiveVideos();
    expect(tick).not.toHaveBeenCalled();
    gate.resolve();
    await job;
    await loop.tickLiveVideos();
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('aborts a running conversion when a render job starts and never delays the job', async () => {
    let signal: AbortSignal | undefined;
    const { loop, renderer } = liveLoop({
      renderJob: async () => {},
      tick: (s) => { signal = s; return new Promise<void>((resolve) => s!.addEventListener('abort', () => resolve())); },
    });
    const live = loop.tickLiveVideos();
    await loop.tickJob();
    await live;
    expect(signal!.aborted).toBe(true);
    expect(renderer.renderJob).toHaveBeenCalledTimes(1);
  });

  it('sends an extra heartbeat within 1 s of a playback change, otherwise keeps the interval', async () => {
    vi.useFakeTimers();
    try {
      let changed = false;
      const { loop, report } = liveLoop({ playbackChanged: () => changed });
      loop.start();
      await vi.advanceTimersByTimeAsync(3000);
      expect(report).toHaveBeenCalledTimes(1);
      changed = true;
      await vi.advanceTimersByTimeAsync(1000);
      expect(report).toHaveBeenCalledTimes(2);
      changed = false;
      await vi.advanceTimersByTimeAsync(6000);
      expect(report).toHaveBeenCalledTimes(3);
      loop.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('WorkerLoop job telemetry', () => {
  const summary = { renderFensterStart: '02:00', renderFensterEnde: '05:00', queued: [], failed: [] };

  function telemetryLoop(getRenderJobsSummary: () => Promise<unknown>) {
    const statusStore = new WorkerStatusStore(mediaDir);
    const progress = vi.spyOn(statusStore, 'recordJobProgress');
    const warn = vi.fn();
    const renderer = {
      renderJob: vi.fn(async (_job: unknown, _signal?: AbortSignal, onProgress?: (percent: number) => void) => { onProgress?.(40); }),
    };
    const loop = new WorkerLoop({
      config: config(),
      client: { getNextRenderJob: async () => ({ job: storyJob() }), getPlaylist: vi.fn(), getRenderJobsSummary } as never,
      renderer: renderer as never,
      playlistSync: { syncFromServer: vi.fn(), enforceLocalExpiry: () => 0 } as never,
      statusStore,
      log: { ...silentLog, warn },
    });
    const status = () => JSON.parse(readFileSync(join(mediaDir, '.worker-status.json'), 'utf8'));
    return { loop, renderer, progress, warn, status };
  }

  it('records title, progress and the server summary', async () => {
    const t = telemetryLoop(async () => summary);
    await t.loop.tickJob();
    expect(t.progress).toHaveBeenCalledWith('s1', 40);
    expect(t.status()).toMatchObject({ renderWindow: { start: '02:00' }, recentJobs: [{ id: 's1', title: '@digital_hsbi', ok: true }] });
  });

  it('ignores a 404 from older servers and only warns on other errors', async () => {
    const old = telemetryLoop(async () => { throw new DeviceApiError(404, 'GET', '/summary', ''); });
    await old.loop.tickJob();
    expect(old.renderer.renderJob).toHaveBeenCalledTimes(1);
    expect(old.warn).not.toHaveBeenCalled();

    const broken = telemetryLoop(async () => { throw new Error('offline'); });
    await broken.loop.tickJob();
    expect(broken.renderer.renderJob).toHaveBeenCalledTimes(1);
    expect(broken.warn).toHaveBeenCalled();
  });
});

describe('WorkerLoop summary, progress and expiry', () => {
  const summary = { renderFensterStart: '02:00', renderFensterEnde: '05:00', queued: [], failed: [] };
  const playlistSync = { syncFromServer: vi.fn(), enforceLocalExpiry: () => 0 };

  it('refreshes the job summary while a render is in flight', async () => {
    vi.useFakeTimers();
    try {
      const gate = deferred();
      const getRenderJobsSummary = vi.fn(async () => summary);
      const loop = new WorkerLoop({
        config: config({ jobPollMs: 1000 }),
        client: {
          getNextRenderJob: async () => ({ job: storyJob() }),
          getPlaylist: async () => ({}),
          getRenderJobsSummary,
        } as never,
        renderer: { renderJob: () => gate.promise } as never,
        playlistSync: playlistSync as never,
        statusStore: new WorkerStatusStore(mediaDir),
        log: silentLog,
      });
      loop.start();
      await vi.advanceTimersByTimeAsync(3100);
      expect(getRenderJobsSummary.mock.calls.length).toBeGreaterThanOrEqual(3);
      loop.stop();
      gate.resolve();
    } finally {
      vi.useRealTimers();
    }
  });

  it('records an expired story as failed', async () => {
    const statusStore = new WorkerStatusStore(mediaDir);
    const client = {
      getNextRenderJob: async () => ({ job: storyJob({ expiresAt: new Date(Date.now() - 1000).toISOString() }) }),
      reportStoryStatus: async () => ({}),
      getPlaylist: vi.fn(),
    };
    const renderer = new StoryRenderer({
      config: config(),
      client: client as never,
      expiryStore: new StoryExpiryStore(mediaDir),
      playlistSync: playlistSync as never,
      log: silentLog,
    });
    const loop = new WorkerLoop({
      config: config(),
      client: client as never,
      renderer,
      playlistSync: playlistSync as never,
      statusStore,
      log: silentLog,
    });
    await loop.tickJob();
    const status = JSON.parse(readFileSync(join(mediaDir, '.worker-status.json'), 'utf8'));
    expect(status.lastCompletedJob).toMatchObject({ id: 's1', ok: false });
  });

  it('coalesces story progress reports while the server hangs', async () => {
    const hang = deferred();
    const reports: Array<Record<string, unknown>> = [];
    let nowMs = Date.now();
    const renderer = new StoryRenderer({
      config: config(),
      client: {
        reportStoryStatus: async (_id: string, body: Record<string, unknown>) => {
          reports.push(body);
          if (body.status === 'laeuft' && body.fortschritt !== 0) await hang.promise;
          return {};
        },
        downloadStoryMedia: async () => {},
        getPlaylist: async () => ({}),
      } as never,
      expiryStore: new StoryExpiryStore(mediaDir),
      playlistSync: playlistSync as never,
      runRender: (async (options: { onProgress: (fraction: number) => void }) => {
        for (const fraction of [0.1, 0.2, 0.3, 0.4, 0.5]) {
          nowMs += 2000;
          options.onProgress(fraction);
        }
        setTimeout(() => hang.resolve(), 0);
        return { durationSec: 2, previewBase64: 'abc' };
      }) as never,
      now: () => new Date(nowMs),
      log: silentLog,
    });
    await renderer.renderJob(storyJob());
    expect(reports.map((r) => [r.status, r.fortschritt])).toEqual([
      ['laeuft', 0], ['laeuft', 10], ['laeuft', 50], ['fertig', undefined],
    ]);
  });
});
