import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useNavigate } from 'react-router-dom';
import { PauseSolid, PlaySolid } from 'iconoir-react';
import {
  computeTimelineDuration,
  type Asset,
  type Clip,
  type Timeline,
  type Versatz,
} from '@videowand/shared';
import type { StudioController } from '../../hooks/useStudioController';
import type { UploadQueue } from '../../hooks/useUploadQueue';
import {
  useClockPlaying,
  useClockTime,
  usePlaybackClock,
  type PlaybackClock,
} from '../../hooks/usePlaybackClock';
import {
  applySameAssetToAllThree,
  assignAssetToFullWall,
  assignAssetToMonitor,
  assignAssetsToMonitors,
  clearAllSceneClips,
  clearSceneSlot,
  createEmptyScene,
  deleteScene,
  findActiveSceneIndex,
  getSceneBounds,
  isMobileSceneCompatible,
  isSceneEmpty,
  pruneDeletedAssetFromScenes,
  reorderScene,
  sceneClips,
  scenesToTimeline,
  setSceneDuration,
  switchSceneMode,
  timelineToScenes,
  updateAllSceneClips,
  updateSceneClip,
  type MobileScene,
  type MonitorSlot,
} from '../../lib/mobileScenes';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { showToast } from '../ui/Toaster';
import { WallPreviewCanvas, type WallPreviewCanvasHandle } from '../WallPreviewCanvas';
import { MobileBottomSheet } from './MobileBottomSheet';
import { useMobileStudioChrome } from './MobileChromeContext';
import { MobileEditSheet } from './MobileEditSheet';
import { MobileLayoutSheet } from './MobileLayoutSheet';
import { MobileMediaSheet } from './MobileMediaSheet';
import { MobileMiniWallStrip } from './MobileMiniWallStrip';
import { MobileSceneStrip } from './MobileSceneStrip';
import { MobileSubmitSheet, type MobileSubmitSheetProps } from './MobileSubmitSheet';
import { MobileToolDock } from './MobileToolDock';
import { MobileTopBar, formatClockDuration } from './MobileTopBar';
import { MobileWallStage } from './MobileWallStage';
import { createMobileTutorialDemo } from '../../tutorial/demo';
import { MOBILE_TUTORIAL_STEPS } from '../../tutorial/steps';
import { TutorialTour } from '../../tutorial/TutorialTour';

export interface MobileTutorialController {
  active: boolean;
  stepIndex: number;
  start: () => void;
  setStepIndex: (index: number) => void;
  finish: () => void;
  skip: () => void;
}

export interface MobileStudioProps {
  controller: StudioController;
  uploadQueue: UploadQueue;
  /** Omitted on the status page, where the tutorial is never enabled or shown. */
  tutorial?: MobileTutorialController;
  isStatusPageDraft?: boolean;
  privateLink?: string;
  onCopyLink?: () => void;
  onWithdraw?: () => void;
  onSubmitted?: () => void | Promise<void>;
}

type Focus = MonitorSlot | 'all';
type SheetId = 'media' | 'layout' | 'edit' | 'submit' | 'help';
type FieldErrors = MobileSubmitSheetProps['fieldErrors'];

interface UploadBatch {
  id: number;
  /** Cursor: scene / slot of the most recent placement (moves forward when a scene spills over). */
  sceneId: string;
  slot: MonitorSlot | 'alle';
  placed: Array<{ slot: MonitorSlot | 'alle'; typ: Asset['typ'] }>;
  done: boolean;
}

interface PendingAssign {
  assetId: string;
  batch: UploadBatch;
}

interface UndoEntry {
  scenes: MobileScene[];
  activeSceneId: string;
  focus: Focus;
  label: string;
}

interface SceneState {
  scenes: MobileScene[];
  compatible: boolean;
}

const EMPTY_TIMELINE: Timeline = { version: 1, clips: [] };
const UNDO_TIMEOUT_MS = 6000;
const ALLE_LOCK_MESSAGE = 'Aktive Szene nutzt Ganze Wand – Modus unter Layout wechseln';
const INCOMPATIBLE_NOTICE =
  'Dieser Entwurf nutzt komplexe Desktop-Spuren. Vorschau und Einreichen sind hier möglich — zum Bearbeiten der Timeline bitte am Desktop öffnen.';

function deriveSceneState(timeline: Timeline): SceneState {
  const compatible = isMobileSceneCompatible(timeline);
  const derived = compatible ? timelineToScenes(timeline) : [];
  return { scenes: derived.length > 0 ? derived : [createEmptyScene('monitors')], compatible };
}

function defaultFocus(scene: MobileScene | undefined): Focus {
  return scene?.mode === 'alle' ? 'all' : 1;
}

function sameClips(a: Clip[], b: Clip[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b);
}

function placementToast(batch: UploadBatch): string {
  const count = batch.placed.length;
  if (count === 1) {
    const first = batch.placed[0]!;
    const noun = first.typ === 'video' ? 'Video' : 'Foto';
    const where = first.slot === 'alle' ? 'Ganze Wand' : `Monitor ${first.slot}`;
    return `${noun} auf ${where} platziert`;
  }
  return batch.placed.every((p) => p.slot === 'alle')
    ? `${count} Medien auf der Wand platziert`
    : `${count} Medien auf Monitoren platziert`;
}

function showAlleLockToast() {
  showToast({ id: 'mobile-alle-lock', title: ALLE_LOCK_MESSAGE, durationMs: 3500 });
}

/** Phone studio: scene-based editor on top of the shared studio controller. */
export function MobileStudio({
  controller,
  uploadQueue,
  isStatusPageDraft = false,
  privateLink,
  onCopyLink,
  onWithdraw,
  onSubmitted,
  tutorial,
}: MobileStudioProps) {
  const navigate = useNavigate();
  const { setTimeline } = controller;
  const [initial] = useState(() => deriveSceneState(controller.timeline));
  const [scenes, setScenes] = useState<MobileScene[]>(initial.scenes);
  const [isCompatible, setIsCompatible] = useState(initial.compatible);
  const scenesRef = useRef(scenes);
  const [activeSceneId, setActiveSceneId] = useState<string>(initial.scenes[0]!.id);
  const activeSceneIdRef = useRef(activeSceneId);
  activeSceneIdRef.current = activeSceneId;

  const [focus, setFocus] = useState<Focus>(() => defaultFocus(initial.scenes[0]));
  const focusRef = useRef<Focus>(focus);
  focusRef.current = focus;
  const [lastMonitorSlot, setLastMonitorSlot] = useState<MonitorSlot>(1);
  const lastMonitorSlotRef = useRef<MonitorSlot>(1);
  /** True while focus is `'all'` only because the active scene spans the whole wall. */
  const autoAllRef = useRef(initial.scenes[0]?.mode === 'alle');
  /** Empty scene the user explicitly selected; paused clock sync must not move away from it. */
  const pinnedEmptySceneIdRef = useRef<string | null>(null);

  const [panMode, setPanMode] = useState(false);
  const [activeSheet, setActiveSheet] = useState<SheetId | null>(null);

  const tourActive = Boolean(tutorial?.active);
  const tourStepIndex = tutorial?.stepIndex ?? 0;
  const shownIsCompatible = tourActive ? true : isCompatible;
  const shownActiveSheet = tourActive ? null : activeSheet;

  // Place mobile toasts below TopBar + MiniWallStrip when closed, and at the top backdrop when a sheet is open.
  const toasterTop =
    shownActiveSheet !== null
      ? 'calc(env(safe-area-inset-top, 0px) + 0.5rem)'
      : shownIsCompatible
        ? 'calc(env(safe-area-inset-top, 0px) + 6.5rem)'
        : 'calc(env(safe-area-inset-top, 0px) + 3.5rem)';
  useMobileStudioChrome(true, toasterTop);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [undoEntry, setUndoEntry] = useState<UndoEntry | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const controllerTimelineRef = useRef(controller.timeline);
  controllerTimelineRef.current = controller.timeline;

  const setFocusTracked = useCallback((next: Focus, auto = false) => {
    focusRef.current = next;
    setFocus(next);
    autoAllRef.current = next === 'all' && auto;
    if (next !== 'all') {
      lastMonitorSlotRef.current = next;
      setLastMonitorSlot(next);
    }
  }, []);

  /** Focus that fits a newly active scene: `'alle'` scenes lock to the wall, otherwise restore the last monitor. */
  const applyFocusForScene = useCallback(
    (scene: MobileScene | undefined) => {
      if (!scene) return;
      if (scene.mode === 'alle') {
        if (focusRef.current !== 'all' || !autoAllRef.current) setFocusTracked('all', true);
        return;
      }
      if (focusRef.current === 'all' && autoAllRef.current) setFocusTracked(lastMonitorSlotRef.current);
    },
    [setFocusTracked],
  );

  const clearUndo = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setUndoEntry(null);
  }, []);

  useEffect(
    () => () => {
      if (undoTimerRef.current !== null) clearTimeout(undoTimerRef.current);
    },
    [],
  );

  const applySceneState = useCallback(
    (state: SceneState) => {
      scenesRef.current = state.scenes;
      setScenes(state.scenes);
      setIsCompatible(state.compatible);
      const first = state.scenes[0]!;
      activeSceneIdRef.current = first.id;
      setActiveSceneId(first.id);
      pinnedEmptySceneIdRef.current = null;
      lastMonitorSlotRef.current = 1;
      setLastMonitorSlot(1);
      setFocusTracked(defaultFocus(first), first.mode === 'alle');
      setPanMode(false);
      clearUndo();
    },
    [clearUndo, setFocusTracked],
  );

  // Re-derive scenes once a draft finishes loading/recovering (never on ensureBeitrag/reloadBeitrag).
  const prevLoadingRef = useRef(controller.loadingDraft);
  useEffect(() => {
    if (prevLoadingRef.current && !controller.loadingDraft) {
      applySceneState(deriveSceneState(controllerTimelineRef.current));
    }
    prevLoadingRef.current = controller.loadingDraft;
  }, [controller.loadingDraft, applySceneState]);

  const sceneTimeline = useMemo(() => scenesToTimeline(scenes), [scenes]);
  const { bounds, totalDuration: sceneTotal } = useMemo(() => getSceneBounds(scenes), [scenes]);
  const totalDuration = isCompatible ? sceneTotal : computeTimelineDuration(controller.timeline);

  // --- playback clock ----------------------------------------------------------------------------
  const canvasHandleRef = useRef<WallPreviewCanvasHandle | null>(null);
  const onBeforePlay = useCallback(() => {
    void canvasHandleRef.current?.unlockPlayback();
  }, []);
  const clock = usePlaybackClock(totalDuration, { onBeforePlay });

  // --- tutorial demo -------------------------------------------------------------------------------
  const demo = useMemo(
    () => (tourActive ? createMobileTutorialDemo(controller.bezelPx) : null),
    [tourActive, controller.bezelPx],
  );
  const demoHasClip = Boolean(demo) && tourStepIndex >= 1;
  // Isolated clock: the real clock (and its scene-following listener) stays untouched during the tour.
  const demoClock = usePlaybackClock(demoHasClip ? demo!.fullWallTotalDuration : 0, { onBeforePlay });

  useEffect(() => {
    if (!tourActive) return;
    clock.pause();
    setPanMode(false);
    setActiveSheet(null);
  }, [tourActive, clock]);

  const demoPlayingRef = useRef(false);
  useEffect(
    () =>
      demoClock.subscribePlaying(() => {
        if (!demoClock.getPlaying() && demoClock.getTime() < demoClock.getTotal()) {
          demoPlayingRef.current = false;
        }
      }),
    [demoClock],
  );
  useEffect(() => {
    if (!tourActive || !demo || !demoHasClip || tourStepIndex < 2) {
      demoPlayingRef.current = false;
      demoClock.rewind();
      return;
    }
    if (!demoPlayingRef.current) {
      demoPlayingRef.current = true;
      demoClock.setTotal(demo.fullWallTotalDuration);
      if (demoClock.getTime() <= 0 || demoClock.getTime() >= demo.fullWallTotalDuration) {
        demoClock.rewind();
      }
      demoClock.play();
    }
  }, [tourActive, demo, demoHasClip, tourStepIndex, demoClock]);

  // Follow the clock through scenes (also while paused, e.g. scrubbing) without per-tick re-renders.
  useEffect(
    () =>
      clock.subscribeTime(() => {
        if (pinnedEmptySceneIdRef.current) return;
        const list = scenesRef.current;
        const idx = findActiveSceneIndex(list, clock.getTime());
        const scene = list[idx];
        if (!scene || scene.id === activeSceneIdRef.current) return;
        activeSceneIdRef.current = scene.id;
        setActiveSceneId(scene.id);
        setPanMode(false);
        applyFocusForScene(scene);
      }),
    [clock, applyFocusForScene],
  );

  // Starting playback releases a pinned empty scene.
  useEffect(
    () =>
      clock.subscribePlaying(() => {
        if (clock.getPlaying()) pinnedEmptySceneIdRef.current = null;
      }),
    [clock],
  );

  const activeIndex = Math.max(
    0,
    scenes.findIndex((s) => s.id === activeSceneId),
  );
  const activeScene: MobileScene | null = scenes[activeIndex] ?? null;

  useEffect(() => {
    if (scenes.length > 0 && !scenes.some((s) => s.id === activeSceneId)) {
      activeSceneIdRef.current = scenes[0]!.id;
      setActiveSceneId(scenes[0]!.id);
    }
  }, [scenes, activeSceneId]);

  // Full-wall scenes always show the whole wall, whatever path made them active.
  useEffect(() => {
    if (activeScene?.mode === 'alle' && focus !== 'all') setFocusTracked('all', true);
  }, [activeScene?.mode, focus, setFocusTracked]);

  const assetById = useMemo(() => new Map(controller.assets.map((a) => [a.id, a])), [controller.assets]);

  /** Slot targeted by Medien / Bearbeiten in a monitors scene (Gesamt view keeps the last monitor). */
  const targetSlot: MonitorSlot = focus === 'all' ? lastMonitorSlot : focus;
  const targetsFullWall = activeScene?.mode === 'alle';

  const activeClip: Clip | null = !activeScene
    ? null
    : activeScene.mode === 'alle'
      ? activeScene.clip
      : (activeScene.clips[targetSlot] ?? null);
  const activeAsset: Asset | null = activeClip ? (assetById.get(activeClip.assetId) ?? null) : null;
  const sceneSourceAsset: Asset | null =
    activeAsset ??
    (activeScene ? (sceneClips(activeScene).map((c) => assetById.get(c.assetId)).find(Boolean) ?? null) : null);

  const targetLabel = targetsFullWall ? 'Ganze Wand' : `Monitor ${targetSlot}`;
  const activeSlotLabel = targetLabel;

  // --- mutations --------------------------------------------------------------------------------------
  const applySceneMutation = useCallback(
    (fn: (prev: MobileScene[]) => MobileScene[]): MobileScene[] => {
      const prev = scenesRef.current;
      const next = fn(prev);
      if (next === prev) return prev;
      scenesRef.current = next;
      setScenes(next);
      // Keep an emptied active scene selected even if the clock total shrinks underneath it.
      const activeId = activeSceneIdRef.current;
      const active = next.find((s) => s.id === activeId);
      if (active && isSceneEmpty(active)) pinnedEmptySceneIdRef.current = activeId;
      else if (pinnedEmptySceneIdRef.current === activeId) pinnedEmptySceneIdRef.current = null;
      const prevTimeline = scenesToTimeline(prev);
      const nextTimeline = scenesToTimeline(next);
      if (!sameClips(prevTimeline.clips, nextTimeline.clips)) setTimeline(nextTimeline);
      return next;
    },
    [setTimeline],
  );

  const seekToScene = useCallback(
    (sceneId: string, list: MobileScene[]) => {
      const { bounds: b, totalDuration: total } = getSceneBounds(list);
      const found = b.find((x) => x.id === sceneId);
      if (!found) return;
      clock.setTotal(total);
      clock.seek(found.start);
    },
    [clock],
  );

  /** Activates a scene; empty scenes pause playback and stay pinned until play / scrub. */
  const activateScene = (sceneId: string, list: MobileScene[]) => {
    const scene = list.find((s) => s.id === sceneId);
    if (!scene) return;
    if (isSceneEmpty(scene)) {
      clock.pause();
      pinnedEmptySceneIdRef.current = sceneId;
    } else {
      pinnedEmptySceneIdRef.current = null;
    }
    activeSceneIdRef.current = sceneId;
    setActiveSceneId(sceneId);
    setPanMode(false);
    applyFocusForScene(scene);
    seekToScene(sceneId, list);
  };

  const captureUndo = (label: string) => {
    const snapshot: UndoEntry = {
      scenes: scenesRef.current,
      activeSceneId: activeSceneIdRef.current,
      focus: focusRef.current,
      label,
    };
    if (undoTimerRef.current !== null) clearTimeout(undoTimerRef.current);
    setUndoEntry(snapshot);
    undoTimerRef.current = setTimeout(() => {
      undoTimerRef.current = null;
      setUndoEntry(null);
    }, UNDO_TIMEOUT_MS);
  };

  const handleUndo = () => {
    if (tourActive) return;
    const entry = undoEntry;
    clearUndo();
    if (!entry) return;
    const restored = applySceneMutation(() => entry.scenes);
    const target = restored.find((s) => s.id === entry.activeSceneId) ?? restored[0];
    if (!target) return;
    activateScene(target.id, restored);
    setFocusTracked(target.mode === 'alle' ? 'all' : entry.focus, target.mode === 'alle');
  };

  const handleSelectScene = (sceneId: string) => {
    if (tourActive) return;
    activateScene(sceneId, scenesRef.current);
  };

  const handleAddScene = () => {
    if (tourActive) return;
    const scene = createEmptyScene('monitors');
    const next = applySceneMutation((prev) => [...prev, scene]);
    activateScene(scene.id, next);
  };

  const handleRequestFocus = (next: Focus) => {
    if (tourActive) return;
    if (activeScene?.mode === 'alle') {
      if (next !== 'all') showAlleLockToast();
      else if (focusRef.current !== 'all') setFocusTracked('all', true);
      return;
    }
    setFocusTracked(next);
  };

  const handleUserScrub = useCallback(() => {
    if (tourActive) return;
    pinnedEmptySceneIdRef.current = null;
  }, [tourActive]);

  const handleSelectAsset = (asset: Asset) => {
    if (tourActive) return;
    if (!activeScene) return;
    const sceneId = activeScene.id;
    let next: MobileScene[];
    if (activeScene.mode === 'alle') {
      if (activeScene.clip) captureUndo('Medium auf der Wand ersetzt');
      next = applySceneMutation((prev) => assignAssetToFullWall(prev, sceneId, asset));
      setFocusTracked('all', true);
    } else {
      const slot = targetSlot;
      if (activeScene.clips[slot]) captureUndo(`Monitor ${slot} ersetzt`);
      next = applySceneMutation((prev) => assignAssetToMonitor(prev, sceneId, slot, asset));
      if (focusRef.current === 'all') setFocusTracked(slot);
    }
    pinnedEmptySceneIdRef.current = null;
    seekToScene(sceneId, next);
  };

  // Auto-place freshly uploaded files, distributing a multi-file pick across free monitor slots.
  const pendingAssignRef = useRef<PendingAssign[]>([]);
  const batchSeqRef = useRef(0);
  const [pendingTick, setPendingTick] = useState(0);

  const placeUploadedAsset = useCallback(
    (batch: UploadBatch, asset: Asset) => {
      const scene = scenesRef.current.find((s) => s.id === batch.sceneId);
      if (!scene) return;
      // A snapshot taken before this placement would silently drop the new clip on undo.
      clearUndo();
      if (batch.slot === 'alle') {
        if (isSceneEmpty(scene)) {
          applySceneMutation((prev) => assignAssetToFullWall(prev, scene.id, asset));
        } else {
          const extra = createEmptyScene('alle');
          applySceneMutation((prev) => {
            const idx = prev.findIndex((s) => s.id === scene.id);
            const withScene = [...prev];
            withScene.splice(idx + 1, 0, extra);
            return assignAssetToFullWall(withScene, extra.id, asset);
          });
          batch.sceneId = extra.id;
        }
        batch.placed.push({ slot: 'alle', typ: asset.typ });
      } else {
        const result = assignAssetsToMonitors(scenesRef.current, batch.sceneId, batch.slot, [asset]);
        const placement = result.placements[0];
        if (!placement) return;
        applySceneMutation(() => result.scenes);
        batch.sceneId = placement.sceneId;
        batch.slot = placement.slot;
        batch.placed.push({ slot: placement.slot, typ: asset.typ });
      }
      showToast({ id: `mobile-upload-place-${batch.id}`, title: placementToast(batch), durationMs: 3000 });
    },
    [applySceneMutation, clearUndo],
  );

  useEffect(() => {
    if (tourActive || pendingAssignRef.current.length === 0) return;
    const remaining: PendingAssign[] = [];
    for (const job of pendingAssignRef.current) {
      const asset = assetById.get(job.assetId);
      if (!asset) {
        // Drop jobs of finished batches whose asset never arrived (failed / aborted / deleted).
        if (!job.batch.done) remaining.push(job);
        continue;
      }
      placeUploadedAsset(job.batch, asset);
    }
    pendingAssignRef.current = remaining;
  }, [assetById, pendingTick, placeUploadedAsset, tourActive]);

  const handleUploadFiles = (files: FileList | File[]) => {
    if (tourActive) return;
    if (!activeScene) return;
    batchSeqRef.current += 1;
    const batch: UploadBatch = {
      id: batchSeqRef.current,
      sceneId: activeScene.id,
      slot: targetsFullWall ? 'alle' : targetSlot,
      placed: [],
      done: false,
    };
    void uploadQueue
      .enqueueFiles(files, {
        onAssetUploaded: (assetId) => {
          if (!assetId) return;
          pendingAssignRef.current = [...pendingAssignRef.current, { assetId, batch }];
          setPendingTick((t) => t + 1);
        },
      })
      .finally(() => {
        batch.done = true;
        setPendingTick((t) => t + 1);
      });
  };

  const handleDeleteAsset = async (assetId: string): Promise<boolean> => {
    if (tourActive) return false;
    clearUndo();
    const snapshot = scenesRef.current;
    const pruned = pruneDeletedAssetFromScenes(snapshot, assetId).scenes;
    const nextScenes = pruned.length > 0 ? pruned : [createEmptyScene('monitors')];
    scenesRef.current = nextScenes;
    setScenes(nextScenes);
    const ok = await controller.deleteAssetWithPrune(assetId);
    if (!ok) {
      scenesRef.current = snapshot;
      setScenes(snapshot);
      showToast({ title: 'Datei konnte nicht gelöscht werden.' });
      return false;
    }
    // Re-read: an upload may have auto-assigned a clip while the delete was in flight.
    setTimeline(scenesToTimeline(scenesRef.current));
    return true;
  };

  const handleUpdateVersatz = (clipId: string, versatz: Versatz) => {
    if (tourActive) return;
    if (!activeScene) return;
    const sceneId = activeScene.id;
    applySceneMutation((prev) => updateSceneClip(prev, sceneId, clipId, { versatz }));
  };

  // --- layout sheet ------------------------------------------------------------------------------------
  const handleMonitorsMode = () => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    const wasAlle = activeScene.mode === 'alle';
    applySceneMutation((prev) => switchSceneMode(prev, sceneId, 'monitors'));
    // A former wall clip lands on Monitor 1: show it there instead of an empty monitor.
    if (wasAlle) setFocusTracked(1);
    else if (focusRef.current === 'all') setFocusTracked(lastMonitorSlotRef.current);
  };

  const handleFullWallMode = (preferredSlot?: MonitorSlot) => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    if (activeScene.mode === 'monitors' && sceneClips(activeScene).length > 1) {
      captureUndo('Layout auf Ganze Wand geändert');
    }
    applySceneMutation((prev) => switchSceneMode(prev, sceneId, 'alle', preferredSlot));
    setFocusTracked('all', true);
  };

  const handleSameToAllThree = (asset?: Asset) => {
    if (!activeScene) return;
    const targetAsset = asset ?? sceneSourceAsset;
    if (!targetAsset) return;
    const sceneId = activeScene.id;
    if (sceneClips(activeScene).some((c) => c.assetId !== targetAsset.id)) {
      captureUndo('Alle 3 Monitore überschrieben');
    }
    applySceneMutation((prev) => applySameAssetToAllThree(prev, sceneId, targetAsset));
    if (focusRef.current === 'all' && autoAllRef.current) setFocusTracked(lastMonitorSlotRef.current);
  };

  const handleToggleGesamt = () => {
    if (tourActive) return;
    if (activeScene?.mode === 'alle') return;
    setFocusTracked(focusRef.current === 'all' ? lastMonitorSlotRef.current : 'all');
  };

  // --- edit sheet ----------------------------------------------------------------------------------------
  const handleSceneDuration = (dauer: number) => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    applySceneMutation((prev) => setSceneDuration(prev, sceneId, dauer));
  };

  const handleUpdateClip = (clipId: string, patch: Partial<Clip>, asset?: Asset) => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    applySceneMutation((prev) => updateSceneClip(prev, sceneId, clipId, patch, asset));
  };

  const handleUpdateAllClips = (getPatch: (clip: Clip) => Partial<Clip>) => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    applySceneMutation((prev) => updateAllSceneClips(prev, sceneId, getPatch, assetById));
  };

  const handleMoveScene = (dir: -1 | 1) => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    const next = applySceneMutation((prev) => {
      const from = prev.findIndex((s) => s.id === sceneId);
      return reorderScene(prev, from, from + dir);
    });
    seekToScene(sceneId, next);
  };

  const handleClearSlot = () => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    const slot: MonitorSlot | 'alle' = activeScene.mode === 'alle' ? 'alle' : targetSlot;
    captureUndo(slot === 'alle' ? 'Wand geleert' : `Monitor ${slot} geleert`);
    applySceneMutation((prev) => clearSceneSlot(prev, sceneId, slot));
    setPanMode(false);
  };

  const handleClearAllSlots = () => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    captureUndo('Alle Monitore geleert');
    applySceneMutation((prev) => clearAllSceneClips(prev, sceneId));
    setPanMode(false);
  };

  const handleDeleteScene = () => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    const idx = activeIndex;
    captureUndo('Szene gelöscht');
    const next = applySceneMutation((prev) => {
      const rest = deleteScene(prev, sceneId);
      return rest.length > 0 ? rest : [createEmptyScene('monitors')];
    });
    const neighbor = next[Math.min(idx, next.length - 1)] ?? next[0];
    if (neighbor) activateScene(neighbor.id, next);
    setPanMode(false);
  };

  const handleEnterPanMode = () => {
    clock.pause();
    if (activeScene?.mode === 'monitors' && focusRef.current === 'all') setFocusTracked(targetSlot);
    setPanMode(true);
  };

  // --- reset / submit --------------------------------------------------------------------------------------
  const handleConfirmReset = async () => {
    if (tourActive) return;
    setResetBusy(true);
    try {
      clock.rewind();
      uploadQueue.clearAll();
      pendingAssignRef.current = [];
      await controller.resetDraft();
      applySceneState(deriveSceneState(EMPTY_TIMELINE));
      setFieldErrors({});
      setSubmitError(null);
      setActiveSheet(null);
    } finally {
      setResetBusy(false);
      setResetOpen(false);
    }
  };

  const handleSubmit = async () => {
    if (tourActive) return;
    setSubmitError(null);
    setFieldErrors({});
    const res = await controller.submit({ hasActiveUploads: uploadQueue.hasActiveUploads });
    if (!res.ok) {
      setFieldErrors({
        titel: res.fieldErrors.titel,
        einrichterName: res.fieldErrors.einreicherName,
        timeline: res.fieldErrors.timeline,
        abspielzeitraum: res.fieldErrors.abspielzeitraum,
      });
      setSubmitError(res.message ?? null);
      return;
    }
    setActiveSheet(null);
    if (onSubmitted) await onSubmitted();
    else navigate(`/beitrag/${res.id}`, { state: { justSubmitted: true } });
  };

  const openSheet = (sheet: SheetId) => {
    if (tourActive) return;
    clock.pause();
    // Gesamt view of a monitors scene: media goes to the last monitor, never the whole wall.
    if (sheet === 'media' && activeScene?.mode === 'monitors' && focusRef.current === 'all') {
      setFocusTracked(lastMonitorSlotRef.current);
    }
    setActiveSheet(sheet);
  };
  const sheetOpenChange = (sheet: SheetId) => (open: boolean) => {
    setActiveSheet((cur) => (open ? sheet : cur === sheet ? null : cur));
  };

  const clearFieldError = (key: keyof FieldErrors) => {
    setFieldErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  // --- navigation ------------------------------------------------------------------------------------------
  const leaveToAdmin = async () => {
    setLeaveOpen(false);
    try {
      await controller.flushSave();
    } finally {
      navigate('/admin');
    }
  };
  const handleNavigateAdmin = () => {
    if (tourActive) return;
    if (uploadQueue.hasActiveUploads) {
      setLeaveOpen(true);
      return;
    }
    void leaveToAdmin();
  };
  const handleNavigateDatenschutz = () => {
    if (tourActive) return;
    // New tab: running uploads and unsaved scene order stay untouched.
    window.open('/datenschutz', '_blank', 'noopener,noreferrer');
  };

  const handleRetryLoad = () => {
    void controller.retryLoadDraft();
  };
  const handleStartFresh = () => {
    clock.rewind();
    pendingAssignRef.current = [];
    controller.startFreshDraft();
    applySceneState(deriveSceneState(EMPTY_TIMELINE));
  };

  const hasAnyClips = isCompatible ? sceneTimeline.clips.length > 0 : controller.timeline.clips.length > 0;
  const canReset = isStatusPageDraft
    ? Boolean(onWithdraw)
    : Boolean(controller.beitragId) || hasAnyClips || Boolean(controller.titel || controller.einreicherName);
  const hasFullWallClips = isCompatible
    ? scenes.some((s) => s.mode === 'alle' && s.clip !== null)
    : controller.timeline.clips.some((c) => c.bereich === 'alle');
  const sceneCount = isCompatible
    ? bounds.filter((b) => !b.isEmpty).length
    : controller.timeline.clips.length > 0
      ? Math.max(1, timelineToScenes(controller.timeline).length || 1)
      : 0;

  const shownAssets = demo ? [demo.asset] : controller.assets;
  const shownScenes = demo ? (demoHasClip ? demo.fullWallScenes : demo.emptyScenes) : scenes;
  const shownActiveScene: MobileScene | null = demo ? shownScenes[0]! : activeScene;
  const shownTimeline = demo ? (demoHasClip ? demo.fullWallTimeline : EMPTY_TIMELINE) : sceneTimeline;
  const shownTotalDuration = demo ? (demoHasClip ? demo.fullWallTotalDuration : 0) : totalDuration;
  const shownFocus: Focus = demo ? (demoHasClip ? 'all' : 1) : focus;
  const shownClock = tourActive ? demoClock : clock;
  const shownHasClips = demo ? demoHasClip : hasAnyClips;
  const shownCanEditScene = demo
    ? demoHasClip
    : Boolean(activeScene) && (!isSceneEmpty(activeScene!) || scenes.length > 1);
  const shownActiveClip: Clip | null = demo
    ? demoHasClip && demo.fullWallScenes[0]!.mode === 'alle'
      ? demo.fullWallScenes[0]!.clip
      : null
    : activeClip;
  const shownActiveAsset: Asset | null = demo ? (demoHasClip ? demo.asset : null) : activeAsset;
  const shownPanMode = tourActive ? false : panMode;
  const shownUndoEntry = tourActive ? null : undoEntry;

  const handleStartTutorial = tutorial
    ? () => {
        if (tourActive) return;
        clock.pause();
        setPanMode(false);
        setActiveSheet(null);
        tutorial.start();
      }
    : undefined;

  if (controller.loadingDraft) {
    return (
      <main className="flex min-h-0 flex-1 items-center justify-center bg-black">
        <p className="text-[13px] text-zinc-400">Lade Entwurf…</p>
      </main>
    );
  }

  if (controller.loadError) {
    return (
      <main className="flex min-h-0 flex-1 items-center justify-center bg-black px-6 pt-safe pb-safe">
        <div
          role="alert"
          className="flex w-full max-w-sm flex-col gap-4 rounded-2xl border border-white/10 bg-[#09090b] p-5 text-center"
        >
          <div className="flex flex-col gap-1.5">
            <h2 className="text-[15px] font-semibold text-zinc-50">Entwurf konnte nicht geladen werden</h2>
            <p className="text-[13px] leading-snug text-zinc-300">{controller.loadError}</p>
            <p className="text-[12px] leading-snug text-zinc-400">
              Dein gespeicherter Entwurf bleibt erhalten. Prüfe die Verbindung und lade erneut.
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={handleRetryLoad}
              className="inline-flex min-h-[44px] w-full touch-manipulation items-center justify-center rounded-xl bg-white text-[14px] font-semibold text-black transition-colors active:bg-zinc-200"
            >
              Erneut laden
            </button>
            <button
              type="button"
              onClick={handleStartFresh}
              className="inline-flex min-h-[44px] w-full touch-manipulation items-center justify-center rounded-xl border border-white/15 bg-[#111114] text-[14px] font-medium text-zinc-200 transition-colors active:bg-white/[0.08]"
            >
              Neuen Entwurf starten
            </button>
          </div>
        </div>
      </main>
    );
  }

  const topBar = (
    <MobileTopBar
      totalDuration={shownTotalDuration}
      hasClips={shownHasClips}
      hasActiveUploads={tourActive ? false : uploadQueue.hasActiveUploads}
      activeUploadCount={tourActive ? 0 : uploadQueue.activeCount}
      saveStatus={tourActive ? 'idle' : controller.saveStatus}
      saveError={tourActive ? null : controller.saveError}
      onRetrySave={() => {
        if (tourActive) return;
        void controller.flushSave();
      }}
      canReset={tourActive ? false : canReset}
      onRequestReset={() => {
        if (tourActive) return;
        if (isStatusPageDraft) onWithdraw?.();
        else setResetOpen(true);
      }}
      onOpenSubmit={() => openSheet('submit')}
      privateLink={privateLink}
      onCopyLink={onCopyLink}
      onNavigateAdmin={handleNavigateAdmin}
      onNavigateDatenschutz={handleNavigateDatenschutz}
      isStatusPageDraft={isStatusPageDraft}
      onOpenHelp={() => openSheet('help')}
      onStartTutorial={handleStartTutorial}
    />
  );

  const tour =
    tourActive && tutorial ? (
      <TutorialTour
        steps={MOBILE_TUTORIAL_STEPS}
        stepIndex={tutorial.stepIndex}
        onStepChange={tutorial.setStepIndex}
        onFinish={tutorial.finish}
        onSkip={tutorial.skip}
        variant="docked"
      />
    ) : null;

  const submitSheet = (
    <MobileSubmitSheet
      open={!tourActive && activeSheet === 'submit'}
      onOpenChange={sheetOpenChange('submit')}
      sceneCount={sceneCount}
      totalDuration={totalDuration}
      hasFullWallClips={hasFullWallClips}
      titel={controller.titel}
      einrichterName={controller.einreicherName}
      kontakt={controller.kontakt}
      abspielVon={controller.abspielVon}
      abspielBis={controller.abspielBis}
      onChangeTitel={(v) => {
        controller.setTitel(v);
        clearFieldError('titel');
      }}
      onChangeName={(v) => {
        controller.setEinreicherName(v);
        clearFieldError('einrichterName');
      }}
      onChangeKontakt={controller.setKontakt}
      onChangeAbspielVon={(v) => {
        controller.setAbspielVon(v);
        clearFieldError('abspielzeitraum');
      }}
      onChangeAbspielBis={(v) => {
        controller.setAbspielBis(v);
        clearFieldError('abspielzeitraum');
      }}
      busy={controller.busy}
      hasActiveUploads={uploadQueue.hasActiveUploads}
      saveStatus={controller.saveStatus}
      submitError={submitError}
      fieldErrors={fieldErrors}
      onSubmit={() => void handleSubmit()}
    />
  );

  const resetDialog = (
    <ConfirmDialog
      open={!tourActive && resetOpen}
      onOpenChange={setResetOpen}
      title="Entwurf verwerfen?"
      description="Alle Szenen, hochgeladenen Medien und Angaben dieses Entwurfs werden gelöscht."
      confirmLabel="Verwerfen"
      destructive
      busy={resetBusy}
      onConfirm={() => void handleConfirmReset()}
    />
  );

  const leaveDialog = (
    <ConfirmDialog
      open={!tourActive && leaveOpen}
      onOpenChange={setLeaveOpen}
      title="Uploads laufen noch"
      description="Wenn du jetzt zum Admin-Bereich wechselst, werden laufende Uploads abgebrochen."
      confirmLabel="Trotzdem verlassen"
      cancelLabel="Hier bleiben"
      destructive
      onConfirm={() => void leaveToAdmin()}
    />
  );

  const helpSheet = (
    <MobileBottomSheet open={!tourActive && activeSheet === 'help'} onOpenChange={sheetOpenChange('help')} title="Kurzhilfe">
      <ol className="flex flex-col gap-3 text-[13px] leading-snug text-zinc-300">
        <li className="flex gap-3">
          <span className="font-mono text-[12px] text-zinc-400">1</span>
          <span>
            <strong className="font-semibold text-zinc-100">Monitore 1–3:</strong> Wische auf der Vorschau nach
            links oder rechts oder tippe oben auf einen Monitor. „Gesamt“ zeigt die ganze Wand. Tippen auf die
            Vorschau startet oder pausiert.
          </span>
        </li>
        <li className="flex gap-3">
          <span className="font-mono text-[12px] text-zinc-400">2</span>
          <span>
            <strong className="font-semibold text-zinc-100">Layout:</strong> „Einzeln“ zeigt pro Monitor ein eigenes
            Medium (Hochformat). „Ganze Wand“ spannt ein Medium über alle 3 Monitore – die Stege zwischen den
            Bildschirmen werden dabei ausgespart.
          </span>
        </li>
        <li className="flex gap-3">
          <span className="font-mono text-[12px] text-zinc-400">3</span>
          <span>
            <strong className="font-semibold text-zinc-100">Szenen & Weiter:</strong> Szenen laufen nacheinander ab;
            mit „+“ fügst du eine neue hinzu. Über „Weiter“ gibst du Titel und Namen an und reichst den Beitrag ein.
          </span>
        </li>
      </ol>
    </MobileBottomSheet>
  );

  if (!shownIsCompatible) {
    return (
      <main className="flex min-h-0 flex-1 flex-col bg-black">
        {topBar}
        <div className="shrink-0 border-b border-amber-500/25 bg-amber-500/[0.08] px-3 py-2 text-[12px] leading-snug text-amber-200">
          {INCOMPATIBLE_NOTICE}
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center bg-[#050507] px-3 py-2">
          <FallbackPreview
            clock={clock}
            bezelPx={controller.bezelPx}
            timeline={controller.timeline}
            assets={controller.assets}
            canvasHandleRef={canvasHandleRef}
          />
        </div>
        <FallbackTransport clock={clock} totalDuration={totalDuration} />
        {submitSheet}
        {helpSheet}
        {resetDialog}
        {leaveDialog}
        {tour}
      </main>
    );
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col bg-black">
      {topBar}
      <div data-tour="mobile-wand" className="flex min-h-0 flex-1 flex-col">
        <MobileMiniWallStrip
          activeScene={shownActiveScene}
          assets={shownAssets}
          focus={shownFocus}
          onSelectFocus={handleRequestFocus}
          onSelectBlockedMonitor={() => {
            if (tourActive) return;
            showAlleLockToast();
          }}
          bezelPx={controller.bezelPx}
          onToggleGesamt={handleToggleGesamt}
        />
        <MobileWallStage
          bezelPx={controller.bezelPx}
          timeline={shownTimeline}
          assets={shownAssets}
          clock={shownClock}
          focus={shownFocus}
          onSelectFocus={handleRequestFocus}
          activeScene={shownActiveScene}
          activeClip={shownActiveClip}
          activeAsset={shownActiveAsset}
          panMode={shownPanMode}
          onExitPanMode={() => {
            if (tourActive) return;
            setPanMode(false);
          }}
          onUpdateVersatz={handleUpdateVersatz}
          onOpenMediaPicker={() => openSheet('media')}
          canvasHandleRef={canvasHandleRef}
          totalClipsCount={shownTimeline.clips.length}
          readOnly={tourActive}
        />
      </div>
      <div className="relative z-30 h-0 shrink-0">
        {shownUndoEntry && (
          <div
            aria-live="polite"
            className="absolute inset-x-3 bottom-2 flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-white/15 bg-[#18181b]/95 pl-3.5 pr-1 shadow-xl backdrop-blur"
          >
            <span className="min-w-0 truncate text-[13px] text-zinc-200">{shownUndoEntry.label}</span>
            <button
              type="button"
              onClick={handleUndo}
              className="inline-flex min-h-[44px] shrink-0 touch-manipulation items-center justify-center rounded-lg px-3 text-[13px] font-semibold text-white transition-colors active:bg-white/[0.10]"
            >
              Rückgängig
            </button>
          </div>
        )}
      </div>
      <MobileSceneStrip
        scenes={shownScenes}
        activeSceneId={shownActiveScene?.id ?? ''}
        totalDuration={shownTotalDuration}
        clock={shownClock}
        onSelectScene={handleSelectScene}
        onAddScene={handleAddScene}
        onUserScrub={handleUserScrub}
        readOnly={tourActive}
      />
      <MobileToolDock
        activeSheet={shownActiveSheet === 'help' ? null : shownActiveSheet}
        activeUploadCount={tourActive ? 0 : uploadQueue.activeCount}
        activeSceneMode={shownActiveScene?.mode ?? 'monitors'}
        canEditScene={shownCanEditScene}
        onOpenMedia={() => openSheet('media')}
        onOpenLayout={() => openSheet('layout')}
        onOpenEdit={() => openSheet('edit')}
      />

      <MobileMediaSheet
        open={!tourActive && activeSheet === 'media'}
        onOpenChange={sheetOpenChange('media')}
        targetLabel={targetLabel}
        assets={controller.assets}
        uploadQueue={uploadQueue}
        onUploadFiles={handleUploadFiles}
        onSelectAsset={handleSelectAsset}
        onDeleteAsset={handleDeleteAsset}
      />
      <MobileLayoutSheet
        open={!tourActive && activeSheet === 'layout'}
        onOpenChange={sheetOpenChange('layout')}
        activeScene={activeScene}
        assets={controller.assets}
        focus={focus}
        lastMonitorSlot={lastMonitorSlot}
        onSelectMonitorsMode={handleMonitorsMode}
        onSelectFullWallMode={handleFullWallMode}
        onApplySameToAllThree={handleSameToAllThree}
      />
      <MobileEditSheet
        open={!tourActive && activeSheet === 'edit'}
        onOpenChange={sheetOpenChange('edit')}
        bezelPx={controller.bezelPx}
        activeScene={activeScene}
        activeSceneIndex={activeIndex}
        sceneCount={scenes.length}
        totalDuration={totalDuration}
        activeClip={activeClip}
        activeAsset={activeAsset}
        activeSlotLabel={activeSlotLabel}
        focus={focus}
        assets={controller.assets}
        onChangeSceneDuration={handleSceneDuration}
        onUpdateClip={handleUpdateClip}
        onSelectFocus={handleRequestFocus}
        onUpdateAllClips={handleUpdateAllClips}
        onClearAllSlots={handleClearAllSlots}
        onEnterPanMode={handleEnterPanMode}
        onMoveScene={handleMoveScene}
        onClearSlot={handleClearSlot}
        onDeleteScene={handleDeleteScene}
      />
      {helpSheet}
      {submitSheet}
      {resetDialog}
      {leaveDialog}
      {tour}
    </main>
  );
}

interface FallbackPreviewProps {
  clock: PlaybackClock;
  bezelPx: number;
  timeline: Timeline;
  assets: Asset[];
  canvasHandleRef: RefObject<WallPreviewCanvasHandle | null>;
}

/** Read-only full-wall preview for drafts the scene editor cannot represent. */
function FallbackPreview({ clock, bezelPx, timeline, assets, canvasHandleRef }: FallbackPreviewProps) {
  const currentTime = useClockTime(clock);
  const playing = useClockPlaying(clock);
  return (
    <WallPreviewCanvas
      bezelPx={bezelPx}
      timeline={timeline}
      assets={assets}
      currentTime={currentTime}
      playing={playing}
      readOnly
      focusMonitor="all"
      interactive={false}
      hideToolbar
      fitHeight
      evictUnusedVideos
      onPlaybackBlocked={() => clock.pause()}
      canvasHandleRef={canvasHandleRef}
    />
  );
}

function FallbackTransport({ clock, totalDuration }: { clock: PlaybackClock; totalDuration: number }) {
  const currentTime = useClockTime(clock);
  const playing = useClockPlaying(clock);
  return (
    <div
      className="flex shrink-0 items-center gap-3 border-t border-white/[0.08] bg-[#09090b] px-3 pt-2 pb-safe"
      aria-label="Wiedergabe"
    >
      <div className="flex w-full items-center gap-3 pb-2">
        <button
          type="button"
          aria-label={playing ? 'Pause' : 'Abspielen'}
          disabled={totalDuration <= 0}
          onClick={() => clock.togglePlay()}
          className="inline-flex h-9 w-11 shrink-0 cursor-pointer items-center justify-center rounded-md bg-white text-black transition-colors active:bg-zinc-200 disabled:opacity-40"
        >
          {playing ? (
            <PauseSolid className="size-4" aria-hidden="true" />
          ) : (
            <PlaySolid className="size-4" aria-hidden="true" />
          )}
        </button>
        <input
          type="range"
          min={0}
          max={Math.max(totalDuration, 0.1)}
          step={0.1}
          value={Math.min(currentTime, totalDuration)}
          onChange={(e) => {
            clock.pause();
            clock.seek(Number(e.target.value));
          }}
          aria-label="Abspielposition"
          className="min-w-0 flex-1 accent-white"
        />
        <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-zinc-300">
          {formatClockDuration(currentTime)}
          <span className="text-zinc-400"> / {formatClockDuration(totalDuration)}</span>
        </span>
      </div>
    </div>
  );
}
