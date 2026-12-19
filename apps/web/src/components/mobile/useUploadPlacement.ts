import { useCallback, useEffect, useRef, useState } from 'react';
import type { Asset, Clip, Timeline } from '@videowand/shared';
import type { PlaybackClock } from '../../hooks/usePlaybackClock';
import type { UploadQueue } from '../../hooks/useUploadQueue';
import { isPortraitAsset, placeAssets, type TrackTarget } from '../../lib/timelineOps';
import { showToast } from '../ui/Toaster';
import type { PlacementTarget } from './MobileLayoutSheet';

/** One multi-file pick: target and playhead are captured when the files are chosen. */
interface UploadBatch {
  id: number;
  target: PlacementTarget;
  /** Playhead at pick time (monitor targets: every file starts searching here, one track further each). */
  at: number;
  /** Wall / sync: the next file queues up behind the previous one. */
  cursor: number;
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
  target: PlacementTarget;
  clock: PlaybackClock;
  commitTimeline: (edit: (current: Timeline) => Timeline) => Timeline;
  onPlaced: (clip: Clip, timeline: Timeline, isFirstOfBatch: boolean) => void;
  onPortraitWall: (clipId: string) => void;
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

function placeOne(timeline: Timeline, batch: UploadBatch, asset: Asset): { timeline: Timeline; clipId: string | null } {
  const isMonitor = typeof batch.target === 'number';
  // Uploads arrive one by one: rotate the track per file like a single multi-asset placeAssets call would.
  const where: TrackTarget | 'sync' =
    typeof batch.target === 'number' ? (((batch.target - 1 + batch.placed.length) % 3) + 1) as 1 | 2 | 3 : batch.target;
  const result = placeAssets(timeline, [asset], where, isMonitor ? batch.at : batch.cursor);
  const clip = result.timeline.clips.find((c) => c.id === result.placedClipIds[0]);
  if (!clip) return { timeline, clipId: null };
  if (!isMonitor) batch.cursor = clip.start + clip.dauer;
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
}: UseUploadPlacementOptions) {
  const pendingRef = useRef<PendingAssign[]>([]);
  const batchSeqRef = useRef(0);
  const [pendingTick, setPendingTick] = useState(0);
  const callbacksRef = useRef({ onPlaced, onPortraitWall });
  callbacksRef.current = { onPlaced, onPortraitWall };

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
      showToast({ id: `mobile-upload-place-${batch.id}`, title: placementToast(batch), durationMs: 3000 });
      callbacksRef.current.onPlaced(clip, next, first);
      if (batch.target === 'alle' && asset.typ === 'bild' && isPortraitAsset(asset)) {
        callbacksRef.current.onPortraitWall(clipId);
      }
    }
  }, [assetById, pendingTick, paused, commitTimeline]);

  const handleUploadFiles = (files: FileList | File[]) => {
    if (paused) return;
    batchSeqRef.current += 1;
    const at = clock.getTime();
    const batch: UploadBatch = { id: batchSeqRef.current, target, at, cursor: at, placed: [], done: false };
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
