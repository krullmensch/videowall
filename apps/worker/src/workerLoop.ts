import type { DeviceInstagramStoryRenderJob } from '@videowand/shared';
import type { WorkerConfig } from './config.js';
import type { DeviceClient } from './deviceClient.js';
import type { PlaylistSyncManager } from './playlistSync.js';
import type { StoryRenderer } from './storyRenderer.js';

export interface WorkerLoopLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface WorkerLoopOptions {
  config: WorkerConfig;
  client: Pick<DeviceClient, 'getNextRenderJob' | 'getPlaylist'>;
  renderer: Pick<StoryRenderer, 'renderJob'>;
  playlistSync: Pick<PlaylistSyncManager, 'syncFromServer' | 'enforceLocalExpiry'>;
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

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Three independent polling ticks: render jobs (strictly one at a time, never preempted), playlist sync
 * and local story expiry. Ticks never throw, so one failure cannot take the worker process down.
 */
export class WorkerLoop {
  private readonly config: WorkerConfig;
  private readonly client: WorkerLoopOptions['client'];
  private readonly renderer: WorkerLoopOptions['renderer'];
  private readonly playlistSync: WorkerLoopOptions['playlistSync'];
  private readonly now: () => Date;
  private readonly log: WorkerLoopLogger;
  private jobBusy = false;
  private playlistBusy = false;
  private timers: NodeJS.Timeout[] = [];
  private abort: AbortController | null = null;

  constructor(options: WorkerLoopOptions) {
    this.config = options.config;
    this.client = options.client;
    this.renderer = options.renderer;
    this.playlistSync = options.playlistSync;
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
      if (job.jobType !== 'instagram_story') {
        // Contribution (Beitrag) jobs are handled by a separate renderer.
        this.log.info('Überspringe Nicht-Story-Job.');
        return;
      }
      if (
        this.config.storyRenderMode === 'window_only' &&
        !isWithinRenderWindow(this.now(), this.config.renderFensterStart, this.config.renderFensterEnde)
      ) {
        return;
      }
      await this.renderer.renderJob(job as DeviceInstagramStoryRenderJob, this.abort?.signal);
    } catch (error) {
      this.log.error(`Render-Tick fehlgeschlagen: ${errorMessage(error)}`);
    } finally {
      this.jobBusy = false;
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
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    this.abort?.abort();
    this.abort = null;
  }
}
