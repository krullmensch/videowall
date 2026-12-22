import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdminPlayerStatusResponse } from '@videowand/shared';
import { adminLiveVideoUrl, adminPlayerPreviewUrl, getAdminPlayerStatus } from '../../api/client';
import { correctedTime, expectedPosition } from '../../lib/livePlayback';

const POLL_MS = 2000;
/** After this many failed polls in a row the shown status counts as outdated. */
const STALE_AFTER_FAILURES = 3;

/**
 * Muted copy of what the wall is playing, kept in step with the player's reported
 * position. The player's still image appears only when there is no video.
 * `paused` rests an instance that is covered by another one.
 */
export function LiveWallPreview({ previewKey, paused = false }: { previewKey: number; paused?: boolean }) {
  const [data, setData] = useState<AdminPlayerStatusResponse | null>(null);
  const [stale, setStale] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  /** Source whose duration the video element has reported. */
  const [timedSrc, setTimedSrc] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const pollRef = useRef<() => void>(() => {});
  const wasPaused = useRef(paused);
  const latest = useRef<{ data: AdminPlayerStatusResponse; receivedAt: number } | null>(null);

  const status = data?.status ?? null;
  const offline = stale || data?.online === false;
  const src =
    !offline && status?.currentBeitragId && status.liveVideoVersion
      ? adminLiveVideoUrl(status.currentBeitragId, status.liveVideoVersion)
      : null;
  // A manual refresh (new previewKey) retries a failed video.
  const attempt = src === null ? null : `${previewKey}|${src}`;
  const showVideo = src !== null && failed !== attempt;
  const showBar = showVideo && timedSrc === src && data?.laufzeitbalken !== false;

  const play = useCallback(
    (video: HTMLVideoElement) => {
      if (pausedRef.current) return;
      video.muted = true;
      video.play()?.catch((error: unknown) => {
        // AbortError: interrupted by a source change or a background tab, not a refusal.
        if ((error as { name?: string } | null)?.name !== 'AbortError') setFailed(attempt);
      });
    },
    [attempt],
  );

  const sync = useCallback(() => {
    const video = videoRef.current;
    const current = latest.current;
    if (!video || !current?.data.status || !Number.isFinite(video.duration)) return;
    const expected = expectedPosition(current.data.status, performance.now() - current.receivedAt);
    const target = correctedTime(video.currentTime, expected, video.duration);
    if (target !== null) video.currentTime = target;
    // play() on a finished video would restart it; the last frame stays until the next report.
    if (video.paused && !video.ended && video.currentTime < video.duration) play(video);
  }, [play]);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    let failures = 0;
    const poll = async () => {
      if (document.hidden || pausedRef.current || inFlight) return;
      inFlight = true;
      try {
        const next = await getAdminPlayerStatus();
        if (!active) return;
        failures = 0;
        latest.current = { data: next, receivedAt: performance.now() };
        setStale(false);
        setData(next);
      } catch {
        failures += 1;
        if (active && failures >= STALE_AFTER_FAILURES) setStale(true);
      } finally {
        inFlight = false;
      }
    };
    pollRef.current = () => void poll();
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    const onVisibility = () => void poll();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    if (showVideo && videoRef.current) play(videoRef.current);
  }, [attempt, showVideo, play]);

  useEffect(sync, [data, sync]);

  useEffect(() => {
    if (paused) videoRef.current?.pause();
    else if (wasPaused.current) {
      pollRef.current();
      if (videoRef.current) play(videoRef.current);
    }
    wasPaused.current = paused;
  }, [paused, play]);

  useEffect(() => {
    if (!showBar) return;
    let frame = 0;
    const draw = () => {
      const video = videoRef.current;
      if (video && barRef.current) {
        barRef.current.style.width = `${Math.min(100, (video.currentTime / video.duration) * 100)}%`;
      }
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [showBar]);

  const readDuration = () => {
    const duration = videoRef.current?.duration ?? Number.NaN;
    setTimedSrc(Number.isFinite(duration) && duration > 0 ? src : null);
  };

  return (
    <div className="relative overflow-hidden rounded border border-white/10 bg-black">
      {showVideo ? (
        <video
          key={src}
          ref={videoRef}
          src={src}
          muted
          autoPlay={!paused}
          playsInline
          preload="auto"
          aria-label="Live-Vorschau der Videowand"
          className="block w-full"
          onLoadedMetadata={() => {
            readDuration();
            sync();
          }}
          onDurationChange={readDuration}
          onError={() => {
            setTimedSrc(null);
            setFailed(attempt);
          }}
        />
      ) : status?.hasPreviewImage ? (
        <img
          src={`${adminPlayerPreviewUrl}?t=${previewKey}-${encodeURIComponent(status.updatedAt)}`}
          alt="Live-Vorschau der Videowand"
          className="block w-full"
        />
      ) : (
        <div className="flex aspect-video items-center justify-center px-4 text-center text-[12px] text-zinc-500">
          Noch kein Live-Vorschaubild vom Player.
        </div>
      )}
      {showBar && (
        <div className="absolute inset-x-0 bottom-0 h-[max(3px,0.26%)] bg-black/50">
          <div ref={barRef} data-testid="live-progress" className="h-full w-0 bg-white" />
        </div>
      )}
      {offline && (
        <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium text-amber-200">
          Vorschau veraltet
        </span>
      )}
    </div>
  );
}
