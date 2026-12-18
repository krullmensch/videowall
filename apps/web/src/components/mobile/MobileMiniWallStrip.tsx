import type { Asset, Clip } from '@videowand/shared';
import { assetFileUrl, assetVideoPosterUrl } from '../../api/client';
import type { MobileScene } from '../../lib/mobileScenes';
import { cn } from '../../lib/ui';

export interface MobileMiniWallStripProps {
  activeScene: MobileScene | null;
  assets: Asset[];
  focus: 1 | 2 | 3 | 'all';
  onSelectFocus: (next: 1 | 2 | 3 | 'all') => void;
  bezelPx: number;
  /** Called when a monitor is tapped while the active scene spans the whole wall (taps are locked). */
  onSelectBlockedMonitor?: () => void;
  /** Gesamt toggle: enters the zoomed-out overview or zooms back into the last monitor. */
  onToggleGesamt?: () => void;
}

const SLOTS = [1, 2, 3] as const;

/** Crops the single full-wall thumbnail so the three frames read as one wide image. */
const CONNECTED_CROP: Record<1 | 2 | 3, string> = {
  1: 'object-left',
  2: 'object-center',
  3: 'object-right',
};

function clipForSlot(scene: MobileScene | null, slot: 1 | 2 | 3): Clip | null {
  if (!scene) return null;
  if (scene.mode === 'alle') return scene.clip;
  return scene.clips[slot] ?? null;
}

function thumbUrl(asset: Asset): string {
  return asset.typ === 'video' ? assetVideoPosterUrl(asset.id) : assetFileUrl(asset.id);
}

/**
 * Compact schematic of the physical wall: focus badge, three portrait frames and a "Gesamt" toggle.
 * Doubles as the direct monitor switcher above the stage.
 */
export function MobileMiniWallStrip({
  activeScene,
  assets,
  focus,
  onSelectFocus,
  bezelPx,
  onSelectBlockedMonitor,
  onToggleGesamt,
}: MobileMiniWallStripProps) {
  const assetById = new Map(assets.map((a) => [a.id, a]));
  const connected = activeScene?.mode === 'alle';
  const gap = Math.max(4, Math.min(10, Math.round(bezelPx / 12)));
  const focusBadge = focus === 'all' ? 'Wand' : `${focus}/3`;

  return (
    <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#050507] px-3">
      <span
        aria-live="polite"
        className="inline-flex h-6 min-w-[44px] shrink-0 items-center justify-center rounded-full border border-white/10 bg-black/60 px-2 font-mono text-[11px] tabular-nums text-zinc-200"
      >
        <span className="sr-only">Ansicht: </span>
        {focusBadge}
      </span>

      <div className="relative flex items-center" style={{ gap }}>
        {connected && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-1/2 h-2 -translate-y-1/2 rounded-full bg-white/[0.07]"
          />
        )}
        {SLOTS.map((slot) => {
          const clip = clipForSlot(activeScene, slot);
          const asset = clip ? (assetById.get(clip.assetId) ?? null) : null;
          const isActive = focus === slot;
          const wallWide = focus === 'all';

          return (
            <button
              key={slot}
              type="button"
              aria-label={`Monitor ${slot}`}
              aria-pressed={isActive}
              aria-disabled={connected || undefined}
              onClick={() => {
                if (connected) {
                  onSelectBlockedMonitor?.();
                  return;
                }
                onSelectFocus(slot);
              }}
              className={cn(
                'flex h-11 min-w-[44px] touch-manipulation items-center justify-center rounded-md transition-colors',
                isActive ? 'bg-white/[0.06]' : !connected && 'active:bg-white/[0.05]',
                connected && 'cursor-default',
              )}
            >
              <span
                className={cn(
                  'relative flex h-[34px] w-[20px] items-center justify-center overflow-hidden rounded-[3px] border transition-shadow',
                  isActive
                    ? 'border-white ring-2 ring-white'
                    : wallWide
                      ? 'border-white/40 ring-1 ring-white/50'
                      : 'border-white/25',
                  !clip && 'border-dashed',
                )}
              >
                {connected && clip && (
                  <span aria-hidden="true" className="absolute inset-0 bg-white/[0.10]" />
                )}
                {asset && (
                  <img
                    src={thumbUrl(asset)}
                    alt=""
                    aria-hidden="true"
                    draggable={false}
                    className={cn(
                      'absolute inset-0 size-full object-cover',
                      connected ? CONNECTED_CROP[slot] : 'object-center',
                    )}
                    onError={(e) => {
                      e.currentTarget.style.visibility = 'hidden';
                    }}
                  />
                )}
                {!clip && !connected && (
                  <span aria-hidden="true" className="text-[10px] leading-none text-white/60">
                    +
                  </span>
                )}
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute inset-x-0 bottom-0 text-center font-mono text-[10px] leading-[11px]',
                    clip ? 'bg-black/60 text-white/90' : 'text-white/60',
                  )}
                >
                  {slot}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <button
        type="button"
        aria-label="Gesamt (Ganze Wand)"
        aria-pressed={focus === 'all'}
        onClick={() => (onToggleGesamt ? onToggleGesamt() : onSelectFocus('all'))}
        className={cn(
          'min-h-[44px] shrink-0 touch-manipulation rounded-full border px-3 text-[12px] font-medium transition-colors',
          focus === 'all'
            ? 'border-white bg-white/15 text-white active:bg-white/20'
            : 'border-white/10 bg-[#111114] text-zinc-300 hover:bg-white/[0.06] active:bg-white/[0.10]',
        )}
      >
        Gesamt
      </button>
    </div>
  );
}
