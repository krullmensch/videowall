import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Asset, Timeline } from '@videowand/shared';
import type { TimelineEditorHandle } from '../components/TimelineEditor';
import { showToast } from '../components/ui/Toaster';
import {
  collapseSyncGroup,
  placeSmartBatchAsset,
  reconcileSmartBatchState,
  smartPlaceAssets,
  type SmartBatchState,
  type TrackTarget,
} from '../lib/timelineOps';
import { unsupportedFileMessage, type UploadQueue } from './useUploadQueue';

/** One pick into an empty timeline; files are placed as their uploads finish. */
interface UploadBatch {
  id: number;
  /** Files of this pick that can be uploaded at all. */
  fileCount: number;
  smart: SmartBatchState;
  placed: Array<{ target: TrackTarget | 'sync'; typ: Asset['typ'] }>;
  clipIds: string[];
  /** The user filled the timeline first: nothing of this pick is placed any more. */
  dropped: boolean;
  done: boolean;
}

interface PendingAssign {
  assetId: string;
  batch: UploadBatch;
}

export interface UseDesktopUploadPlacementOptions {
  uploadQueue: UploadQueue;
  assets: Asset[];
  beitragId: string | null;
  timeline: Timeline;
  setTimeline: (next: Timeline) => void;
  setSelectedClipIds: (ids: string[]) => void;
  /** Tutorial or read-only: uploads finishing meanwhile wait. */
  paused: boolean;
  editorRef: RefObject<TimelineEditorHandle | null>;
}

function placementTitle(batch: UploadBatch): string {
  if (batch.placed.length !== 1) return `${batch.placed.length} Medien platziert`;
  const { target, typ } = batch.placed[0]!;
  const where = target === 'alle' ? 'Ganze Wand' : `Monitor ${target}`;
  return `${typ === 'video' ? 'Video' : 'Foto'} auf ${where} platziert`;
}

function placeOne(timeline: Timeline, batch: UploadBatch, asset: Asset): { timeline: Timeline; clipIds: string[] } {
  if (batch.fileCount <= 1) {
    const result = smartPlaceAssets(timeline, [asset], 0);
    batch.placed.push({ target: result.chosenTarget, typ: asset.typ });
    return { timeline: result.timeline, clipIds: result.placedClipIds };
  }
  // The user may have trimmed, moved or deleted clips of this pick while the file was uploading.
  batch.smart = reconcileSmartBatchState(timeline, batch.smart, batch.clipIds, 0);
  const result = placeSmartBatchAsset(timeline, batch.smart, asset, batch.fileCount - batch.placed.length);
  batch.smart = result.state;
  batch.placed.push({ target: result.clip.bereich, typ: asset.typ });
  return { timeline: result.timeline, clipIds: [result.clip.id] };
}

/** Desktop uploads into an empty timeline are laid out by format, like in the mobile studio. */
export function useDesktopUploadPlacement(options: UseDesktopUploadPlacementOptions) {
  const { uploadQueue, assets, beitragId, timeline, paused } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  // The ref lets several placements (and toast actions fired later) chain on the current state.
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const pendingRef = useRef<PendingAssign[]>([]);
  const batchSeqRef = useRef(0);
  const [pendingTick, setPendingTick] = useState(0);

  const commitTimeline = useCallback((next: Timeline) => {
    timelineRef.current = next;
    optionsRef.current.setTimeline(next);
  }, []);

  const clearPendingUploads = useCallback(() => {
    pendingRef.current = [];
  }, []);

  // Another draft: its jobs are void. null → id is only the first upload creating the draft.
  const beitragRef = useRef(beitragId);
  useEffect(() => {
    if (beitragRef.current !== null && beitragRef.current !== beitragId) clearPendingUploads();
    beitragRef.current = beitragId;
  }, [beitragId, clearPendingUploads]);

  /** Undoes an automatic 1·2·3 placement down to its Monitor 1 clip. */
  const keepOnlyMonitor1 = useCallback(
    (clipId: string) => {
      const current = timelineRef.current;
      if (optionsRef.current.paused || !current.clips.some((c) => c.id === clipId)) return;
      commitTimeline(collapseSyncGroup(current, clipId));
      optionsRef.current.setSelectedClipIds([clipId]);
    },
    [commitTimeline],
  );

  useEffect(() => {
    if (paused || pendingRef.current.length === 0) return;
    const assetById = new Map(assets.map((a) => [a.id, a]));
    const remaining: PendingAssign[] = [];
    const ready: Array<{ batch: UploadBatch; asset: Asset }> = [];
    for (const job of pendingRef.current) {
      const asset = assetById.get(job.assetId);
      if (asset) ready.push({ batch: job.batch, asset });
      // Drop jobs of finished batches whose asset never arrived (failed / aborted / deleted).
      else if (!job.batch.done) remaining.push(job);
    }
    pendingRef.current = remaining;

    let next = timelineRef.current;
    const touched = new Map<UploadBatch, boolean>();
    for (const { batch, asset } of ready) {
      const isFirst = batch.placed.length === 0;
      if (isFirst && next.clips.length > 0) batch.dropped = true;
      if (batch.dropped) continue;
      const result = placeOne(next, batch, asset);
      next = result.timeline;
      batch.clipIds.push(...result.clipIds);
      touched.set(batch, touched.get(batch) || isFirst);
    }
    if (touched.size === 0) return;
    commitTimeline(next);

    for (const [batch, isNew] of touched) {
      const clips = next.clips.filter((c) => batch.clipIds.includes(c.id));
      const first = clips[0];
      if (!first) continue;
      // Later files of the pick leave the selection and the playhead where the user put them.
      if (isNew) {
        optionsRef.current.setSelectedClipIds(clips.map((c) => c.id));
        optionsRef.current.editorRef.current?.revealTime(first.start);
      }
      const sync = batch.placed[0]?.target === 'sync';
      showToast({
        id: `desktop-upload-place-${batch.id}`,
        title: sync ? 'Hochformat synchron auf allen 3 Monitoren platziert' : placementTitle(batch),
        durationMs: sync ? 9000 : 3000,
        actions: sync ? [{ label: 'Nur Monitor 1', onClick: () => keepOnlyMonitor1(first.id) }] : undefined,
      });
    }
  }, [assets, pendingTick, paused, commitTimeline, keepOnlyMonitor1]);

  const handleUploadFiles = (files: File[]) => {
    let batch: UploadBatch | null = null;
    if (!paused && timelineRef.current.clips.length === 0) {
      batchSeqRef.current += 1;
      batch = {
        id: batchSeqRef.current,
        fileCount: files.filter((file) => unsupportedFileMessage(file) === null).length,
        smart: { cursor: 0, row: null },
        placed: [],
        clipIds: [],
        dropped: false,
        done: false,
      };
    }
    void uploadQueue
      .enqueueFiles(files, {
        onAssetUploaded: (assetId) => {
          if (!batch || !assetId) return;
          pendingRef.current = [...pendingRef.current, { assetId, batch }];
          setPendingTick((t) => t + 1);
        },
      })
      .finally(() => {
        if (!batch) return;
        batch.done = true;
        setPendingTick((t) => t + 1);
      });
  };

  return { handleUploadFiles, clearPendingUploads };
}
