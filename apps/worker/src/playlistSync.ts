import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  DEFAULT_BEZEL_PX,
  DEFAULT_FPS,
  type CalibrationState,
  type DevicePlaylistResponse,
  type MonitorRotation,
} from '@videowand/shared';
import { StoryExpiryStore, writeFileAtomic } from './storyExpiryStore.js';

export interface PlaylistSyncOptions {
  mediaDir: string;
  expiryStore?: StoryExpiryStore;
  /**
   * Orphaned `.mp4` files modified less than this many ms ago are spared, so a video that
   * was just rendered but is not yet part of a server playlist is not swept away. Default 0.
   */
  orphanGraceMs?: number;
}

export interface LocalPlaylist {
  items: string[];
  fallback: string | null;
  playNow: string | null;
  playNowRevision?: number;
  revision: number;
  rotations: [MonitorRotation, MonitorRotation, MonitorRotation];
  fps: number;
  calibration: CalibrationState;
  laufzeitbalken: boolean;
}

const DEFAULT_ROTATIONS: [MonitorRotation, MonitorRotation, MonitorRotation] = ['cw', 'cw', 'cw'];

const toFileName = (id: string): string => `${id}.mp4`;
const isStoryFile = (fileName: string): boolean =>
  fileName === basename(fileName) && fileName.startsWith('story_') && fileName.endsWith('.mp4');
const isMediaMp4File = (fileName: string): boolean =>
  fileName === basename(fileName) && !fileName.startsWith('.') && !fileName.includes('.tmp') && fileName.endsWith('.mp4');

function isValidRotations(value: unknown): value is [MonitorRotation, MonitorRotation, MonitorRotation] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry) => entry === 'cw' || entry === 'ccw')
  );
}

function isValidCalibration(value: unknown): value is CalibrationState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.active === 'boolean' &&
    typeof record.bezelPx === 'number' &&
    Number.isFinite(record.bezelPx)
  );
}

/**
 * Owns `<mediaDir>/playlist.json` (the file wall-player reads) and the lifecycle of rendered `.mp4`
 * media files. Server IDs map deterministically to `<id>.mp4`.
 */
export class PlaylistSyncManager {
  private readonly mediaDir: string;
  private readonly playlistPath: string;
  private readonly expiryStore: StoryExpiryStore;
  private readonly orphanGraceMs: number;
  private activePlayback: string | null = null;

  constructor(options: PlaylistSyncOptions) {
    this.mediaDir = options.mediaDir;
    this.playlistPath = join(options.mediaDir, 'playlist.json');
    this.expiryStore = options.expiryStore ?? new StoryExpiryStore(options.mediaDir);
    this.orphanGraceMs = options.orphanGraceMs ?? 0;
  }

  /** Protects the file currently being decoded by the player from deletion (`null` clears). */
  markActivePlayback(fileName: string | null): void {
    this.activePlayback = fileName;
  }

  syncFromServer(playlist: DevicePlaylistResponse, now: Date = new Date()): void {
    const expired = new Set(this.expiryStore.listExpired(now));
    const items = playlist.items.map(toFileName).filter((fileName) => !expired.has(fileName));
    const fallback = playlist.fallbackId ? toFileName(playlist.fallbackId) : null;
    const mappedPlayNow = playlist.playNow === null ? null : toFileName(playlist.playNow);
    const playNow = mappedPlayNow !== null && items.includes(mappedPlayNow) ? mappedPlayNow : null;
    const calibration = playlist.calibration ?? { active: false, bezelPx: DEFAULT_BEZEL_PX };

    this.writePlaylist({
      items,
      fallback,
      playNow,
      ...(playlist.playNowRevision === undefined ? {} : { playNowRevision: playlist.playNowRevision }),
      revision: playlist.revision,
      rotations: playlist.rotations,
      fps: playlist.fps,
      calibration,
      laufzeitbalken: playlist.laufzeitbalken ?? true,
    });

    const keep = new Set(items);
    if (fallback) keep.add(fallback);
    if (this.activePlayback) keep.add(this.activePlayback);
    for (const archiveId of playlist.keepArchiveIds ?? []) {
      keep.add(toFileName(archiveId));
    }
    // Queued for another day (outside the play range): not played now, but still needed later.
    for (const mediaId of playlist.keepMediaIds ?? []) {
      keep.add(toFileName(mediaId));
    }
    this.deleteOrphanedMediaFiles(keep, now);
    this.expiryStore.pruneToSet(keep);
  }

  /**
   * Removes locally expired stories from playlist.json (keeping the last server revision and
   * setting playNow to null) and deletes their files unless they are being played right now.
   * Returns the number of expired stories handled (removed from the playlist or deleted).
   */
  enforceLocalExpiry(now: Date = new Date()): number {
    const expired = this.expiryStore.listExpired(now);
    if (expired.length === 0) return 0;
    const expiredSet = new Set(expired);
    let handled = 0;

    const current = this.readPlaylist();
    const removedFromPlaylist = new Set<string>();
    if (current) {
      const items = current.items.filter((fileName) => {
        if (!expiredSet.has(fileName)) return true;
        removedFromPlaylist.add(fileName);
        return false;
      });
      if (removedFromPlaylist.size > 0) {
        this.writePlaylist({
          ...current,
          items,
          playNow: null,
        });
      }
    }

    for (const fileName of expired) {
      let deleted = false;
      if (fileName !== this.activePlayback) {
        if (isStoryFile(fileName)) deleted = this.deleteFile(fileName);
        // Keep the entry if the file could not be removed so the next check retries.
        if (!isStoryFile(fileName) || !existsSync(join(this.mediaDir, fileName))) {
          this.expiryStore.remove(fileName);
        }
      }
      if (deleted || removedFromPlaylist.has(fileName)) handled += 1;
    }
    return handled;
  }

  private readPlaylist(): LocalPlaylist | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.playlistPath, 'utf8'));
    } catch {
      return null;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const { items, fallback, playNow, playNowRevision, revision, rotations, fps, calibration, laufzeitbalken } = record;
    if (!Array.isArray(items) || !items.every((item) => typeof item === 'string')) return null;
    if (typeof revision !== 'number' || !Number.isFinite(revision)) return null;
    return {
      items,
      fallback: typeof fallback === 'string' ? fallback : null,
      playNow: typeof playNow === 'string' ? playNow : null,
      ...(typeof playNowRevision === 'number' ? { playNowRevision } : {}),
      revision,
      rotations: isValidRotations(rotations) ? rotations : [...DEFAULT_ROTATIONS],
      fps: typeof fps === 'number' && Number.isFinite(fps) ? fps : DEFAULT_FPS,
      calibration: isValidCalibration(calibration) ? calibration : { active: false, bezelPx: DEFAULT_BEZEL_PX },
      laufzeitbalken: laufzeitbalken !== false,
    };
  }

  private writePlaylist(playlist: LocalPlaylist): void {
    writeFileAtomic(this.playlistPath, JSON.stringify(playlist, null, 2));
  }

  private deleteOrphanedMediaFiles(keep: ReadonlySet<string>, now: Date): void {
    let names: string[];
    try {
      names = readdirSync(this.mediaDir);
    } catch {
      return;
    }
    for (const fileName of names) {
      if (!isMediaMp4File(fileName) || keep.has(fileName)) continue;
      let st;
      try {
        st = statSync(join(this.mediaDir, fileName));
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      if (this.orphanGraceMs > 0 && now.getTime() - st.mtimeMs < this.orphanGraceMs) continue;
      this.deleteFile(fileName);
    }
  }

  private deleteFile(fileName: string): boolean {
    const path = join(this.mediaDir, fileName);
    if (!existsSync(path)) return false;
    try {
      unlinkSync(path);
      return true;
    } catch {
      return false;
    }
  }
}
