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
import { Menu, Minus, Pause, Play, Plus, Repeat, Xmark } from 'iconoir-react';
import {
  computeTimelineDuration,
  computeVideoLoopSegments,
  type Asset,
  type Clip,
  type ClipBereich,
  type Timeline,
  type VideoLoopSegment,
} from '@videowand/shared';
import { ClipFilmstrip } from '../ClipFilmstrip';
import { useClockPlaying, useClockTime, type PlaybackClock } from '../../hooks/usePlaybackClock';
import { collectSnapPoints, lengthEditClipIds, resolveDrop, snapTime } from '../../lib/timelineOps';
import { cn } from '../../lib/ui';
import { formatClockDuration } from '../../lib/timecode';

export interface MobileTimelineProps {
  timeline: Timeline;
  assets: Asset[];
  clock: PlaybackClock;
  selectedClipId: string | null;
  onSelectClip: (clipId: string | null) => void;
  onMoveClip: (clipId: string, desiredStart: number, bereich: ClipBereich) => void;
  /** Edge drag of an image or video clip. */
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
/**
 * Scroll events keep coming after touchend (iOS momentum); the scrub ends after this quiet time.
 * A busy main thread can leave a longer gap, so momentum may still go on afterwards.
 */
const SCROLL_SETTLE_MS = 150;
const SELECTION_COLOR = '#facc15';
const GRIP_WIDTH = 32;

const ms = (n: number) => Math.round(n * 1000) / 1000;
const formatSeconds = (n: number) => n.toFixed(1).replace('.', ',');
const clampZoom = (pps: number) => Math.min(MAX_PX_PER_SEC, Math.max(MIN_PX_PER_SEC, pps));

/** Stable callbacks for the memoized lanes; they read the latest props through a ref. */
interface TimelineActions {
  getClips(): readonly Clip[];
  getPlayhead(): number;
  getScroller(): HTMLDivElement | null;
  /** A grip/trim drag is running: pinch zoom must not start meanwhile. */
  setGestureActive(active: boolean): void;
  select(clipId: string | null): void;
  move(clipId: string, desiredStart: number, bereich: ClipBereich): void;
  trim(clipId: string, edge: 'start' | 'end', t: number): void;
  remove(clipId: string): void;
}

/** Snaps the clip's start or end (whichever is closer) to the given points. */
export function snapClipStart(raw: number, dauer: number, points: readonly number[], tolerance: number): number {
  const byStart = snapTime(raw, points, tolerance);
  const byEnd = snapTime(raw + dauer, points, tolerance) - dauer;
  // snapTime returns its input when nothing is in range, so a hit is a returned value that is a snap point.
  // Compare with an epsilon: (p - dauer) + dauer need not round-trip to p exactly.
  const isPoint = (v: number) => points.some((p) => Math.abs(p - v) < 1e-6);
  const dStart = isPoint(byStart) ? Math.abs(byStart - raw) : Infinity;
  const dEnd = isPoint(byEnd + dauer) ? Math.abs(byEnd - raw) : Infinity;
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
      <span className="font-mono text-[12px] tabular-nums text-zinc-300">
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
    'inline-flex size-11 touch-manipulation items-center justify-center rounded-lg border border-white/10 bg-[#111114] text-zinc-200 transition-colors active:bg-white/[0.12] disabled:opacity-40';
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
          <span className="absolute left-1 top-0.5 font-mono text-[11px] tabular-nums text-zinc-400">
            {formatClockDuration(t)}
          </span>
          <div className="absolute bottom-0 h-1 w-px bg-white/15" style={{ left: (step * pxPerSec) / 2 }} />
        </div>
      ))}
    </div>
  );
});

const LABEL_BAR_HEIGHT = 16;
/** Loop markers closer together than this are thinned out (short videos at low zoom). */
const LOOP_MARKER_MIN_GAP_PX = 8;
/** Room the marker badge needs: icon only / icon plus loop number. */
const LOOP_BADGE_ICON_PX = 18;
const LOOP_BADGE_FULL_PX = 36;

/** Marks where a stretched video starts over: a line per loop start, the repeated part is dimmed. */
function ClipLoopMarkers({ loops, pxPerSec }: { loops: readonly VideoLoopSegment[]; pxPerSec: number }) {
  const first = loops[0];
  if (!first) return null;
  // All loops but the last are one full cycle long, which is also the offset of the first one.
  const cyclePx = first.offsetSec * pxPerSec;
  const stride = Math.max(1, Math.ceil(LOOP_MARKER_MIN_GAP_PX / cyclePx));
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      <div className="absolute inset-y-0 right-0 bg-black/35" style={{ left: cyclePx }} />
      {loops
        .filter((_seg, i) => i % stride === 0)
        .map((seg) => {
          const roomPx = seg.durationSec * pxPerSec;
          // A loop that has only just begun has no room yet: its badge sits before the line instead.
          const before = seg === first && roomPx < LOOP_BADGE_ICON_PX && cyclePx >= LOOP_BADGE_ICON_PX;
          const badgePx = before ? cyclePx : roomPx;
          return (
            <div
              key={seg.index}
              data-testid="clip-loop-marker"
              data-loop-index={String(seg.index)}
              className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.8)]"
              style={{ left: seg.offsetSec * pxPerSec }}
            >
              {badgePx >= LOOP_BADGE_ICON_PX && (
                <span
                  data-testid="clip-loop-badge"
                  className={cn(
                    // In the label bar: the grip and the delete button cover the filmstrip of a selected clip.
                    'absolute bottom-0 flex items-center gap-0.5 bg-white px-0.5 font-mono text-[11px] font-semibold leading-none tabular-nums text-black',
                    before ? 'right-full rounded-tl' : 'left-full rounded-tr',
                  )}
                  style={{ height: LABEL_BAR_HEIGHT }}
                >
                  <Repeat className="size-2.5 shrink-0" strokeWidth={2.5} />
                  {badgePx >= LOOP_BADGE_FULL_PX && `×${seg.index + 1}`}
                </span>
              )}
            </div>
          );
        })}
    </div>
  );
}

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
  const cleanupRef = useRef<(() => void) | null>(null);
  const gripRef = useRef<HTMLButtonElement | null>(null);

  useEffect(
    () => () => {
      if (!cleanupRef.current) return;
      cleanupRef.current();
      actions.setGestureActive(false);
    },
    [actions],
  );

  const isWall = clip.bereich === 'alle';
  const lane: 1 | 2 | 3 = clip.bereich === 'alle' ? 1 : clip.bereich;
  const height = isWall ? LANE_HEIGHT * LANES.length : LANE_HEIGHT;
  const leftPx = clip.start * pxPerSec;
  const widthPx = clip.dauer * pxPerSec;
  const isImage = asset?.typ === 'bild' && clip.inPunkt === undefined;
  const segments = computeVideoLoopSegments(clip, asset);
  const loops = segments.filter((seg) => seg.isLoop);
  const label = [
    asset?.originalName ?? 'Unbekanntes Medium',
    isWall ? 'Ganze Wand' : `Monitor ${lane}`,
    `${formatSeconds(clip.start)}–${formatSeconds(clip.start + clip.dauer)} s`,
    ...(loops.length > 0 ? [`${segments.length} Wiederholungen`] : []),
  ].join(', ');
  const editable = selected && !readOnly;
  const isTrimmable = editable && (isImage || asset?.typ === 'video');

  // Keep the grip inside the visible part of the clip (imperatively on scroll, no re-render).
  useLayoutEffect(() => {
    if (!editable) return;
    const scroller = actions.getScroller();
    const update = () => {
      const grip = gripRef.current;
      if (!grip || !scroller) return;
      const viewLeft = scroller.scrollLeft - scroller.clientWidth / 2;
      const viewRight = viewLeft + scroller.clientWidth;
      const a = Math.max(leftPx, viewLeft);
      const b = Math.min(leftPx + widthPx, viewRight);
      const centre = a <= b ? (a + b) / 2 : viewRight < leftPx ? leftPx : leftPx + widthPx;
      const margin = GRIP_WIDTH / 2 + (isTrimmable ? 8 : 0);
      const x =
        widthPx <= 2 * margin ? widthPx / 2 : Math.min(widthPx - margin, Math.max(margin, centre - leftPx));
      grip.style.left = `${x}px`;
    };
    update();
    scroller?.addEventListener('scroll', update, { passive: true });
    return () => scroller?.removeEventListener('scroll', update);
  }, [editable, actions, leftPx, widthPx, isTrimmable]);

  const startGesture = (pointerId: number, onMove: (e: PointerEvent) => void, onEnd: (cancelled: boolean) => void) => {
    actions.setGestureActive(true);
    cleanupRef.current = trackPointer(pointerId, onMove, (_e, cancelled) => {
      cleanupRef.current = null;
      actions.setGestureActive(false);
      onEnd(cancelled);
    });
  };

  const onGripPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!editable || cleanupRef.current) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const scroll0 = actions.getScroller()?.scrollLeft ?? 0;
    let moved = false;
    startGesture(
      e.pointerId,
      (ev) => {
        const dx = ev.clientX - x0 + ((actions.getScroller()?.scrollLeft ?? 0) - scroll0);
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
      (cancelled) => {
        const last = dragRef.current;
        dragRef.current = null;
        setDrag(null);
        if (cancelled || !moved || !last) return;
        if (last.start === clip.start && last.bereich === clip.bereich) return;
        actions.move(clip.id, last.start, last.bereich);
      },
    );
  };

  const onHandlePointerDown = (edge: 'start' | 'end') => (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!editable || cleanupRef.current) return;
    const x0 = e.clientX;
    const scroll0 = actions.getScroller()?.scrollLeft ?? 0;
    const origin = edge === 'start' ? clip.start : clip.start + clip.dauer;
    startGesture(
      e.pointerId,
      (ev) => {
        const dx = ev.clientX - x0 + ((actions.getScroller()?.scrollLeft ?? 0) - scroll0);
        // A Synchron group is trimmed as one: its own edges must not hold the drag back.
        const clips = actions.getClips();
        const current = clips.find((c) => c.id === clip.id) ?? clip;
        const points = collectSnapPoints(clips, lengthEditClipIds(clips, current), actions.getPlayhead());
        const t = snapTime(origin + dx / pxPerSec, points, SNAP_PX / pxPerSec);
        actions.trim(clip.id, edge, ms(Math.max(0, t)));
      },
      () => {},
    );
  };

  const offsetX = drag ? (drag.start - clip.start) * pxPerSec : 0;
  const offsetY = drag && !isWall && drag.bereich !== 'alle' ? (drag.bereich - lane) * LANE_HEIGHT : 0;
  const stop = (e: { stopPropagation(): void }) => e.stopPropagation();

  return (
    <div
      data-clip-id={clip.id}
      data-span={isWall ? '3' : '1'}
      data-invalid={drag?.invalid ? 'true' : undefined}
      onClick={(e) => {
        e.stopPropagation();
        actions.select(clip.id);
      }}
      className={cn('absolute select-none [-webkit-touch-callout:none]', selected ? 'z-10' : 'z-0', drag && 'z-20')}
      style={{
        left: leftPx,
        top: (lane - 1) * LANE_HEIGHT,
        width: widthPx,
        height,
        transform: drag ? `translate(${offsetX}px, ${offsetY}px)` : undefined,
      }}
    >
      <div aria-hidden="true" className="relative flex h-full flex-col overflow-hidden rounded-lg border border-black/40">
        <div className="min-h-0 flex-1 overflow-hidden">
          <ClipFilmstrip
            asset={asset}
            clip={clip}
            widthPx={widthPx}
            heightPx={Math.max(1, height - LABEL_BAR_HEIGHT)}
          />
        </div>
        <div
          data-testid="clip-label-bar"
          className="flex shrink-0 items-center border-t border-white/15 bg-[#16161a] px-1"
          style={{ height: LABEL_BAR_HEIGHT }}
        >
          <span
            className="min-w-0 truncate text-[12px] font-medium leading-[15px] text-zinc-200"
            // The name ends before the first loop marker.
            style={{ maxWidth: loops[0] ? Math.max(0, loops[0].offsetSec * pxPerSec - 6) : undefined }}
          >
            {asset?.originalName ?? ''}
          </span>
        </div>
        <ClipLoopMarkers loops={loops} pxPerSec={pxPerSec} />
      </div>
      {/* No onClick of its own: taps, keys and assistive tech all end in one click that bubbles to the block. */}
      <button
        type="button"
        aria-label={label}
        aria-pressed={selected}
        disabled={readOnly}
        // The ring lies inside the selection frame; the dark inset keeps it visible on bright media.
        // Disabled buttons swallow touches in some browsers: let a swipe reach the scroller.
        className="absolute inset-0 rounded-lg disabled:pointer-events-none focus-visible:shadow-[inset_0_0_0_6px_rgba(0,0,0,0.8)] focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-white"
      />
      {(selected || drag) && (
        <div
          data-testid="clip-selection-frame"
          className="pointer-events-none absolute inset-0 rounded-lg border-2"
          style={{ borderColor: drag?.invalid ? '#ef4444' : SELECTION_COLOR }}
        />
      )}
      {editable && (
        <button
          ref={gripRef}
          type="button"
          aria-label="Clip verschieben"
          onPointerDown={onGripPointerDown}
          onClick={stop}
          // Sits 2 px above the middle to clear the clip name; the touch area makes up for it at the bottom.
          className="absolute top-[calc(50%-2px)] z-30 flex h-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-black/40 text-black shadow after:absolute after:-inset-x-1.5 after:-bottom-3 after:-top-0.5 after:content-['']"
          style={{ width: GRIP_WIDTH, backgroundColor: SELECTION_COLOR, touchAction: 'none' }}
        >
          <Menu className="size-3.5" aria-hidden="true" />
        </button>
      )}
      {isTrimmable && (
        <>
          <button
            type="button"
            aria-label="Anfang trimmen"
            onPointerDown={onHandlePointerDown('start')}
            onClick={stop}
            className="absolute -left-3.5 top-0 flex h-full w-5 items-center justify-center rounded-l-md text-sm font-bold text-black after:absolute after:inset-y-0 after:-left-5 after:-right-1 after:content-['']"
            style={{ backgroundColor: SELECTION_COLOR, touchAction: 'none' }}
          >
            ‹
          </button>
          <button
            type="button"
            aria-label="Ende trimmen"
            onPointerDown={onHandlePointerDown('end')}
            onClick={stop}
            className="absolute -right-3.5 top-0 flex h-full w-5 items-center justify-center rounded-r-md text-sm font-bold text-black after:absolute after:inset-y-0 after:-left-1 after:-right-5 after:content-['']"
            style={{ backgroundColor: SELECTION_COLOR, touchAction: 'none' }}
          >
            ›
          </button>
        </>
      )}
      {editable && (
        <button
          type="button"
          aria-label="Clip löschen"
          onPointerDown={stop}
          onClick={(e) => {
            e.stopPropagation();
            actions.remove(clip.id);
          }}
          className={cn(
            // The larger touch area only grows up and outwards, never over the move grip.
            "absolute -top-2 z-30 flex size-7 items-center justify-center rounded-full border border-black/40 text-black after:absolute after:-right-2 after:-top-2 after:bottom-0 after:left-0 after:content-['']",
            isTrimmable ? 'right-2' : '-right-2',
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
  duration: number,
  latest: RefObject<MobileTimelineProps>,
  pinchAnchorRef: RefObject<{ time: number; offset: number } | null>,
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
  /**
   * The user touched the timeline last. While paused, every scroll then is theirs, however late it comes
   * (momentum outliving the settle time); playback or an external seek takes the scroll position back.
   */
  const userOwnsScrollRef = useRef(false);
  const ownSeekRef = useRef(false);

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

  /** Seek from the scroll position: must not scroll back. */
  const seekFromScroll = useCallback(
    (t: number) => {
      ownSeekRef.current = true;
      clock.seek(t);
      ownSeekRef.current = false;
    },
    [clock],
  );

  const flushSeek = useCallback(() => {
    rafRef.current = null;
    const pending = pendingSeekRef.current;
    pendingSeekRef.current = null;
    if (pending !== null) seekFromScroll(pending);
  }, [seekFromScroll]);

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

  /** The clock takes the scroll position back: drops what is left of the scrub and stops its momentum. */
  const releaseScroll = useCallback(() => {
    if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = null;
    if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    pendingSeekRef.current = null;
    scrubbingRef.current = false;
    if (!userOwnsScrollRef.current) return;
    userOwnsScrollRef.current = false;
    const el = scrollerRef.current;
    if (!el || typeof requestAnimationFrame !== 'function') return;
    // iOS keeps decelerating through scrollLeft writes; a scroller that cannot scroll for a moment stops.
    el.style.overflowX = 'hidden';
    requestAnimationFrame(() => requestAnimationFrame(() => (el.style.overflowX = '')));
  }, [scrollerRef]);

  // Clock → scroll (playback, external seeks). Skipped while the user is touching/scrolling, except that
  // a seek from elsewhere while paused ends the momentum of an earlier scrub.
  useEffect(
    () =>
      clock.subscribeTime(() => {
        if (ownSeekRef.current || fingerDownRef.current) return;
        if (settleTimerRef.current !== null && clock.getPlaying()) return;
        releaseScroll();
        scrollToTime(clock.getTime());
      }),
    [clock, releaseScroll, scrollToTime],
  );

  // Play starts at the time under the centre line at that moment, even in the middle of a scrub.
  useEffect(
    () =>
      clock.subscribeBeforePlay(() => {
        const el = scrollerRef.current;
        if (!el || latest.current.readOnly) return;
        const userOwnsScroll = userOwnsScrollRef.current;
        releaseScroll();
        // Only a scroll the clock has not followed yet: the position is rounded, the clock is exact.
        if (!userOwnsScroll || Math.abs(el.scrollLeft - clock.getTime() * pxRef.current) <= 0.5) return;
        seekFromScroll(Math.max(0, el.scrollLeft / pxRef.current));
      }),
    [clock, latest, releaseScroll, scrollerRef, seekFromScroll],
  );

  // Zoom change: buttons keep the playhead time under the centre line; a pinch keeps the time under
  // the fingers there instead, and that scroll is a user scrub (it moves the centre-line time).
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const anchor = pinchAnchorRef.current;
    pinchAnchorRef.current = null;
    if (anchor) {
      el.scrollLeft = Math.max(0, anchor.time * pxPerSec - anchor.offset);
      return;
    }
    el.scrollLeft = clock.getTime() * pxPerSec;
    programmaticLeftRef.current = el.scrollLeft;
  }, [clock, pxPerSec, scrollerRef, pinchAnchorRef]);

  // A seek to a clip that was only just added got cut off at the old timeline end: catch up.
  useLayoutEffect(() => {
    if (!userActive() && !userOwnsScrollRef.current) scrollToTime(clock.getTime());
  }, [clock, duration, scrollToTime]);

  useEffect(
    () => () => {
      if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);
      if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el || latest.current.readOnly) return;
    if (!userActive() && (!userOwnsScrollRef.current || clock.getPlaying())) return;
    if (!scrubbingRef.current) {
      const echo = programmaticLeftRef.current;
      if (echo !== null && Math.abs(el.scrollLeft - echo) <= 1) return;
      programmaticLeftRef.current = null;
      scrubbingRef.current = true;
      userOwnsScrollRef.current = true;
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
    userOwnsScrollRef.current = true;
  }, []);

  const fingerUp = useCallback(() => {
    if (!fingerDownRef.current) return;
    fingerDownRef.current = false;
    restartSettle();
  }, [restartSettle]);

  const wheel = useCallback(() => {
    userOwnsScrollRef.current = true;
    restartSettle();
  }, [restartSettle]);

  return { onScroll, fingerDown, fingerUp, wheel };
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
  const gestureActiveRef = useRef(false);
  /** Set by a pinch: the zoom re-anchors so this time stays under the pinch centre. */
  const pinchAnchorRef = useRef<{ time: number; offset: number } | null>(null);
  const duration = useMemo(() => computeTimelineDuration(timeline), [timeline]);
  const assetsById = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

  const actions = useMemo<TimelineActions>(
    () => ({
      getClips: () => latest.current.timeline.clips,
      // The time under the centre line (the clock keeps running while a drag freezes the scroll).
      getPlayhead: () => (scrollerRef.current?.scrollLeft ?? 0) / pxRef.current,
      getScroller: () => scrollerRef.current,
      setGestureActive: (active) => {
        gestureActiveRef.current = active;
      },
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

  const { onScroll, fingerDown, fingerUp, wheel } = useScrollClockSync(
    scrollerRef,
    clock,
    pxPerSec,
    duration,
    latest,
    pinchAnchorRef,
  );

  // Two-finger pinch from TouchEvents: pointer events get cancelled by the native pan-x on iOS.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    let pinch: { spread: number; pps: number; time: number } | null = null;
    const geometry = (touches: TouchList) => {
      const a = touches[0];
      const b = touches[1];
      const rect = el.getBoundingClientRect();
      // Offset of the pinch centre from the centre line (= where scrollLeft / pps lies).
      const offset = (a.clientX + b.clientX) / 2 - rect.left - el.clientWidth / 2;
      return { spread: Math.abs(a.clientX - b.clientX), offset };
    };
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 2 || gestureActiveRef.current) {
        pinch = null;
        return;
      }
      const { spread, offset } = geometry(e.touches);
      pinch = { spread, pps: pxRef.current, time: (el.scrollLeft + offset) / pxRef.current };
    };
    const onMove = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      if (!pinch || pinch.spread <= 0 || gestureActiveRef.current) return;
      const { spread, offset } = geometry(e.touches);
      const next = clampZoom((pinch.pps * spread) / pinch.spread);
      if (next === pxRef.current) return;
      pinchAnchorRef.current = { time: pinch.time, offset };
      setPxPerSec(next);
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, []);

  const onScrollerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') return;
    fingerDown();
    const up = () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      fingerUp();
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const zoomOut = useCallback(() => setPxPerSec((p) => clampZoom(p / 2)), []);
  const zoomIn = useCallback(() => setPxPerSec((p) => clampZoom(p * 2)), []);

  const contentWidth = Math.max(1, duration * pxPerSec);

  return (
    <div
      data-tour="mobile-clips"
      className="flex shrink-0 flex-col gap-1 border-t border-white/[0.08] bg-[#09090b] px-3 pb-1 pt-1 phone-landscape:w-[56%] phone-landscape:overflow-y-auto phone-landscape:border-l phone-landscape:border-t-0"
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
          className="w-5 shrink-0 font-mono text-[12px] text-zinc-400"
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
            onWheel={wheel}
            // Tabbing to a clip out of view makes the browser scroll there: the clock follows like on a user scrub.
            onFocus={(e) => {
              if (e.target.matches(':focus-visible')) wheel();
            }}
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
