import { readdirSync } from 'node:fs';
import { join, parse as parsePath } from 'node:path';
import type { InstagramSourceKind } from '@videowand/shared';
import type { EinstellungenRepo } from '../db/einstellungenRepo.js';
import type { ExpiredStoryInfo, InstagramRepo } from '../db/instagramRepo.js';
import type { MediaProber } from '../media/probe.js';
import type { MediaStorage } from '../media/storage.js';
import { sanitizeSecrets, type InstagramStoryProvider, type RemoteInstagramStory } from './provider.js';
import { computeStoryConfigHash, type TokenCrypto } from './tokenCrypto.js';

const DAY_MS = 86_400_000;
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_MAX_MS = 30 * 60_000;
const MAX_ERROR_LENGTH = 500;
/** A story medium that failed download/probe this often is not fetched again until it reappears fresh or a sync is forced. */
const MAX_ITEM_ATTEMPTS = 3;

export type ChannelSyncStatus = 'synced' | 'failed' | 'skipped';
export type ChannelSkipReason = 'backoff' | 'disabled' | 'disconnected' | 'not_found';

export interface ChannelSyncResult {
  channelId: string;
  status: ChannelSyncStatus;
  skippedReason?: ChannelSkipReason;
  /** Stories downloaded and registered by this run. */
  newStories: number;
  /** Stories expired because Instagram no longer returns them (successful, complete polls only). */
  expiredStories: number;
  /** Sanitized failure description of the whole run (API, network or token errors; never contains tokens). */
  error?: string;
  /**
   * Sanitized per-story failures (download/probe) of a complete poll. They never put the channel into
   * backoff or `error` status; the poll itself succeeded.
   */
  itemErrors: string[];
  /** Stories left out because they already failed `MAX_ITEM_ATTEMPTS` times (cleared by `force` or by leaving the feed). */
  skippedStories: number;
  /** ISO time before which an unforced sync of this channel is skipped. */
  retryAt?: string;
}

export interface SyncSummary {
  channels: ChannelSyncResult[];
  synced: number;
  failed: number;
  skipped: number;
}

export interface SyncOptions {
  /** Ignore the failure backoff (manual "sync now"). */
  force?: boolean;
}

export interface InstagramSyncDeps {
  instagram: InstagramRepo;
  einstellungen: EinstellungenRepo;
  provider: InstagramStoryProvider;
  crypto: TokenCrypto;
  storage: MediaStorage;
  prober: MediaProber;
  now?: () => Date;
  log?: (message: string) => void;
}

interface BackoffState {
  failures: number;
  nextAttemptAt: number;
}

interface ItemFailure {
  channelId: string;
  attempts: number;
}

interface DownloadPlan {
  url: string;
  sourceKind: InstagramSourceKind;
  extension: string;
}

export class InstagramSyncService {
  private readonly now: () => Date;
  private readonly log: (message: string) => void;
  private readonly inFlight = new Map<string, Promise<ChannelSyncResult>>();
  private readonly backoff = new Map<string, BackoffState>();
  /** igMediaId → failed download/probe attempts (in memory; a restart gives every story a fresh start). */
  private readonly itemFailures = new Map<string, ItemFailure>();

  constructor(private readonly deps: InstagramSyncDeps) {
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? ((message) => console.warn(message));
  }

  async syncAll(options: SyncOptions = {}): Promise<SyncSummary> {
    this.expireElapsed();
    const channels = this.deps.instagram
      .listChannels()
      .filter((channel) => channel.enabled && this.deps.instagram.getChannelConnection(channel.id) !== null);
    const results: ChannelSyncResult[] = [];
    // One channel after the other keeps load on the (shared) server and on Meta's API low.
    for (const channel of channels) results.push(await this.syncChannel(channel.id, options));
    return {
      channels: results,
      synced: results.filter((r) => r.status === 'synced').length,
      failed: results.filter((r) => r.status === 'failed').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
    };
  }

  /** Concurrent calls for the same channel share one run. */
  syncChannel(channelId: string, options: SyncOptions = {}): Promise<ChannelSyncResult> {
    const running = this.inFlight.get(channelId);
    if (running) return running;
    const run = this.runChannel(channelId, options).finally(() => {
      this.inFlight.delete(channelId);
    });
    this.inFlight.set(channelId, run);
    return run;
  }

  // ------------------------------------------------------------------ one channel

  private async runChannel(channelId: string, options: SyncOptions): Promise<ChannelSyncResult> {
    const { instagram } = this.deps;
    // Local expiry works without Instagram: it only depends on the clock, never on poll success.
    this.expireElapsed();

    const channel = instagram.findChannelById(channelId);
    if (!channel) return this.skipped(channelId, 'not_found');
    const connection = instagram.getChannelConnection(channelId);
    if (!connection) return this.skipped(channelId, 'disconnected');
    if (!channel.enabled) return this.skipped(channelId, 'disabled');

    const nowMs = this.now().getTime();
    const state = this.backoff.get(channelId);
    if (!options.force && state && nowMs < state.nextAttemptAt) {
      return { ...this.skipped(channelId, 'backoff'), retryAt: new Date(state.nextAttemptAt).toISOString() };
    }

    let token: string | null = null;
    try {
      token = this.deps.crypto.decrypt(connection.accessTokenEnc);
      if (!connection.igUserId) throw new Error('Instagram-Konto-ID fehlt – Kanal neu verbinden.');
      // A failed or partial poll must not be mistaken for "story gone": only a complete list counts.
      const remote = await this.deps.provider.fetchActiveStories(connection.igUserId, token);
      return await this.applyPoll(channelId, remote, token, options.force === true);
    } catch (error) {
      return this.failed(channelId, this.describe(error, token), 0, 0);
    }
  }

  private async applyPoll(
    channelId: string,
    remote: RemoteInstagramStory[],
    token: string,
    force: boolean,
  ): Promise<ChannelSyncResult> {
    const { instagram } = this.deps;
    const nowIso = this.now().toISOString();
    const settings = instagram.getSettings();
    const channel = instagram.findChannelById(channelId)!;
    const global = this.deps.einstellungen.get();
    const targetConfigHash = computeStoryConfigHash({
      presetId: channel.presetId,
      presetConfig: channel.presetConfig,
      minVideoDurationSec: settings.minVideoDurationSec,
      imageDurationSec: settings.imageDurationSec,
      bezelPx: global.bezelPx,
      fps: global.fps,
    });

    // Failure counters of stories Instagram no longer returns are obsolete.
    const remoteIds = new Set(remote.map((story) => story.id));
    for (const [igMediaId, failure] of this.itemFailures) {
      if (failure.channelId === channelId && !remoteIds.has(igMediaId)) this.itemFailures.delete(igMediaId);
    }

    let newStories = 0;
    let skippedStories = 0;
    const itemErrors: string[] = [];
    for (const story of remote) {
      const failure = this.itemFailures.get(story.id);
      if (force) this.itemFailures.delete(story.id);
      else if (failure && failure.attempts >= MAX_ITEM_ATTEMPTS) {
        skippedStories += 1;
        continue;
      }
      try {
        if (await this.processStory(channelId, story, targetConfigHash, settings.musicFallbackAsImage)) newStories += 1;
        this.itemFailures.delete(story.id);
      } catch (error) {
        const attempts = (this.itemFailures.get(story.id)?.attempts ?? 0) + 1;
        this.itemFailures.set(story.id, { channelId, attempts });
        const message = this.describe(error, token);
        itemErrors.push(message);
        this.log(
          `Instagram-Story ${story.id} (${channel.handle}) übersprungen (Versuch ${attempts}/${MAX_ITEM_ATTEMPTS}): ${message}`,
        );
      }
    }

    const expired = instagram.markMissingStoriesExpired(channelId, remote.map((story) => story.id), nowIso);
    this.cleanupExpired(expired);

    // The poll itself was complete: broken single media must never throttle the whole channel.
    this.backoff.delete(channelId);
    instagram.recordSyncSuccess(channelId, nowIso);
    return { channelId, status: 'synced', newStories, expiredStories: expired.length, itemErrors, skippedStories };
  }

  /** Returns true when a new story was downloaded and registered. */
  private async processStory(
    channelId: string,
    story: RemoteInstagramStory,
    targetConfigHash: string,
    musicFallbackAsImage: boolean,
  ): Promise<boolean> {
    const { instagram, provider, storage, prober } = this.deps;
    const nowIso = this.now().toISOString();

    const known = instagram.findStoryByIgMediaId(story.id);
    if (known) {
      // Already stored (also blocked/expired ones): just refresh `last_seen_at`; never download again.
      instagram.upsertDiscoveredStory({
        channelId,
        igMediaId: story.id,
        mediaType: known.mediaType,
        sourceKind: known.sourceKind,
        postedAt: known.postedAt,
        expiresAt: known.expiresAt,
        seenAt: nowIso,
        targetConfigHash: known.targetConfigHash,
      });
      return false;
    }

    const postedMs = new Date(story.timestamp).getTime();
    if (!Number.isFinite(postedMs)) throw new Error(`Ungültiger Zeitstempel bei Story ${story.id}.`);
    const postedAt = new Date(postedMs).toISOString();
    const expiresAt = new Date(postedMs + DAY_MS).toISOString();
    if (expiresAt <= nowIso) return false; // already past its 24 h lifetime

    const plan = this.planDownload(story, musicFallbackAsImage);
    if (!plan) {
      this.log(`Instagram-Story ${story.id} ohne nutzbare Medien-URL übersprungen.`);
      return false;
    }

    const targetPath = storage.instagramMediaPath(channelId, `${story.id}.${plan.extension}`);
    try {
      await provider.downloadMedia(plan.url, targetPath);
      const probe = await prober.probe(targetPath);
      instagram.upsertDiscoveredStory({
        channelId,
        igMediaId: story.id,
        mediaType: story.mediaType,
        sourceKind: plan.sourceKind,
        postedAt,
        expiresAt,
        seenAt: nowIso,
        localMediaPath: targetPath,
        mimeType: probe.mimeType,
        breite: probe.breite,
        hoehe: probe.hoehe,
        sourceDauer: probe.typ === 'video' ? probe.dauer ?? null : null,
        targetConfigHash,
      });
      return true;
    } catch (error) {
      this.deleteQuietly(targetPath);
      throw error;
    }
  }

  private planDownload(story: RemoteInstagramStory, musicFallbackAsImage: boolean): DownloadPlan | null {
    if (story.mediaType === 'IMAGE') {
      return story.mediaUrl ? { url: story.mediaUrl, sourceKind: 'image', extension: 'jpg' } : null;
    }
    if (story.mediaUrl) return { url: story.mediaUrl, sourceKind: 'video', extension: 'mp4' };
    // Licensed music: Instagram withholds the video, only the thumbnail is available.
    if (musicFallbackAsImage && story.thumbnailUrl) {
      return { url: story.thumbnailUrl, sourceKind: 'music_thumbnail_fallback', extension: 'jpg' };
    }
    return null;
  }

  // ------------------------------------------------------------------ expiry

  private expireElapsed(): void {
    this.cleanupExpired(this.deps.instagram.expireElapsedStories(this.now().toISOString()));
  }

  /** Delete the files of expired stories and bump the playlist revision if one was on the wall. */
  private cleanupExpired(expired: ExpiredStoryInfo[]): void {
    if (expired.length === 0) return;
    const { instagram } = this.deps;
    for (const info of expired) {
      if (info.localMediaPath) this.deleteQuietly(info.localMediaPath);
      for (const previewPath of this.previewPaths(info)) this.deleteQuietly(previewPath);
    }
    if (expired.some((info) => info.hadActiveRender)) instagram.bumpPlaylistRevision();
  }

  private previewPaths(info: ExpiredStoryInfo): string[] {
    const { storage } = this.deps;
    const ids = new Set<string>([`story_${info.id}`]);
    if (info.activeRenderId) ids.add(info.activeRenderId);
    if (info.vorschauBild) ids.add(parsePath(info.vorschauBild).name);
    const paths = new Set<string>();
    for (const id of ids) {
      try {
        const preview = storage.findPreview(id);
        if (preview) paths.add(preview.path);
      } catch {
        // invalid id: nothing to delete
      }
    }
    // Previews of earlier renders (other config hash) of the same story.
    try {
      for (const name of readdirSync(storage.previewsDir)) {
        if (name.startsWith(`story_${info.id}_`)) paths.add(join(storage.previewsDir, name));
      }
    } catch {
      // previews directory unreadable: best effort
    }
    return [...paths];
  }

  private deleteQuietly(path: string): void {
    try {
      this.deps.storage.deleteFile(path);
    } catch (error) {
      this.log(`Datei konnte nicht gelöscht werden: ${this.describe(error, null)}`);
    }
  }

  // ------------------------------------------------------------------ results

  private skipped(channelId: string, reason: ChannelSkipReason): ChannelSyncResult {
    return { channelId, status: 'skipped', skippedReason: reason, newStories: 0, expiredStories: 0, itemErrors: [], skippedStories: 0 };
  }

  /** Record a failed run (API, network or token error): exponential backoff 1m, 2m, 4m … max 30m. Active stories stay untouched. */
  private failed(channelId: string, message: string, newStories: number, expiredStories: number): ChannelSyncResult {
    const failures = (this.backoff.get(channelId)?.failures ?? 0) + 1;
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(failures - 1, 16));
    const nextAttemptAt = this.now().getTime() + delay;
    this.backoff.set(channelId, { failures, nextAttemptAt });
    const error = message.slice(0, MAX_ERROR_LENGTH);
    this.deps.instagram.recordSyncFailure(channelId, this.now().toISOString(), error);
    this.log(`Instagram-Sync von Kanal ${channelId} fehlgeschlagen: ${error}`);
    return {
      channelId,
      status: 'failed',
      newStories,
      expiredStories,
      itemErrors: [],
      skippedStories: 0,
      error,
      retryAt: new Date(nextAttemptAt).toISOString(),
    };
  }

  private describe(error: unknown, token: string | null): string {
    const message = error instanceof Error ? error.message : String(error);
    return sanitizeSecrets(message, token ? [token] : []);
  }
}
