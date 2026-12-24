import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { DeviceInstagramStoryRenderJob } from '@videowand/shared';
import type { BeitragRenderer } from './beitragRenderer.js';
import type { WorkerConfig } from './config.js';
import { DeviceApiError, type DeviceClient } from './deviceClient.js';
import type { HeartbeatReporter } from './heartbeat.js';
import type { LiveVideoSync } from './liveVideoSync.js';
import type { PlaylistSyncManager } from './playlistSync.js';
import type { StoryRenderer } from './storyRenderer.js';
import type { WorkerStatusStore } from './workerStatusStore.js';

export interface WorkerLoopLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface WorkerLoopOptions {
  config: WorkerConfig;
  client: Pick<DeviceClient, 'getNextRenderJob' | 'getPlaylist'> &
    Partial<Pick<DeviceClient, 'getNextArchiveUpload' | 'uploadRenderedVideo' | 'reportRenderedVideoMissing' | 'getRenderJobsSummary'>>;
  renderer: Pick<StoryRenderer, 'renderJob'>;
  beitragRenderer?: Pick<BeitragRenderer, 'renderJob'>;
  heartbeat?: Pick<HeartbeatReporter, 'report'> & Partial<Pick<HeartbeatReporter, 'playbackChanged'>>;
  liveVideos?: Pick<LiveVideoSync, 'tick'>;
  playlistSync: Pick<PlaylistSyncManager, 'syncFromServer' | 'enforceLocalExpiry'>;
  statusStore?: Pick<WorkerStatusStore, 'recordHeartbeatOk' | 'recordHeartbeatError' | 'recordJobStarted' | 'recordJobFinished'>
    & Partial<Pick<WorkerStatusStore, 'recordJobProgress' | 'recordJobSummary'>>;
  now?: () => Date;
  log?: WorkerLoopLogger;
}

/** Same semantics as the server's `isWithinRenderWindow` (wall-server is not importable from the worker). */
export function isWithinRenderWindow(now: Date, startHHMM: string, endHHMM: string): boolean {
  const parse = (value: string): number => {
    const [h, m] = value.split(':').map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  const start = parse(startHHMM);
  const end = parse(endHHMM);
  const current = now.getHours() * 60 + now.getMinutes();
  if (start === end) return true;
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}

/** How often the local player status is checked for a switch that warrants an extra heartbeat. */
const STATUS_CHECK_MS = 1_000;

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Independent polling ticks: render jobs (strictly one at a time, never preempted), playlist sync,
 * local story expiry, player heartbeat, and archive video uploads.
 */
export class WorkerLoop {
  private readonly config: WorkerConfig;
  private readonly client: WorkerLoopOptions['client'];
  private readonly renderer: WorkerLoopOptions['renderer'];
  private readonly beitragRenderer?: WorkerLoopOptions['beitragRenderer'];
  private readonly heartbeat?: WorkerLoopOptions['heartbeat'];
  private readonly playlistSync: WorkerLoopOptions['playlistSync'];
  private readonly statusStore?: WorkerLoopOptions['statusStore'];
  private readonly now: () => Date;
  private readonly log: WorkerLoopLogger;
  private jobBusy = false;
  private playlistBusy = false;
  private heartbeatBusy = false;
  private archiveBusy = false;
  private summaryBusy = false;
  /** A refresh was requested while one was in flight (its answer may predate a finished job). */
  private summaryAgain = false;
  /** Last known switch of the server; `undefined` before the first summary and on older servers. */
  private renderFensterAktiv: boolean | undefined;
  private readonly liveVideos?: WorkerLoopOptions['liveVideos'];
  private rendering = false;
  /** Set while a live copy is being made; aborting it hands the CPU to a render job. */
  private liveAbort: AbortController | null = null;
  private timers: NodeJS.Timeout[] = [];
  private abort: AbortController | null = null;

  constructor(options: WorkerLoopOptions) {
    this.config = options.config;
    this.client = options.client;
    this.renderer = options.renderer;
    this.beitragRenderer = options.beitragRenderer;
    this.heartbeat = options.heartbeat;
    this.liveVideos = options.liveVideos;
    this.playlistSync = options.playlistSync;
    this.statusStore = options.statusStore;
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? console;
  }

  async tickJob(): Promise<void> {
    if (this.jobBusy) return;
    this.jobBusy = true;
    try {
      const response = await this.client.getNextRenderJob();
      if (!response) return;
      const job = response.job;
      if (job.jobType === 'instagram_story') {
        if (
          this.config.storyRenderMode === 'window_only' &&
          this.renderFensterAktiv !== false &&
          !isWithinRenderWindow(this.now(), this.config.renderFensterStart, this.config.renderFensterEnde)
        ) {
          return;
        }
        await this.trackJob(job.storyId, 'instagram_story', `@${job.channelHandle}`, (onProgress) =>
          this.renderer.renderJob(job as DeviceInstagramStoryRenderJob, this.abort?.signal, onProgress),
        );
        return;
      }
      if (!this.beitragRenderer) {
        this.log.info('Überspringe Nicht-Story-Job.');
        return;
      }
      const beitragRenderer = this.beitragRenderer;
      await this.trackJob(job.beitragId, 'beitrag', job.titel || job.beitragId, (onProgress) =>
        beitragRenderer.renderJob(job, this.abort?.signal, onProgress),
      );
    } catch (error) {
      this.log.error(`Render-Tick fehlgeschlagen: ${errorMessage(error)}`);
    } finally {
      this.jobBusy = false;
    }
  }

  /** Mirrors a render's start/end into the status file; rethrows so `tickJob` error handling is unchanged. */
  private async trackJob(
    id: string,
    jobType: 'beitrag' | 'instagram_story',
    title: string,
    run: (onProgress: (percent: number) => void) => Promise<void>,
  ): Promise<void> {
    this.rendering = true;
    this.liveAbort?.abort();
    this.statusStore?.recordJobStarted(id, jobType, title);
    try {
      await run((percent) => this.statusStore?.recordJobProgress?.(id, percent));
    } catch (error) {
      this.statusStore?.recordJobFinished(id, jobType, false, error);
      await this.refreshJobSummary();
      throw error;
    } finally {
      this.rendering = false;
    }
    this.statusStore?.recordJobFinished(id, jobType, true);
    await this.refreshJobSummary();
  }

  /** Reads the server's render window switch and mirrors its open and failed jobs into the status file; never blocks rendering on errors. */
  private async refreshJobSummary(): Promise<void> {
    if (!this.client.getRenderJobsSummary) return;
    if (this.summaryBusy) {
      this.summaryAgain = true;
      return;
    }
    this.summaryBusy = true;
    try {
      do {
        this.summaryAgain = false;
        const summary = await this.client.getRenderJobsSummary();
        this.renderFensterAktiv = summary.renderFensterAktiv;
        this.statusStore?.recordJobSummary?.(summary);
      } while (this.summaryAgain);
    } catch (error) {
      if (error instanceof DeviceApiError && error.status === 404) { // older server
        this.renderFensterAktiv = undefined;
        return;
      }
      this.log.warn(`Job-Übersicht nicht abrufbar: ${errorMessage(error)}`);
    } finally {
      this.summaryBusy = false;
    }
  }

  async tickPlaylist(): Promise<void> {
    if (this.playlistBusy) return;
    this.playlistBusy = true;
    try {
      this.playlistSync.syncFromServer(await this.client.getPlaylist(), this.now());
    } catch (error) {
      this.log.warn(`Playlist-Sync fehlgeschlagen: ${errorMessage(error)}`);
    } finally {
      this.playlistBusy = false;
    }
  }

  async tickExpiry(): Promise<void> {
    try {
      const handled = this.playlistSync.enforceLocalExpiry(this.now());
      if (handled > 0) this.log.info(`${handled} abgelaufene Story(s) entfernt.`);
    } catch (error) {
      this.log.warn(`Ablauf-Prüfung fehlgeschlagen: ${errorMessage(error)}`);
    }
  }

  async tickHeartbeat(): Promise<void> {
    if (!this.heartbeat || this.heartbeatBusy) return;
    this.heartbeatBusy = true;
    try {
      await this.heartbeat.report();
      this.statusStore?.recordHeartbeatOk();
    } catch (error) {
      this.statusStore?.recordHeartbeatError(error);
      this.log.warn(`Heartbeat fehlgeschlagen: ${errorMessage(error)}`);
    } finally {
      this.heartbeatBusy = false;
    }
  }

  async tickStatus(): Promise<void> {
    if (this.heartbeat?.playbackChanged?.()) await this.tickHeartbeat();
  }

  async tickLiveVideos(): Promise<void> {
    if (!this.liveVideos || this.liveAbort || this.rendering) return;
    const abort = new AbortController();
    this.liveAbort = abort;
    try {
      await this.liveVideos.tick(abort.signal);
    } catch (error) {
      this.log.warn(`Live-Kopie fehlgeschlagen: ${errorMessage(error)}`);
    } finally {
      this.liveAbort = null;
    }
  }

  async tickArchive(): Promise<void> {
    if (
      this.archiveBusy ||
      !this.client.getNextArchiveUpload ||
      !this.client.uploadRenderedVideo ||
      !this.client.reportRenderedVideoMissing
    ) {
      return;
    }
    this.archiveBusy = true;
    try {
      const job = await this.client.getNextArchiveUpload();
      if (!job) return;
      if (!job.beitragId || job.beitragId !== basename(job.beitragId)) {
        throw new Error(`Ungültige Beitrags-ID für Archiv-Upload: ${job.beitragId}`);
      }
      const filePath = join(this.config.mediaDir, `${job.beitragId}.mp4`);
      if (existsSync(filePath)) {
        await this.client.uploadRenderedVideo(job.beitragId, filePath);
      } else {
        await this.client.reportRenderedVideoMissing(job.beitragId);
      }
    } catch (error) {
      this.log.warn(`Archiv-Upload fehlgeschlagen: ${errorMessage(error)}`);
    } finally {
      this.archiveBusy = false;
    }
  }

  start(): void {
    if (this.timers.length > 0) return;
    this.abort = new AbortController();
    const schedule = (tick: () => Promise<void>, everyMs: number): void => {
      void tick();
      this.timers.push(setInterval(() => void tick(), everyMs));
    };
    schedule(() => this.tickPlaylist(), this.config.playlistPollMs);
    schedule(() => this.tickExpiry(), this.config.expiryCheckMs);
    schedule(() => this.tickJob(), this.config.jobPollMs);
    // Own tick: a long render must not freeze the job overview.
    schedule(() => this.refreshJobSummary(), this.config.jobPollMs);
    schedule(() => this.tickHeartbeat(), this.config.heartbeatIntervalMs);
    schedule(() => this.tickArchive(), this.config.archivePollMs);
    schedule(() => this.tickStatus(), STATUS_CHECK_MS);
    schedule(() => this.tickLiveVideos(), this.config.liveVideoPollMs);
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    this.abort?.abort();
    this.abort = null;
    this.liveAbort?.abort();
  }
}
