import { mkdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { DeviceBeitragRenderJob, DeviceRenderStatusRequest } from '@videowand/shared';
import type { WorkerConfig } from './config.js';
import { DeviceApiError, type DeviceClient } from './deviceClient.js';
import { runFfmpegRender } from './ffmpegRunner.js';
import type { PlaylistSyncManager } from './playlistSync.js';
import { buildBeitragFilterPlan } from './timelineFilterBuilder.js';

export interface BeitragRendererLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface BeitragRendererOptions {
  config: WorkerConfig;
  client: Pick<DeviceClient, 'reportBeitragStatus' | 'downloadAsset' | 'getPlaylist'>;
  playlistSync: Pick<PlaylistSyncManager, 'syncFromServer'>;
  /** Injectable for tests. */
  runRender?: typeof runFfmpegRender;
  now?: () => Date;
  log?: BeitragRendererLogger;
  /** Hard cap per ffmpeg run. Default 30 min. */
  renderTimeoutMs?: number;
  /** Waits between attempts to deliver the `fertig` report (so total attempts = length + 1). Default [1s, 3s]. */
  fertigRetryDelaysMs?: number[];
}

const PROGRESS_REPORT_INTERVAL_MS = 1500;

/**
 * Renders one contribution (`Beitrag`) timeline into `<mediaDir>/<beitragId>.mp4` and reports
 * progress, completion, or failure back to wall-server.
 */
export class BeitragRenderer {
  private readonly config: WorkerConfig;
  private readonly client: BeitragRendererOptions['client'];
  private readonly playlistSync: BeitragRendererOptions['playlistSync'];
  private readonly runRender: typeof runFfmpegRender;
  private readonly now: () => Date;
  private readonly log: BeitragRendererLogger;
  private readonly renderTimeoutMs: number;
  private readonly fertigRetryDelaysMs: number[];

  constructor(options: BeitragRendererOptions) {
    this.config = options.config;
    this.client = options.client;
    this.playlistSync = options.playlistSync;
    this.runRender = options.runRender ?? runFfmpegRender;
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? console;
    this.renderTimeoutMs = options.renderTimeoutMs ?? 30 * 60_000;
    this.fertigRetryDelaysMs = options.fertigRetryDelaysMs ?? [1000, 3000];
  }

  /** `onProgress` receives every ffmpeg progress (0..99), unthrottled, for local telemetry. */
  async renderJob(job: DeviceBeitragRenderJob, signal?: AbortSignal, onProgress?: (percent: number) => void): Promise<void> {
    const outputPath = join(this.config.mediaDir, `${job.beitragId}.mp4`);
    const workDir = join(this.config.mediaDir, '.render-work', job.beitragId);

    let renderDone = false;
    try {
      if (signal?.aborted) throw new Error('Beitrag-Render abgebrochen');
      await this.report(job.beitragId, { status: 'laeuft', fortschritt: 0 }, true);

      const knownAssets = new Set(job.assets.map((asset) => asset.id));
      const uniqueAssetIds = [...new Set(job.timeline.clips.map((clip) => clip.assetId))];
      for (const assetId of uniqueAssetIds) {
        if (!knownAssets.has(assetId)) {
          throw new Error(`Asset "${assetId}" fehlt im Render-Job ${job.beitragId}.`);
        }
        if (!assetId || assetId !== basename(assetId)) {
          throw new Error(`Ungültige Asset-ID "${assetId}" im Render-Job ${job.beitragId}.`);
        }
      }

      await rm(workDir, { recursive: true, force: true });
      await mkdir(workDir, { recursive: true });

      const assetPaths = new Map<string, string>();
      for (const assetId of uniqueAssetIds) {
        if (signal?.aborted) throw new Error('Beitrag-Render abgebrochen');
        const targetPath = join(workDir, assetId);
        await this.client.downloadAsset(assetId, targetPath);
        assetPaths.set(assetId, targetPath);
      }

      const { plan, durationSec } = buildBeitragFilterPlan(job, assetPaths);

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
            await this.report(job.beitragId, { status: 'laeuft', fortschritt: next }, true);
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
          const percent = Math.min(99, Math.round(fraction * 100));
          onProgress?.(percent);
          const nowMs = this.now().getTime();
          if (nowMs - lastProgressAt < PROGRESS_REPORT_INTERVAL_MS) return;
          lastProgressAt = nowMs;
          sendProgress(percent);
        },
      }).finally(() => progressSending);

      progressOpen = false;
      renderDone = true;
      await this.reportFertig(
        job.beitragId,
        {
          status: 'fertig',
          dauer: rendered.durationSec,
          vorschauBildBase64: rendered.previewBase64,
        },
        signal,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (renderDone) {
        this.log.error(
          `Beitrag-Render ${job.beitragId}: fertig-Meldung fehlgeschlagen, fertige Datei bleibt erhalten: ${message}`,
        );
        throw error;
      }
      await rm(`${outputPath}.tmp`, { force: true });
      if (signal?.aborted) {
        this.log.warn(`Beitrag-Render ${job.beitragId} abgebrochen (Shutdown): ${message}`);
        throw error;
      }
      this.log.error(`Beitrag-Render ${job.beitragId} fehlgeschlagen: ${message}`);
      await this.report(job.beitragId, { status: 'fehler', fehler: message.slice(0, 500) }, true);
      throw error;
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }

    try {
      this.playlistSync.syncFromServer(await this.client.getPlaylist(), this.now());
    } catch (error) {
      this.log.warn(
        `Playlist-Sync nach Beitrag-Render fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Delivers `fertig` with retries so transient network errors do not discard a finished render. */
  private async reportFertig(
    beitragId: string,
    body: DeviceRenderStatusRequest,
    signal?: AbortSignal,
  ): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.report(beitragId, body);
        return;
      } catch (error) {
        const delay = this.fertigRetryDelaysMs[attempt];
        const nonRetryable = error instanceof DeviceApiError && error.status >= 400 && error.status < 500;
        if (delay === undefined || signal?.aborted || nonRetryable) throw error;
        this.log.warn(
          `fertig-Meldung für Beitrag ${beitragId} fehlgeschlagen (Versuch ${attempt + 1}), neuer Versuch in ${delay} ms: ${error instanceof Error ? error.message : String(error)}`,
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
  private async report(beitragId: string, body: DeviceRenderStatusRequest, swallow = false): Promise<void> {
    try {
      await this.client.reportBeitragStatus(beitragId, body);
    } catch (error) {
      if (!swallow) throw error;
      this.log.warn(
        `Statusmeldung (${body.status}) für Beitrag ${beitragId} fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
