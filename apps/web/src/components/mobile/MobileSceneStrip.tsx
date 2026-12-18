import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play, Plus } from 'iconoir-react';
import { useClockPlaying, useClockTime, type PlaybackClock } from '../../hooks/usePlaybackClock';
import { isSceneEmpty, type MobileScene } from '../../lib/mobileScenes';
import { cn } from '../../lib/ui';
import { formatClockDuration } from './MobileTopBar';

export interface MobileSceneStripProps {
  scenes: MobileScene[];
  activeSceneId: string;
  totalDuration: number;
  clock: PlaybackClock;
  onSelectScene: (sceneId: string) => void;
  onAddScene: () => void;
  /** Called when the user starts scrubbing (drag or keyboard) the playback position. */
  onUserScrub?: () => void;
  /** Tutorial mode: controls stay visually full but do nothing. */
  readOnly?: boolean;
}

const SLOTS = [1, 2, 3] as const;

/** `0:04` style timecode — identical to the duration badge in the top bar. */
const formatTimecode = formatClockDuration;

function spokenTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds + 1e-6 : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return m > 0 ? `${m} Min ${s} Sek` : `${s} Sek`;
}

/**
 * Transport + scrubber. The only subcomponent that subscribes to the clock at 60 fps,
 * so the filmstrip below stays untouched during playback.
 */
function MobileTransportRow({
  clock,
  totalDuration,
  onUserScrub,
  readOnly = false,
}: {
  clock: PlaybackClock;
  totalDuration: number;
  onUserScrub?: () => void;
  readOnly?: boolean;
}) {
  const currentTime = useClockTime(clock);
  const playing = useClockPlaying(clock);

  const max = Math.max(0.1, totalDuration);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const pendingRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const pointerScrubRef = useRef(false);
  const wasPlayingRef = useRef(false);

  const flushSeek = useCallback(() => {
    rafRef.current = null;
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending !== null) clock.seek(pending);
  }, [clock]);

  const scheduleSeek = useCallback(
    (value: number) => {
      pendingRef.current = value;
      if (rafRef.current !== null) return;
      if (typeof requestAnimationFrame !== 'function') {
        flushSeek();
        return;
      }
      rafRef.current = requestAnimationFrame(flushSeek);
    },
    [flushSeek],
  );

  const beginPointerScrub = useCallback(() => {
    if (pointerScrubRef.current) return;
    pointerScrubRef.current = true;
    wasPlayingRef.current = clock.getPlaying();
    if (wasPlayingRef.current) clock.pause();
    onUserScrub?.();
  }, [clock, onUserScrub]);

  const endScrub = useCallback(() => {
    const pending = pendingRef.current ?? dragValue;
    if (rafRef.current !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pendingRef.current = null;
    if (pending !== null) clock.seek(pending);
    setDragValue(null);
    if (pointerScrubRef.current) {
      pointerScrubRef.current = false;
      const resume = wasPlayingRef.current;
      wasPlayingRef.current = false;
      if (resume) clock.play();
    }
  }, [clock, dragValue]);

  useEffect(
    () => () => {
      if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafRef.current);
      }
    },
    [],
  );

  const value = Math.min(dragValue ?? currentTime, max);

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
        {playing ? (
          <Pause className="size-4" aria-hidden="true" />
        ) : (
          <Play className="size-4" aria-hidden="true" />
        )}
      </button>

      <input
        type="range"
        min={0}
        max={max}
        step={0.05}
        value={value}
        aria-label="Abspielposition"
        aria-valuetext={`${spokenTime(value)} von ${spokenTime(totalDuration)}`}
        onPointerDown={() => {
          if (readOnly) return;
          beginPointerScrub();
        }}
        onChange={(e) => {
          if (readOnly) return;
          const next = Number(e.target.value);
          if (pointerScrubRef.current) {
            setDragValue(next);
            scheduleSeek(next);
            return;
          }
          // Keyboard / assistive tech: seek immediately, no lingering drag value.
          onUserScrub?.();
          clock.pause();
          pendingRef.current = null;
          setDragValue(null);
          clock.seek(next);
        }}
        onPointerUp={() => {
          if (readOnly) return;
          endScrub();
        }}
        onPointerCancel={() => {
          if (readOnly) return;
          endScrub();
        }}
        onBlur={() => {
          if (readOnly) return;
          endScrub();
        }}
        className="h-11 min-w-0 flex-1 touch-none accent-white"
      />

      <span className="shrink-0 font-mono text-[11px] tabular-nums text-zinc-300">
        {formatTimecode(value)} / {formatTimecode(totalDuration)}
      </span>
    </div>
  );
}

function SceneSchematic({ scene }: { scene: MobileScene }) {
  if (scene.mode === 'alle') {
    return (
      <span aria-hidden="true" className="flex items-center">
        <span
          className={cn('h-4 w-[13px] rounded-[1px]', scene.clip ? 'bg-white/80' : 'bg-white/20')}
        />
      </span>
    );
  }
  return (
    <span aria-hidden="true" className="flex items-center gap-[2px]">
      {SLOTS.map((slot) => (
        <span
          key={slot}
          className={cn('h-4 w-[3px] rounded-[1px]', scene.clips[slot] ? 'bg-white/80' : 'bg-white/20')}
        />
      ))}
    </span>
  );
}

interface SceneFilmstripRowProps {
  scenes: MobileScene[];
  activeSceneId: string;
  onSelectScene: (sceneId: string) => void;
  onAddScene: () => void;
  readOnly?: boolean;
}

const SceneFilmstripRow = memo(function SceneFilmstripRow({
  scenes,
  activeSceneId,
  onSelectScene,
  onAddScene,
  readOnly = false,
}: SceneFilmstripRowProps) {
  const activeChipRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeChipRef.current?.scrollIntoView?.({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
  }, [activeSceneId, scenes.length]);

  return (
    <div className="flex h-12 items-center gap-1.5 overflow-x-auto px-0.5">
      {scenes.map((scene, index) => {
        const active = scene.id === activeSceneId;
        const empty = isSceneEmpty(scene);
        return (
          <button
            key={scene.id}
            ref={active ? activeChipRef : undefined}
            type="button"
            aria-current={active ? 'true' : undefined}
            onClick={() => {
              if (readOnly) return;
              onSelectScene(scene.id);
            }}
            className={cn(
              'flex h-11 shrink-0 touch-manipulation items-center gap-2 rounded-lg border px-2.5 transition-colors',
              active
                ? 'border-white bg-white/[0.12] text-white'
                : 'border-white/10 bg-[#111114] text-zinc-300 active:bg-white/[0.06]',
            )}
          >
            <SceneSchematic scene={scene} />
            <span className="whitespace-nowrap text-[11px] font-medium">Szene {index + 1}</span>
            <span
              className={cn(
                'font-mono text-[10px] tabular-nums',
                active ? 'text-zinc-200' : 'text-zinc-400',
              )}
            >
              {empty ? 'Leer' : `${Math.round(scene.dauer)}s`}
            </span>
          </button>
        );
      })}

      <button
        type="button"
        aria-label="Szene hinzufügen"
        onClick={() => {
          if (readOnly) return;
          onAddScene();
        }}
        className="flex h-11 min-w-[44px] shrink-0 touch-manipulation items-center justify-center gap-1 rounded-lg border border-dashed border-white/20 px-2.5 text-zinc-300 transition-colors active:bg-white/[0.06]"
      >
        <Plus className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
});

/**
 * Scene filmstrip with transport row above. Row 1 re-renders with the clock, row 2 is memoized.
 */
export function MobileSceneStrip({
  scenes,
  activeSceneId,
  totalDuration,
  clock,
  onSelectScene,
  onAddScene,
  onUserScrub,
  readOnly = false,
}: MobileSceneStripProps) {
  return (
    <div data-tour="mobile-szenen" className="flex shrink-0 flex-col gap-1 border-t border-white/[0.08] bg-[#09090b] px-3 pb-1 pt-1">
      <MobileTransportRow clock={clock} totalDuration={totalDuration} onUserScrub={onUserScrub} readOnly={readOnly} />
      <SceneFilmstripRow
        scenes={scenes}
        activeSceneId={activeSceneId}
        onSelectScene={onSelectScene}
        onAddScene={onAddScene}
        readOnly={readOnly}
      />
    </div>
  );
}
