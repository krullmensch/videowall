import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import {
  canvasSize,
  monitorRects,
  type Asset,
  type Clip,
  type Timeline,
  type Versatz,
} from '@videowand/shared';
import { NavArrowLeft, NavArrowRight, Plus } from 'iconoir-react';
import { WallPreviewCanvas, type WallPreviewCanvasHandle } from '../WallPreviewCanvas';
import { useVideoPreviewStatus } from '../../hooks/useVideoPreviewStatus';
import { useClockPlaying, useClockTime, type PlaybackClock } from '../../hooks/usePlaybackClock';
import {
  applyPanDelta,
  computeClipPanOverhang,
  type MobileScene,
} from '../../lib/mobileScenes';
import { cn } from '../../lib/ui';

export interface MobileWallStageProps {
  bezelPx: number;
  timeline: Timeline;
  assets: Asset[];
  clock: PlaybackClock;
  focus: 1 | 2 | 3 | 'all';
  onSelectFocus: (next: 1 | 2 | 3 | 'all') => void;
  activeScene: MobileScene | null;
  activeClip: Clip | null;
  activeAsset: Asset | null;
  panMode: boolean;
  onExitPanMode: () => void;
  onUpdateVersatz: (clipId: string, next: Versatz) => void;
  onOpenMediaPicker: () => void;
  canvasHandleRef: RefObject<WallPreviewCanvasHandle | null>;
  totalClipsCount: number;
}

const EDGE_SAFE_PX = 24;
const SWIPE_MIN_PX = 40;
const SWIPE_AXIS_RATIO = 1.4;

interface SwipeStart {
  pointerId: number;
  x: number;
  y: number;
}

interface PanStart {
  pointerId: number;
  x: number;
  y: number;
  scaleToWall: number;
  base: Versatz;
}

/**
 * Main mobile preview: owns playback-clock subscriptions so 60 fps ticks never reach the rest of
 * the studio, and handles horizontal monitor swipes plus explicit pan/crop drags.
 */
export function MobileWallStage({
  bezelPx,
  timeline,
  assets,
  clock,
  focus,
  onSelectFocus,
  activeScene,
  activeClip,
  activeAsset,
  panMode,
  onExitPanMode,
  onUpdateVersatz,
  onOpenMediaPicker,
  canvasHandleRef,
  totalClipsCount,
}: MobileWallStageProps) {
  const currentTime = useClockTime(clock);
  const playing = useClockPlaying(clock);

  const stageRef = useRef<HTMLDivElement>(null);
  const swipeRef = useRef<SwipeStart | null>(null);
  const panRef = useRef<PanStart | null>(null);

  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [dragging, setDragging] = useState(false);

  const videoStatus = useVideoPreviewStatus(
    activeAsset?.typ === 'video' ? activeAsset.id : null,
    { enabled: activeAsset?.typ === 'video' },
  );

  useEffect(() => {
    if (playing) setPlaybackBlocked(false);
  }, [playing]);

  const panActive = panMode && Boolean(activeClip && activeAsset);
  const panInfo =
    activeClip && activeAsset
      ? computeClipPanOverhang(activeClip, activeAsset, bezelPx)
      : { overhangX: 0, overhangY: 0, canPan: false };

  // --- Horizontal swipe between monitors 1 ↔ 2 ↔ 3 -------------------------------------------
  const handleSwipeDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (panMode || focus === 'all') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // Leave the viewport edge free for iOS Safari's interactive back-swipe.
    if (e.clientX < EDGE_SAFE_PX || e.clientX > window.innerWidth - EDGE_SAFE_PX) return;
    if (swipeRef.current) return;
    swipeRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
    try {
      // Keep receiving pointerup even if the gesture ends over a floating control.
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture unavailable (jsdom) */
    }
  };

  const handleSwipeUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = swipeRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    swipeRef.current = null;
    if (panMode || focus === 'all') return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) <= Math.abs(dy) * SWIPE_AXIS_RATIO) return;
    const next = (dx < 0 ? Math.min(3, focus + 1) : Math.max(1, focus - 1)) as 1 | 2 | 3;
    if (next !== focus) onSelectFocus(next);
  };

  const handleSwipeCancel = () => {
    swipeRef.current = null;
  };

  // --- Explicit pan / crop drag ----------------------------------------------------------------
  const measureScaleToWall = (surface: HTMLDivElement): number => {
    const canvasEl = stageRef.current?.querySelector('canvas') ?? surface;
    const rect = canvasEl.getBoundingClientRect();
    const refWidth =
      focus === 'all' ? canvasSize(bezelPx).width : monitorRects(bezelPx)[focus - 1]!.width;
    return refWidth / Math.max(1, rect.width);
  };

  const handlePanDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!panActive || !activeClip || !activeAsset) return;
    if (panRef.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const surface = e.currentTarget;
    panRef.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      scaleToWall: measureScaleToWall(surface),
      base: activeClip.versatz ?? { x: 0, y: 0 },
    };
    try {
      surface.setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture unavailable (jsdom) */
    }
    setDragging(true);
  };

  const handlePanMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = panRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !panActive || !activeClip) return;
    const dx = (e.clientX - drag.x) * drag.scaleToWall;
    const dy = (e.clientY - drag.y) * drag.scaleToWall;
    const next = applyPanDelta(drag.base, { x: dx, y: dy }, panInfo);
    if (next.x === (activeClip.versatz?.x ?? 0) && next.y === (activeClip.versatz?.y ?? 0)) return;
    onUpdateVersatz(activeClip.id, next);
  };

  const handlePanEnd = (e?: ReactPointerEvent<HTMLDivElement>) => {
    const drag = panRef.current;
    if (!drag) return;
    if (e && drag.pointerId !== e.pointerId) return;
    panRef.current = null;
    setDragging(false);
  };

  // --- iOS Low Power Mode playback unlock ------------------------------------------------------
  const unlockPlayback = useCallback(async () => {
    setPlaybackBlocked(false);
    await canvasHandleRef.current?.unlockPlayback();
    clock.play();
  }, [canvasHandleRef, clock]);

  const monitorLabel = focus === 'all' ? 'Ganze Wand' : `Monitor ${focus} / 3`;
  const canGoPrev = focus !== 'all' && focus > 1;
  const canGoNext = focus !== 'all' && focus < 3;
  const hasAnySceneClip = activeScene
    ? activeScene.mode === 'alle'
      ? Boolean(activeScene.clip)
      : Object.keys(activeScene.clips).length > 0
    : false;
  const showEmptyCta = !panMode && (focus === 'all' ? !hasAnySceneClip : !activeClip);

  const surfaceClassName = panActive
    ? 'touch-none cursor-grab active:cursor-grabbing'
    : focus === 'all'
      ? ''
      : 'touch-pan-y';

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#050507]">
      {/* Dedicated compact header strip above canvas so monitor frames are never obscured */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 px-3 pt-1">
        {panActive ? (
          <>
            <span className="inline-flex h-7 items-center rounded-full border border-white/10 bg-black/70 px-3 text-[11px] font-medium text-zinc-200">
              Ausschnitt ziehen
            </span>
            <button
              type="button"
              onClick={onExitPanMode}
              className="inline-flex h-9 min-h-[36px] touch-manipulation items-center justify-center rounded-full bg-white px-4 text-[12px] font-semibold text-black shadow-lg transition-colors active:bg-zinc-200"
            >
              Fertig
            </button>
          </>
        ) : (
          <>
            <span className="inline-flex h-7 items-center rounded-full border border-white/10 bg-black/70 px-3 text-[11px] font-medium text-zinc-200">
              {monitorLabel}
            </span>
            {focus !== 'all' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Vorheriger Monitor"
                  disabled={!canGoPrev}
                  onClick={() => onSelectFocus(Math.max(1, focus - 1) as 1 | 2 | 3)}
                  className="inline-flex size-9 touch-manipulation items-center justify-center rounded-full border border-white/10 bg-black/70 text-zinc-200 transition-colors active:bg-white/[0.12] disabled:pointer-events-none disabled:opacity-35"
                >
                  <NavArrowLeft className="size-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Nächster Monitor"
                  disabled={!canGoNext}
                  onClick={() => onSelectFocus(Math.min(3, focus + 1) as 1 | 2 | 3)}
                  className="inline-flex size-9 touch-manipulation items-center justify-center rounded-full border border-white/10 bg-black/70 text-zinc-200 transition-colors active:bg-white/[0.12] disabled:pointer-events-none disabled:opacity-35"
                >
                  <NavArrowRight className="size-4" aria-hidden="true" />
                </button>
              </div>
            )}
          </>
        )}
      </div>

      <div
        ref={stageRef}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-3 pb-2 pt-1"
      >
        <div className="flex h-full min-h-0 w-full flex-col">
          <WallPreviewCanvas
            bezelPx={bezelPx}
            timeline={timeline}
            assets={assets}
            currentTime={currentTime}
            playing={playing}
            selectedClipId={activeClip?.id ?? null}
            focusMonitor={focus}
            interactive={false}
            hideToolbar
            fitHeight
            evictUnusedVideos
            canvasHandleRef={canvasHandleRef}
            onPlaybackBlocked={() => setPlaybackBlocked(true)}
          />
        </div>

        {/* Gesture surface: pointer events never reach the non-interactive canvas. */}
        <div
          className={cn('absolute inset-0 z-10', surfaceClassName)}
          onPointerDown={panActive ? handlePanDown : handleSwipeDown}
          onPointerMove={panActive ? handlePanMove : undefined}
          onPointerUp={panActive ? handlePanEnd : handleSwipeUp}
          onPointerCancel={panActive ? handlePanEnd : handleSwipeCancel}
          onLostPointerCapture={panActive ? handlePanEnd : undefined}
        >
          {panActive && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              data-dragging={dragging ? 'true' : undefined}
            >
              <span className="absolute inset-y-0 left-1/3 w-px bg-white/20" />
              <span className="absolute inset-y-0 left-2/3 w-px bg-white/20" />
              <span className="absolute inset-x-0 top-1/3 h-px bg-white/20" />
              <span className="absolute inset-x-0 top-2/3 h-px bg-white/20" />
            </div>
          )}
        </div>

        {/* Empty slot / empty studio */}
        {showEmptyCta && (
          <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 px-6 text-center">
            <button
              type="button"
              onClick={onOpenMediaPicker}
              className="pointer-events-auto inline-flex min-h-[44px] touch-manipulation items-center gap-1.5 rounded-full bg-white px-5 text-[13px] font-semibold text-black shadow-lg transition-colors active:bg-zinc-200"
            >
              <Plus className="size-4" aria-hidden="true" />
              <span>Medium wählen</span>
            </button>
            {totalClipsCount === 0 && (
              <p className="max-w-[17rem] text-[12px] leading-snug text-zinc-500 text-pretty">
                Wische zwischen Monitor 1–3 oder tippe auf Layout für die ganze Wand.
              </p>
            )}
          </div>
        )}

        {/* Video preview conversion hint */}
        {activeAsset?.typ === 'video' && videoStatus.status === 'processing' && (
          <span className="pointer-events-none absolute bottom-2 left-2 z-20 inline-flex h-7 items-center gap-1.5 rounded-full border border-white/10 bg-black/70 px-2.5 text-[11px] text-zinc-200 backdrop-blur">
            <span className="size-1.5 animate-pulse rounded-full bg-sky-400" aria-hidden="true" />
            Video wird konvertiert…
          </span>
        )}

        {/* Full-wall bezel note */}
        {!panActive && focus === 'all' && activeScene?.mode === 'alle' && (
          <span className="pointer-events-none absolute bottom-2 right-2 z-20 inline-flex h-7 items-center rounded-full border border-white/10 bg-black/60 px-2.5 text-[10px] text-zinc-400 backdrop-blur">
            Steg-Abstand aktiv
          </span>
        )}

        {/* iOS Low Power Mode blocked playback */}
        {playbackBlocked && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 px-6 backdrop-blur-[1px]">
            <button
              type="button"
              onClick={() => void unlockPlayback()}
              className="inline-flex min-h-[44px] touch-manipulation items-center justify-center rounded-full bg-white px-5 text-[13px] font-semibold text-black shadow-lg transition-colors active:bg-zinc-200"
            >
              Tippen zum Abspielen
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
