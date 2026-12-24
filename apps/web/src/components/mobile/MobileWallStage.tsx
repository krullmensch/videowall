import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type UIEvent as ReactUIEvent,
} from 'react';
import {
  canvasSize,
  monitorRects,
  type Asset,
  type Clip,
  type Timeline,
  type Versatz,
} from '@videowand/shared';
import { PauseSolid, PlaySolid, Plus } from 'iconoir-react';
import { WallPreviewCanvas, type WallPreviewCanvasHandle } from '../WallPreviewCanvas';
import { useVideoPreviewStatus } from '../../hooks/useVideoPreviewStatus';
import { useClockPlaying, useClockTime, type PlaybackClock } from '../../hooks/usePlaybackClock';
import { applyPanDelta, computeClipPanOverhang } from '../../lib/timelineOps';
import { cn } from '../../lib/ui';
import { activeClipsAt } from './useActiveClips';

export interface MobileWallStageProps {
  bezelPx: number;
  timeline: Timeline;
  assets: Asset[];
  clock: PlaybackClock;
  focus: 1 | 2 | 3 | 'all';
  onSelectFocus: (next: 1 | 2 | 3 | 'all') => void;
  /** Selected clip: pan target and video-conversion hint. */
  activeClip: Clip | null;
  activeAsset: Asset | null;
  panMode: boolean;
  onExitPanMode: () => void;
  onUpdateVersatz: (clipId: string, next: Versatz) => void;
  onOpenMediaPicker: () => void;
  canvasHandleRef: RefObject<WallPreviewCanvasHandle | null>;
  /** Tutorial mode: all interactions are no-ops. */
  readOnly?: boolean;
}

const FLASH_MS = 600;
const MONITOR_SLOTS = [1, 2, 3] as const;
const PROGRAMMATIC_IDLE_MS = 180;
const PROGRAMMATIC_SAFETY_MS = 1000;

interface PanStart {
  pointerId: number;
  x: number;
  y: number;
  scaleToWall: number;
  base: Versatz;
}

/**
 * Main mobile preview: renders the full wall once and presents the three monitors as a snappy
 * horizontal snap-scroll carousel (Monitor 2 peeks in from the right). `Gesamt` zooms the same wall
 * out so all three monitors fit on screen. Also owns the playback-clock subscriptions (so 60 fps
 * ticks never reach the rest of the studio) and explicit pan/crop drags.
 */
export function MobileWallStage({
  bezelPx,
  timeline,
  assets,
  clock,
  focus,
  onSelectFocus,
  activeClip,
  activeAsset,
  panMode,
  onExitPanMode,
  onUpdateVersatz,
  onOpenMediaPicker,
  canvasHandleRef,
  readOnly = false,
}: MobileWallStageProps) {
  const currentTime = useClockTime(clock);
  const playing = useClockPlaying(clock);

  const stageRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const panRef = useRef<PanStart | null>(null);

  // --- stage size (ResizeObserver with a sane SSR/jsdom fallback) --------------------------------
  const [stageSize, setStageSize] = useState({ width: 390, height: 420 });

  useEffect(() => {
    const el = scrollerRef.current ?? stageRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth || el.getBoundingClientRect?.().width || 0;
      const h = el.clientHeight || el.getBoundingClientRect?.().height || 0;
      if (w > 0 && h > 0) setStageSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      measure();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // --- carousel / overview geometry --------------------------------------------------------------
  const wall = canvasSize(bezelPx);
  const rects = monitorRects(bezelPx);
  const monitorWallW = rects[0]!.width;
  const monitorWallH = rects[0]!.height;
  const monitorAspect = monitorWallW / monitorWallH;
  const innerH = Math.max(120, stageSize.height - 16);
  const innerW = Math.max(120, stageSize.width - 24);
  // Cap at 70% of the stage width so the neighbouring monitor visibly peeks in from the right.
  const monitorW = Math.max(80, Math.min(innerH * monitorAspect, stageSize.width * 0.7));
  const monitorH = monitorW / monitorAspect;
  const carouselWallW = monitorW * (wall.width / monitorWallW);
  const carouselWallH = monitorH;
  const bezelCssPx = carouselWallW * (bezelPx / wall.width);
  const stepCssPx = monitorW + bezelCssPx;
  const sidePad = Math.max(0, (stageSize.width - monitorW) / 2);
  const wallAspect = wall.width / wall.height;
  const overviewWallW = Math.min(innerW, innerH * wallAspect);
  const overviewWallH = overviewWallW / wallAspect;
  const zoomOutScale = carouselWallW > 0 ? Math.min(1, overviewWallW / carouselWallW) : 1;

  // --- playback / video hints --------------------------------------------------------------------
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [flash, setFlash] = useState<{ key: number; playing: boolean } | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current);
    },
    [],
  );

  const videoStatus = useVideoPreviewStatus(
    activeAsset?.typ === 'video' ? activeAsset.id : null,
    { enabled: activeAsset?.typ === 'video' },
  );

  useEffect(() => {
    if (playing) setPlaybackBlocked(false);
  }, [playing]);

  useEffect(() => {
    if (readOnly) setPlaybackBlocked(false);
  }, [readOnly]);

  const totalClipsCount = timeline.clips.length;
  // Re-computed per tick anyway (this component follows the clock).
  const playheadClips = activeClipsAt(timeline, currentTime);
  const wallClipActive = playheadClips.alle !== null;
  const panActive = panMode && Boolean(activeClip && activeAsset);
  const panInfo =
    activeClip && activeAsset
      ? computeClipPanOverhang(activeClip, activeAsset, bezelPx)
      : { overhangX: 0, overhangY: 0, canPan: false };

  // --- scroll <-> focus sync (carousel) ----------------------------------------------------------
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const prevFocusRef = useRef(focus);
  const programmaticScrollRef = useRef(false);
  const programmaticTargetRef = useRef<number | null>(null);
  const programmaticTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const programmaticIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollDrivenFocusRef = useRef<1 | 2 | 3 | null>(null);
  const initializedScrollRef = useRef(false);
  const [overviewScrollLeft, setOverviewScrollLeft] = useState(0);

  const cancelProgrammaticScroll = useCallback(() => {
    programmaticScrollRef.current = false;
    programmaticTargetRef.current = null;
    if (programmaticTimerRef.current !== null) {
      clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = null;
    }
    if (programmaticIdleTimerRef.current !== null) {
      clearTimeout(programmaticIdleTimerRef.current);
      programmaticIdleTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelProgrammaticScroll, [cancelProgrammaticScroll]);

  // Native `scrollend` lets us release the programmatic lock early (when supported).
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.addEventListener?.('scrollend', cancelProgrammaticScroll);
    return () => scroller.removeEventListener?.('scrollend', cancelProgrammaticScroll);
  }, [cancelProgrammaticScroll]);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const prevFocus = prevFocusRef.current;
    prevFocusRef.current = focus;
    if (!scroller) return;

    if (focus === 'all') {
      cancelProgrammaticScroll();
      if (prevFocus !== 'all') {
        // Entering the zoomed-out overview: capture synchronously before paint.
        setOverviewScrollLeft(scroller.scrollLeft || 0);
      } else if (stepCssPx > 0) {
        // Initial 'all' mount or resize while in overview: center the wall on Monitor 2.
        scroller.scrollLeft = stepCssPx;
        setOverviewScrollLeft(stepCssPx);
      }
      return;
    }

    if (stepCssPx <= 0) return;
    if (scrollDrivenFocusRef.current === focus) {
      // The user's own swipe already placed us on this monitor.
      scrollDrivenFocusRef.current = null;
      initializedScrollRef.current = true;
      return;
    }

    const left = (focus - 1) * stepCssPx;
    const instant = !initializedScrollRef.current || prevFocus === 'all' || prevFocus === focus;
    initializedScrollRef.current = true;
    cancelProgrammaticScroll();
    if (instant) {
      if (typeof scroller.scrollTo === 'function') {
        try {
          scroller.scrollTo({ left, behavior: 'auto' });
        } catch {
          /* jsdom */
        }
      }
      scroller.scrollLeft = left;
    } else {
      programmaticScrollRef.current = true;
      programmaticTargetRef.current = left;
      if (typeof scroller.scrollTo === 'function') {
        try {
          scroller.scrollTo({ left, behavior: 'smooth' });
        } catch {
          scroller.scrollLeft = left;
        }
      } else {
        scroller.scrollLeft = left;
      }
      programmaticTimerRef.current = setTimeout(cancelProgrammaticScroll, PROGRAMMATIC_SAFETY_MS);
    }
  }, [focus, stepCssPx, stageSize.width, stageSize.height, cancelProgrammaticScroll]);

  const handleScroll = (e: ReactUIEvent<HTMLDivElement>) => {
    if (readOnly) return;
    if (focusRef.current === 'all' || panActive || stepCssPx <= 0) {
      return;
    }
    const scrollLeft = e.currentTarget.scrollLeft;
    if (programmaticScrollRef.current) {
      const target = programmaticTargetRef.current;
      if (target !== null && Math.abs(scrollLeft - target) < 1.5) {
        cancelProgrammaticScroll();
        return;
      }
      if (programmaticIdleTimerRef.current !== null) clearTimeout(programmaticIdleTimerRef.current);
      programmaticIdleTimerRef.current = setTimeout(cancelProgrammaticScroll, PROGRAMMATIC_IDLE_MS);
      return;
    }
    const nearest = Math.max(
      1,
      Math.min(3, Math.round(scrollLeft / stepCssPx) + 1),
    ) as 1 | 2 | 3;
    if (nearest !== focusRef.current) {
      scrollDrivenFocusRef.current = nearest;
      onSelectFocus(nearest);
    }
  };

  // --- pan / crop drag ---------------------------------------------------------------------------
  const showFlash = (nowPlaying: boolean) => {
    if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current);
    setFlash((prev) => ({ key: (prev?.key ?? 0) + 1, playing: nowPlaying }));
    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = null;
      setFlash(null);
    }, FLASH_MS);
  };

  /** The canvas always renders the full wall, so wall pixels per CSS pixel use the full wall width. */
  const measureScaleToWall = (surface: HTMLDivElement): number => {
    const canvasEl = stageRef.current?.querySelector('canvas') ?? surface;
    const rect = canvasEl.getBoundingClientRect();
    return canvasSize(bezelPx).width / Math.max(1, rect.width);
  };

  const handlePanDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (readOnly) return;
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

  // --- iOS Low Power Mode playback unlock --------------------------------------------------------
  const unlockPlayback = useCallback(async () => {
    setPlaybackBlocked(false);
    await canvasHandleRef.current?.unlockPlayback();
    clock.play();
  }, [canvasHandleRef, clock]);

  // Paused on an empty spot of the focused monitor (or an empty timeline): offer to add media there.
  const focusEmpty =
    focus === 'all'
      ? !wallClipActive && !playheadClips[1] && !playheadClips[2] && !playheadClips[3]
      : !wallClipActive && !playheadClips[focus];
  const showEmptyCta = !panMode && (totalClipsCount === 0 || (!playing && focusEmpty));

  // --- monitor snap frame interactions -----------------------------------------------------------
  const handleSnapClick = (slot: 1 | 2 | 3) => {
    if (readOnly) return;
    if (panActive) return;
    if (focus !== 'all' && slot !== focus) {
      onSelectFocus(slot);
      return;
    }
    // Tap on the focused monitor (or anywhere in the overview): play / pause.
    if (totalClipsCount === 0 || playbackBlocked || clock.getTotal() <= 0) return;
    const willPlay = !clock.getPlaying();
    clock.togglePlay();
    showFlash(willPlay);
  };

  const carouselMode = focus !== 'all' && !panActive;
  const panFrameW = activeClip?.bereich === 'alle' ? overviewWallW : monitorW;
  const panFrameH = activeClip?.bereich === 'alle' ? overviewWallH : monitorH;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#050507]">
      <div
        ref={stageRef}
        data-stage-mode={focus === 'all' ? 'overview' : 'carousel'}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
      >
        <div
          ref={scrollerRef}
          onScroll={handleScroll}
          onPointerDown={cancelProgrammaticScroll}
          onTouchStart={cancelProgrammaticScroll}
          className={cn(
            'no-scrollbar flex h-full w-full items-center',
            focus === 'all' || panActive
              ? 'overflow-hidden touch-pan-y'
              : 'overflow-x-auto overflow-y-hidden snap-x snap-mandatory touch-pan-x',
          )}
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          <div aria-hidden="true" className="h-px shrink-0" style={{ width: sidePad }} />
          <div
            data-stage-wall
            style={{
              width: carouselWallW,
              height: carouselWallH,
              flexShrink: 0,
              position: 'relative',
              transform:
                focus === 'all'
                  ? `translate3d(${overviewScrollLeft - stepCssPx}px, 0, 0) scale(${zoomOutScale})`
                  : 'translate3d(0, 0, 0) scale(1)',
              transformOrigin: 'center center',
            }}
            className="transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          >
            <div className="absolute inset-0 flex">
              <WallPreviewCanvas
                bezelPx={bezelPx}
                timeline={timeline}
                assets={assets}
                currentTime={currentTime}
                playing={playing}
                selectedClipId={activeClip?.id ?? null}
                focusMonitor="all"
                interactive={false}
                hideToolbar
                fillContainer
                evictUnusedVideos
                ancestorScale={focus === 'all' ? zoomOutScale : 1}
                canvasHandleRef={canvasHandleRef}
                readOnly={readOnly}
                onPlaybackBlocked={() => {
                  clock.pause();
                  if (!readOnly) setPlaybackBlocked(true);
                }}
              />
            </div>

            {/* Snap targets: one per monitor, aligned with the bezel gaps of the rendered wall. */}
            <div
              className="relative z-10 flex h-full items-stretch"
              style={{ gap: bezelCssPx }}
            >
              {MONITOR_SLOTS.map((slot) => {
                const isActive = focus === slot;
                return (
                  <button
                    key={slot}
                    type="button"
                    data-monitor-snap={slot}
                    aria-label={`Vorschau Monitor ${slot}`}
                    aria-pressed={isActive}
                    style={{ width: monitorW }}
                    className="relative block h-full shrink-0 cursor-pointer touch-manipulation select-none snap-center snap-always rounded-[3px] border-0 bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                    onClick={() => handleSnapClick(slot)}
                  >
                    {carouselMode && !isActive && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 bg-black/40 transition-opacity duration-200"
                      />
                    )}
                    {carouselMode && isActive && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/25"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
          <div aria-hidden="true" className="h-px shrink-0" style={{ width: sidePad }} />
        </div>

        {/* Explicit pan / crop surface (covers the whole stage while dragging an overhang). */}
        {panActive && (
          <div
            data-testid="wall-pan-surface"
            className={cn(
              'absolute inset-0 z-20 touch-none',
              dragging ? 'cursor-grabbing' : 'cursor-grab',
            )}
            onPointerDown={handlePanDown}
            onPointerMove={handlePanMove}
            onPointerUp={handlePanEnd}
            onPointerCancel={handlePanEnd}
            onLostPointerCapture={handlePanEnd}
          >
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                aria-hidden="true"
                data-dragging={dragging ? 'true' : undefined}
                className="relative"
                style={{ width: panFrameW, height: panFrameH }}
              >
                <span className="absolute inset-y-0 left-1/3 w-px bg-white/20" />
                <span className="absolute inset-y-0 left-2/3 w-px bg-white/20" />
                <span className="absolute inset-x-0 top-1/3 h-px bg-white/20" />
                <span className="absolute inset-x-0 top-2/3 h-px bg-white/20" />
              </div>
            </div>
          </div>
        )}

        {/* Floating pan bar (only while dragging the crop) */}
        {panActive && (
          <div className="pointer-events-none absolute inset-x-3 top-2 z-30 flex items-center justify-between gap-2">
            <span className="inline-flex h-7 items-center rounded-full border border-white/10 bg-black/70 px-3 text-[11px] font-medium text-zinc-200 backdrop-blur">
              Ausschnitt ziehen
            </span>
            <button
              type="button"
              onClick={onExitPanMode}
              className="pointer-events-auto inline-flex min-h-[44px] touch-manipulation items-center justify-center rounded-full bg-white px-5 text-[13px] font-semibold text-black shadow-lg transition-colors active:bg-zinc-200"
            >
              Fertig
            </button>
          </div>
        )}

        {/* Tap-to-play feedback */}
        {flash && (
          <span
            key={flash.key}
            aria-hidden="true"
            data-testid="stage-play-flash"
            className="pointer-events-none absolute left-1/2 top-1/2 z-20 inline-flex size-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-[2px] animate-pulse motion-reduce:animate-none"
          >
            {flash.playing ? (
              <PlaySolid className="size-6" aria-hidden="true" />
            ) : (
              <PauseSolid className="size-6" aria-hidden="true" />
            )}
          </span>
        )}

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
              <p className="max-w-[17rem] text-[12px] leading-snug text-zinc-400 text-pretty">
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
        {!panActive && focus === 'all' && wallClipActive && (
          <span className="pointer-events-none absolute bottom-3 right-3 z-20 inline-flex h-7 items-center rounded-full border border-white/10 bg-black/60 px-2.5 text-[11px] text-zinc-300 backdrop-blur">
            Steg-Abstand aktiv
          </span>
        )}

        {/* iOS Low Power Mode blocked playback */}
        {!readOnly && playbackBlocked && (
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
