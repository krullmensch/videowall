import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { DevicePlaylistResponse } from '@videowand/shared';
import { StoryExpiryStore, writeFileAtomic } from './storyExpiryStore.js';

export interface PlaylistSyncOptions {
  mediaDir: string;
  expiryStore?: StoryExpiryStore;
  /**
   * Orphaned `story_*.mp4` files modified less than this many ms ago are spared, so a story that
   * was just rendered but is not yet part of a server playlist is not swept away. Default 0.
   */
  orphanGraceMs?: number;
}

interface LocalPlaylist {
  items: string[];
  playNow: string | null;
  revision: number;
}

const toFileName = (id: string): string => `${id}.mp4`;
const isStoryFile = (fileName: string): boolean =>
  fileName === basename(fileName) && fileName.startsWith('story_') && fileName.endsWith('.mp4');

/**
 * Owns `<mediaDir>/playlist.json` (the file wall-player reads) and the lifecycle of story render files.
 * Server IDs map deterministically to `<id>.mp4`; regular contribution files are never deleted here.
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
    const mappedPlayNow = playlist.playNow === null ? null : toFileName(playlist.playNow);
    const playNow = mappedPlayNow !== null && items.includes(mappedPlayNow) ? mappedPlayNow : null;

    this.writePlaylist({ items, playNow, revision: playlist.revision });

    const keep = new Set(items);
    if (this.activePlayback) keep.add(this.activePlayback);
    this.deleteOrphanedStoryFiles(keep, now);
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
        this.writePlaylist({ items, playNow: null, revision: current.revision });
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
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { items, playNow, revision } = parsed as Record<string, unknown>;
    if (!Array.isArray(items) || !items.every((item) => typeof item === 'string')) return null;
    if (typeof revision !== 'number' || !Number.isFinite(revision)) return null;
    return { items, playNow: typeof playNow === 'string' ? playNow : null, revision };
  }

  private writePlaylist(playlist: LocalPlaylist): void {
    writeFileAtomic(this.playlistPath, JSON.stringify(playlist, null, 2));
  }

  private deleteOrphanedStoryFiles(keep: ReadonlySet<string>, now: Date): void {
    let names: string[];
    try {
      names = readdirSync(this.mediaDir);
    } catch {
      return;
    }
    for (const fileName of names) {
      if (!isStoryFile(fileName) || keep.has(fileName)) continue;
      if (this.orphanGraceMs > 0) {
        try {
          if (now.getTime() - statSync(join(this.mediaDir, fileName)).mtimeMs < this.orphanGraceMs) continue;
        } catch {
          continue;
        }
      }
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
