import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AdminArchiveCleanupResult, AdminCleanupResult } from '@videowand/shared';
import type { AppContext } from '../app.js';
import type { BeitragMitAssets } from '../db/beitraegeRepo.js';
import { pruneLiveVideos } from './liveVideos.js';

export const DRAFT_RETENTION_MS = 7 * 86_400_000;
export const REJECTED_RETENTION_MS = 14 * 86_400_000;
export const STALE_UPLOAD_RETENTION_MS = 7 * 86_400_000;

/**
 * Remove expired drafts, media files of aged rejected contributions, and abandoned tus upload files.
 */
export function runCleanup(ctx: AppContext): AdminCleanupResult {
  const nowMs = ctx.now().getTime();
  let deletedDrafts = 0;
  let cleanedRejectedAssets = 0;
  let deletedStaleUploads = 0;
  let freedBytes = 0;

  const removeTrackedFile = (path: string): void => {
    try {
      const st = lstatSync(path);
      const size = st.isFile() ? st.size : 0;
      ctx.storage.deleteFile(path);
      freedBytes += size;
    } catch {
      /* already missing or invalid path */
    }
  };

  const draftCutoffIso = new Date(nowMs - DRAFT_RETENTION_MS).toISOString();
  for (const draft of ctx.beitraege.listOldDrafts(draftCutoffIso)) {
    for (const asset of draft.assets) {
      removeTrackedFile(asset.pfad);
      removeTrackedFile(ctx.storage.videoPreviewPath(asset.id));
      removeTrackedFile(ctx.storage.videoPosterPath(asset.id));
      removeTrackedFile(ctx.storage.videoFilmstripPath(asset.id));
      ctx.videoPreviews.cancelAndDelete(asset.id);
    }
    const preview = ctx.storage.findPreview(draft.id);
    if (preview) removeTrackedFile(preview.path);
    const rendered = ctx.beitraege.getRenderedPath(draft.id);
    if (rendered) removeTrackedFile(rendered);
    if (ctx.beitraege.deleteById(draft.id)) {
      deletedDrafts += 1;
    }
  }

  const rejectedCutoffIso = new Date(nowMs - REJECTED_RETENTION_MS).toISOString();
  for (const item of ctx.beitraege.listOldRejectedWithAssets(rejectedCutoffIso)) {
    for (const asset of item.assets) {
      removeTrackedFile(asset.pfad);
      removeTrackedFile(ctx.storage.videoPreviewPath(asset.id));
      removeTrackedFile(ctx.storage.videoPosterPath(asset.id));
      removeTrackedFile(ctx.storage.videoFilmstripPath(asset.id));
      ctx.videoPreviews.cancelAndDelete(asset.id);
    }
    const preview = ctx.storage.findPreview(item.id);
    if (preview) removeTrackedFile(preview.path);
    const rendered = ctx.beitraege.getRenderedPath(item.id);
    if (rendered) removeTrackedFile(rendered);
    ctx.beitraege.deleteAssetsForBeitrag(item.id);
    ctx.beitraege.setRenderState(item.id, { vorschauBild: null });
    if (rendered) ctx.beitraege.setArchiveState(item.id, { renderedPfad: null });
    cleanedRejectedAssets += 1;
  }

  const uploadCutoffMs = nowMs - STALE_UPLOAD_RETENTION_MS;
  for (const entry of readdirSync(ctx.storage.uploadsDir, { withFileTypes: true })) {
    if (entry.isDirectory() || entry.isSymbolicLink() || !entry.isFile()) continue;
    const entryPath = join(ctx.storage.uploadsDir, entry.name);
    try {
      const st = lstatSync(entryPath);
      if (!st.isFile() || st.mtimeMs >= uploadCutoffMs) continue;
      ctx.storage.deleteFile(entryPath);
      freedBytes += st.size;
      deletedStaleUploads += 1;
    } catch {
      /* ignore entries removed concurrently or rejected by storage containment */
    }
  }

  pruneLiveVideos(ctx);

  return {
    deletedDrafts,
    cleanedRejectedAssets,
    deletedStaleUploads,
    freedBytes,
  };
}

/**
 * Immediately and permanently delete all archived and rejected contributions from the server
 * (DB rows, media, previews, rendered files). Already exported archive folders under
 * `ctx.archiveRoot` are never touched.
 */
export function purgeArchivedAndRejected(ctx: AppContext): AdminArchiveCleanupResult {
  let deletedArchived = 0;
  let deletedRejected = 0;
  let deletedFiles = 0;
  let freedBytes = 0;

  const removeTrackedFile = (path: string): void => {
    try {
      const st = lstatSync(path);
      const size = st.isFile() ? st.size : 0;
      ctx.storage.deleteFile(path);
      deletedFiles += 1;
      freedBytes += size;
    } catch {
      /* already missing or invalid path */
    }
  };

  const purge = (item: BeitragMitAssets): boolean => {
    ctx.queue.remove(item.id);
    if (ctx.einstellungen.get().notfallBeitragId === item.id) ctx.einstellungen.update({ notfallBeitragId: null });
    for (const asset of item.assets) {
      removeTrackedFile(asset.pfad);
      removeTrackedFile(ctx.storage.videoPreviewPath(asset.id));
      removeTrackedFile(ctx.storage.videoPosterPath(asset.id));
      removeTrackedFile(ctx.storage.videoFilmstripPath(asset.id));
      ctx.videoPreviews.cancelAndDelete(asset.id);
    }
    const preview = ctx.storage.findPreview(item.id);
    if (preview) removeTrackedFile(preview.path);
    const rendered = ctx.beitraege.getRenderedPath(item.id);
    if (rendered) removeTrackedFile(rendered);
    return ctx.beitraege.deleteById(item.id);
  };

  const archived = ctx.beitraege.listByStatus('archiviert');
  const rejected = ctx.beitraege.listByStatus('abgelehnt');
  for (const item of archived) if (purge(item)) deletedArchived += 1;
  for (const item of rejected) if (purge(item)) deletedRejected += 1;

  pruneLiveVideos(ctx);

  return { deletedArchived, deletedRejected, deletedFiles, freedBytes };
}
