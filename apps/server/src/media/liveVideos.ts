import { createWriteStream, existsSync, lstatSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { buildInterleavedPlaylist, isStoryRenderId, type PlayerStatus } from '@videowand/shared';
import type { AppContext } from '../app.js';

export const LIVE_ID = /^[A-Za-z0-9_-]+$/;
export const LIVE_VERSION = /^[0-9-]+$/;
const FILE_NAME = /^([A-Za-z0-9_-]+)~([0-9-]+)\.mp4$/;
const STALE_UPLOAD_MS = 3_600_000;

export class LiveUploadTooLargeError extends Error {
  statusCode = 413;
}

/** Whether the item may (still) be shown: approved contribution, or an active, visible, unexpired story render. */
export function isLiveEligible(ctx: AppContext, id: string): boolean {
  if (!isStoryRenderId(id)) return ctx.beitraege.findById(id)?.status === 'freigegeben';
  const story = ctx.instagram.findByActiveRenderId(id);
  return story !== null
    && story.status === 'active'
    && Date.parse(story.expiresAt) > ctx.now().getTime()
    && ctx.instagram.findChannelById(story.channelId)?.enabled === true;
}

type LiveFile = { id: string; version: string; path: string; mtimeMs: number };

function scan(ctx: AppContext): LiveFile[] {
  const files: LiveFile[] = [];
  for (const name of readdirSync(ctx.storage.liveVideosDir)) {
    const match = FILE_NAME.exec(name);
    if (!match) continue;
    const path = join(ctx.storage.liveVideosDir, name);
    try {
      const stat = lstatSync(path);
      if (stat.isFile()) files.push({ id: match[1]!, version: match[2]!, path, mtimeMs: stat.mtimeMs });
    } catch {
      /* removed concurrently */
    }
  }
  return files.sort((a, b) => a.mtimeMs - b.mtimeMs);
}

/** The newest copy of every id. */
export function listLiveVideos(ctx: AppContext): Array<{ id: string; version: string }> {
  const versions = new Map(scan(ctx).map((file) => [file.id, file.version]));
  return [...versions].map(([id, version]) => ({ id, version }));
}

export function findLiveVideo(ctx: AppContext, id: string): { path: string; version: string } | null {
  return scan(ctx).filter((file) => file.id === id).pop() ?? null;
}

/**
 * Keeps only copies of the current playlist, the emergency contribution and the running title, as far
 * as they still exist and are not blocked. Never throws: it runs after deletions that already happened.
 */
export function pruneLiveVideos(ctx: AppContext): void {
  try {
    const settings = ctx.instagram.getSettings();
    const playlist = buildInterleavedPlaylist(
      ctx.queue.getPlaylistState().items,
      ctx.instagram.listPlayableStoryRenderIds(ctx.now().toISOString()),
      settings.insertEveryNBeitraege,
      settings.storiesPerSlot,
    );
    const wanted = new Set(playlist);
    const emergency = ctx.einstellungen.get().notfallBeitragId;
    const running = ctx.playerStatus.get()?.currentBeitragId;
    if (emergency) wanted.add(emergency);
    if (running) wanted.add(running);
    for (const file of scan(ctx)) {
      if (!wanted.has(file.id) || !isLiveEligible(ctx, file.id)) ctx.storage.deleteFile(file.path);
    }
    // Temp files of uploads that died with the process.
    for (const name of readdirSync(ctx.storage.liveVideosDir)) {
      if (!name.endsWith('.tmp')) continue;
      const path = join(ctx.storage.liveVideosDir, name);
      if (ctx.now().getTime() - statSync(path).mtimeMs > STALE_UPLOAD_MS) ctx.storage.deleteFile(path);
    }
  } catch (error) {
    ctx.log?.(`Live-Kopien konnten nicht aufgeräumt werden (${error instanceof Error ? error.name : 'Fehler'}).`);
  }
}

/**
 * Streams an upload into a temp file and renames it into place, so readers only ever see complete copies.
 * Returns `false` for an empty body. `id` and `version` must already be validated.
 */
export async function storeLiveVideo(
  ctx: AppContext, id: string, version: string, payload: Readable, maxBytes: number,
): Promise<boolean> {
  const target = ctx.storage.liveVideoPath(id, version);
  const tmp = join(ctx.storage.liveVideosDir, `.upload-${randomUUID()}.tmp`);
  let bytes = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > maxBytes) callback(new LiveUploadTooLargeError('Datei überschreitet das Upload-Limit.'));
      else callback(null, chunk);
    },
  });
  try {
    await pipeline(payload, limit, createWriteStream(tmp));
    if (bytes === 0) return false;
    const older = scan(ctx).filter((file) => file.id === id && file.path !== target);
    renameSync(tmp, target);
    for (const file of older) ctx.storage.deleteFile(file.path);
    return true;
  } finally {
    if (existsSync(tmp)) rmSync(tmp, { force: true });
  }
}

/** The stored heartbeat plus the copy version of the running item. */
export function playerStatusForClient(ctx: AppContext): PlayerStatus | null {
  const status = ctx.playerStatus.get();
  const id = status?.currentBeitragId;
  if (!status || !id || !LIVE_ID.test(id) || !isLiveEligible(ctx, id)) return status;
  return { ...status, liveVideoVersion: findLiveVideo(ctx, id)?.version ?? null };
}

export function isPlayerOnline(ctx: AppContext, status: PlayerStatus | null): boolean {
  return Boolean(status && ctx.now().getTime() - new Date(status.updatedAt).getTime() <= 90_000);
}
