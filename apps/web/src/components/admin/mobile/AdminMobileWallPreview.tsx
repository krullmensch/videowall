import { useCallback, useEffect, useRef, useState } from 'react';
import { computeTimelineDuration, type Asset, type Timeline } from '@videowand/shared';
import { PauseSolid, PlaySolid } from 'iconoir-react';
import { WallPreviewCanvas, type WallPreviewCanvasHandle } from '../../WallPreviewCanvas';
import { useClockPlaying, useClockTime, usePlaybackClock } from '../../../hooks/usePlaybackClock';
import { formatClockDuration } from '../../mobile/MobileTopBar';
import { cn } from '../../../lib/ui';
import { adminMobileUi } from './adminMobileUi';

export interface AdminMobileWallPreviewProps {
  bezelPx: number;
  timeline: Timeline;
  assets: Asset[];
  className?: string;
}

const FOCUS_OPTIONS = [
  { value: 'all' as const, label: 'Wand' },
  { value: 1 as const, label: 'M1' },
  { value: 2 as const, label: 'M2' },
  { value: 3 as const, label: 'M3' },
];

/**
 * Read-only wall preview for the mobile admin: focus toggle (Wand / M1–M3), transport row and
 * the iOS Low Power Mode unlock overlay. Owns its playback clock.
 */
export function AdminMobileWallPreview({ bezelPx, timeline, assets, className }: AdminMobileWallPreviewProps) {
  const canvasHandleRef = useRef<WallPreviewCanvasHandle | null>(null);
  const totalDuration = computeTimelineDuration(timeline);
  const clock = usePlaybackClock(totalDuration, {
    onBeforePlay: (startTime) => {
      void canvasHandleRef.current?.unlockPlayback(startTime);
    },
  });
  const currentTime = useClockTime(clock);
  const playing = useClockPlaying(clock);

  const [focus, setFocus] = useState<1 | 2 | 3 | 'all'>('all');
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const rafRef = useRef<number | null>(null);
  const pendingSeekRef = useRef(0);

  // rAF-throttled writes: the slider may fire change events faster than 60 fps. The last value of a frame wins.
  const handleSeek = (value: number) => {
    pendingSeekRef.current = value;
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      clock.seek(pendingSeekRef.current);
    });
  };

  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const handleBlocked = useCallback(() => {
    clock.pause();
    setPlaybackBlocked(true);
  }, [clock]);

  const unlockPlayback = useCallback(async () => {
    setPlaybackBlocked(false);
    await canvasHandleRef.current?.unlockPlayback();
    clock.play();
  }, [clock]);

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      <div className="flex shrink-0 items-center gap-1.5" role="group" aria-label="Ausschnitt wählen">
        {FOCUS_OPTIONS.map((opt) => {
          const active = focus === opt.value;
          return (
            <button
              key={String(opt.value)}
              type="button"
              aria-pressed={active}
              onClick={() => setFocus(opt.value)}
              className={cn(
                'min-h-[44px] min-w-[44px] rounded-full border px-3 text-[12px] font-medium touch-manipulation transition-colors',
                active ? adminMobileUi.pillActive : adminMobileUi.pillInactive,
              )}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <div
        className={cn(
          'relative w-full shrink-0 overflow-hidden rounded-2xl border border-white/10 bg-[#050507]',
          focus === 'all' ? 'aspect-[16/10]' : 'h-[340px]',
        )}
      >
        <WallPreviewCanvas
          bezelPx={bezelPx}
          timeline={timeline}
          assets={assets}
          currentTime={currentTime}
          playing={playing}
          focusMonitor={focus}
          interactive={false}
          hideToolbar
          fitHeight
          evictUnusedVideos
          canvasHandleRef={canvasHandleRef}
          onPlaybackBlocked={handleBlocked}
        />
        {playbackBlocked && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 px-6 backdrop-blur-[1px]">
            <button
              type="button"
              onClick={() => void unlockPlayback()}
              className={adminMobileUi.btnPrimary}
            >
              Tippen zum Abspielen
            </button>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-3">
        <button
          type="button"
          aria-label={playing ? 'Pause' : 'Abspielen'}
          disabled={totalDuration <= 0}
          onClick={() => clock.togglePlay()}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-white text-black active:bg-zinc-200 disabled:opacity-40 disabled:pointer-events-none touch-manipulation transition-colors"
        >
          {playing ? <PauseSolid className="size-5" aria-hidden="true" /> : <PlaySolid className="size-5" aria-hidden="true" />}
        </button>
        <input
          type="range"
          min={0}
          max={Math.max(totalDuration, 0.1)}
          step={0.1}
          value={Math.min(currentTime, totalDuration)}
          onChange={(e) => handleSeek(Number(e.target.value))}
          onPointerDown={() => clock.pause()}
          aria-label="Abspielposition"
          className="h-11 min-w-0 flex-1 touch-manipulation accent-white"
        />
        <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-zinc-300">
          {formatClockDuration(currentTime)}
          <span className="text-zinc-400"> / {formatClockDuration(totalDuration)}</span>
        </span>
      </div>
    </div>
  );
}
