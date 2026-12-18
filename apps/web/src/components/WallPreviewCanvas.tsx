import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import {
  canvasSize,
  isVideoClipLooped,
  monitorRects,
  normalizeDrehung,
  pointInRotatedRect,
  resolveClipLayout,
  resolveVideoSourceTime,
  type Asset,
  type Clip,
  type ClipBereich,
  type ClipLayout,
  type Rect,
  type Timeline,
} from '@videowand/shared';
import { Eye } from 'iconoir-react';
import { assetFileUrl, assetVideoPosterUrl, assetVideoPreviewUrl } from '../api/client';
import { isTutorialDemoAsset } from '../tutorial/demoIds';
import { cn, ui } from '../lib/ui';
import { computePositionSnap, computeRotationSnap, type SnapGuide } from '../lib/canvasSnapping';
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
  /** Selects a clip by clicking it on the canvas (null = click on empty area). */
  onSelectClip?: (clipId: string | null) => void;
  /** Live update while moving/rotating a clip directly on the canvas. */
  onUpdateClip?: (next: Clip) => unknown;
  /** Extra controls rendered at the start of the canvas toolbar (e.g. layout templates). */
  toolbarStart?: ReactNode;
  /** Show only one monitor in a 9:16 canvas (mobile). Default `'all'` renders the whole wall. */
  focusMonitor?: 1 | 2 | 3 | 'all';
  /** `false` disables moving/rotating clips and drag & drop (mobile preview). Default `true`. */
  interactive?: boolean;
  /** Omit the toolbar row (ghost toggle / `toolbarStart`). */
  hideToolbar?: boolean;
  /** Size the frame to the available height instead of the legacy wall-stage CSS. */
  fitHeight?: boolean;
  /** Fill the parent box exactly (no padding, no aspect overrides) — used by the mobile wall carousel. */
  fillContainer?: boolean;
  /** Drop cached `<video>` elements of assets that are not on the timeline once more than 4 are cached. */
  evictUnusedVideos?: boolean;
  /** Called when the browser blocks `video.play()` (e.g. iOS Low Power Mode). */
  onPlaybackBlocked?: () => void;
  /** Imperative handle exposing `unlockPlayback()` (must be called inside a user gesture). */
  canvasHandleRef?: Ref<WallPreviewCanvasHandle>;
}

export interface WallPreviewCanvasHandle {
  /** Primes every cached video via `play()` → `pause()`; resolves `false` when the browser blocks playback. */
  unlockPlayback: () => Promise<boolean>;
}

const INTERNAL_WIDTH = 1920;
const FOCUS_WIDTH = 720;
const FOCUS_HEIGHT = 1280;
const MAX_PREVIEW_POLL_ATTEMPTS = 800;
const MAX_CACHED_VIDEOS = 4;

function isNotAllowedError(err: unknown): boolean {
  return Boolean(err) && (err as { name?: string }).name === 'NotAllowedError';
}

/** Converts a client point into wall pixel coordinates for an element showing the whole wall. */
export function clientToWall(
  clientX: number,
  clientY: number,
  bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  wall: { width: number; height: number },
): { x: number; y: number } {
  const w = bounds.width > 0 ? bounds.width : 1;
  const h = bounds.height > 0 ? bounds.height : 1;
  return {
    x: ((clientX - bounds.left) / w) * wall.width,
    y: ((clientY - bounds.top) / h) * wall.height,
  };
}

/**
 * Drop-zone layout while dragging media onto the wall: left/right third = that monitor,
 * middle third upper half = all three screens, lower half = middle monitor only.
 */
export function dropZoneAt(xRatio: number, yRatio: number): ClipBereich {
  if (xRatio < 1 / 3) return 1;
  if (xRatio >= 2 / 3) return 3;
  return yRatio < 0.5 ? 'alle' : 2;
}

/** Angle in degrees (clockwise, screen coordinates) of point p around center c. */
export function angleAround(c: { x: number; y: number }, p: { x: number; y: number }): number {
  return (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;
}

/** New rotation for a rotate-handle drag; Shift snaps to 15° steps. */
export function rotationFromDrag(startDrehung: number, startAngle: number, currentAngle: number, snap = false): number {
  let next = startDrehung + (currentAngle - startAngle);
  if (snap) next = Math.round(next / 15) * 15;
  return Math.round(normalizeDrehung(next) * 10) / 10;
}

function hitClip(layout: ClipLayout, clip: Clip, p: { x: number; y: number }, allowGhost: boolean): boolean {
  const inClip =
    clip.bereich === 'alle' ||
    allowGhost ||
    (p.x >= layout.clipRect.x &&
      p.x <= layout.clipRect.x + layout.clipRect.width &&
      p.y >= layout.clipRect.y &&
      p.y <= layout.clipRect.y + layout.clipRect.height);
  return inClip && pointInRotatedRect(p.x, p.y, layout.destRect, layout.drehung);
}

function drawPlaced(ctx: CanvasRenderingContext2D, src: CanvasImageSource, rect: Rect, drehung: number) {
  if (drehung === 0) {
    ctx.drawImage(src, rect.x, rect.y, rect.width, rect.height);
    return;
  }
  ctx.translate(rect.x + rect.width / 2, rect.y + rect.height / 2);
  ctx.rotate((drehung * Math.PI) / 180);
  ctx.drawImage(src, -rect.width / 2, -rect.height / 2, rect.width, rect.height);
}

interface CanvasEdit {
  clipId: string;
  mode: 'move' | 'rotate';
}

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
  const processing =
    active ? canvasProcessing : polled.status === 'processing';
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
        <p className="text-[11px] font-medium text-emerald-300">Upload fertig</p>
        <p className="-mt-1.5 text-[13px] font-semibold text-zinc-50">
          {typeof progress === 'number' ? 'Vorschau wird konvertiert…' : 'Wartet auf Konvertierung…'}
        </p>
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
  onSelectClip,
  onUpdateClip,
  toolbarStart,
  focusMonitor = 'all',
  interactive: interactiveProp = true,
  hideToolbar = false,
  fitHeight = false,
  fillContainer = false,
  evictUnusedVideos = false,
  onPlaybackBlocked,
  canvasHandleRef,
}: WallPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoHostRef = useRef<HTMLDivElement>(null);
  const mediaRef = useRef<Map<string, Media>>(new Map());
  const posterRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const pollTimersRef = useRef<Map<string, number>>(new Map());
  const pollingActiveRef = useRef<Set<string>>(new Set());
  const pollVisibilityCleanupRef = useRef<Map<string, () => void>>(new Map());
  const reloadCountRef = useRef<Map<string, number>>(new Map());
  const unmountedRef = useRef(false);
  const [mediaTick, setMediaTick] = useState(0);
  const [videoStatuses, setVideoStatuses] = useState<Record<string, VideoPreviewStatus>>({});
  const [videoProgress, setVideoProgress] = useState<Record<string, number | undefined>>({});
  const [showGhost, setShowGhost] = useState(true);
  const [dropZone, setDropZone] = useState<ClipBereich | null>(null);
  const [canvasEdit, setCanvasEdit] = useState<CanvasEdit | null>(null);
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  const [snapAngleBadge, setSnapAngleBadge] = useState<{ x: number; y: number; label: string } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);

  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;

  const onPlaybackBlockedRef = useRef(onPlaybackBlocked);
  onPlaybackBlockedRef.current = onPlaybackBlocked;

  const wall = canvasSize(bezelPx);
  const focusIdx = focusMonitor === 'all' ? -1 : focusMonitor - 1;
  const focused = focusIdx >= 0;
  const focusRect = focused ? monitorRects(bezelPx)[focusIdx]! : null;
  const canvasWidth = focused ? FOCUS_WIDTH : INTERNAL_WIDTH;
  const scale = focusRect ? FOCUS_WIDTH / focusRect.width : INTERNAL_WIDTH / wall.width;
  const height = focused ? FOCUS_HEIGHT : Math.round(wall.height * scale);
  const focusX = focusRect?.x ?? 0;
  const focusY = focusRect?.y ?? 0;
  /** Does this clip show on the focused monitor (always true when the whole wall is shown)? */
  const clipVisibleInFocus = (clip: Pick<Clip, 'bereich'>) =>
    !focused || clip.bereich === 'alle' || clip.bereich === focusMonitor;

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
      if (typeof document !== 'undefined' && document.hidden === true) {
        // Backgrounded tab: don't burn attempts; re-check once the tab is visible again.
        pollVisibilityCleanupRef.current.get(assetId)?.();
        const onVisible = () => {
          if (document.hidden) return;
          pollVisibilityCleanupRef.current.get(assetId)?.();
          void pollPreviewReady(assetId, video, attempt);
        };
        document.addEventListener('visibilitychange', onVisible);
        pollVisibilityCleanupRef.current.set(assetId, () => {
          document.removeEventListener('visibilitychange', onVisible);
          pollVisibilityCleanupRef.current.delete(assetId);
        });
        return;
      }
      if (isTutorialDemoAsset(assetId)) {
        // Static bundled file: never "processing", so no HEAD polling.
        setVideoStatus(assetId, 'error');
        ensurePoster(assetId);
        return;
      }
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
          if (attempt < MAX_PREVIEW_POLL_ATTEMPTS) {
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
    const visibilityCleanups = pollVisibilityCleanupRef.current;
    return () => {
      unmountedRef.current = true;
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
      Array.from(visibilityCleanups.values()).forEach((fn) => fn());
      visibilityCleanups.clear();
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

    const allRects = monitorRects(bezelPx);
    const rects = focusIdx >= 0 ? [allRects[focusIdx]!] : allRects;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Dunkler Studio-Rahmen / Steg
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.scale(scale, scale);
    if (focused) ctx.translate(-focusX, -focusY);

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
      if (!clipVisibleInFocus(clip)) continue;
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
      if (!clipVisibleInFocus(clip)) continue;
      const asset = assetMap.get(clip.assetId);
      if (!asset) continue;
      const el = getMedia(asset);
      if (!el) continue;

      let drawSource: Media = el;
      if (el instanceof HTMLVideoElement) {
        const target = resolveVideoSourceTime(clip, asset, currentTime - clip.start);
        el.loop = isVideoClipLooped(clip, asset) && (clip.inPunkt ?? 0) <= 0.001;
        if (el.readyState >= 2) {
          if (playing) {
            if (!el.seeking && (el.ended || Math.abs(el.currentTime - target) > 0.4)) el.currentTime = target;
            if (el.paused) {
              void el.play().catch((err: unknown) => {
                if (isNotAllowedError(err)) onPlaybackBlockedRef.current?.();
              });
            }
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
        !focused &&
        showGhost &&
        selectedClipId === clip.id &&
        clip.bereich !== 'alle' &&
        layout.effectiveProjektion === 'wand'
      ) {
        ctx.save();
        ctx.globalAlpha = 0.16;
        try {
          drawPlaced(ctx, drawSource, layout.destRect, layout.drehung);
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
        drawPlaced(ctx, drawSource, layout.destRect, layout.drehung);
      } catch {
        /* Medium noch nicht bereit */
      }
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
    focused,
    focusIdx,
    focusX,
    focusY,
    getMedia,
    mediaTick,
    selectedClipId,
    showGhost,
    readOnly,
  ]);

  // Pausieren, wenn nicht abgespielt wird
  useEffect(() => {
    if (playing) return;
    mediaRef.current.forEach((el) => {
      if (el instanceof HTMLVideoElement && !el.paused) el.pause();
    });
  }, [playing]);

  useImperativeHandle(
    canvasHandleRef,
    () => ({
      unlockPlayback: async () => {
        // Only prime videos that matter right now: active clips at the playhead (on the focused monitor).
        const assetIds = new Set<string>();
        for (const clip of timelineRef.current.clips) {
          const t = currentTimeRef.current;
          if (t < clip.start || t >= clip.start + clip.dauer) continue;
          if (!clipVisibleInFocus(clip)) continue;
          assetIds.add(clip.assetId);
        }
        // Start every play() synchronously so all calls stay inside the user gesture.
        const attempts: Promise<void>[] = [];
        mediaRef.current.forEach((el, assetId) => {
          if (!(el instanceof HTMLVideoElement) || typeof el.play !== 'function') return;
          if (!assetIds.has(assetId)) return;
          el.muted = true;
          el.playsInline = true;
          const wasPaused = el.paused;
          try {
            attempts.push(
              Promise.resolve(el.play()).then(() => {
                if (wasPaused) el.pause();
              }),
            );
          } catch (err) {
            attempts.push(Promise.reject(err));
          }
        });
        const results = await Promise.allSettled(attempts);
        const blocked = results.some((r) => r.status === 'rejected' && isNotAllowedError(r.reason));
        if (blocked) {
          onPlaybackBlockedRef.current?.();
          return false;
        }
        return true;
      },
    }),
    // clipVisibleInFocus derives from focusMonitor; timeline/currentTime are read through refs.
    [focusMonitor],
  );

  // Mobile: Speicher sparen – gecachte Videos entfernen, die nicht (mehr) in der Timeline vorkommen
  useEffect(() => {
    if (!evictUnusedVideos) return;
    const cache = mediaRef.current;
    const videos = Array.from(cache.entries()).filter(([, el]) => el instanceof HTMLVideoElement);
    if (videos.length <= MAX_CACHED_VIDEOS) return;
    const used = new Set(timeline.clips.map((c) => c.assetId));
    for (const [assetId, el] of videos) {
      if (used.has(assetId)) continue;
      const video = el as HTMLVideoElement;
      try {
        video.pause();
      } catch {
        /* jsdom */
      }
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        /* jsdom: not implemented */
      }
      video.remove();
      cache.delete(assetId);
      clearPollTimer(assetId);
      pollVisibilityCleanupRef.current.get(assetId)?.();
      pollingActiveRef.current.delete(assetId);
      reloadCountRef.current.delete(assetId);
    }
  }, [evictUnusedVideos, timeline, mediaTick, clearPollTimer]);

  const zoneFromEvent = (e: DragEvent<HTMLDivElement>): ClipBereich => {
    if (e.shiftKey) return 'alle';
    const r = e.currentTarget.getBoundingClientRect();
    const xRatio = r.width > 0 ? (e.clientX - r.left) / r.width : 0.5;
    const yRatio = r.height > 0 ? (e.clientY - r.top) / r.height : 1;
    return dropZoneAt(xRatio, yRatio);
  };

  // --- Direktes Verschieben / Drehen von Clips auf der Leinwand ---
  const interactive = interactiveProp && !focused && !readOnly && Boolean(onUpdateClip);
  const dragDropEnabled = interactiveProp && !focused;
  const onUpdateRef = useRef(onUpdateClip);
  onUpdateRef.current = onUpdateClip;

  const assetLookup = new Map(assets.map((a) => [a.id, a]));
  const layoutFor = (clip: Clip): ClipLayout => {
    const a = assetLookup.get(clip.assetId);
    return resolveClipLayout(clip, { width: a?.breite || 1, height: a?.hoehe || 1 }, bezelPx);
  };
  const activeClips = timeline.clips.filter(
    (c) => currentTime >= c.start && currentTime < c.start + c.dauer && assetLookup.has(c.assetId),
  );
  const selectedActive = activeClips.find((c) => c.id === selectedClipId) ?? null;
  const selectedLayout = selectedActive ? layoutFor(selectedActive) : null;

  const beginEdit = (e: ReactPointerEvent, clip: Clip, mode: CanvasEdit['mode']) => {
    const frame = frameRef.current;
    if (!frame) return;
    e.preventDefault();
    e.stopPropagation();
    const bounds = frame.getBoundingClientRect();
    const startPt = clientToWall(e.clientX, e.clientY, bounds, wall);
    const layout = layoutFor(clip);
    const center = {
      x: layout.destRect.x + layout.destRect.width / 2,
      y: layout.destRect.y + layout.destRect.height / 2,
    };
    const startShift = { x: clip.verschiebung?.x ?? 0, y: clip.verschiebung?.y ?? 0 };
    const startDrehung = layout.drehung;
    const startAngle = angleAround(center, startPt);
    // Magnet-Radius: ca. 8 Bildschirm-Pixel, umgerechnet in Wand-Pixel (12–40)
    const thresholdWallPx = Math.max(12, Math.min(40, (8 / Math.max(1, bounds.width)) * wall.width));
    const asset = assetLookup.get(clip.assetId);
    const source = { width: asset?.breite || 1, height: asset?.hoehe || 1 };
    const baseDestRect = resolveClipLayout({ ...clip, verschiebung: { x: 0, y: 0 } }, source, bezelPx).destRect;
    const otherClipRects = activeClips.filter((c) => c.id !== clip.id).map((c) => layoutFor(c).rotatedRect);
    setCanvasEdit({ clipId: clip.id, mode });
    setSnapGuides([]);
    setSnapAngleBadge(null);

    const onMove = (ev: PointerEvent) => {
      const pt = clientToWall(ev.clientX, ev.clientY, frame.getBoundingClientRect(), wall);
      const current = timelineRef.current.clips.find((c) => c.id === clip.id);
      if (!current) return;
      if (mode === 'move') {
        // Figma-artiges Einrasten an Monitor-/Wandkanten, -mitten und anderen Clips; Alt hebt es auf
        const snap = computePositionSnap({
          candidateClip: current,
          source,
          baseDestRect,
          rawVerschiebung: { x: startShift.x + (pt.x - startPt.x), y: startShift.y + (pt.y - startPt.y) },
          otherClipRects,
          bezelPx,
          thresholdWallPx,
          disabled: ev.altKey,
        });
        setSnapGuides(snap.guides);
        setSnapAngleBadge(null);
        const { x, y } = snap;
        if (x === (current.verschiebung?.x ?? 0) && y === (current.verschiebung?.y ?? 0)) return;
        onUpdateRef.current?.({ ...current, verschiebung: { x, y } });
      } else {
        const raw = startDrehung + (angleAround(center, pt) - startAngle);
        const snap = computeRotationSnap(raw, { shiftSnap: ev.shiftKey, disabled: ev.altKey });
        if (snap.snapped) {
          setSnapGuides([
            { id: `rot-x-${Math.round(center.x)}`, axis: 'x', position: center.x, spanStart: 0, spanEnd: wall.height, kind: 'center' },
            { id: `rot-y-${Math.round(center.y)}`, axis: 'y', position: center.y, spanStart: 0, spanEnd: wall.width, kind: 'center' },
          ]);
          setSnapAngleBadge({ x: center.x, y: center.y, label: `${snap.snappedAngle ?? snap.drehung}°` });
        } else {
          setSnapGuides([]);
          setSnapAngleBadge(null);
        }
        const drehung = snap.drehung;
        if (drehung === normalizeDrehung(current.drehung)) return;
        onUpdateRef.current?.({ ...current, drehung });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setCanvasEdit(null);
      setSnapGuides([]);
      setSnapAngleBadge(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!interactive || e.button !== 0) return;
    const pt = clientToWall(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect(), wall);
    // Ausgewählter Clip hat Vorrang (auch im Ghost-Bereich), sonst oberster sichtbarer Clip
    let hit: Clip | null = null;
    if (selectedActive && hitClip(layoutFor(selectedActive), selectedActive, pt, showGhost)) {
      hit = selectedActive;
    } else {
      for (let i = activeClips.length - 1; i >= 0; i--) {
        const c = activeClips[i]!;
        if (hitClip(layoutFor(c), c, pt, false)) {
          hit = c;
          break;
        }
      }
    }
    if (!hit) {
      onSelectClip?.(null);
      return;
    }
    if (hit.id !== selectedClipId) onSelectClip?.(hit.id);
    beginEdit(e, hit, 'move');
  };

  const pct = (value: number, total: number) => `${(value / total) * 100}%`;

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (readOnly || !dragDropEnabled || !onDropAssetOnMonitor) return;
    if (!e.dataTransfer.types.includes('application/x-videowand-asset')) return;
    e.preventDefault();
    setDropZone(zoneFromEvent(e));
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (readOnly || !dragDropEnabled || !onDropAssetOnMonitor) return;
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
        .filter(clipVisibleInFocus)
        .map((c) => assetById.get(c.assetId))
        .filter((a): a is Asset => Boolean(a && a.typ === 'video'))
        .map((a) => a.id),
    ),
  );
  const hasProcessingVideo = timelineVideoIds.some((id) => videoStatuses[id] === 'processing');
  const hasErrorVideo = !hasProcessingVideo && timelineVideoIds.some((id) => videoStatuses[id] === 'error');

  // Ein Overlay pro Video der Timeline über dem Bereich seines (bevorzugt aktiven) Clips; sichtbar nur während der Proxy-Erstellung.
  const overlayRects = monitorRects(bezelPx);
  const isActiveClip = (c: { start: number; dauer: number }) => currentTime >= c.start && currentTime < c.start + c.dauer;
  const processingOverlays = timelineVideoIds.map((assetId) => {
    const clips = timeline.clips.filter((c) => c.assetId === assetId && clipVisibleInFocus(c));
    const clip = clips.find(isActiveClip) ?? clips[0]!;
    const r = clip.bereich === 'alle' || focused ? null : overlayRects[clip.bereich - 1];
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
      {!readOnly && !hideToolbar && (
        <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2.5 md:px-5 md:pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {toolbarStart}
            <button
              type="button"
              className={cn(ui.chip, showGhost && ui.chipActive)}
              aria-pressed={showGhost}
              title="Ausgeblendeten Wand-Bereich bei Einzelmonitor-Clips durchscheinend zeigen"
              onClick={() => setShowGhost((g) => !g)}
            >
              <Eye className="size-4" aria-hidden="true" />
              <span>Vorschau</span>
            </button>
            {statusPill}
          </div>
          <span className="hidden font-mono text-[12px] text-zinc-500 tabular-nums sm:inline">
            {wall.width} × {wall.height} px
          </span>
        </div>
      )}

      <div className={cn('flex min-h-0 flex-1 flex-col', !fillContainer && 'p-3 md:p-5')}>
        <div
          className={cn(
            'flex min-h-0 w-full flex-1 items-center justify-center',
            !fillContainer && 'wall-stage',
          )}
          style={
            {
              '--wall-aspect': String(wall.width / wall.height),
              ...(fitHeight && focused && !fillContainer ? { containerType: 'size' } : null),
            } as CSSProperties
          }
        >
          <div
            ref={frameRef}
            className={cn(
              'relative',
              fillContainer
                ? 'h-full w-full'
                : cn(
                    'shrink-0',
                    !fitHeight && 'wall-stage-frame',
                    fitHeight && focused && 'aspect-[9/16] h-full w-auto max-w-full',
                    fitHeight && !focused && 'aspect-[var(--wall-aspect)] max-h-full w-full',
                  ),
            )}
            style={
              !fillContainer && fitHeight && focused
                ? {
                    width: 'min(100cqw, calc(100cqh * 9 / 16))',
                    height: 'min(100cqh, calc(100cqw * 16 / 9))',
                  }
                : undefined
            }
            onDragOver={handleDragOver}
            onDragLeave={() => setDropZone(null)}
            onDrop={handleDrop}
          >
            <canvas
              ref={canvasRef}
              width={canvasWidth}
              height={height}
              className={cn(
                'block w-full bg-black',
                fillContainer
                  ? 'h-full'
                  : cn('rounded-md border border-white/10', fitHeight ? 'h-full' : 'h-auto md:h-full'),
              )}
              role="img"
              aria-label={focused ? `Vorschau von Monitor ${focusMonitor}` : 'Vorschau der Videowand mit drei Monitoren'}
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

            {interactive && (
              <div
                data-testid="wall-interaction-layer"
                className={cn(
                  'absolute inset-0 touch-none overflow-hidden rounded-md',
                  canvasEdit?.mode === 'move' ? 'cursor-grabbing' : 'cursor-default',
                )}
                onPointerDown={handleStagePointerDown}
              >
                {selectedActive && selectedLayout && (
                  <div
                    data-testid="wall-selection"
                    className="pointer-events-none absolute border-2 border-white/80 shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
                    style={{
                      left: pct(selectedLayout.destRect.x, wall.width),
                      top: pct(selectedLayout.destRect.y, wall.height),
                      width: pct(selectedLayout.destRect.width, wall.width),
                      height: pct(selectedLayout.destRect.height, wall.height),
                      transform: `rotate(${selectedLayout.drehung}deg)`,
                    }}
                  >
                    {(() => {
                      // Griff oberhalb der Mitte, Abstand begrenzt, damit er auch bei sehr großen/verschobenen Clips sichtbar bleibt
                      const h = Math.max(1, selectedLayout.destRect.height);
                      const dist = Math.max(0, Math.min(h / 2 - 40, wall.height * 0.3));
                      const topPct = (0.5 - dist / h) * 100;
                      return (
                        <>
                          <span
                            className="absolute left-1/2 w-px bg-white/70"
                            style={{ top: `${topPct}%`, height: `${(dist / h) * 100}%` }}
                            aria-hidden="true"
                          />
                          <span className="absolute left-1/2 top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/80" aria-hidden="true" />
                          <button
                            type="button"
                            aria-label="Clip drehen"
                            title="Ziehen zum Drehen (Shift: 15°-Schritte, Alt: ohne Einrasten)"
                            className="pointer-events-auto absolute left-1/2 size-5 -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full border-2 border-white bg-black/80 shadow active:cursor-grabbing"
                            style={{ top: `${topPct}%` }}
                            onPointerDown={(e) => beginEdit(e, selectedActive, 'rotate')}
                          />
                        </>
                      );
                    })()}
                  </div>
                )}
                <div
                  data-testid="wall-snap-guides"
                  className="pointer-events-none absolute inset-0 overflow-hidden"
                  aria-hidden="true"
                >
                  {snapGuides.map((g) => (
                    <span
                      key={g.id}
                      data-snap-guide={g.id}
                      className="snap-guide-line absolute bg-[#ff3b6b] shadow-[0_0_6px_rgba(255,59,107,0.85)]"
                      style={
                        g.axis === 'x'
                          ? {
                              left: pct(g.position, wall.width),
                              top: pct(g.spanStart, wall.height),
                              height: pct(g.spanEnd - g.spanStart, wall.height),
                              width: 1,
                              transform: 'translateX(-0.5px)',
                            }
                          : {
                              top: pct(g.position, wall.height),
                              left: pct(g.spanStart, wall.width),
                              width: pct(g.spanEnd - g.spanStart, wall.width),
                              height: 1,
                              transform: 'translateY(-0.5px)',
                            }
                      }
                    />
                  ))}
                  {snapAngleBadge && (
                    <span
                      key={snapAngleBadge.label}
                      data-testid="wall-snap-angle"
                      className="snap-guide-line absolute -translate-x-1/2 translate-y-3 rounded bg-[#ff3b6b] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white tabular-nums shadow-[0_0_6px_rgba(255,59,107,0.85)]"
                      style={{ left: pct(snapAngleBadge.x, wall.width), top: pct(snapAngleBadge.y, wall.height) }}
                    >
                      {snapAngleBadge.label}
                    </span>
                  )}
                </div>
              </div>
            )}

            {dropZone !== null && (
              <div
                data-testid="wall-drop-zones"
                className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-2 gap-1.5 rounded-md bg-black/45 p-1"
              >
                {(
                  [
                    { zone: 1, label: 'Nur Monitor 1', className: 'row-span-2' },
                    { zone: 'alle', label: 'Alle 3 Screens', className: '' },
                    { zone: 3, label: 'Nur Monitor 3', className: 'row-span-2 col-start-3 row-start-1' },
                    { zone: 2, label: 'Nur Monitor 2', className: 'col-start-2 row-start-2' },
                  ] as const
                ).map(({ zone, label, className }) => {
                  const active = dropZone === zone;
                  const included = dropZone === 'alle' && zone !== 2;
                  return (
                    <div
                      key={String(zone)}
                      data-drop-zone={String(zone)}
                      data-active={active ? 'true' : undefined}
                      className={cn(
                        'flex items-center justify-center rounded border border-dashed px-1 text-center text-[12px] font-medium transition-colors',
                        className,
                        active
                          ? 'border-white bg-white/20 text-white'
                          : included
                            ? 'border-white/50 bg-white/10 text-zinc-200'
                            : 'border-white/20 text-zinc-400',
                      )}
                    >
                      {label}
                    </div>
                  );
                })}
              </div>
            )}

            {!readOnly && !focused && interactiveProp && timeline.clips.length === 0 && dropZone === null && (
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
