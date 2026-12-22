import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DEFAULT_FPS } from '@videowand/shared';
import { DeviceApiError, type DeviceClient } from './deviceClient.js';
import { runLiveTranscode } from './ffmpegRunner.js';

export interface LiveVideoSyncOptions {
  mediaDir: string;
  client: Pick<DeviceClient, 'getLiveVideos' | 'uploadLiveVideo'>;
  ffmpegBin?: string;
  useTaskPolicy?: boolean;
  transcode?: (input: string, output: string, fps: number, signal?: AbortSignal) => Promise<void>;
  now?: () => Date;
}

/** A failed item is left alone for this long, so it neither spins nor blocks the other copies. */
const RETRY_AFTER_MS = 10 * 60_000;
const STATUS_MAX_AGE_MS = 30_000;
const MEDIA_FILE = /^[A-Za-z0-9_-]+\.mp4$/;

/**
 * Keeps the small preview copies on the server in step with the wall media: at most one per tick.
 * Works in the system temp dir only, so a copy can never be mistaken for wall media.
 */
export class LiveVideoSync {
  private readonly mediaDir: string;
  private readonly client: LiveVideoSyncOptions['client'];
  private readonly transcode: NonNullable<LiveVideoSyncOptions['transcode']>;
  private readonly now: () => Date;
  private readonly failed = new Map<string, number>();

  constructor(options: LiveVideoSyncOptions) {
    this.mediaDir = options.mediaDir;
    this.client = options.client;
    this.now = options.now ?? (() => new Date());
    this.transcode = options.transcode ?? ((input, output, fps, signal) => runLiveTranscode({
      ffmpegBin: options.ffmpegBin ?? 'ffmpeg',
      useTaskPolicy: options.useTaskPolicy ?? false,
      input,
      output,
      fps,
      signal,
    }));
  }

  async tick(signal?: AbortSignal): Promise<void> {
    const playlist = this.readJson('playlist.json');
    if (!playlist || !Array.isArray(playlist.items)) return;
    const files = [...playlist.items, playlist.fallback]
      .filter((name): name is string => typeof name === 'string' && name === basename(name) && MEDIA_FILE.test(name));
    if (files.length === 0) return;

    let server: Map<string, string>;
    try {
      server = new Map((await this.client.getLiveVideos()).items.map((item) => [item.id, item.version]));
    } catch (error) {
      // Older server without the route.
      if (error instanceof DeviceApiError && error.status === 404) return;
      throw error;
    }

    const current = this.currentFile();
    if (current && files.includes(current)) files.unshift(current);
    const fps = typeof playlist.fps === 'number' && playlist.fps > 0 ? Math.round(playlist.fps) : DEFAULT_FPS;

    for (const file of files) {
      const source = join(this.mediaDir, file);
      let version: string;
      try {
        const stat = statSync(source);
        version = `${stat.size}-${Math.floor(stat.mtimeMs)}`;
      } catch {
        continue;
      }
      const id = file.slice(0, -4);
      const key = `${id}~${version}`;
      if (server.get(id) === version || this.now().getTime() < (this.failed.get(key) ?? 0)) continue;
      if (signal?.aborted) return;
      await this.copy(id, version, source, fps, signal);
      return;
    }
  }

  private async copy(id: string, version: string, source: string, fps: number, signal?: AbortSignal): Promise<void> {
    const workDir = mkdtempSync(join(tmpdir(), 'wall-live-'));
    try {
      const output = join(workDir, `${id}.mp4`);
      await this.transcode(source, output, fps, signal);
      await this.client.uploadLiveVideo(id, version, output);
    } catch (error) {
      // Aborted for a render job: try again right after it.
      if (signal?.aborted) return;
      this.failed.set(`${id}~${version}`, this.now().getTime() + RETRY_AFTER_MS);
      throw error;
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }

  private currentFile(): string | null {
    const status = this.readJson('.player-status.json');
    if (!status || typeof status.currentFile !== 'string' || typeof status.updatedAt !== 'string') return null;
    return this.now().getTime() - Date.parse(status.updatedAt) <= STATUS_MAX_AGE_MS ? status.currentFile : null;
  }

  private readJson(name: string): Record<string, unknown> | null {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(this.mediaDir, name), 'utf8'));
      return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }
}
