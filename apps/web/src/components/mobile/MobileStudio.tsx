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
  updateSceneClip,
  type MobileScene,
  type MonitorSlot,
} from '../../lib/mobileScenes';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { showToast } from '../ui/Toaster';
import { WallPreviewCanvas, formatTime, type WallPreviewCanvasHandle } from '../WallPreviewCanvas';
import { useMobileStudioChrome } from './MobileChromeContext';
import { MobileEditSheet } from './MobileEditSheet';
import { MobileLayoutSheet } from './MobileLayoutSheet';
import { MobileMediaSheet } from './MobileMediaSheet';
import { MobileMiniWallStrip } from './MobileMiniWallStrip';
import { MobileSceneStrip } from './MobileSceneStrip';
import { MobileSubmitSheet, type MobileSubmitSheetProps } from './MobileSubmitSheet';
import { MobileToolDock } from './MobileToolDock';
import { MobileTopBar } from './MobileTopBar';
import { MobileWallStage } from './MobileWallStage';

export interface MobileStudioProps {
  controller: StudioController;
  uploadQueue: UploadQueue;
  isStatusPageDraft?: boolean;
  privateLink?: string;
  onCopyLink?: () => void;
  onWithdraw?: () => void;
  onSubmitted?: () => void | Promise<void>;
}

type Focus = MonitorSlot | 'all';
type SheetId = 'media' | 'layout' | 'edit' | 'submit';
type FieldErrors = MobileSubmitSheetProps['fieldErrors'];

interface PendingAssign {
  assetId: string;
  sceneId: string;
  slot: MonitorSlot | 'alle';
}

interface SceneState {
  scenes: MobileScene[];
  compatible: boolean;
}

const EMPTY_TIMELINE: Timeline = { version: 1, clips: [] };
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

/** Phone studio: scene-based editor on top of the shared studio controller. */
export function MobileStudio({
  controller,
  uploadQueue,
  isStatusPageDraft = false,
  privateLink,
  onCopyLink,
  onWithdraw,
  onSubmitted,
}: MobileStudioProps) {
  useMobileStudioChrome(true);
  const navigate = useNavigate();
  const { setTimeline } = controller;

  // --- scene session state --------------------------------------------------------------------
  const [initial] = useState(() => deriveSceneState(controller.timeline));
  const [scenes, setScenes] = useState<MobileScene[]>(initial.scenes);
  const [isCompatible, setIsCompatible] = useState(initial.compatible);
  const scenesRef = useRef(scenes);
  const [activeSceneId, setActiveSceneId] = useState<string>(initial.scenes[0]!.id);
  const activeSceneIdRef = useRef(activeSceneId);
  activeSceneIdRef.current = activeSceneId;
  const [focus, setFocus] = useState<Focus>(() => defaultFocus(initial.scenes[0]));
  const [panMode, setPanMode] = useState(false);
  const [activeSheet, setActiveSheet] = useState<SheetId | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  const controllerTimelineRef = useRef(controller.timeline);
  controllerTimelineRef.current = controller.timeline;

  const applySceneState = useCallback((state: SceneState) => {
    scenesRef.current = state.scenes;
    setScenes(state.scenes);
    setIsCompatible(state.compatible);
    const first = state.scenes[0]!;
    setActiveSceneId(first.id);
    setFocus(defaultFocus(first));
    setPanMode(false);
  }, []);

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

  // Follow playback through scenes without re-rendering on every tick.
  useEffect(
    () =>
      clock.subscribeTime(() => {
        if (!clock.getPlaying()) return;
        const list = scenesRef.current;
        const idx = findActiveSceneIndex(list, clock.getTime());
        const scene = list[idx];
        if (!scene || scene.id === activeSceneIdRef.current) return;
        setActiveSceneId(scene.id);
        setPanMode(false);
        setFocus((cur) => (scene.mode === 'alle' ? 'all' : cur === 'all' ? 1 : cur));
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
      setActiveSceneId(scenes[0]!.id);
    }
  }, [scenes, activeSceneId]);

  const assetById = useMemo(() => new Map(controller.assets.map((a) => [a.id, a])), [controller.assets]);

  const activeClip: Clip | null = !activeScene
    ? null
    : activeScene.mode === 'alle'
      ? activeScene.clip
      : focus === 'all'
        ? null
        : (activeScene.clips[focus] ?? null);
  const activeAsset: Asset | null = activeClip ? (assetById.get(activeClip.assetId) ?? null) : null;
  const sceneSourceAsset: Asset | null =
    activeAsset ??
    (activeScene ? (sceneClips(activeScene).map((c) => assetById.get(c.assetId)).find(Boolean) ?? null) : null);

  const targetsFullWall = activeScene?.mode === 'alle' || focus === 'all';
  const targetLabel = targetsFullWall ? 'Ganze Wand' : `Monitor ${focus}`;
  const activeSlotLabel =
    activeScene?.mode === 'alle' ? 'Ganze Wand' : focus === 'all' ? 'Alle Monitore' : `Monitor ${focus}`;

  // --- mutations --------------------------------------------------------------------------------------
  const applySceneMutation = useCallback(
    (fn: (prev: MobileScene[]) => MobileScene[]): MobileScene[] => {
      const prev = scenesRef.current;
      const next = fn(prev);
      if (next === prev) return prev;
      scenesRef.current = next;
      setScenes(next);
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

  const handleSelectScene = (sceneId: string) => {
    const scene = scenesRef.current.find((s) => s.id === sceneId);
    setActiveSceneId(sceneId);
    setPanMode(false);
    if (scene?.mode === 'alle') setFocus('all');
    else if (focus === 'all') setFocus(1);
    seekToScene(sceneId, scenesRef.current);
  };

  const handleAddScene = () => {
    const scene = createEmptyScene('monitors');
    applySceneMutation((prev) => [...prev, scene]);
    setActiveSceneId(scene.id);
    setFocus(1);
    setPanMode(false);
  };

  const handleSelectAsset = (asset: Asset) => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    let next: MobileScene[];
    if (activeScene.mode === 'alle' || focus === 'all') {
      next = applySceneMutation((prev) => assignAssetToFullWall(prev, sceneId, asset));
      setFocus('all');
    } else {
      const slot = focus;
      next = applySceneMutation((prev) => assignAssetToMonitor(prev, sceneId, slot, asset));
    }
    seekToScene(sceneId, next);
  };

  // Auto-place freshly uploaded files on the slot that was targeted when the upload started.
  const pendingAssignRef = useRef<PendingAssign[]>([]);
  const [pendingTick, setPendingTick] = useState(0);

  useEffect(() => {
    if (pendingAssignRef.current.length === 0) return;
    const remaining: PendingAssign[] = [];
    for (const job of pendingAssignRef.current) {
      const asset = assetById.get(job.assetId);
      if (!asset) {
        remaining.push(job);
        continue;
      }
      const scene = scenesRef.current.find((s) => s.id === job.sceneId);
      if (!scene) continue;
      if (job.slot === 'alle') {
        if (isSceneEmpty(scene)) applySceneMutation((prev) => assignAssetToFullWall(prev, job.sceneId, asset));
      } else {
        const occupied = scene.mode === 'monitors' ? Boolean(scene.clips[job.slot]) : !isSceneEmpty(scene);
        const slot = job.slot;
        if (!occupied) applySceneMutation((prev) => assignAssetToMonitor(prev, job.sceneId, slot, asset));
      }
    }
    pendingAssignRef.current = remaining;
  }, [assetById, pendingTick, applySceneMutation]);

  const handleUploadFiles = (files: FileList | File[]) => {
    const sceneId = activeScene?.id;
    const slot: MonitorSlot | 'alle' = targetsFullWall ? 'alle' : focus;
    void uploadQueue.enqueueFiles(files, {
      onAssetUploaded: (assetId) => {
        if (!assetId || !sceneId) return;
        pendingAssignRef.current = [...pendingAssignRef.current, { assetId, sceneId, slot }];
        setPendingTick((t) => t + 1);
      },
    });
  };

  const handleDeleteAsset = async (assetId: string): Promise<boolean> => {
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
    if (!activeScene) return;
    const sceneId = activeScene.id;
    applySceneMutation((prev) => updateSceneClip(prev, sceneId, clipId, { versatz }));
  };

  // --- layout sheet ------------------------------------------------------------------------------------
  const handleMonitorsMode = () => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    applySceneMutation((prev) => switchSceneMode(prev, sceneId, 'monitors'));
    if (focus === 'all') setFocus(1);
  };

  const handleFullWallMode = () => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    applySceneMutation((prev) => switchSceneMode(prev, sceneId, 'alle'));
    setFocus('all');
  };

  const handleSameToAllThree = () => {
    if (!activeScene || !sceneSourceAsset) return;
    const sceneId = activeScene.id;
    const asset = sceneSourceAsset;
    applySceneMutation((prev) => applySameAssetToAllThree(prev, sceneId, asset));
    if (focus === 'all') setFocus(1);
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
    const slot: MonitorSlot | 'alle' = activeScene.mode === 'alle' ? 'alle' : focus === 'all' ? 'alle' : focus;
    applySceneMutation((prev) => clearSceneSlot(prev, sceneId, slot));
    setPanMode(false);
  };

  const handleDeleteScene = () => {
    if (!activeScene) return;
    const sceneId = activeScene.id;
    const idx = activeIndex;
    const next = applySceneMutation((prev) => {
      const rest = deleteScene(prev, sceneId);
      return rest.length > 0 ? rest : [createEmptyScene('monitors')];
    });
    const neighbor = next[Math.min(idx, next.length - 1)] ?? next[0];
    if (neighbor) {
      setActiveSceneId(neighbor.id);
      setFocus(defaultFocus(neighbor));
      seekToScene(neighbor.id, next);
    }
    setPanMode(false);
  };

  // --- reset / submit --------------------------------------------------------------------------------------
  const handleConfirmReset = async () => {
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
    if (sheet === 'submit') clock.pause();
    setActiveSheet(sheet);
  };
  const sheetOpenChange = (sheet: SheetId) => (open: boolean) => {
    setActiveSheet((cur) => (open ? sheet : cur === sheet ? null : cur));
  };

  const hasAnyClips = isCompatible ? sceneTimeline.clips.length > 0 : controller.timeline.clips.length > 0;
  const canReset = isStatusPageDraft
    ? Boolean(onWithdraw)
    : Boolean(controller.beitragId) || hasAnyClips || Boolean(controller.titel || controller.einreicherName);
  const hasFullWallClips = isCompatible
    ? scenes.some((s) => s.mode === 'alle' && s.clip !== null)
    : controller.timeline.clips.some((c) => c.bereich === 'alle');
  const sceneCount = isCompatible ? bounds.filter((b) => !b.isEmpty).length : 0;

  if (controller.loadingDraft) {
    return (
      <main className="flex min-h-0 flex-1 items-center justify-center bg-black">
        <p className="text-[13px] text-zinc-400">Lade Entwurf…</p>
      </main>
    );
  }

  const topBar = (
    <MobileTopBar
      totalDuration={totalDuration}
      hasClips={hasAnyClips}
      hasActiveUploads={uploadQueue.hasActiveUploads}
      activeUploadCount={uploadQueue.activeCount}
      saveStatus={controller.saveStatus}
      saveError={controller.saveError}
      onRetrySave={() => void controller.flushSave()}
      canReset={canReset}
      onRequestReset={() => (isStatusPageDraft ? onWithdraw?.() : setResetOpen(true))}
      onOpenSubmit={() => openSheet('submit')}
      privateLink={privateLink}
      onCopyLink={onCopyLink}
      onNavigateAdmin={() => navigate('/admin')}
      onNavigateDatenschutz={() => navigate('/datenschutz')}
    />
  );

  const submitSheet = (
    <MobileSubmitSheet
      open={activeSheet === 'submit'}
      onOpenChange={sheetOpenChange('submit')}
      sceneCount={sceneCount}
      totalDuration={totalDuration}
      hasFullWallClips={hasFullWallClips}
      titel={controller.titel}
      einrichterName={controller.einreicherName}
      kontakt={controller.kontakt}
      abspielVon={controller.abspielVon}
      abspielBis={controller.abspielBis}
      onChangeTitel={controller.setTitel}
      onChangeName={controller.setEinreicherName}
      onChangeKontakt={controller.setKontakt}
      onChangeAbspielVon={controller.setAbspielVon}
      onChangeAbspielBis={controller.setAbspielBis}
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
      open={resetOpen}
      onOpenChange={setResetOpen}
      title="Entwurf verwerfen?"
      description="Alle Szenen, hochgeladenen Medien und Angaben dieses Entwurfs werden gelöscht."
      confirmLabel="Verwerfen"
      destructive
      busy={resetBusy}
      onConfirm={() => void handleConfirmReset()}
    />
  );

  if (!isCompatible) {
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
        {resetDialog}
      </main>
    );
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col bg-black">
      {topBar}
      <MobileMiniWallStrip
        activeScene={activeScene}
        assets={controller.assets}
        focus={focus}
        onSelectFocus={setFocus}
        bezelPx={controller.bezelPx}
      />
      <MobileWallStage
        bezelPx={controller.bezelPx}
        timeline={sceneTimeline}
        assets={controller.assets}
        clock={clock}
        focus={focus}
        onSelectFocus={setFocus}
        activeScene={activeScene}
        activeClip={activeClip}
        activeAsset={activeAsset}
        panMode={panMode}
        onExitPanMode={() => setPanMode(false)}
        onUpdateVersatz={handleUpdateVersatz}
        onOpenMediaPicker={() => openSheet('media')}
        canvasHandleRef={canvasHandleRef}
        totalClipsCount={sceneTimeline.clips.length}
      />
      <MobileSceneStrip
        scenes={scenes}
        activeSceneId={activeScene?.id ?? ''}
        totalDuration={totalDuration}
        clock={clock}
        onSelectScene={handleSelectScene}
        onAddScene={handleAddScene}
      />
      <MobileToolDock
        activeSheet={activeSheet}
        activeUploadCount={uploadQueue.activeCount}
        activeSceneMode={activeScene?.mode ?? 'monitors'}
        canEditScene={Boolean(activeScene) && (!isSceneEmpty(activeScene!) || scenes.length > 1)}
        onOpenMedia={() => openSheet('media')}
        onOpenLayout={() => openSheet('layout')}
        onOpenEdit={() => openSheet('edit')}
      />

      <MobileMediaSheet
        open={activeSheet === 'media'}
        onOpenChange={sheetOpenChange('media')}
        targetLabel={targetLabel}
        assets={controller.assets}
        uploadQueue={uploadQueue}
        onUploadFiles={handleUploadFiles}
        onSelectAsset={handleSelectAsset}
        onDeleteAsset={handleDeleteAsset}
      />
      <MobileLayoutSheet
        open={activeSheet === 'layout'}
        onOpenChange={sheetOpenChange('layout')}
        activeScene={activeScene}
        hasActiveAsset={Boolean(sceneSourceAsset)}
        onSelectMonitorsMode={handleMonitorsMode}
        onSelectFullWallMode={handleFullWallMode}
        onApplySameToAllThree={handleSameToAllThree}
      />
      <MobileEditSheet
        open={activeSheet === 'edit'}
        onOpenChange={sheetOpenChange('edit')}
        bezelPx={controller.bezelPx}
        activeScene={activeScene}
        activeSceneIndex={activeIndex}
        sceneCount={scenes.length}
        totalDuration={totalDuration}
        activeClip={activeClip}
        activeAsset={activeAsset}
        activeSlotLabel={activeSlotLabel}
        onChangeSceneDuration={handleSceneDuration}
        onUpdateClip={handleUpdateClip}
        onEnterPanMode={() => setPanMode(true)}
        onMoveScene={handleMoveScene}
        onClearSlot={handleClearSlot}
        onDeleteScene={handleDeleteScene}
      />
      {submitSheet}
      {resetDialog}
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
          {formatTime(currentTime)}
          <span className="text-zinc-500"> / {formatTime(totalDuration)}</span>
        </span>
      </div>
    </div>
  );
}
