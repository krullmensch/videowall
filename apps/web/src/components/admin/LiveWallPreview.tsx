import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_BEZEL_PX,
  canvasSize,
  monitorRects,
  type AdminPlayerStatusResponse,
} from '@videowand/shared';
import { adminLiveVideoUrl, adminPlayerPreviewUrl, getAdminPlayerStatus } from '../../api/client';
import { correctedTime, expectedPosition } from '../../lib/livePlayback';

const POLL_MS = 2000;
/** After this many failed polls in a row the shown status counts as outdated. */
const STALE_AFTER_FAILURES = 3;
const CANVAS_WIDTH = 960;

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
  const imageRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const fillRefs = useRef<(HTMLDivElement | null)[]>([]);
  const drawnRef = useRef(false);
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
  const stillSrc =
    !showVideo && status?.hasPreviewImage
      ? `${adminPlayerPreviewUrl}?t=${previewKey}-${encodeURIComponent(status.updatedAt)}`
      : null;
  const bezelPx = data?.bezelPx ?? DEFAULT_BEZEL_PX;
  const wall = canvasSize(bezelPx);
  const rects = monitorRects(bezelPx);
  const canvasHeight = Math.round((CANVAS_WIDTH * wall.height) / wall.width);
  const percent = (value: number) => `${(value / wall.width) * 100}%`;

  /** Paints the current frame (or still) as three monitors with the bezel gaps of the real wall. */
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const video = videoRef.current;
    const image = imageRef.current;
    let source: CanvasImageSource | null = null;
    let srcW = 0;
    let srcH = 0;
    if (video && video.readyState >= 2) {
      [source, srcW, srcH] = [video, video.videoWidth, video.videoHeight];
    } else if (!video && image?.complete && image.naturalWidth > 0) {
      [source, srcW, srcH] = [image, image.naturalWidth, image.naturalHeight];
    }
    // While the next frame or still is loading, the last picture stays.
    if (!source && (video || image) && drawnRef.current) return;
    drawnRef.current = source !== null;

    const scale = canvas.width / canvasSize(bezelPx).width;
    ctx.fillStyle = '#050507';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const [i, r] of monitorRects(bezelPx).entries()) {
      const x = r.x * scale;
      const width = r.width * scale;
      const height = r.height * scale;
      if (source && srcW > 0 && srcH > 0) {
        ctx.drawImage(source, (i * srcW) / 3, 0, srcW / 3, srcH, x, 0, width, height);
      }
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 0.75, 0.75, width - 1.5, height - 1.5);
    }
  }, [bezelPx]);

  const play = useCallback(
    (video: HTMLVideoElement) => {
      if (pausedRef.current) return;
      // play() on a finished video would restart it.
      if (video.ended || (Number.isFinite(video.duration) && video.currentTime >= video.duration)) return;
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
    // A finished video keeps its last frame until the next report.
    if (video.paused) play(video);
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

  // A new canvas size or source kind starts from a cleared canvas.
  useEffect(() => {
    drawnRef.current = false;
    draw();
  }, [draw, showVideo, stillSrc === null]);

  useEffect(() => {
    if (!showVideo) return;
    let frame = 0;
    let lastTime = -1;
    const loop = () => {
      const video = videoRef.current;
      if (video && !pausedRef.current && video.currentTime !== lastTime && video.readyState >= 2) {
        lastTime = video.currentTime;
        draw();
      }
      if (video && showBar && progressRef.current) {
        const p = Math.min(1, Math.max(0, video.currentTime / video.duration));
        progressRef.current.dataset.progress = p.toFixed(3);
        fillRefs.current.forEach((fill, i) => {
          if (fill) fill.style.width = `${Math.min(100, Math.max(0, (p * 3 - i) * 100))}%`;
        });
      }
      frame = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(frame);
  }, [showVideo, showBar, draw, src]);

  const readDuration = () => {
    const duration = videoRef.current?.duration ?? Number.NaN;
    setTimedSrc(Number.isFinite(duration) && duration > 0 ? src : null);
  };

  const hidden = 'pointer-events-none absolute inset-0 size-full opacity-0';

  return (
    <div
      className="relative w-full overflow-hidden rounded border border-white/10 bg-[#050507]"
      style={{ aspectRatio: `${wall.width} / ${wall.height}` }}
    >
      {/* Source elements stay rendered (never display: none) so Safari keeps decoding frames. */}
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
          className={hidden}
          onLoadedMetadata={() => {
            readDuration();
            sync();
          }}
          onDurationChange={readDuration}
          onLoadedData={draw}
          onSeeked={draw}
          onTimeUpdate={draw}
          onError={() => {
            setTimedSrc(null);
            setFailed(attempt);
          }}
        />
      ) : stillSrc ? (
        <img ref={imageRef} src={stillSrc} alt="Live-Vorschau der Videowand" className={hidden} onLoad={draw} />
      ) : null}
      <canvas
        ref={canvasRef}
        width={CANVAS_WIDTH}
        height={canvasHeight}
        className="block size-full"
        aria-hidden="true"
      />
      {rects.map((r) => (
        <div
          key={r.monitor}
          data-testid={`live-monitor-${r.monitor}`}
          className="pointer-events-none absolute inset-y-0 border border-white/15"
          style={{ left: percent(r.x), width: percent(r.width) }}
          aria-hidden="true"
        >
          <span className="absolute left-1.5 top-1.5 flex size-5 items-center justify-center rounded bg-black/65 font-mono text-[11px] font-semibold text-white/75">
            {r.monitor}
          </span>
        </div>
      ))}
      {!showVideo && !stillSrc && (
        <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-[12px] text-zinc-500">
          Noch kein Live-Vorschaubild vom Player.
        </div>
      )}
      {showBar && (
        <div ref={progressRef} data-testid="live-progress" className="absolute inset-x-0 bottom-0 h-[max(3px,0.26%)]">
          {rects.map((r, i) => (
            <div
              key={r.monitor}
              className="absolute inset-y-0 bg-black/50"
              style={{ left: percent(r.x), width: percent(r.width) }}
            >
              <div
                ref={(el) => {
                  fillRefs.current[i] = el;
                }}
                data-testid={`live-progress-${r.monitor}`}
                className="h-full w-0 bg-white"
              />
            </div>
          ))}
        </div>
      )}
      {offline && (
        <span className="absolute bottom-2 left-2 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium text-amber-200">
          Vorschau veraltet
        </span>
      )}
    </div>
  );
}
