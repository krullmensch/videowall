import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { computeStoryLoopCount, type DeviceInstagramStoryRenderJob } from '@videowand/shared';
import type { WorkerConfig } from './config.js';
import type { DeviceClient } from './deviceClient.js';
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
}

const PROGRESS_REPORT_INTERVAL_MS = 5000;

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
  }

  async renderJob(job: DeviceInstagramStoryRenderJob, signal?: AbortSignal): Promise<void> {
    const outputPath = join(this.config.mediaDir, `${job.outputId}.mp4`);
    const workDir = join(this.config.mediaDir, '.render-work', job.outputId);

    if (Date.parse(job.expiresAt) <= this.now().getTime()) {
      await this.report(job, { status: 'fehler', fehler: 'Story ist bereits abgelaufen.' });
      return;
    }

    try {
      await this.report(job, { status: 'laeuft', fortschritt: 0 }, true);

      const preset = STORY_RENDER_PRESETS.get(job.presetId);
      if (!preset) throw new Error(`Unbekanntes Preset: ${String(job.presetId)}`);

      await rm(workDir, { recursive: true, force: true });
      await mkdir(workDir, { recursive: true });
      const sourcePath = join(workDir, 'source');
      await this.client.downloadStoryMedia(job.storyId, sourcePath);

      const isVideo = job.mediaType === 'VIDEO';
      const sourceDurationSec = isVideo ? await this.probe(sourcePath) : null;
      const loops = sourceDurationSec === null ? 1 : computeStoryLoopCount(sourceDurationSec, job.minVideoDurationSec);
      const durationSec = sourceDurationSec === null ? job.imageDurationSec : sourceDurationSec * loops;

      const plan = await preset.buildFilterComplex({ job, sourcePath, sourceDurationSec, loops, durationSec, workDir });

      let lastProgressAt = 0;
      let progressOpen = true;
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
          const nowMs = Date.now();
          if (!progressOpen || nowMs - lastProgressAt < PROGRESS_REPORT_INTERVAL_MS) return;
          lastProgressAt = nowMs;
          void this.report(job, { status: 'laeuft', fortschritt: Math.min(99, Math.round(fraction * 100)) }, true);
        },
      });

      progressOpen = false;

      // Local expiry must be known before the story can show up in a playlist.
      this.expiryStore.record(`${job.outputId}.mp4`, job.expiresAt);
      await this.report(job, {
        status: 'fertig',
        outputId: job.outputId,
        dauer: rendered.durationSec,
        vorschauBildBase64: rendered.previewBase64,
      });
    } catch (error) {
      await rm(`${outputPath}.tmp`, { force: true });
      const message = error instanceof Error ? error.message : String(error);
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

  /** Reports to the server. `swallow` = never throw (progress / error paths); the `fertig` path propagates. */
  private async report(
    job: DeviceInstagramStoryRenderJob,
    body: { status: 'laeuft' | 'fertig' | 'fehler'; fortschritt?: number; fehler?: string; outputId?: string; dauer?: number; vorschauBildBase64?: string },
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
