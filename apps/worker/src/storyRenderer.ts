import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { computeStoryLoopCount, type DeviceInstagramStoryRenderJob } from '@videowand/shared';
import type { WorkerConfig } from './config.js';
import { DeviceApiError, type DeviceClient } from './deviceClient.js';
import { probeDurationSec, runFfmpegRender } from './ffmpegRunner.js';
import type { PlaylistSyncManager } from './playlistSync.js';
import { STORY_RENDER_PRESETS } from './presets/index.js';
import type { StoryExpiryStore } from './storyExpiryStore.js';

export interface StoryRendererLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface StoryRendererOptions {
  config: WorkerConfig;
  client: Pick<DeviceClient, 'reportStoryStatus' | 'downloadStoryMedia' | 'getPlaylist'>;
  expiryStore: StoryExpiryStore;
  playlistSync: Pick<PlaylistSyncManager, 'syncFromServer'>;
  /** Injectable for tests. */
  runRender?: typeof runFfmpegRender;
  probeDurationSec?: (path: string) => Promise<number>;
  now?: () => Date;
  log?: StoryRendererLogger;
  /** Hard cap per ffmpeg run. Default 30 min. */
  renderTimeoutMs?: number;
  /** Waits between attempts to deliver the `fertig` report (so total attempts = length + 1). Default [1s, 3s]. */
  fertigRetryDelaysMs?: number[];
}

const PROGRESS_REPORT_INTERVAL_MS = 1500;

interface StatusBody {
  status: 'laeuft' | 'fertig' | 'fehler';
  fortschritt?: number;
  fehler?: string;
  outputId?: string;
  dauer?: number;
  vorschauBildBase64?: string;
}

/**
 * Renders one Instagram story job into `<mediaDir>/<outputId>.mp4` and reports to wall-server.
 * Failures are reported as `fehler` (with the job's config hash) and then re-thrown for the caller to log.
 */
export class StoryRenderer {
  private readonly config: WorkerConfig;
  private readonly client: StoryRendererOptions['client'];
  private readonly expiryStore: StoryExpiryStore;
  private readonly playlistSync: StoryRendererOptions['playlistSync'];
  private readonly runRender: typeof runFfmpegRender;
  private readonly probe: (path: string) => Promise<number>;
  private readonly now: () => Date;
  private readonly log: StoryRendererLogger;
  private readonly renderTimeoutMs: number;
  private readonly fertigRetryDelaysMs: number[];

  constructor(options: StoryRendererOptions) {
    this.config = options.config;
    this.client = options.client;
    this.expiryStore = options.expiryStore;
    this.playlistSync = options.playlistSync;
    this.runRender = options.runRender ?? runFfmpegRender;
    this.probe = options.probeDurationSec ?? ((path) => probeDurationSec(options.config.ffprobeBin, path));
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? console;
    this.renderTimeoutMs = options.renderTimeoutMs ?? 30 * 60_000;
    this.fertigRetryDelaysMs = options.fertigRetryDelaysMs ?? [1000, 3000];
  }

  /** `onProgress` receives every ffmpeg progress (0..99), unthrottled, for local telemetry. */
  async renderJob(job: DeviceInstagramStoryRenderJob, signal?: AbortSignal, onProgress?: (percent: number) => void): Promise<void> {
    const outputPath = join(this.config.mediaDir, `${job.outputId}.mp4`);
    const workDir = join(this.config.mediaDir, '.render-work', job.outputId);

    if (Date.parse(job.expiresAt) <= this.now().getTime()) {
      const message = 'Story ist bereits abgelaufen.';
      await this.report(job, { status: 'fehler', fehler: message }, true);
      // Thrown so the status store records a failure, not a success.
      throw new Error(message);
    }

    let renderDone = false;
    try {
      await this.report(job, { status: 'laeuft', fortschritt: 0 }, true);

      const preset = STORY_RENDER_PRESETS.get(job.presetId);
      if (!preset) throw new Error(`Unbekanntes Preset: ${String(job.presetId)}`);

      await rm(workDir, { recursive: true, force: true });
      await mkdir(workDir, { recursive: true });
      const sourcePath = join(workDir, 'source');
      await this.client.downloadStoryMedia(job.storyId, sourcePath);

      // Only `sourceKind` tells what the downloaded file really is: a music-fallback story has
      // mediaType VIDEO but its source is a JPEG thumbnail, which must be rendered as a still image.
      const isVideo = job.sourceKind === 'video';
      const sourceDurationSec = isVideo ? await this.probe(sourcePath) : null;
      const loops = sourceDurationSec === null ? 1 : computeStoryLoopCount(sourceDurationSec, job.minVideoDurationSec);
      const durationSec = sourceDurationSec === null ? job.imageDurationSec : sourceDurationSec * loops;

      const plan = await preset.buildFilterComplex({ job, sourcePath, sourceDurationSec, loops, durationSec, workDir });

      let lastProgressAt = 0;
      let progressOpen = true;
      // One progress request in flight plus the latest pending value. It is awaited before `fertig`/`fehler`,
      // because a late `laeuft` would revert the finished state.
      let pendingProgress: number | null = null;
      let progressSending: Promise<void> | null = null;
      const sendProgress = (fortschritt: number): void => {
        pendingProgress = fortschritt;
        progressSending ??= (async () => {
          while (pendingProgress !== null) {
            const next = pendingProgress;
            pendingProgress = null;
            await this.report(job, { status: 'laeuft', fortschritt: next }, true);
          }
          progressSending = null;
        })();
      };
      const rendered = await this.runRender({
        ffmpegBin: this.config.ffmpegBin,
        ffprobeBin: this.config.ffprobeBin,
        encoder: this.config.encoder,
        threads: this.config.ffmpegThreads,
        useTaskPolicy: this.config.useTaskPolicy,
        fps: job.fps,
        plan,
        durationSec,
        outputPath,
        signal,
        timeoutMs: this.renderTimeoutMs,
        onProgress: (fraction) => {
          if (!progressOpen) return;
          const fortschritt = Math.min(99, Math.round(fraction * 100));
          onProgress?.(fortschritt);
          const nowMs = this.now().getTime();
          if (nowMs - lastProgressAt < PROGRESS_REPORT_INTERVAL_MS) return;
          lastProgressAt = nowMs;
          sendProgress(fortschritt);
        },
      }).finally(() => {
        progressOpen = false;
        return progressSending;
      });

      // Local expiry must be known before the story can show up in a playlist.
      this.expiryStore.record(`${job.outputId}.mp4`, job.expiresAt);
      renderDone = true;
      await this.reportFertig(job, {
        status: 'fertig',
        outputId: job.outputId,
        dauer: rendered.durationSec,
        vorschauBildBase64: rendered.previewBase64,
      }, signal);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (renderDone) {
        // The render itself succeeded; keep the finished file and its expiry record, never report `fehler`.
        this.log.error(`Story-Render ${job.outputId}: fertig-Meldung fehlgeschlagen, fertige Datei bleibt erhalten: ${message}`);
        throw error;
      }
      await rm(`${outputPath}.tmp`, { force: true });
      if (signal?.aborted) {
        // Normal shutdown: don't report `fehler`. The story stays `laeuft` on the server until no progress
        // ping arrived for the server's stale timeout (5 min); then the server re-queues it as `geplant`
        // (requeueStaleRunningStories) and it is handed out again after restart.
        this.log.warn(`Story-Render ${job.outputId} abgebrochen (Shutdown): ${message}`);
        throw error;
      }
      this.log.error(`Story-Render ${job.outputId} fehlgeschlagen: ${message}`);
      await this.report(job, { status: 'fehler', fehler: message.slice(0, 500) }, true);
      throw error;
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }

    // After `fertig` the server playlist contains the story; a failed sync must not undo a finished render.
    try {
      this.playlistSync.syncFromServer(await this.client.getPlaylist(), this.now());
    } catch (error) {
      this.log.warn(`Playlist-Sync nach Render fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Delivers `fertig` with retries (transient network errors must not throw away a finished render). */
  private async reportFertig(
    job: DeviceInstagramStoryRenderJob,
    body: StatusBody,
    signal?: AbortSignal,
  ): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.report(job, body);
        return;
      } catch (error) {
        const delay = this.fertigRetryDelaysMs[attempt];
        // 4xx = the server rejected the report itself (bad hash, unknown story, ...); retrying cannot help.
        const nonRetryable = error instanceof DeviceApiError && error.status >= 400 && error.status < 500;
        if (delay === undefined || signal?.aborted || nonRetryable) throw error;
        this.log.warn(
          `fertig-Meldung für ${job.outputId} fehlgeschlagen (Versuch ${attempt + 1}), neuer Versuch in ${delay} ms: ${error instanceof Error ? error.message : String(error)}`,
        );
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, delay);
          function done() {
            clearTimeout(timer);
            signal?.removeEventListener('abort', done);
            resolve();
          }
          signal?.addEventListener('abort', done, { once: true });
        });
        if (signal?.aborted) throw error;
      }
    }
  }

  /** Reports to the server. `swallow` = never throw (progress / error paths); the `fertig` path propagates. */
  private async report(
    job: DeviceInstagramStoryRenderJob,
    body: StatusBody,
    swallow = false,
  ): Promise<void> {
    try {
      await this.client.reportStoryStatus(job.storyId, { ...body, configHash: job.targetConfigHash });
    } catch (error) {
      if (!swallow) throw error;
      this.log.warn(`Statusmeldung (${body.status}) fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
