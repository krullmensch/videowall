import { useCallback, useEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import {
  canvasSize,
  monitorRects,
  resolveClipLayout,
  type Asset,
  type ClipBereich,
  type Timeline,
} from '@videowand/shared';
import { Eye, ViewGrid } from 'iconoir-react';
import { assetFileUrl, assetVideoPosterUrl, assetVideoPreviewUrl } from '../api/client';
import { cn, ui } from '../lib/ui';
import { useVideoPreviewStatus } from '../hooks/useVideoPreviewStatus';
import { PreviewProgressBar } from './PreviewProgressBar';

export interface WallPreviewCanvasProps {
  bezelPx: number;
  timeline: Timeline;
  assets: Asset[];
  currentTime: number;
  playing: boolean;
  selectedClipId?: string | null;
  readOnly?: boolean;
  onDropAssetOnMonitor?: (assetId: string, bereich: ClipBereich) => void;
}

const INTERNAL_WIDTH = 1920;

type Media = HTMLImageElement | HTMLVideoElement;
type VideoPreviewStatus = 'loading' | 'processing' | 'ready' | 'error';

/**
 * Großes Overlay über dem Bereich eines Clips, dessen Browser-Vorschau noch erstellt wird. Aktive Clips nutzen den
 * HEAD-Polling-Status der Leinwand; Clips außerhalb des Playheads fragen `/preview/status` selbst ab.
 */
function ProcessingOverlay({
  asset,
  rect,
  active,
  canvasProcessing,
  canvasProgress,
}: {
  asset: Asset;
  rect: CSSProperties;
  active: boolean;
  canvasProcessing: boolean;
  canvasProgress?: number;
}) {
  const polled = useVideoPreviewStatus(asset.id, { enabled: !active });
  const processing = active ? canvasProcessing : polled.status === 'processing';
  if (!processing) return null;
  const progress = active ? canvasProgress : polled.progress;
  return (
    <div
      data-testid="video-preview-processing-overlay"
      className="pointer-events-none absolute z-10 flex items-center justify-center p-2"
      style={rect}
    >
      <div className="flex w-full max-w-[17rem] flex-col items-center gap-2 rounded-lg border border-white/15 bg-black/80 px-4 py-3 text-center shadow-2xl shadow-black/60 backdrop-blur-sm">
        <span className="size-6 animate-spin rounded-full border-2 border-white/15 border-t-sky-400" aria-hidden="true" />
        <p className="text-[13px] font-semibold text-zinc-50">Vorschau wird erstellt…</p>
        <p className="w-full truncate text-[11px] text-zinc-400" title={asset.originalName}>
          {asset.originalName}
        </p>
        <PreviewProgressBar progress={progress} label={`Vorschau für ${asset.originalName} wird erstellt`} className="w-full" />
        {typeof progress === 'number' && (
          <span className="font-mono text-[12px] text-zinc-300 tabular-nums">{Math.round(progress)} %</span>
        )}
      </div>
    </div>
  );
}

export function formatTime(seconds: number): string {
  const safe = Math.max(0, seconds);
  const m = Math.floor(safe / 60);
  const s = safe - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

export function WallPreviewCanvas({
  bezelPx,
  timeline,
  assets,
  currentTime,
  playing,
  selectedClipId = null,
  readOnly = false,
  onDropAssetOnMonitor,
}: WallPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoHostRef = useRef<HTMLDivElement>(null);
  const mediaRef = useRef<Map<string, Media>>(new Map());
  const posterRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const pollTimersRef = useRef<Map<string, number>>(new Map());
  const pollingActiveRef = useRef<Set<string>>(new Set());
  const reloadCountRef = useRef<Map<string, number>>(new Map());
  const unmountedRef = useRef(false);
  const [mediaTick, setMediaTick] = useState(0);
  const [videoStatuses, setVideoStatuses] = useState<Record<string, VideoPreviewStatus>>({});
  const [videoProgress, setVideoProgress] = useState<Record<string, number | undefined>>({});
  const [showGhost, setShowGhost] = useState(true);
  const [showGrid, setShowGrid] = useState(false);
  const [dropZone, setDropZone] = useState<ClipBereich | null>(null);

  const wall = canvasSize(bezelPx);
  const scale = INTERNAL_WIDTH / wall.width;
  const height = Math.round(wall.height * scale);

  const setVideoStatus = useCallback((assetId: string, status: VideoPreviewStatus) => {
    if (unmountedRef.current) return;
    setVideoStatuses((prev) => (prev[assetId] === status ? prev : { ...prev, [assetId]: status }));
  }, []);

  const clearPollTimer = useCallback((assetId: string) => {
    const id = pollTimersRef.current.get(assetId);
    if (id !== undefined) {
      window.clearTimeout(id);
      pollTimersRef.current.delete(assetId);
    }
  }, []);

  const ensurePoster = useCallback((assetId: string) => {
    if (unmountedRef.current || posterRef.current.has(assetId)) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.addEventListener('load', () => {
      if (!unmountedRef.current) setMediaTick((n) => n + 1);
    });
    img.src = assetVideoPosterUrl(assetId);
    posterRef.current.set(assetId, img);
  }, []);

  const pollPreviewReady = useCallback(
    async (assetId: string, video: HTMLVideoElement, attempt: number) => {
      pollTimersRef.current.delete(assetId);
      if (unmountedRef.current || mediaRef.current.get(assetId) !== video) return;
      if (pollingActiveRef.current.has(assetId)) return;
      pollingActiveRef.current.add(assetId);
      try {
        const res = await fetch(assetVideoPreviewUrl(assetId), { method: 'HEAD', cache: 'no-store' });
        if (unmountedRef.current || mediaRef.current.get(assetId) !== video) return;

        if (res.status === 202) {
          const rawProgress = Number(res.headers?.get?.('X-Preview-Progress') ?? Number.NaN);
          const progress = Number.isFinite(rawProgress) ? Math.max(0, Math.min(100, rawProgress)) : undefined;
          setVideoProgress((prev) => (prev[assetId] === progress ? prev : { ...prev, [assetId]: progress }));
          setVideoStatus(assetId, 'processing');
          ensurePoster(assetId);
          if (attempt < 90) {
            const timerId = window.setTimeout(() => {
              void pollPreviewReady(assetId, video, attempt + 1);
            }, 1500);
            pollTimersRef.current.set(assetId, timerId);
          } else {
            setVideoStatus(assetId, 'error');
          }
          return;
        }

        if (res.ok) {
          clearPollTimer(assetId);
          const reloads = reloadCountRef.current.get(assetId) ?? 0;
          if (reloads < 2) {
            reloadCountRef.current.set(assetId, reloads + 1);
            setVideoStatus(assetId, 'loading');
            video.src = `${assetVideoPreviewUrl(assetId)}?v=${Date.now()}`;
          } else {
            setVideoStatus(assetId, 'error');
            ensurePoster(assetId);
          }
          return;
        }

        setVideoStatus(assetId, 'error');
        ensurePoster(assetId);
      } catch {
        if (unmountedRef.current || mediaRef.current.get(assetId) !== video) return;
        setVideoStatus(assetId, 'error');
        ensurePoster(assetId);
      } finally {
        pollingActiveRef.current.delete(assetId);
      }
    },
    [clearPollTimer, ensurePoster, setVideoStatus],
  );

  const getMedia = useCallback(
    (asset: Asset): Media | null => {
      const cache = mediaRef.current;
      let el = cache.get(asset.id);
      if (!el) {
        if (asset.typ === 'video') {
          const v = document.createElement('video');
          v.muted = true;
          v.playsInline = true;
          v.preload = 'auto';
          v.crossOrigin = 'anonymous';
          videoHostRef.current?.appendChild(v);

          const markReady = () => {
            clearPollTimer(asset.id);
            setVideoStatus(asset.id, 'ready');
            setMediaTick((n) => n + 1);
          };

          v.addEventListener('loadedmetadata', () => {
            if (!unmountedRef.current) setMediaTick((n) => n + 1);
          });
          v.addEventListener('loadeddata', markReady);
          v.addEventListener('canplay', markReady);
          v.addEventListener('seeked', () => {
            if (!unmountedRef.current) setMediaTick((n) => n + 1);
          });
          v.addEventListener('error', () => {
            ensurePoster(asset.id);
            if (!pollTimersRef.current.has(asset.id)) {
              void pollPreviewReady(asset.id, v, 0);
            }
          });

          setVideoStatus(asset.id, 'loading');
          v.src = assetVideoPreviewUrl(asset.id);
          el = v;
        } else {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.addEventListener('load', () => {
            if (!unmountedRef.current) setMediaTick((n) => n + 1);
          });
          img.src = assetFileUrl(asset.id);
          el = img;
        }
        cache.set(asset.id, el);
      }
      return el;
    },
    [clearPollTimer, ensurePoster, pollPreviewReady, setVideoStatus],
  );

  // Cleanup beim Unmount
  useEffect(() => {
    unmountedRef.current = false;
    const cache = mediaRef.current;
    const posters = posterRef.current;
    const timers = pollTimersRef.current;
    const polling = pollingActiveRef.current;
    return () => {
      unmountedRef.current = true;
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
      polling.clear();
      cache.forEach((el) => {
        if (el instanceof HTMLVideoElement) {
          try {
            el.pause();
          } catch {
            /* jsdom */
          }
          el.removeAttribute('src');
          el.remove();
        }
      });
      cache.clear();
      posters.clear();
    };
  }, []);

  // Zeichnen der vereinten 3-Monitor-Leinwand
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.('2d') ?? null;
    if (!canvas || !ctx) return;

    const rects = monitorRects(bezelPx);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Dunkler Studio-Rahmen / Steg
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.scale(scale, scale);

    // Clipping auf die drei physischen Monitorflächen
    ctx.save();
    ctx.beginPath();
    for (const r of rects) ctx.rect(r.x, r.y, r.width, r.height);
    ctx.clip();
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, wall.width, wall.height);

    const assetMap = new Map(assets.map((a) => [a.id, a]));
    const activeAssetIds = new Set<string>();
    for (const clip of timeline.clips) {
      if (currentTime < clip.start || currentTime >= clip.start + clip.dauer) continue;
      if (assetMap.has(clip.assetId)) activeAssetIds.add(clip.assetId);
    }

    // Videos pausieren, deren Asset zum aktuellen Zeitpunkt in keinem aktiven Clip liegt.
    mediaRef.current.forEach((el, assetId) => {
      if (el instanceof HTMLVideoElement && !activeAssetIds.has(assetId) && !el.paused) {
        try {
          el.pause();
        } catch {
          /* jsdom */
        }
      }
    });

    for (const clip of timeline.clips) {
      if (currentTime < clip.start || currentTime >= clip.start + clip.dauer) continue;
      const asset = assetMap.get(clip.assetId);
      if (!asset) continue;
      const el = getMedia(asset);
      if (!el) continue;

      let drawSource: Media = el;
      if (el instanceof HTMLVideoElement) {
        const target = currentTime - clip.start + (clip.inPunkt ?? 0);
        if (el.readyState >= 2) {
          if (playing) {
            if (!el.seeking && Math.abs(el.currentTime - target) > 0.4) el.currentTime = target;
            if (el.paused) void el.play().catch(() => undefined);
          } else {
            if (!el.paused) el.pause();
            if (!el.seeking && Math.abs(el.currentTime - target) > 0.03) el.currentTime = target;
          }
          drawSource = el;
        } else {
          if (el.readyState === 1 && !playing && !el.seeking && Math.abs(el.currentTime - target) > 0.03) {
            el.currentTime = target;
          }
          const poster = posterRef.current.get(asset.id);
          if (poster && poster.complete && poster.naturalWidth > 0) {
            drawSource = poster;
          } else {
            continue;
          }
        }
      } else if (!el.complete || el.naturalWidth === 0) {
        continue;
      }

      const source = { width: asset.breite || 1, height: asset.hoehe || 1 };
      const layout = resolveClipLayout(clip, source, bezelPx);

      // Ghost-Vorschau im Editor: zeigt bei gewähltem Einzelmonitor-Ausschnitt (wand) den ausgeblendeten Rest dezent über alle Monitore
      if (
        !readOnly &&
        showGhost &&
        selectedClipId === clip.id &&
        clip.bereich !== 'alle' &&
        layout.effectiveProjektion === 'wand'
      ) {
        ctx.save();
        ctx.globalAlpha = 0.16;
        try {
          ctx.drawImage(drawSource, layout.destRect.x, layout.destRect.y, layout.destRect.width, layout.destRect.height);
        } catch {
          /* Medium noch nicht bereit */
        }
        ctx.restore();
      }

      ctx.save();
      if (clip.bereich !== 'alle') {
        ctx.beginPath();
        ctx.rect(layout.clipRect.x, layout.clipRect.y, layout.clipRect.width, layout.clipRect.height);
        ctx.clip();
      }
      try {
        ctx.drawImage(drawSource, layout.destRect.x, layout.destRect.y, layout.destRect.width, layout.destRect.height);
      } catch {
        /* Medium noch nicht bereit */
      }
      ctx.restore();
    }

    if (showGrid) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(wall.width / 2, 0);
      ctx.lineTo(wall.width / 2, wall.height);
      ctx.moveTo(0, wall.height / 2);
      ctx.lineTo(wall.width, wall.height / 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    // Dezente Monitorkennung + Haarlinien-Rahmen
    ctx.font = '600 40px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const r of rects) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.fillRect(r.x + 22, r.y + 22, 62, 62);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.fillText(String(r.monitor), r.x + 22 + 31, r.y + 22 + 33);
    }

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 4;
    for (const r of rects) ctx.strokeRect(r.x, r.y, r.width, r.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }, [
    bezelPx,
    timeline,
    assets,
    currentTime,
    playing,
    scale,
    wall.width,
    wall.height,
    getMedia,
    mediaTick,
    selectedClipId,
    showGhost,
    showGrid,
    readOnly,
  ]);

  // Pausieren, wenn nicht abgespielt wird
  useEffect(() => {
    if (playing) return;
    mediaRef.current.forEach((el) => {
      if (el instanceof HTMLVideoElement && !el.paused) el.pause();
    });
  }, [playing]);

  const zoneFromEvent = (e: DragEvent<HTMLDivElement>): ClipBereich => {
    if (e.shiftKey) return 'alle';
    const r = e.currentTarget.getBoundingClientRect();
    const xRatio = r.width > 0 ? (e.clientX - r.left) / r.width : 0.5;
    if (xRatio < 1 / 3) return 1;
    if (xRatio < 2 / 3) return 2;
    return 3;
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (readOnly || !onDropAssetOnMonitor) return;
    if (!e.dataTransfer.types.includes('application/x-videowand-asset')) return;
    e.preventDefault();
    setDropZone(zoneFromEvent(e));
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (readOnly || !onDropAssetOnMonitor) return;
    if (!e.dataTransfer.types.includes('application/x-videowand-asset')) return;
    e.preventDefault();
    const assetId = e.dataTransfer.getData('application/x-videowand-asset');
    const zone = zoneFromEvent(e);
    setDropZone(null);
    if (assetId) onDropAssetOnMonitor(assetId, zone);
  };

  const assetById = new Map(assets.map((a) => [a.id, a]));
  const timelineVideoIds = Array.from(
    new Set(
      timeline.clips
        .map((c) => assetById.get(c.assetId))
        .filter((a): a is Asset => Boolean(a && a.typ === 'video'))
        .map((a) => a.id),
    ),
  );
  const hasProcessingVideo = timelineVideoIds.some((id) => videoStatuses[id] === 'processing');
  const hasErrorVideo = !hasProcessingVideo && timelineVideoIds.some((id) => videoStatuses[id] === 'error');

  // Ein Overlay pro Video der Timeline über dem Bereich seines (bevorzugt aktiven) Clips; sichtbar nur während der Proxy-Erstellung.
  const pct = (v: number, total: number) => `${(v / total) * 100}%`;
  const overlayRects = monitorRects(bezelPx);
  const isActiveClip = (c: { start: number; dauer: number }) => currentTime >= c.start && currentTime < c.start + c.dauer;
  const processingOverlays = timelineVideoIds.map((assetId) => {
    const clips = timeline.clips.filter((c) => c.assetId === assetId);
    const clip = clips.find(isActiveClip) ?? clips[0]!;
    const r = clip.bereich === 'alle' ? null : overlayRects[clip.bereich - 1];
    const rect: CSSProperties = r
      ? { left: pct(r.x, wall.width), top: pct(r.y, wall.height), width: pct(r.width, wall.width), height: pct(r.height, wall.height) }
      : { inset: 0 };
    return { key: assetId, asset: assetById.get(assetId)!, rect, active: isActiveClip(clip) };
  });

  const statusPill = hasProcessingVideo ? (
    <span data-testid="video-preview-processing" className={cn(ui.badge, 'border-white/15 text-zinc-200')}>
      <span className="size-1.5 animate-pulse rounded-full bg-sky-400" aria-hidden="true" />
      <span>Video-Vorschau wird vorbereitet…</span>
    </span>
  ) : hasErrorVideo ? (
    <span
      data-testid="video-preview-error"
      className={cn(ui.badge, 'border-amber-400/30 bg-amber-400/10 text-amber-200')}
    >
      <span className="size-1.5 rounded-full bg-amber-400" aria-hidden="true" />
      <span>Browser-Vorschau für dieses Video nicht verfügbar (Export funktioniert).</span>
    </span>
  ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#050507]">
      <div
        ref={videoHostRef}
        className="pointer-events-none fixed -left-10 -top-10 size-px overflow-hidden opacity-0"
        aria-hidden="true"
      />
      {!readOnly && (
        <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2.5 md:px-5 md:pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className={cn(ui.chip, showGhost && ui.chipActive)}
              aria-pressed={showGhost}
              title="Ausgeblendeten Wand-Bereich bei Einzelmonitor-Clips durchscheinend zeigen"
              onClick={() => setShowGhost((g) => !g)}
            >
              <Eye className="size-4" aria-hidden="true" />
              <span>Ghost</span>
            </button>
            <button
              type="button"
              className={cn(ui.chip, showGrid && ui.chipActive)}
              aria-pressed={showGrid}
              title="Mittelachsen einblenden"
              onClick={() => setShowGrid((g) => !g)}
            >
              <ViewGrid className="size-4" aria-hidden="true" />
              <span>Raster</span>
            </button>
            {statusPill}
          </div>
          <span className="hidden font-mono text-[12px] text-zinc-500 tabular-nums sm:inline">
            {wall.width} × {wall.height} px
          </span>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col p-3 md:p-5">
        <div
          className="wall-stage flex min-h-0 w-full flex-1 items-center justify-center"
          style={{ '--wall-aspect': String(wall.width / wall.height) } as CSSProperties}
        >
          <div
            className="wall-stage-frame relative shrink-0"
            onDragOver={handleDragOver}
            onDragLeave={() => setDropZone(null)}
            onDrop={handleDrop}
          >
            <canvas
              ref={canvasRef}
              width={INTERNAL_WIDTH}
              height={height}
              className="block h-auto w-full rounded-md border border-white/10 bg-black md:h-full"
              role="img"
              aria-label="Vorschau der Videowand mit drei Monitoren"
            />

            {readOnly && statusPill && (
              <div className="pointer-events-none absolute bottom-3 left-3 z-10">{statusPill}</div>
            )}

            {processingOverlays.map(({ key, rect, asset, active }) => (
              <ProcessingOverlay
                key={key}
                asset={asset}
                rect={rect}
                active={active}
                canvasProcessing={videoStatuses[asset.id] === 'processing'}
                canvasProgress={videoProgress[asset.id]}
              />
            ))}

            {dropZone !== null && (
              <div className="pointer-events-none absolute inset-0 grid grid-cols-3 gap-2 rounded-md bg-black/40 p-1">
                {([1, 2, 3] as const).map((m) => (
                  <div
                    key={m}
                    className={cn(
                      'flex items-center justify-center rounded border border-dashed text-[12px] font-medium transition-colors',
                      dropZone === 'alle' || dropZone === m
                        ? 'border-white/70 bg-white/10 text-white'
                        : 'border-white/15 text-zinc-500',
                    )}
                  >
                    {dropZone === 'alle' ? 'Ganze Wand' : `Monitor ${m}`}
                  </div>
                ))}
              </div>
            )}

            {!readOnly && timeline.clips.length === 0 && dropZone === null && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-6 text-center">
                <p className="text-[14px] font-medium text-zinc-300">
                  3-Monitor-Leinwand ({wall.width} × {wall.height} px)
                </p>
                <p className="max-w-md text-[13px] text-zinc-500 text-pretty">
                  1. Medien links hochladen · 2. Auf Monitor, Zeitleiste oder Vorlage legen · 3. Rechts prüfen &amp; einreichen
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
