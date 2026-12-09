import { useCallback, useEffect, useRef, useState } from 'react';
import {
  canvasSize,
  computeFitRect,
  computeTimelineDuration,
  monitorRects,
  type Asset,
  type Timeline,
} from '@videowand/shared';
import { assetFileUrl } from '../api/client';

export interface WallPreviewCanvasProps {
  bezelPx: number;
  timeline: Timeline;
  assets: Asset[];
  currentTime: number;
  playing: boolean;
  onTimeChange: (t: number) => void;
  onTogglePlay: () => void;
}

const INTERNAL_WIDTH = 960;

type Media = HTMLImageElement | HTMLVideoElement;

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
  onTimeChange,
  onTogglePlay,
}: WallPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mediaRef = useRef<Map<string, Media>>(new Map());
  const [mediaTick, setMediaTick] = useState(0);

  const wall = canvasSize(bezelPx);
  const scale = INTERNAL_WIDTH / wall.width;
  const height = Math.round(wall.height * scale);
  const total = computeTimelineDuration(timeline);

  const timeRef = useRef(currentTime);
  timeRef.current = currentTime;

  const getMedia = useCallback((asset: Asset): Media | null => {
    const cache = mediaRef.current;
    let el = cache.get(asset.id);
    if (!el) {
      if (asset.typ === 'video') {
        const v = document.createElement('video');
        v.muted = true;
        v.playsInline = true;
        v.preload = 'auto';
        v.crossOrigin = 'anonymous';
        v.addEventListener('loadeddata', () => setMediaTick((n) => n + 1));
        v.addEventListener('seeked', () => setMediaTick((n) => n + 1));
        v.src = assetFileUrl(asset.id);
        el = v;
      } else {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.addEventListener('load', () => setMediaTick((n) => n + 1));
        img.src = assetFileUrl(asset.id);
        el = img;
      }
      cache.set(asset.id, el);
    }
    return el;
  }, []);

  // Cleanup beim Unmount
  useEffect(() => {
    const cache = mediaRef.current;
    return () => {
      cache.forEach((el) => {
        if (el instanceof HTMLVideoElement) {
          try {
            el.pause();
          } catch {
            /* jsdom */
          }
          el.removeAttribute('src');
        }
      });
      cache.clear();
    };
  }, []);

  // Zeichnen
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.('2d') ?? null;
    if (!canvas || !ctx) return;

    const rects = monitorRects(bezelPx);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Rahmen / Blende
    ctx.fillStyle = '#2a2d33';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.scale(scale, scale);

    // Monitore (schwarz) + Clips, beschnitten auf die Monitorflächen
    ctx.save();
    ctx.beginPath();
    for (const r of rects) ctx.rect(r.x, r.y, r.width, r.height);
    ctx.clip();
    ctx.fillStyle = '#000';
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

      if (el instanceof HTMLVideoElement) {
        const target = (currentTime - clip.start) + (clip.inPunkt ?? 0);
        if (el.readyState < 2) continue;
        if (playing) {
          if (Math.abs(el.currentTime - target) > 0.4) el.currentTime = target;
          if (el.paused) void el.play().catch(() => undefined);
        } else {
          if (!el.paused) el.pause();
          if (Math.abs(el.currentTime - target) > 0.03) el.currentTime = target;
        }
      } else if (!el.complete || el.naturalWidth === 0) {
        continue;
      }

      const source = { width: asset.breite || 1, height: asset.hoehe || 1 };
      const targetRect =
        clip.bereich === 'alle'
          ? { x: 0, y: 0, width: wall.width, height: wall.height }
          : rects[clip.bereich - 1];

      ctx.save();
      if (clip.bereich !== 'alle') {
        ctx.beginPath();
        ctx.rect(targetRect.x, targetRect.y, targetRect.width, targetRect.height);
        ctx.clip();
      }
      const dest = computeFitRect(source, targetRect, clip.einpassung, clip.versatz);
      try {
        ctx.drawImage(el, dest.x, dest.y, dest.width, dest.height);
      } catch {
        /* Medium noch nicht bereit */
      }
      ctx.restore();
    }
    ctx.restore();

    // Monitorbeschriftung
    ctx.font = '600 56px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (const r of rects) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(r.x + 24, r.y + 24, 84, 84);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillText(String(r.monitor), r.x + 24 + 28, r.y + 24 + 12);
    }
    // Monitorumrandung
    ctx.strokeStyle = '#555b66';
    ctx.lineWidth = 6;
    for (const r of rects) ctx.strokeRect(r.x, r.y, r.width, r.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }, [bezelPx, timeline, assets, currentTime, playing, scale, wall.width, wall.height, getMedia, mediaTick]);

  // Pausieren, wenn nicht abgespielt wird
  useEffect(() => {
    if (playing) return;
    mediaRef.current.forEach((el) => {
      if (el instanceof HTMLVideoElement && !el.paused) el.pause();
    });
  }, [playing]);

  // Wiedergabeschleife
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last: number | null = null;
    const tick = (now: number) => {
      if (last === null) last = now;
      const dt = (now - last) / 1000;
      last = now;
      const next = timeRef.current + dt;
      if (next >= total) {
        onTimeChange(total);
        onTogglePlay();
        return;
      }
      timeRef.current = next;
      onTimeChange(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, total]);

  const handleToggle = () => {
    if (!playing && total > 0 && currentTime >= total) onTimeChange(0);
    onTogglePlay();
  };

  return (
    <div className="wall-preview">
      <canvas
        ref={canvasRef}
        width={INTERNAL_WIDTH}
        height={height}
        role="img"
        aria-label="Vorschau der Videowand mit drei Monitoren"
      />
      <div className="playback">
        <button type="button" className="primary" onClick={handleToggle}>
          {playing ? 'Pause' : 'Abspielen'}
        </button>
        <input
          type="range"
          aria-label="Zeitposition"
          min={0}
          max={total}
          step={0.1}
          value={Math.min(currentTime, total)}
          onChange={(e) => onTimeChange(Number(e.target.value))}
        />
        <span className="time">
          {formatTime(currentTime)} / {formatTime(total)}
        </span>
      </div>
    </div>
  );
}
