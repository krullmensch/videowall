import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { Asset } from '@videowand/shared';
import { MediaImage, Movie, Upload } from 'iconoir-react';
import { assetFileUrl, assetVideoPosterUrl } from '../api/client';
import {
  createPendulum,
  endDrag,
  getDragGhostSnapshot,
  getDragPointer,
  stepPendulum,
  subscribeDragGhost,
  subscribeDragPointer,
  updateDragPosition,
  type DragGhostSnapshot,
  type ExternalDragSummary,
  type PendulumState,
} from '../lib/dragGhost';
import { cn } from '../lib/ui';

/** Poster (video) or file (image) thumbnail of an asset with a clean icon fallback when it fails to load. */
export function AssetThumbnail({ asset, className, iconClassName }: { asset: Asset; className?: string; iconClassName?: string }) {
  const src = asset.typ === 'video' ? assetVideoPosterUrl(asset.id) : assetFileUrl(asset.id);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const Icon = asset.typ === 'video' ? Movie : MediaImage;
  return (
    <span className={cn('flex items-center justify-center overflow-hidden bg-black text-zinc-500', className)}>
      {failedSrc === src ? (
        <Icon className={cn('size-4', iconClassName)} aria-hidden="true" />
      ) : (
        <img
          src={src}
          alt=""
          draggable={false}
          loading="lazy"
          className="size-full object-cover"
          onError={() => setFailedSrc(src)}
        />
      )}
    </span>
  );
}

export function externalDragLabel(summary: ExternalDragSummary): string {
  if (summary.count > 1) return `${summary.count} Dateien ablegen`;
  if (summary.kind === 'video') return 'Video ablegen';
  if (summary.kind === 'bild') return 'Bild ablegen';
  return summary.count === 1 ? 'Datei ablegen' : 'Dateien ablegen';
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

const transformFor = (x: number, y: number, angle: number) =>
  `translate3d(${x}px, ${y}px, 0) translate(-50%, 6px) rotate(${angle}deg)`;

function HangingCard({ ghost }: { ghost: NonNullable<DragGhostSnapshot> }) {
  const nodeRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<PendulumState | null>(null);
  if (!stateRef.current) {
    const p = getDragPointer();
    stateRef.current = createPendulum(p.x, p.y);
  }

  useEffect(() => {
    const apply = (s: PendulumState) => {
      if (nodeRef.current) nodeRef.current.style.transform = transformFor(s.x, s.y, s.angle);
    };
    const animate = !prefersReducedMotion() && typeof window.requestAnimationFrame === 'function';
    // Ohne Animation (reduzierte Bewegung / kein rAF) folgt die Karte direkt dem Zeiger.
    const unsubscribe = subscribeDragPointer(() => {
      const p = getDragPointer();
      const s = stateRef.current!;
      // Sofort dem Zeiger folgen; die Pendel-Physik (Geschwindigkeit) rechnet der rAF-Loop aus dem letzten Frame.
      if (!animate) stateRef.current = { ...s, x: p.x, y: p.y };
      apply({ ...s, x: p.x, y: p.y });
    });
    if (!animate) return unsubscribe;

    let frame = 0;
    let last: number | null = null;
    const tick = (now: number) => {
      const dt = last === null ? 1 / 60 : (now - last) / 1000;
      last = now;
      const p = getDragPointer();
      stateRef.current = stepPendulum(stateRef.current!, p.x, p.y, dt);
      apply(stateRef.current);
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => {
      unsubscribe();
      window.cancelAnimationFrame?.(frame);
    };
  }, []);

  const s = stateRef.current;
  return (
    <div
      ref={nodeRef}
      data-testid="drag-thumbnail-overlay"
      data-drag-kind={ghost.kind}
      aria-hidden="true"
      className="pointer-events-none fixed left-0 top-0 z-[60] select-none"
      style={{ transform: transformFor(s.x, s.y, s.angle), transformOrigin: '50% 0%', willChange: 'transform' }}
    >
      {/* Aufhängepunkt am Zeiger */}
      <span className="absolute -top-1.5 left-1/2 size-2 -translate-x-1/2 rounded-full border border-white/70 bg-[#ff3b6b] shadow-[0_0_4px_rgba(0,0,0,0.8)]" />
      <div className="flex w-[108px] flex-col gap-1 rounded-lg border border-white/25 bg-[#111114]/95 p-1.5 shadow-2xl shadow-black/80">
        {ghost.kind === 'asset' ? (
          <>
            <AssetThumbnail asset={ghost.asset} className="h-16 w-24 rounded-md" iconClassName="size-6" />
            <p className="w-24 truncate text-[11px] font-medium text-zinc-100">{ghost.asset.originalName}</p>
          </>
        ) : (
          <>
            <span className="flex h-16 w-24 items-center justify-center rounded-md border border-dashed border-white/25 bg-black text-zinc-200">
              {ghost.summary.kind === 'video' && ghost.summary.count <= 1 ? (
                <Movie className="size-6" />
              ) : ghost.summary.kind === 'bild' && ghost.summary.count <= 1 ? (
                <MediaImage className="size-6" />
              ) : (
                <Upload className="size-6" />
              )}
            </span>
            <p className="w-24 truncate text-[11px] font-medium text-zinc-100">{externalDragLabel(ghost.summary)}</p>
          </>
        )}
      </div>
    </div>
  );
}

/** Thumbnail that hangs from the cursor like a pendulum while dragging media (library assets or Finder files). */
export function DragThumbnailOverlay() {
  const ghost = useSyncExternalStore(subscribeDragGhost, getDragGhostSnapshot, getDragGhostSnapshot);

  useEffect(() => {
    const onMove = (e: DragEvent) => updateDragPosition(e.clientX, e.clientY);
    const onEnd = () => endDrag();
    window.addEventListener('dragover', onMove, { capture: true });
    window.addEventListener('drag', onMove, { capture: true });
    window.addEventListener('drop', onEnd, { capture: true });
    window.addEventListener('dragend', onEnd, { capture: true });
    window.addEventListener('blur', onEnd);
    return () => {
      window.removeEventListener('dragover', onMove, { capture: true });
      window.removeEventListener('drag', onMove, { capture: true });
      window.removeEventListener('drop', onEnd, { capture: true });
      window.removeEventListener('dragend', onEnd, { capture: true });
      window.removeEventListener('blur', onEnd);
      endDrag();
    };
  }, []);

  if (!ghost || typeof document === 'undefined') return null;
  return createPortal(<HangingCard key={ghost.kind} ghost={ghost} />, document.body);
}
