import { useCallback, useEffect, useRef, useState } from 'react';
import type { Asset, Clip, Timeline } from '@videowand/shared';
import type { PlaybackClock } from '../../hooks/usePlaybackClock';
import { unsupportedFileMessage, type UploadQueue } from '../../hooks/useUploadQueue';
import {
  batchCursor,
  isPortraitOnWallCropped,
  placeAssets,
  placeSmartBatchAsset,
  reconcileSmartBatchState,
  smartPlaceAssets,
  type SmartBatchState,
  type TrackTarget,
} from '../../lib/timelineOps';
import { showToast } from '../ui/Toaster';
import type { PlacementTarget } from './MobileLayoutSheet';

/** One multi-file pick: target and playhead are captured when the files are chosen. */
interface UploadBatch {
  id: number;
  /** null: the user chose no target, the layout follows the format of the media. */
  target: PlacementTarget | null;
  /** Files of this pick that can be uploaded at all. */
  fileCount: number;
  /** Automatic layout of a multi-file pick; files are placed as their uploads finish. */
  smart: SmartBatchState;
  /** Playhead at pick time; monitor targets search from here, wall / sync queue behind `clipIds`. */
  at: number;
  /** Every clip placed by this batch so far (some may be edited or gone by now). */
  clipIds: string[];
  placed: Array<{ target: TrackTarget | 'sync'; typ: Asset['typ'] }>;
  done: boolean;
}

interface PendingAssign {
  assetId: string;
  batch: UploadBatch;
}

export interface UseUploadPlacementOptions {
  uploadQueue: UploadQueue;
  assetById: ReadonlyMap<string, Asset>;
  /** Tutorial: uploads finishing meanwhile are placed once it ends. */
  paused: boolean;
  /** The target the user chose, or null for automatic placement by format. */
  target: PlacementTarget | null;
  clock: PlaybackClock;
  commitTimeline: (edit: (current: Timeline) => Timeline) => Timeline;
  onPlaced: (clip: Clip, timeline: Timeline, isFirstOfBatch: boolean) => void;
  onPortraitWall: (clipId: string) => void;
  /** A single portrait was automatically put on 1·2·3 (instead of the plain placement toast). */
  onAutoSync: (clipId: string) => void;
}

function placementToast(batch: UploadBatch): string {
  const count = batch.placed.length;
  if (count !== 1) return `${count} Medien platziert`;
  const first = batch.placed[0]!;
  const noun = first.typ === 'video' ? 'Video' : 'Foto';
  const where =
    first.target === 'alle' ? 'Ganze Wand' : first.target === 'sync' ? 'Monitor 1·2·3' : `Monitor ${first.target}`;
  return `${noun} auf ${where} platziert`;
}

function placeOneSmart(
  timeline: Timeline,
  batch: UploadBatch,
  asset: Asset,
): { timeline: Timeline; clipId: string | null } {
  if (batch.fileCount <= 1) {
    const result = smartPlaceAssets(timeline, [asset], batch.at);
    batch.clipIds.push(...result.placedClipIds);
    batch.placed.push({ target: result.chosenTarget, typ: asset.typ });
    return { timeline: result.timeline, clipId: result.placedClipIds[0] ?? null };
  }
  const state = reconcileSmartBatchState(timeline, batch.smart, batch.clipIds, batch.at);
  const result = placeSmartBatchAsset(timeline, state, asset, batch.fileCount - batch.placed.length);
  batch.smart = result.state;
  batch.clipIds.push(result.clip.id);
  batch.placed.push({ target: result.clip.bereich, typ: asset.typ });
  return { timeline: result.timeline, clipId: result.clip.id };
}

function placeOne(timeline: Timeline, batch: UploadBatch, asset: Asset): { timeline: Timeline; clipId: string | null } {
  if (batch.target === null) return placeOneSmart(timeline, batch, asset);
  const isMonitor = typeof batch.target === 'number';
  // Uploads arrive one by one: rotate the track per file like a single multi-asset placeAssets call would.
  const where: TrackTarget | 'sync' =
    typeof batch.target === 'number' ? (((batch.target - 1 + batch.placed.length) % 3) + 1) as 1 | 2 | 3 : batch.target;
  const at = isMonitor ? batch.at : batchCursor(timeline, batch.clipIds, batch.at);
  const result = placeAssets(timeline, [asset], where, at);
  const clip = result.timeline.clips.find((c) => c.id === result.placedClipIds[0]);
  if (!clip) return { timeline, clipId: null };
  batch.clipIds.push(...result.placedClipIds);
  batch.placed.push({ target: where, typ: asset.typ });
  return { timeline: result.timeline, clipId: clip.id };
}

/** Auto-places freshly uploaded files at the playhead (captured at pick time) on the chosen track. */
export function useUploadPlacement({
  uploadQueue,
  assetById,
  paused,
  target,
  clock,
  commitTimeline,
  onPlaced,
  onPortraitWall,
  onAutoSync,
}: UseUploadPlacementOptions) {
  const pendingRef = useRef<PendingAssign[]>([]);
  const batchSeqRef = useRef(0);
  const [pendingTick, setPendingTick] = useState(0);
  const callbacksRef = useRef({ onPlaced, onPortraitWall, onAutoSync });
  callbacksRef.current = { onPlaced, onPortraitWall, onAutoSync };

  useEffect(() => {
    if (paused || pendingRef.current.length === 0) return;
    const remaining: PendingAssign[] = [];
    const ready: Array<{ batch: UploadBatch; asset: Asset }> = [];
    for (const job of pendingRef.current) {
      const asset = assetById.get(job.assetId);
      if (asset) ready.push({ batch: job.batch, asset });
      // Drop jobs of finished batches whose asset never arrived (failed / aborted / deleted).
      else if (!job.batch.done) remaining.push(job);
    }
    pendingRef.current = remaining;
    if (ready.length === 0) return;

    const placed: Array<{ clipId: string; batch: UploadBatch; asset: Asset; first: boolean }> = [];
    const next = commitTimeline((current) => {
      let timeline = current;
      for (const { batch, asset } of ready) {
        const first = batch.placed.length === 0;
        const result = placeOne(timeline, batch, asset);
        timeline = result.timeline;
        if (result.clipId) placed.push({ clipId: result.clipId, batch, asset, first });
      }
      return timeline;
    });

    for (const { clipId, batch, asset, first } of placed) {
      const clip = next.clips.find((c) => c.id === clipId);
      if (!clip) continue;
      const autoSync = batch.target === null && batch.placed[0]?.target === 'sync';
      if (!autoSync) {
        showToast({ id: `mobile-upload-place-${batch.id}`, title: placementToast(batch), durationMs: 3000 });
      }
      callbacksRef.current.onPlaced(clip, next, first);
      if (autoSync) callbacksRef.current.onAutoSync(clipId);
      else if (isPortraitOnWallCropped(clip, asset)) callbacksRef.current.onPortraitWall(clipId);
    }
  }, [assetById, pendingTick, paused, commitTimeline]);

  const handleUploadFiles = (files: FileList | File[]) => {
    if (paused) return;
    batchSeqRef.current += 1;
    const at = clock.getTime();
    const batch: UploadBatch = {
      id: batchSeqRef.current,
      target,
      fileCount: Array.from(files).filter((file) => unsupportedFileMessage(file) === null).length,
      smart: { cursor: at, row: null },
      at,
      clipIds: [],
      placed: [],
      done: false,
    };
    void uploadQueue
      .enqueueFiles(files, {
        onAssetUploaded: (assetId) => {
          if (!assetId) return;
          pendingRef.current = [...pendingRef.current, { assetId, batch }];
          setPendingTick((t) => t + 1);
        },
      })
      .finally(() => {
        batch.done = true;
        setPendingTick((t) => t + 1);
      });
  };

  const clearPendingUploads = useCallback(() => {
    pendingRef.current = [];
  }, []);

  return { handleUploadFiles, clearPendingUploads };
}
