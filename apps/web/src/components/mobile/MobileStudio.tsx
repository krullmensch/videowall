import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { computeTimelineDuration, videoLoopCycleDuration, type Asset, type Clip, type ClipBereich, type Timeline, type Versatz } from '@videowand/shared';
import type { StudioController } from '../../hooks/useStudioController';
import type { UploadQueue } from '../../hooks/useUploadQueue';
import { usePlaybackClock, type PlaybackClock } from '../../hooks/usePlaybackClock';
import {
  collapseSyncGroup,
  deleteClip,
  isPortraitOnWallCropped,
  isSyncGroup,
  lengthEditClipIds,
  moveClip,
  replaceWithSync,
  setVideoInPunktTogether,
  setVideoLoops,
  shortenVideoTo,
  smartPlaceAssets,
  switchClipBereich,
  trimClipsTogether,
  updateClip,
} from '../../lib/timelineOps';
import { TemplatesModal } from '../TemplatesModal';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { showToast } from '../ui/Toaster';
import type { WallPreviewCanvasHandle } from '../WallPreviewCanvas';
import { MobileBottomSheet } from './MobileBottomSheet';
import { useMobileStudioChrome } from './MobileChromeContext';
import { MobileEditSheet } from './MobileEditSheet';
import { MobileLayoutSheet, type PlacementTarget } from './MobileLayoutSheet';
import { MobileMediaSheet } from './MobileMediaSheet';
import { MobileMiniWallStrip } from './MobileMiniWallStrip';
import { MobileSubmitSheet, type MobileSubmitSheetProps } from './MobileSubmitSheet';
import { MobileTimeline } from './MobileTimeline';
import { MobileToolDock } from './MobileToolDock';
import { MobileTopBar } from './MobileTopBar';
import { MobileWallStage } from './MobileWallStage';
import { useActiveClips, type ActiveClips } from './useActiveClips';
import { useUploadPlacement } from './useUploadPlacement';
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

type Focus = 1 | 2 | 3 | 'all';
type SheetId = 'media' | 'layout' | 'edit' | 'submit' | 'help';
type FieldErrors = MobileSubmitSheetProps['fieldErrors'];

const EMPTY_TIMELINE: Timeline = { version: 1, clips: [] };
/** Same distance the timeline uses for its drop preview (s). */
const MOVE_MAX_DISTANCE = 2;
const PORTRAIT_WALL_TOAST = 'Hochformat passt genau auf einen Bildschirm';
const AUTO_SYNC_TOAST = 'Hochformat läuft auf allen 3 Monitoren';

function targetLabel(target: PlacementTarget): string {
  if (target === 'alle') return 'Ganze Wand';
  if (target === 'sync') return 'Monitor 1·2·3 (synchron)';
  return `Monitor ${target}`;
}

function layoutHint(target: PlacementTarget): string {
  if (target === 'alle') return 'Wand';
  if (target === 'sync') return '1·2·3';
  return String(target);
}

function focusForBereich(bereich: ClipBereich): Focus {
  return bereich === 'alle' ? 'all' : bereich;
}

/** Clip shown on the focused monitor (or anywhere on the wall in the overview). */
function clipOnFocus(active: ActiveClips, focus: Focus): Clip | null {
  if (active.alle) return active.alle;
  if (focus === 'all') return active[1] ?? active[2] ?? active[3];
  return active[focus];
}

/** Seeks into `clip` unless the playhead already shows it. */
function revealClip(clock: PlaybackClock, timeline: Timeline, clip: Clip) {
  const t = clock.getTime();
  if (t >= clip.start && t < clip.start + clip.dauer) return;
  clock.setTotal(computeTimelineDuration(timeline));
  clock.seek(clip.start);
}

/** Phone studio: edits the shared timeline directly (tracks 1·2·3 + wall) via the touch timeline. */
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

  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [target, setTarget] = useState<PlacementTarget>(1);
  /** The user picked `target`; until then new media are placed by their format. */
  const [targetExplicit, setTargetExplicit] = useState(false);
  const [focus, setFocus] = useState<Focus>(1);
  const lastMonitorRef = useRef<1 | 2 | 3>(1);
  const [panMode, setPanMode] = useState(false);
  const [activeSheet, setActiveSheet] = useState<SheetId | null>(null);

  const tourActive = Boolean(tutorial?.active);
  // Toast buttons can outlive the render they were created in, e.g. when the tour starts meanwhile.
  const tourActiveRef = useRef(tourActive);
  tourActiveRef.current = tourActive;
  const tourStepIndex = tutorial?.stepIndex ?? 0;
  const shownActiveSheet = tourActive ? null : activeSheet;
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const shownTemplatesOpen = !tourActive && templatesOpen;

  // Place mobile toasts below TopBar + MiniWallStrip when closed, and at the top backdrop when a sheet is open.
  const toasterTop =
    shownActiveSheet !== null || shownTemplatesOpen
      ? 'calc(env(safe-area-inset-top, 0px) + 0.5rem)'
      : 'calc(env(safe-area-inset-top, 0px) + 6.5rem)';
  useMobileStudioChrome(true, toasterTop);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Messages belong to one attempt: they do not survive closing the sheet or, for the upload
  // notice, the end of the uploads.
  useEffect(() => {
    if (activeSheet === 'submit') return;
    setFieldErrors({});
    setSubmitError(null);
  }, [activeSheet]);
  useEffect(() => {
    if (!uploadQueue.hasActiveUploads) setSubmitError(null);
  }, [uploadQueue.hasActiveUploads]);

  // The controller timeline is the single source. The ref lets several edits in one tick chain correctly.
  const timelineRef = useRef(controller.timeline);
  timelineRef.current = controller.timeline;
  const assetById = useMemo(() => new Map(controller.assets.map((a) => [a.id, a])), [controller.assets]);
  const assetByIdRef = useRef(assetById);
  assetByIdRef.current = assetById;

  /**
   * Applies a user edit. Results without an actual change (a rejected move, re-tapping the active
   * "Füllen", a trim drag that stays put) record no undo step and keep the draft clean.
   */
  const commitTimeline = useCallback(
    (edit: (current: Timeline) => Timeline): Timeline => {
      const current = timelineRef.current;
      const next = edit(current);
      if (next === current || JSON.stringify(next.clips) === JSON.stringify(current.clips)) return current;
      timelineRef.current = next;
      setTimeline(next);
      return next;
    },
    [setTimeline],
  );

  const totalDuration = useMemo(() => computeTimelineDuration(controller.timeline), [controller.timeline]);

  // --- playback clock ----------------------------------------------------------------------------
  const canvasHandleRef = useRef<WallPreviewCanvasHandle | null>(null);
  const onBeforePlay = useCallback((startTime: number) => {
    void canvasHandleRef.current?.unlockPlayback(startTime);
  }, []);
  const clock = usePlaybackClock(totalDuration, { onBeforePlay });

  // --- tutorial demo -------------------------------------------------------------------------------
  const demo = useMemo(
    () => (tourActive ? createMobileTutorialDemo(controller.bezelPx) : null),
    [tourActive, controller.bezelPx],
  );
  const demoAssets = useMemo(() => (demo ? [demo.asset] : null), [demo]);
  const demoHasClip = Boolean(demo) && tourStepIndex >= 1;
  // Isolated clock: the real clock stays untouched during the tour.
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

  const shownTimeline = demo ? (demoHasClip ? demo.fullWallTimeline : EMPTY_TIMELINE) : controller.timeline;
  const shownAssets = demoAssets ?? controller.assets;
  const shownClock = tourActive ? demoClock : clock;
  const activeClips = useActiveClips(shownClock, shownTimeline);

  // --- selection / focus ---------------------------------------------------------------------------
  const selectedClip = useMemo(
    () => (selectedClipId ? (controller.timeline.clips.find((c) => c.id === selectedClipId) ?? null) : null),
    [controller.timeline, selectedClipId],
  );
  const selectedAsset = selectedClip ? (assetById.get(selectedClip.assetId) ?? null) : null;

  // Undo, a deleted asset or a reset can remove the selected clip underneath us.
  useEffect(() => {
    if (selectedClipId && !selectedClip) {
      setSelectedClipId(null);
      setPanMode(false);
    }
  }, [selectedClipId, selectedClip]);

  const chooseTarget = useCallback((next: PlacementTarget) => {
    setTarget(next);
    setTargetExplicit(true);
  }, []);

  const applyFocus = useCallback((next: Focus) => {
    setFocus(next);
    if (next !== 'all') lastMonitorRef.current = next;
  }, []);

  /**
   * Selects a clip; the preview follows its track (wall clip → overview). A user pick also makes its
   * track the target for new media; freshly placed clips keep the chosen target (e.g. Synchron).
   */
  const selectClip = useCallback(
    (clip: Clip | null, retarget = true) => {
      setSelectedClipId(clip?.id ?? null);
      setPanMode(false);
      if (!clip) return;
      applyFocus(focusForBereich(clip.bereich));
      if (retarget) setTarget(clip.bereich);
    },
    [applyFocus],
  );

  const handleSelectClip = (clipId: string | null) => {
    if (tourActive) return;
    const clip = clipId ? (timelineRef.current.clips.find((c) => c.id === clipId) ?? null) : null;
    selectClip(clip);
    // Tapping a clip on another monitor switches the monitor, like tapping the monitor itself.
    if (clip && clip.bereich !== 'alle' && clip.bereich !== focus) chooseTarget(clip.bereich);
  };

  const handleRequestFocus = (next: Focus) => {
    if (tourActive) return;
    applyFocus(next);
    if (next !== 'all' && next !== focus) chooseTarget(next);
  };

  const handleToggleGesamt = () => {
    if (tourActive) return;
    applyFocus(focus === 'all' ? lastMonitorRef.current : 'all');
  };

  // --- sheets --------------------------------------------------------------------------------------
  const openSheet = (sheet: SheetId) => {
    if (tourActive) return;
    clock.pause();
    if (sheet === 'edit' && !selectedClip) {
      // Nothing selected yet: edit what the focused monitor shows.
      const shown = clipOnFocus(activeClips, focus);
      if (shown) selectClip(shown);
    }
    setActiveSheet(sheet);
  };
  const sheetOpenChange = (sheet: SheetId) => (open: boolean) => {
    setActiveSheet((cur) => (open ? sheet : cur === sheet ? null : cur));
  };

  const openTemplates = () => {
    if (tourActive) return;
    clock.pause();
    setTemplatesOpen(true);
  };

  // --- placement -------------------------------------------------------------------------------------
  const syncFromWallClip = (clipId: string) => {
    if (tourActiveRef.current) return;
    const clip = timelineRef.current.clips.find((c) => c.id === clipId);
    const asset = clip ? assetByIdRef.current.get(clip.assetId) : undefined;
    if (!clip || clip.bereich !== 'alle' || !asset) return;
    let placed: string[] = [];
    const next = commitTimeline((t) => {
      const result = replaceWithSync(t, clipId, asset);
      placed = result.placedClipIds;
      return result.timeline;
    });
    const first = next.clips.find((c) => c.id === placed[0]) ?? null;
    selectClip(first, false);
    chooseTarget('sync');
    if (first) revealClip(clock, next, first);
  };

  const showPortraitWallToast = (clipId: string) => {
    showToast({
      id: 'mobile-portrait-wall',
      title: PORTRAIT_WALL_TOAST,
      durationMs: 9000,
      actions: [
        { label: 'Synchron auf 1·2·3', onClick: () => syncFromWallClip(clipId) },
        {
          label: 'Weitere Medien wählen',
          onClick: () => {
            if (tourActiveRef.current) return;
            chooseTarget(1);
            applyFocus(1);
            clock.pause();
            setActiveSheet('media');
          },
        },
      ],
    });
  };

  /** Undoes an automatic 1·2·3 placement down to its Monitor 1 clip. */
  const keepOnlyMonitor1 = (clipId: string) => {
    if (tourActiveRef.current) return;
    if (!timelineRef.current.clips.some((c) => c.id === clipId)) return;
    const next = commitTimeline((t) => collapseSyncGroup(t, clipId));
    selectClip(next.clips.find((c) => c.id === clipId) ?? null, false);
    chooseTarget(1);
  };

  /** One portrait went to 1·2·3 on its own accord: say so and offer the way back. */
  const showAutoSyncToast = (clipId: string) => {
    showToast({
      id: 'mobile-auto-sync',
      title: AUTO_SYNC_TOAST,
      durationMs: 9000,
      actions: [
        { label: 'Nur Monitor 1', onClick: () => keepOnlyMonitor1(clipId) },
        {
          label: 'Layout ändern',
          onClick: () => {
            if (tourActiveRef.current) return;
            const clip = timelineRef.current.clips.find((c) => c.id === clipId);
            if (!clip) return;
            selectClip(clip, false);
            clock.pause();
            setActiveSheet('layout');
          },
        },
      ],
    });
  };

  /** Places assets at the playhead (chosen target or automatic layout) and selects the first new clip. */
  const placeAndSelect = (assets: Asset[], at: number) => {
    let placed: string[] = [];
    let chosen: PlacementTarget = target;
    const next = commitTimeline((t) => {
      const result = smartPlaceAssets(t, assets, at, { explicitTarget: targetExplicit ? target : null });
      placed = result.placedClipIds;
      chosen = result.chosenTarget;
      return result.timeline;
    });
    const first = next.clips.find((c) => c.id === placed[0]);
    if (!first) return;
    selectClip(first, false);
    revealClip(clock, next, first);
    if (!targetExplicit && chosen === 'sync') showAutoSyncToast(first.id);
    else if (isPortraitOnWallCropped(first, assetById.get(first.assetId))) showPortraitWallToast(first.id);
  };

  const handleSelectAsset = (asset: Asset) => {
    if (tourActive) return;
    placeAndSelect([asset], clock.getTime());
  };

  const { handleUploadFiles, clearPendingUploads } = useUploadPlacement({
    uploadQueue,
    assetById,
    paused: tourActive,
    target: targetExplicit ? target : null,
    clock,
    commitTimeline,
    onPlaced: (clip, timeline, isFirstOfBatch) => {
      if (!isFirstOfBatch) return;
      selectClip(clip, false);
      revealClip(clock, timeline, clip);
    },
    onPortraitWall: showPortraitWallToast,
    onAutoSync: showAutoSyncToast,
  });

  const handleDeleteAsset = async (assetId: string): Promise<boolean> => {
    if (tourActive) return false;
    // The controller prunes the clips, saves first and clears undo (no resurrecting deleted media).
    const ok = await controller.deleteAssetWithPrune(assetId);
    if (!ok) showToast({ title: 'Datei konnte nicht gelöscht werden.' });
    return ok;
  };

  // --- timeline edits ----------------------------------------------------------------------------------
  const handleMoveClip = (clipId: string, desiredStart: number, bereich: ClipBereich) => {
    if (tourActive) return;
    const before = timelineRef.current.clips.find((c) => c.id === clipId);
    const next = commitTimeline((t) => moveClip(t, clipId, desiredStart, bereich, MOVE_MAX_DISTANCE));
    const moved = next.clips.find((c) => c.id === clipId);
    if (moved && clipId === selectedClipId) {
      applyFocus(focusForBereich(moved.bereich));
      if (moved.bereich !== before?.bereich) chooseTarget(moved.bereich);
      else setTarget(moved.bereich);
    }
  };

  /** Length edit of a clip; an intact Synchron group stays in sync (all three clips change). */
  const editLength = (clipId: string, edit: (t: Timeline, ids: string[], asset: Asset | undefined) => Timeline) =>
    commitTimeline((t) => {
      const clip = t.clips.find((c) => c.id === clipId);
      if (!clip) return t;
      return edit(t, lengthEditClipIds(t.clips, clip), assetByIdRef.current.get(clip.assetId));
    });

  const handleTrimClip = (clipId: string, edge: 'start' | 'end', t: number) => {
    if (tourActive) return;
    editLength(clipId, (tl, ids, asset) => trimClipsTogether(tl, ids, asset, edge, t));
  };

  const handleSetDauer = (clipId: string, dauer: number) => {
    if (tourActive) return;
    const clip = timelineRef.current.clips.find((c) => c.id === clipId);
    if (!clip) return;
    const next = editLength(clipId, (tl, ids, asset) =>
      trimClipsTogether(tl, ids, asset, 'end', clip.start + dauer),
    );
    const after = next.clips.find((c) => c.id === clipId);
    if (after && dauer > clip.dauer && after.dauer < dauer - 0.002) {
      showToast({ id: 'mobile-length-blocked', title: 'Länger geht nicht: Danach folgt ein anderer Clip', durationMs: 3000 });
    }
  };

  const handleSetInPunkt = (clipId: string, inPunkt: number) => {
    if (tourActive) return;
    editLength(clipId, (tl, ids, asset) =>
      asset ? setVideoInPunktTogether(tl, ids, asset, inPunkt) : tl,
    );
  };

  const handleShortenVideo = (clipId: string, maxSec: number) => {
    if (tourActive) return;
    editLength(clipId, (tl, ids, asset) =>
      asset ? ids.reduce((acc, id) => shortenVideoTo(acc, id, asset, maxSec), tl) : tl,
    );
  };

  const handleDeleteClip = (clipId: string) => {
    if (tourActive) return;
    commitTimeline((t) => deleteClip(t, clipId));
    if (clipId === selectedClipId) {
      setSelectedClipId(null);
      setPanMode(false);
    }
  };

  const handleUpdateClip = (clipId: string, patch: Partial<Clip>) => {
    if (tourActive) return;
    commitTimeline((t) => updateClip(t, clipId, patch));
  };

  const handleUpdateVersatz = (clipId: string, versatz: Versatz) => handleUpdateClip(clipId, { versatz });

  const handleSetLoops = (clipId: string, loops: number) => {
    if (tourActive) return;
    const clip = timelineRef.current.clips.find((c) => c.id === clipId);
    const asset = clip ? assetById.get(clip.assetId) : undefined;
    if (!clip || !asset) return;
    const cycle = videoLoopCycleDuration(clip, asset);
    const before = timelineRef.current;
    const next = commitTimeline((t) => {
      let current = t;
      for (const id of lengthEditClipIds(t.clips, clip)) {
        const looped = setVideoLoops(current, id, asset, loops);
        // One blocked monitor blocks the whole Synchron group.
        if (looped === current) return t;
        current = looped;
      }
      return current;
    });
    // setVideoLoops only refuses a longer clip that would run into its neighbour.
    const wantedLonger = cycle !== null && loops * cycle > clip.dauer + 0.001;
    if (next === before && wantedLonger) {
      showToast({ id: 'mobile-loops-blocked', title: 'Kein Platz für eine weitere Wiederholung', durationMs: 3000 });
    }
  };

  // --- layout sheet ------------------------------------------------------------------------------------
  const handleLayoutChoice = (choice: PlacementTarget) => {
    if (tourActive) return;
    chooseTarget(choice);
    if (!selectedClip || !selectedAsset) {
      if (choice !== 'sync') applyFocus(focusForBereich(choice));
      return;
    }
    // The layout sheet treats a Synchron group as one: it is replaced, not left behind.
    const isSync = isSyncGroup(timelineRef.current.clips, selectedClip);
    if (choice === 'sync') {
      if (isSync) return;
      let placed: string[] = [];
      const next = commitTimeline((t) => {
        const result = replaceWithSync(t, selectedClip.id, selectedAsset);
        placed = result.placedClipIds;
        return result.timeline;
      });
      const first = next.clips.find((c) => c.id === placed[0]) ?? null;
      selectClip(first, false);
      if (first) revealClip(clock, next, first);
      return;
    }
    const next = commitTimeline((t) =>
      switchClipBereich(isSync ? collapseSyncGroup(t, selectedClip.id) : t, selectedClip.id, choice),
    );
    const switched = next.clips.find((c) => c.id === selectedClip.id);
    if (!switched) return;
    applyFocus(focusForBereich(switched.bereich));
    revealClip(clock, next, switched);
    if (isPortraitOnWallCropped(switched, selectedAsset)) showPortraitWallToast(switched.id);
  };

  const handleEnterPanMode = () => {
    if (!selectedClip) return;
    clock.pause();
    revealClip(clock, controller.timeline, selectedClip);
    applyFocus(focusForBereich(selectedClip.bereich));
    setPanMode(true);
  };

  const resetEditorState = () => {
    setSelectedClipId(null);
    setTarget(1);
    setTargetExplicit(false);
    applyFocus(1);
    setPanMode(false);
  };

  // --- reset / submit --------------------------------------------------------------------------------------
  const handleConfirmReset = async () => {
    if (tourActive) return;
    setResetBusy(true);
    try {
      clock.rewind();
      uploadQueue.clearAll();
      clearPendingUploads();
      await controller.resetDraft();
      resetEditorState();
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
      // The sheet shows field errors itself; the footer alert is for everything else.
      const hasFieldError = Object.values(res.fieldErrors).some(Boolean);
      setSubmitError(hasFieldError ? null : (res.message ?? null));
      return;
    }
    setActiveSheet(null);
    if (onSubmitted) await onSubmitted();
    else navigate(`/beitrag/${res.id}`, { state: { justSubmitted: true } });
  };

  const clearFieldError = (key: keyof FieldErrors) => {
    setFieldErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
    setSubmitError(null);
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
    // New tab: running uploads and unsaved edits stay untouched.
    window.open('/datenschutz', '_blank', 'noopener,noreferrer');
  };

  const handleRetryLoad = () => {
    void controller.retryLoadDraft();
  };
  const handleStartFresh = () => {
    clock.rewind();
    clearPendingUploads();
    controller.startFreshDraft();
    resetEditorState();
  };

  const hasAnyClips = controller.timeline.clips.length > 0;
  const canReset = isStatusPageDraft
    ? Boolean(onWithdraw)
    : Boolean(controller.beitragId) || hasAnyClips || Boolean(controller.titel || controller.einreicherName);
  const hasFullWallClips = controller.timeline.clips.some((c) => c.bereich === 'alle');

  const shownTotalDuration = demo ? (demoHasClip ? demo.fullWallTotalDuration : 0) : totalDuration;
  const shownFocus: Focus = demo ? (demoHasClip ? 'all' : 1) : focus;
  const shownHasClips = demo ? demoHasClip : hasAnyClips;
  const shownSelectedClip = tourActive ? null : selectedClip;
  const shownSelectedAsset = tourActive ? null : selectedAsset;
  const shownCanEdit = demo ? demoHasClip : Boolean(selectedClip ?? clipOnFocus(activeClips, focus));
  const shownPanMode = tourActive ? false : panMode;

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
      onOpenTemplates={openTemplates}
      onUndo={tourActive ? undefined : controller.undo}
      onRedo={tourActive ? undefined : controller.redo}
      canUndo={tourActive ? false : controller.canUndo}
      canRedo={tourActive ? false : controller.canRedo}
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
      clipCount={controller.timeline.clips.length}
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
      onChangeKontakt={(v) => {
        controller.setKontakt(v);
        setSubmitError(null);
      }}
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
      description="Alle Clips, hochgeladenen Medien und Angaben dieses Entwurfs werden gelöscht."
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
            <strong className="font-semibold text-zinc-100">Timeline:</strong> Spur 1, 2 und 3 gehören zu je einem
            Monitor, Wand-Clips liegen über allen drei. Tippe einen Clip an, um ihn auszuwählen; am gelben Griff
            verschiebst du ihn, mit ✕ löschst du ihn.
          </span>
        </li>
        <li className="flex gap-3">
          <span className="font-mono text-[12px] text-zinc-400">3</span>
          <span>
            <strong className="font-semibold text-zinc-100">Layout & Weiter:</strong> Unter „Layout“ wählst du
            Monitor, Ganze Wand oder Synchron. Über „Weiter“ gibst du Titel und Namen an und reichst den Beitrag ein.
          </span>
        </li>
      </ol>
    </MobileBottomSheet>
  );

  return (
    <main className="flex min-h-0 flex-1 flex-col bg-black pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]">
      {topBar}
      {/* Querformat: Vorschau links, Timeline rechts, sonst bliebe von der Wand nur ein Streifen. */}
      <div className="flex min-h-0 flex-1 flex-col phone-landscape:flex-row">
        <div data-tour="mobile-wand" className="flex min-h-0 min-w-0 flex-1 flex-col">
          <MobileMiniWallStrip
            activeClips={activeClips}
            assets={shownAssets}
            focus={shownFocus}
            onSelectFocus={handleRequestFocus}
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
            activeClip={shownSelectedClip}
            activeAsset={shownSelectedAsset}
            panMode={shownPanMode}
            onExitPanMode={() => {
              if (tourActive) return;
              setPanMode(false);
            }}
            onUpdateVersatz={handleUpdateVersatz}
            onOpenMediaPicker={() => openSheet('media')}
            canvasHandleRef={canvasHandleRef}
            readOnly={tourActive}
          />
        </div>
        <MobileTimeline
          timeline={shownTimeline}
          assets={shownAssets}
          clock={shownClock}
          selectedClipId={shownSelectedClip?.id ?? null}
          onSelectClip={handleSelectClip}
          onMoveClip={handleMoveClip}
          onTrimImage={handleTrimClip}
          onDeleteClip={handleDeleteClip}
          readOnly={tourActive}
        />
      </div>
      <MobileToolDock
        activeSheet={shownActiveSheet === 'help' ? null : shownActiveSheet}
        activeUploadCount={tourActive ? 0 : uploadQueue.activeCount}
        layoutHint={demo ? (demoHasClip ? 'Wand' : '1') : targetExplicit ? layoutHint(target) : 'Auto'}
        canEdit={shownCanEdit}
        onOpenMedia={() => openSheet('media')}
        onOpenLayout={() => openSheet('layout')}
        onOpenEdit={() => openSheet('edit')}
      />

      <MobileMediaSheet
        open={!tourActive && activeSheet === 'media'}
        onOpenChange={sheetOpenChange('media')}
        targetLabel={targetExplicit ? targetLabel(target) : null}
        assets={controller.assets}
        uploadQueue={uploadQueue}
        onUploadFiles={handleUploadFiles}
        onSelectAsset={handleSelectAsset}
        onDeleteAsset={handleDeleteAsset}
      />
      <MobileLayoutSheet
        open={!tourActive && activeSheet === 'layout'}
        onOpenChange={sheetOpenChange('layout')}
        target={target}
        clip={selectedClip}
        clipIsSync={selectedClip ? isSyncGroup(controller.timeline.clips, selectedClip) : false}
        asset={selectedAsset}
        onChoose={handleLayoutChoice}
      />
      <MobileEditSheet
        open={!tourActive && activeSheet === 'edit'}
        onOpenChange={sheetOpenChange('edit')}
        bezelPx={controller.bezelPx}
        clip={selectedClip}
        asset={selectedAsset}
        onUpdateClip={handleUpdateClip}
        onSetLoops={handleSetLoops}
        onSetDauer={handleSetDauer}
        onSetInPunkt={handleSetInPunkt}
        onShortenVideo={handleShortenVideo}
        onEnterPanMode={handleEnterPanMode}
        onOpenLayout={() => openSheet('layout')}
        onDeleteClip={handleDeleteClip}
      />
      {helpSheet}
      {submitSheet}
      <TemplatesModal open={shownTemplatesOpen} onClose={() => setTemplatesOpen(false)} />
      {resetDialog}
      {leaveDialog}
      {tour}
    </main>
  );
}
