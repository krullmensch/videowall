import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play, Plus } from 'iconoir-react';
import { useClockPlaying, useClockTime, type PlaybackClock } from '../../hooks/usePlaybackClock';
import type { MobileScene } from '../../lib/mobileScenes';
import { cn } from '../../lib/ui';

export interface MobileSceneStripProps {
  scenes: MobileScene[];
  activeSceneId: string;
  totalDuration: number;
  clock: PlaybackClock;
  onSelectScene: (sceneId: string) => void;
  onAddScene: () => void;
}

const SLOTS = [1, 2, 3] as const;

/** `0:15` style timecode for the transport row. */
function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Transport + scrubber. The only subcomponent that subscribes to the clock at 60 fps,
 * so the filmstrip below stays untouched during playback.
 */
function MobileTransportRow({ clock, totalDuration }: { clock: PlaybackClock; totalDuration: number }) {
  const currentTime = useClockTime(clock);
  const playing = useClockPlaying(clock);

  const max = Math.max(0.1, totalDuration);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const pendingRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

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

  const endScrub = useCallback(() => {
    const pending = pendingRef.current ?? dragValue;
    if (rafRef.current !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pendingRef.current = null;
    if (pending !== null) clock.seek(pending);
    setDragValue(null);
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
        onClick={() => clock.togglePlay()}
        className="inline-flex h-9 w-11 shrink-0 touch-manipulation items-center justify-center rounded-lg border border-white/10 bg-[#111114] text-zinc-100 transition-colors active:bg-white/[0.12]"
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
        onChange={(e) => {
          const next = Number(e.target.value);
          setDragValue(next);
          scheduleSeek(next);
        }}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        onBlur={endScrub}
        className="h-9 min-w-0 flex-1 touch-none accent-white"
      />

      <span className="shrink-0 font-mono text-[11px] tabular-nums text-zinc-400">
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
          className={cn('h-4 w-2 rounded-[1px]', scene.clip ? 'bg-white/80' : 'bg-white/15')}
        />
      </span>
    );
  }
  return (
    <span aria-hidden="true" className="flex items-center gap-[2px]">
      {SLOTS.map((slot) => (
        <span
          key={slot}
          className={cn('h-4 w-[3px] rounded-[1px]', scene.clips[slot] ? 'bg-white/80' : 'bg-white/15')}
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
}

const SceneFilmstripRow = memo(function SceneFilmstripRow({
  scenes,
  activeSceneId,
  onSelectScene,
  onAddScene,
}: SceneFilmstripRowProps) {
  return (
    <div className="flex h-10 items-center gap-1.5 overflow-x-auto px-0.5">
      {scenes.map((scene, index) => {
        const active = scene.id === activeSceneId;
        return (
          <button
            key={scene.id}
            type="button"
            aria-pressed={active}
            onClick={() => onSelectScene(scene.id)}
            className={cn(
              'flex h-9 shrink-0 touch-manipulation items-center gap-2 rounded-lg border px-2.5 transition-colors',
              active
                ? 'border-white bg-white/[0.12] text-white'
                : 'border-white/10 bg-[#111114] text-zinc-400 active:bg-white/[0.06]',
            )}
          >
            <SceneSchematic scene={scene} />
            <span className="whitespace-nowrap text-[11px] font-medium">Szene {index + 1}</span>
            <span className="font-mono text-[10px] tabular-nums opacity-60">
              {Math.round(scene.dauer)}s
            </span>
          </button>
        );
      })}

      <button
        type="button"
        aria-label="Szene hinzufügen"
        onClick={onAddScene}
        className="flex h-9 min-w-[44px] shrink-0 touch-manipulation items-center justify-center gap-1 rounded-lg border border-dashed border-white/20 px-2.5 text-zinc-300 transition-colors active:bg-white/[0.06]"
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
}: MobileSceneStripProps) {
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-white/[0.08] bg-[#09090b] px-3 pb-1.5 pt-1.5">
      <MobileTransportRow clock={clock} totalDuration={totalDuration} />
      <SceneFilmstripRow
        scenes={scenes}
        activeSceneId={activeSceneId}
        onSelectScene={onSelectScene}
        onAddScene={onAddScene}
      />
    </div>
  );
}
