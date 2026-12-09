import { readdirSync, readFileSync, statSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import type { DeviceHeartbeatRequest } from '@videowand/shared';
import type { DeviceClient } from './deviceClient.js';
import type { PlaylistSyncManager } from './playlistSync.js';

export interface HeartbeatReporterOptions {
  mediaDir: string;
  client: Pick<DeviceClient, 'sendHeartbeat'>;
  playlistSync: Pick<PlaylistSyncManager, 'markActivePlayback'>;
  now?: () => Date;
  /** Max age of `.player-status.json` to still count as fresh. Default 30_000 ms. */
  statusMaxAgeMs?: number;
}

interface LocalPlayerStatus {
  updatedAt?: unknown;
  currentFile?: unknown;
  calibrationActive?: unknown;
  ndiActive?: unknown;
  positionSeconds?: unknown;
}

const DEFAULT_STATUS_MAX_AGE_MS = 30_000;

/**
 * Collects local player status, disk usage, and live preview snapshot from `<mediaDir>` and
 * sends a heartbeat to wall-server while keeping `playlistSync`'s active-playback guard up to date.
 */
export class HeartbeatReporter {
  private readonly mediaDir: string;
  private readonly statusPath: string;
  private readonly previewPath: string;
  private readonly client: HeartbeatReporterOptions['client'];
  private readonly playlistSync: HeartbeatReporterOptions['playlistSync'];
  private readonly now: () => Date;
  private readonly statusMaxAgeMs: number;
  private lastSentPreviewMtime: number | null = null;

  constructor(options: HeartbeatReporterOptions) {
    this.mediaDir = options.mediaDir;
    this.statusPath = join(options.mediaDir, '.player-status.json');
    this.previewPath = join(options.mediaDir, '.player-preview.jpg');
    this.client = options.client;
    this.playlistSync = options.playlistSync;
    this.now = options.now ?? (() => new Date());
    this.statusMaxAgeMs = options.statusMaxAgeMs ?? DEFAULT_STATUS_MAX_AGE_MS;
  }

  async report(): Promise<void> {
    const nowMs = this.now().getTime();
    const status = this.readPlayerStatus();
    const updatedAtMs = typeof status?.updatedAt === 'string' ? Date.parse(status.updatedAt) : Number.NaN;
    const fresh = Number.isFinite(updatedAtMs) && nowMs - updatedAtMs <= this.statusMaxAgeMs;

    const currentFile =
      fresh && typeof status?.currentFile === 'string' && status.currentFile.length > 0
        ? status.currentFile
        : null;

    this.playlistSync.markActivePlayback(currentFile);

    const calibrationActive = Boolean(fresh && status?.calibrationActive);
    const currentBeitragId =
      fresh && currentFile !== null && !calibrationActive && currentFile.endsWith('.mp4')
        ? currentFile.slice(0, -4) || null
        : null;
    const ndiActive = Boolean(fresh && status?.ndiActive);
    const positionSeconds =
      fresh && typeof status?.positionSeconds === 'number' && Number.isFinite(status.positionSeconds) && status.positionSeconds >= 0
        ? status.positionSeconds
        : 0;

    const diskUsedBytes = this.measureDiskUsedBytes();
    const diskFreeBytes = this.measureDiskFreeBytes();

    const preview = this.readPendingPreview();
    const payload: DeviceHeartbeatRequest = {
      currentBeitragId,
      positionSeconds,
      ndiActive,
      diskUsedBytes,
      diskFreeBytes,
      ...(preview ? { previewImageBase64: preview.base64 } : {}),
    };

    await this.client.sendHeartbeat(payload);
    if (preview) {
      this.lastSentPreviewMtime = preview.mtimeMs;
    }
  }

  private readPlayerStatus(): LocalPlayerStatus | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.statusPath, 'utf8'));
    } catch {
      return null;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as LocalPlayerStatus;
  }

  private measureDiskUsedBytes(): number {
    let entries: string[];
    try {
      entries = readdirSync(this.mediaDir);
    } catch {
      return 0;
    }
    let total = 0;
    for (const name of entries) {
      if (name.includes('.tmp')) continue;
      try {
        const st = statSync(join(this.mediaDir, name));
        if (st.isFile()) total += st.size;
      } catch {
        // Ignore ENOENT / vanished files.
      }
    }
    return total;
  }

  private measureDiskFreeBytes(): number {
    try {
      const s = statfsSync(this.mediaDir);
      const free = Number(s.bavail) * Number(s.bsize);
      return Number.isFinite(free) && free >= 0 ? free : 0;
    } catch {
      return 0;
    }
  }

  private readPendingPreview(): { base64: string; mtimeMs: number } | null {
    try {
      const st = statSync(this.previewPath);
      if (!st.isFile() || st.mtimeMs === this.lastSentPreviewMtime || st.size <= 0) {
        return null;
      }
      const data = readFileSync(this.previewPath);
      if (data.length === 0) return null;
      return { base64: data.toString('base64'), mtimeMs: st.mtimeMs };
    } catch {
      return null;
    }
  }
}
