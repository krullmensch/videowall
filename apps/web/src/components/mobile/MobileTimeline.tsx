import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { Minus, Pause, Play, Plus, Xmark } from 'iconoir-react';
import { computeTimelineDuration, type Asset, type Clip, type ClipBereich, type Timeline } from '@videowand/shared';
import { ClipFilmstrip } from '../ClipFilmstrip';
import { useClockPlaying, useClockTime, type PlaybackClock } from '../../hooks/usePlaybackClock';
import { collectSnapPoints, resolveDrop, snapTime } from '../../lib/timelineOps';
import { cn } from '../../lib/ui';
import { formatClockDuration } from './MobileTopBar';

export interface MobileTimelineProps {
  timeline: Timeline;
  assets: Asset[];
  clock: PlaybackClock;
  selectedClipId: string | null;
  onSelectClip: (clipId: string | null) => void;
  onMoveClip: (clipId: string, desiredStart: number, bereich: ClipBereich) => void;
  onTrimImage: (clipId: string, edge: 'start' | 'end', t: number) => void;
  onDeleteClip: (clipId: string) => void;
  onUserScrub?: () => void;
  readOnly?: boolean;
}

const LANE_HEIGHT = 44;
const LANES = [1, 2, 3] as const;
const RULER_HEIGHT = 20;
const DEFAULT_PX_PER_SEC = 40;
const MIN_PX_PER_SEC = 10;
const MAX_PX_PER_SEC = 160;
const SNAP_PX = 10;
/** Same distance the studio uses when resolving the drop; drives the red preview outline. */
const DROP_MAX_DISTANCE = 2;
const DRAG_THRESHOLD_PX = 4;
/** Scroll events keep coming after touchend (iOS momentum); the scrub ends after this quiet time. */
const SCROLL_SETTLE_MS = 150;
const SELECTION_COLOR = '#facc15';

const ms = (n: number) => Math.round(n * 1000) / 1000;
const clampZoom = (pps: number) => Math.min(MAX_PX_PER_SEC, Math.max(MIN_PX_PER_SEC, pps));

/** Stable callbacks for the memoized lanes; they read the latest props through a ref. */
interface TimelineActions {
  getClips(): readonly Clip[];
  getPlayhead(): number;
  getScrollLeft(): number;
  select(clipId: string | null): void;
  move(clipId: string, desiredStart: number, bereich: ClipBereich): void;
  trim(clipId: string, edge: 'start' | 'end', t: number): void;
  remove(clipId: string): void;
}

/** Snaps the clip's start or end (whichever is closer) to the given points. */
function snapClipStart(raw: number, dauer: number, points: readonly number[], tolerance: number): number {
  const byStart = snapTime(raw, points, tolerance);
  const byEnd = snapTime(raw + dauer, points, tolerance) - dauer;
  const dStart = byStart !== raw ? Math.abs(byStart - raw) : Infinity;
  const dEnd = byEnd !== raw ? Math.abs(byEnd - raw) : Infinity;
  const snapped = dEnd < dStart ? byEnd : dStart < Infinity ? byStart : raw;
  return ms(Math.max(0, snapped));
}

/** Window-level pointer tracking for one gesture (the codebase pattern; survives leaving the element). */
function trackPointer(
  pointerId: number,
  onMove: (e: PointerEvent) => void,
  onEnd: (e: PointerEvent, cancelled: boolean) => void,
) {
  const move = (e: PointerEvent) => {
    if (e.pointerId === pointerId) onMove(e);
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    cleanup();
    onEnd(e, false);
  };
  const cancel = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    cleanup();
    onEnd(e, true);
  };
  const cleanup = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  return cleanup;
}

/** The only part that subscribes to the clock at 60 fps. */
function TransportControls({
  clock,
  totalDuration,
  readOnly,
}: {
  clock: PlaybackClock;
  totalDuration: number;
  readOnly: boolean;
}) {
  const currentTime = useClockTime(clock);
  const playing = useClockPlaying(clock);
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        aria-label={playing ? 'Pause' : 'Abspielen'}
        onClick={() => {
          if (readOnly) return;
          clock.togglePlay();
        }}
        className="inline-flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-lg border border-white/10 bg-[#111114] text-zinc-100 transition-colors active:bg-white/[0.12]"
      >
        {playing ? <Pause className="size-4" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}
      </button>
      <span className="font-mono text-[11px] tabular-nums text-zinc-300">
        {formatClockDuration(Math.min(currentTime, totalDuration))} / {formatClockDuration(totalDuration)}
      </span>
    </div>
  );
}

const ZoomControls = memo(function ZoomControls({
  onZoomOut,
  onZoomIn,
  canZoomOut,
  canZoomIn,
}: {
  onZoomOut: () => void;
  onZoomIn: () => void;
  canZoomOut: boolean;
  canZoomIn: boolean;
}) {
  const cls =
    'inline-flex size-9 touch-manipulation items-center justify-center rounded-lg border border-white/10 bg-[#111114] text-zinc-200 transition-colors active:bg-white/[0.12] disabled:opacity-40';
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" aria-label="Herauszoomen" onClick={onZoomOut} disabled={!canZoomOut} className={cls}>
        <Minus className="size-4" aria-hidden="true" />
      </button>
      <button type="button" aria-label="Hineinzoomen" onClick={onZoomIn} disabled={!canZoomIn} className={cls}>
        <Plus className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
});

const RULER_STEPS = [1, 2, 5, 10, 15, 30, 60];

const TimelineRuler = memo(function TimelineRuler({ duration, pxPerSec }: { duration: number; pxPerSec: number }) {
  const step = RULER_STEPS.find((s) => s * pxPerSec >= 44) ?? 60;
  const ticks: number[] = [];
  for (let t = 0; t <= duration + step; t += step) ticks.push(t);
  return (
    <div className="relative" style={{ height: RULER_HEIGHT }} aria-hidden="true">
      {ticks.map((t) => (
        <div key={t} className="absolute bottom-0 top-0" style={{ left: t * pxPerSec }}>
          <div className="absolute bottom-0 h-1.5 w-px bg-white/25" />
          <span className="absolute left-1 top-0.5 font-mono text-[9px] tabular-nums text-zinc-500">
            {formatClockDuration(t)}
          </span>
          <div className="absolute bottom-0 h-1 w-px bg-white/15" style={{ left: (step * pxPerSec) / 2 }} />
        </div>
      ))}
    </div>
  );
});

interface ClipBlockProps {
  clip: Clip;
  asset: Asset | undefined;
  pxPerSec: number;
  selected: boolean;
  readOnly: boolean;
  actions: TimelineActions;
}

interface DragPreview {
  start: number;
  bereich: ClipBereich;
  invalid: boolean;
}

const ClipBlock = memo(function ClipBlock({ clip, asset, pxPerSec, selected, readOnly, actions }: ClipBlockProps) {
  const [drag, setDrag] = useState<DragPreview | null>(null);
  const dragRef = useRef<DragPreview | null>(null);
  const suppressClickRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const isWall = clip.bereich === 'alle';
  const lane: 1 | 2 | 3 = clip.bereich === 'alle' ? 1 : clip.bereich;
  const height = isWall ? LANE_HEIGHT * LANES.length : LANE_HEIGHT;
  const widthPx = clip.dauer * pxPerSec;
  const isImage = asset?.typ === 'bild' && clip.inPunkt === undefined;

  const onBodyPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    suppressClickRef.current = false;
    // Unselected clips never move: leave the gesture to native scrolling.
    if (readOnly || !selected || cleanupRef.current) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const scroll0 = actions.getScrollLeft();
    let moved = false;
    cleanupRef.current = trackPointer(
      e.pointerId,
      (ev) => {
        const dx = ev.clientX - x0 + (actions.getScrollLeft() - scroll0);
        const dy = ev.clientY - y0;
        if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        moved = true;
        const clips = actions.getClips();
        const points = collectSnapPoints(clips, clip.id, actions.getPlayhead());
        const start = snapClipStart(clip.start + dx / pxPerSec, clip.dauer, points, SNAP_PX / pxPerSec);
        const bereich: ClipBereich = isWall
          ? 'alle'
          : (Math.min(3, Math.max(1, lane + Math.round(dy / LANE_HEIGHT))) as 1 | 2 | 3);
        const next = { start, bereich, invalid: resolveDrop(clips, clip, start, bereich, DROP_MAX_DISTANCE) === null };
        dragRef.current = next;
        setDrag(next);
      },
      (_ev, cancelled) => {
        cleanupRef.current = null;
        const last = dragRef.current;
        dragRef.current = null;
        setDrag(null);
        if (!moved || !last) return;
        suppressClickRef.current = true;
        if (cancelled || (last.start === clip.start && last.bereich === clip.bereich)) return;
        actions.move(clip.id, last.start, last.bereich);
      },
    );
  };

  const onHandlePointerDown = (edge: 'start' | 'end') => (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (readOnly || cleanupRef.current) return;
    const x0 = e.clientX;
    const scroll0 = actions.getScrollLeft();
    const origin = edge === 'start' ? clip.start : clip.start + clip.dauer;
    cleanupRef.current = trackPointer(
      e.pointerId,
      (ev) => {
        const dx = ev.clientX - x0 + (actions.getScrollLeft() - scroll0);
        const points = collectSnapPoints(actions.getClips(), clip.id, actions.getPlayhead());
        const t = snapTime(origin + dx / pxPerSec, points, SNAP_PX / pxPerSec);
        actions.trim(clip.id, edge, ms(Math.max(0, t)));
      },
      () => {
        cleanupRef.current = null;
      },
    );
  };

  const offsetX = drag ? (drag.start - clip.start) * pxPerSec : 0;
  const offsetY = drag && !isWall && drag.bereich !== 'alle' ? (drag.bereich - lane) * LANE_HEIGHT : 0;

  return (
    <div
      data-clip-id={clip.id}
      data-span={isWall ? '3' : '1'}
      data-invalid={drag?.invalid ? 'true' : undefined}
      onPointerDown={onBodyPointerDown}
      onClick={(e) => {
        e.stopPropagation();
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        actions.select(clip.id);
      }}
      className={cn('absolute select-none [-webkit-touch-callout:none]', selected ? 'z-10' : 'z-0', drag && 'z-20')}
      style={{
        left: clip.start * pxPerSec,
        top: (lane - 1) * LANE_HEIGHT,
        width: widthPx,
        height,
        transform: drag ? `translate(${offsetX}px, ${offsetY}px)` : undefined,
        touchAction: selected ? 'none' : undefined,
      }}
    >
      <div className="h-full overflow-hidden rounded-lg border border-black/40">
        <ClipFilmstrip asset={asset} clip={clip} widthPx={widthPx} heightPx={height} />
      </div>
      {(selected || drag) && (
        <div
          data-testid="clip-selection-frame"
          className="pointer-events-none absolute inset-0 rounded-lg border-2"
          style={{ borderColor: drag?.invalid ? '#ef4444' : SELECTION_COLOR }}
        />
      )}
      {selected && isImage && (
        <>
          <button
            type="button"
            aria-label="Anfang trimmen"
            onPointerDown={onHandlePointerDown('start')}
            onClick={(e) => e.stopPropagation()}
            className="absolute -left-3.5 top-0 flex h-full w-5 items-center justify-center rounded-l-md text-sm font-bold text-black"
            style={{ backgroundColor: SELECTION_COLOR, touchAction: 'none' }}
          >
            ‹
          </button>
          <button
            type="button"
            aria-label="Ende trimmen"
            onPointerDown={onHandlePointerDown('end')}
            onClick={(e) => e.stopPropagation()}
            className="absolute -right-3.5 top-0 flex h-full w-5 items-center justify-center rounded-r-md text-sm font-bold text-black"
            style={{ backgroundColor: SELECTION_COLOR, touchAction: 'none' }}
          >
            ›
          </button>
        </>
      )}
      {selected && (
        <button
          type="button"
          aria-label="Clip löschen"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            actions.remove(clip.id);
          }}
          className={cn(
            'absolute -top-2 z-30 flex size-6 items-center justify-center rounded-full border border-black/40 text-black',
            isImage ? 'right-2' : '-right-2',
          )}
          style={{ backgroundColor: SELECTION_COLOR, touchAction: 'none' }}
        >
          <Xmark className="size-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
});

const TimelineLanes = memo(function TimelineLanes({
  clips,
  assetsById,
  pxPerSec,
  selectedClipId,
  readOnly,
  actions,
}: {
  clips: readonly Clip[];
  assetsById: Map<string, Asset>;
  pxPerSec: number;
  selectedClipId: string | null;
  readOnly: boolean;
  actions: TimelineActions;
}) {
  return (
    <div data-testid="timeline-lanes" className="relative" style={{ height: LANE_HEIGHT * LANES.length }}>
      {clips.map((clip) => (
        <ClipBlock
          key={clip.id}
          clip={clip}
          asset={assetsById.get(clip.assetId)}
          pxPerSec={pxPerSec}
          selected={clip.id === selectedClipId}
          readOnly={readOnly}
          actions={actions}
        />
      ))}
    </div>
  );
});

/** Keeps scroll position ⇔ clock time in sync; returns the scroller handlers. */
function useScrollClockSync(
  scrollerRef: RefObject<HTMLDivElement | null>,
  clock: PlaybackClock,
  pxPerSec: number,
  latest: RefObject<MobileTimelineProps>,
) {
  const pxRef = useRef(pxPerSec);
  pxRef.current = pxPerSec;
  const fingerDownRef = useRef(false);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrubbingRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  /** scrollLeft read back after our last programmatic write; its (late) scroll event is an echo. */
  const programmaticLeftRef = useRef<number | null>(null);

  const userActive = () => fingerDownRef.current || settleTimerRef.current !== null;

  /** Programmatic scroll: never counts as a user scrub. */
  const scrollToTime = useCallback(
    (t: number) => {
      const el = scrollerRef.current;
      if (!el) return;
      const x = t * pxRef.current;
      if (Math.abs(el.scrollLeft - x) <= 0.5) return;
      el.scrollLeft = x;
      programmaticLeftRef.current = el.scrollLeft;
    },
    [scrollerRef],
  );

  const flushSeek = useCallback(() => {
    rafRef.current = null;
    const pending = pendingSeekRef.current;
    pendingSeekRef.current = null;
    if (pending !== null) clock.seek(pending);
  }, [clock]);

  const endScrub = useCallback(() => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafRef.current);
    flushSeek();
    // Stay paused: resuming here would run outside a user gesture (iOS media unlock in onBeforePlay).
    scrubbingRef.current = false;
  }, [flushSeek]);

  const restartSettle = useCallback(() => {
    if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      if (!fingerDownRef.current) endScrub();
    }, SCROLL_SETTLE_MS);
  }, [endScrub]);

  // Clock → scroll (playback, external seeks). Skipped while the user is touching/scrolling.
  useEffect(
    () =>
      clock.subscribeTime(() => {
        if (!userActive()) scrollToTime(clock.getTime());
      }),
    [clock, scrollToTime],
  );

  // Zoom change: keep the playhead time under the centre line.
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollLeft = clock.getTime() * pxPerSec;
    programmaticLeftRef.current = el.scrollLeft;
  }, [clock, pxPerSec, scrollerRef]);

  useEffect(
    () => () => {
      if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);
      if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el || latest.current.readOnly || !userActive()) return;
    if (!scrubbingRef.current) {
      const echo = programmaticLeftRef.current;
      if (echo !== null && Math.abs(el.scrollLeft - echo) <= 1) return;
      scrubbingRef.current = true;
      if (clock.getPlaying()) clock.pause();
      latest.current.onUserScrub?.();
    }
    pendingSeekRef.current = Math.max(0, el.scrollLeft / pxRef.current);
    if (rafRef.current === null) {
      if (typeof requestAnimationFrame === 'function') rafRef.current = requestAnimationFrame(flushSeek);
      else flushSeek();
    }
    restartSettle();
  }, [clock, flushSeek, latest, restartSettle, scrollerRef]);

  const fingerDown = useCallback(() => {
    fingerDownRef.current = true;
  }, []);

  const fingerUp = useCallback(() => {
    if (!fingerDownRef.current) return;
    fingerDownRef.current = false;
    restartSettle();
  }, [restartSettle]);

  return { onScroll, fingerDown, fingerUp, restartSettle };
}

/**
 * Multi-track touch timeline: fixed centre playhead, horizontal scroll ⇔ clock time,
 * lanes 1·2·3 plus wall clips spanning all three. Positions derive from time × px/s.
 */
export function MobileTimeline(props: MobileTimelineProps) {
  const { timeline, assets, clock, selectedClipId, readOnly = false } = props;
  const latest = useRef(props);
  latest.current = props;

  const [pxPerSec, setPxPerSec] = useState(DEFAULT_PX_PER_SEC);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const pxRef = useRef(pxPerSec);
  pxRef.current = pxPerSec;
  const duration = useMemo(() => computeTimelineDuration(timeline), [timeline]);
  const assetsById = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

  const actions = useMemo<TimelineActions>(
    () => ({
      getClips: () => latest.current.timeline.clips,
      // The time under the centre line (the clock keeps running while a drag freezes the scroll).
      getPlayhead: () => (scrollerRef.current?.scrollLeft ?? 0) / pxRef.current,
      getScrollLeft: () => scrollerRef.current?.scrollLeft ?? 0,
      select: (id) => {
        if (!latest.current.readOnly) latest.current.onSelectClip(id);
      },
      move: (id, start, bereich) => {
        if (!latest.current.readOnly) latest.current.onMoveClip(id, start, bereich);
      },
      trim: (id, edge, t) => {
        if (!latest.current.readOnly) latest.current.onTrimImage(id, edge, t);
      },
      remove: (id) => {
        if (!latest.current.readOnly) latest.current.onDeleteClip(id);
      },
    }),
    [],
  );

  const { onScroll, fingerDown, fingerUp, restartSettle } = useScrollClockSync(scrollerRef, clock, pxPerSec, latest);

  // Two-pointer pinch zoom. Pointer ups/moves are tracked on window so ends outside the scroller are seen.
  const pointersRef = useRef(new Map<number, number>());
  const pinchRef = useRef<{ dist: number; pps: number } | null>(null);

  useEffect(() => {
    const pointers = pointersRef.current;
    const spread = () => {
      const [a, b] = [...pointers.values()];
      return Math.abs(a - b);
    };
    const onMove = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, e.clientX);
      const pinch = pinchRef.current;
      if (!pinch || pointers.size !== 2 || pinch.dist <= 0) return;
      setPxPerSec(clampZoom((pinch.pps * spread()) / pinch.dist));
    };
    const onEnd = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId)) return;
      pinchRef.current = null;
      if (e.pointerType !== 'touch' && pointers.size === 0) fingerUp();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
  }, [fingerUp]);

  const onScrollerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const pointers = pointersRef.current;
    pointers.set(e.pointerId, e.clientX);
    if (e.pointerType !== 'touch') fingerDown();
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchRef.current = { dist: Math.abs(a - b), pps: pxRef.current };
    } else {
      pinchRef.current = null;
    }
  };

  const zoomOut = useCallback(() => setPxPerSec((p) => clampZoom(p / 2)), []);
  const zoomIn = useCallback(() => setPxPerSec((p) => clampZoom(p * 2)), []);

  const contentWidth = Math.max(1, duration * pxPerSec);

  return (
    <div
      data-tour="mobile-clips"
      className="flex shrink-0 flex-col gap-1 border-t border-white/[0.08] bg-[#09090b] px-3 pb-1 pt-1"
    >
      <div className="flex items-center justify-between gap-2">
        <TransportControls clock={clock} totalDuration={duration} readOnly={readOnly} />
        <ZoomControls
          onZoomOut={zoomOut}
          onZoomIn={zoomIn}
          canZoomOut={pxPerSec > MIN_PX_PER_SEC}
          canZoomIn={pxPerSec < MAX_PX_PER_SEC}
        />
      </div>

      <div className="flex">
        <div
          data-testid="timeline-lane-labels"
          className="w-5 shrink-0 font-mono text-[11px] text-zinc-500"
          style={{ paddingTop: RULER_HEIGHT }}
          aria-hidden="true"
        >
          {LANES.map((n) => (
            <div key={n} className="flex items-center justify-center" style={{ height: LANE_HEIGHT }}>
              {n}
            </div>
          ))}
        </div>

        <div className="relative min-w-0 flex-1 overflow-hidden rounded-lg border border-white/10 bg-[#111114]">
          {LANES.map((n) => (
            <div
              key={n}
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 border-t border-white/[0.06]"
              style={{ top: RULER_HEIGHT + (n - 1) * LANE_HEIGHT, height: LANE_HEIGHT }}
            />
          ))}

          <div
            ref={scrollerRef}
            data-testid="timeline-scroller"
            className="relative overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={{ touchAction: 'pan-x' }}
            onScroll={onScroll}
            onTouchStart={fingerDown}
            onTouchEnd={(e) => {
              if (e.touches.length === 0) fingerUp();
            }}
            onTouchCancel={(e) => {
              if (e.touches.length === 0) fingerUp();
            }}
            onWheel={restartSettle}
            onPointerDown={onScrollerPointerDown}
          >
            <div
              style={{ boxSizing: 'content-box', width: contentWidth, paddingInline: '50%' }}
              onClick={() => actions.select(null)}
            >
              <div className="relative" style={{ width: contentWidth }}>
                <TimelineRuler duration={duration} pxPerSec={pxPerSec} />
                <TimelineLanes
                  clips={timeline.clips}
                  assetsById={assetsById}
                  pxPerSec={pxPerSec}
                  selectedClipId={selectedClipId}
                  readOnly={readOnly}
                  actions={actions}
                />
              </div>
            </div>
          </div>

          <div
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 top-0 z-30 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_4px_rgba(0,0,0,0.6)]"
            style={{ left: '50%' }}
          />
        </div>
      </div>
    </div>
  );
}
