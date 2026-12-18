import { useEffect, useRef, useState } from 'react';
import type { Asset, Clip } from '@videowand/shared';
import { assetFileUrl, assetVideoPosterUrl } from '../../api/client';
import type { MobileScene, MonitorSlot } from '../../lib/mobileScenes';
import { cn } from '../../lib/ui';
import { MobileBottomSheet } from './MobileBottomSheet';

export interface MobileLayoutSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeScene: MobileScene | null;
  assets: Asset[];
  focus: 1 | 2 | 3 | 'all';
  lastMonitorSlot: MonitorSlot;
  onSelectMonitorsMode: () => void;
  onSelectFullWallMode: (preferredSlot?: MonitorSlot) => void;
  onApplySameToAllThree: (asset: Asset) => void;
}

const MONITOR_SLOTS = [1, 2, 3] as const;

type OccupiedEntry =
  | { slot: MonitorSlot; clip: Clip; asset: Asset }
  | { slot: 'alle'; clip: Clip; asset: Asset };

function thumbUrl(asset: Asset): string {
  return asset.typ === 'video' ? assetVideoPosterUrl(asset.id) : assetFileUrl(asset.id);
}

function ThreeColumnsIcon() {
  return (
    <svg viewBox="0 0 48 32" className="size-11 shrink-0" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={2 + i * 16}
          y={6}
          width={11}
          height={20}
          rx={2}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        />
      ))}
    </svg>
  );
}

function FullWallIcon() {
  return (
    <svg viewBox="0 0 48 32" className="size-11 shrink-0" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={2 + i * 16}
          y={6}
          width={11}
          height={20}
          rx={2}
          fill="none"
          stroke="currentColor"
          strokeWidth="1"
          opacity="0.45"
        />
      ))}
      <rect x={2} y={10} width={44} height={12} rx={2} fill="currentColor" opacity="0.9" />
    </svg>
  );
}

function SyncIcon() {
  return (
    <svg viewBox="0 0 48 32" className="size-11 shrink-0" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <g key={i} stroke="currentColor" strokeWidth="1.5">
          <rect x={2 + i * 16} y={6} width={11} height={20} rx={2} fill="none" />
          <rect x={4 + i * 16} y={11} width={7} height={10} fill="currentColor" opacity="0.85" stroke="none" />
        </g>
      ))}
    </svg>
  );
}

function Thumbnail({ asset, className }: { asset: Asset; className?: string }) {
  return (
    <span
      className={cn(
        'relative shrink-0 overflow-hidden rounded border border-white/15 bg-black',
        className ?? 'size-8',
      )}
    >
      <img
        src={thumbUrl(asset)}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="size-full object-cover"
        onError={(e) => {
          e.currentTarget.style.visibility = 'hidden';
        }}
      />
    </span>
  );
}

interface LayoutCardProps {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
  /** Subtle amber note about consequences of picking this layout (optional). */
  note?: string;
  /** Compact thumbnail + filename reference of the medium this layout will use. */
  mediaPreview?: { thumbUrl: string; name: string; label?: string };
}

function LayoutCard({
  title,
  subtitle,
  icon,
  active,
  disabled,
  onClick,
  note,
  mediaPreview,
}: LayoutCardProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={cn(
        'min-h-[68px] w-full flex cursor-pointer items-center gap-3.5 rounded-xl border p-3.5 text-left touch-manipulation transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:cursor-not-allowed disabled:opacity-40',
        active
          ? 'border-white/50 bg-white/[0.10]'
          : 'border-white/10 bg-[#111114] hover:border-white/25 hover:bg-white/[0.04]',
      )}
    >
      <span className={cn('shrink-0', active ? 'text-white' : 'text-zinc-400')}>{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn('text-[14px] font-semibold', active ? 'text-white' : 'text-zinc-100')}>
          {title}
        </span>
        <span className="text-[12px] leading-snug text-zinc-400">{subtitle}</span>
        {mediaPreview && (
          <span className="mt-1.5 flex min-w-0 items-center gap-2">
            <span className="relative size-7 shrink-0 overflow-hidden rounded border border-white/15 bg-black">
              <img
                src={mediaPreview.thumbUrl}
                alt=""
                aria-hidden="true"
                draggable={false}
                className="size-full object-cover"
                onError={(e) => {
                  e.currentTarget.style.visibility = 'hidden';
                }}
              />
            </span>
            <span className="min-w-0 flex-1 truncate text-[11px] text-zinc-300" title={mediaPreview.name}>
              {mediaPreview.name}
            </span>
            {mediaPreview.label && (
              <span className="shrink-0 rounded bg-black/50 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
                {mediaPreview.label}
              </span>
            )}
          </span>
        )}
        {note && (
          <span className="mt-1 text-[12px] leading-snug text-amber-300">{note}</span>
        )}
      </span>
    </button>
  );
}

function entryLabel(entry: OccupiedEntry): string {
  return entry.slot === 'alle' ? 'Ganze Wand' : `Monitor ${entry.slot}`;
}

/** Bottom sheet to choose how the active scene maps onto the three monitors. */
export function MobileLayoutSheet({
  open,
  onOpenChange,
  activeScene,
  assets,
  focus,
  lastMonitorSlot,
  onSelectMonitorsMode,
  onSelectFullWallMode,
  onApplySameToAllThree,
}: MobileLayoutSheetProps) {
  const close = () => onOpenChange(false);
  const assetById = new Map(assets.map((a) => [a.id, a]));
  const [selectedSlot, setSelectedSlot] = useState<MonitorSlot>(1);
  const prevOpenRef = useRef(false);
  const prevSceneIdRef = useRef<string | null>(null);

  const isMonitorsMode = activeScene?.mode === 'monitors';
  const monitorClipCount = isMonitorsMode ? Object.keys(activeScene.clips).length : 0;
  const distinctMonitorAssetCount = isMonitorsMode
    ? new Set(Object.values(activeScene.clips).map((c) => c?.assetId ?? null)).size
    : 0;

  let alleEntry: OccupiedEntry | null = null;
  if (activeScene?.mode === 'alle' && activeScene.clip) {
    const asset = assetById.get(activeScene.clip.assetId);
    if (asset) alleEntry = { slot: 'alle', clip: activeScene.clip, asset };
  }

  const occupiedMonitorEntries: OccupiedEntry[] = [];
  if (activeScene?.mode === 'monitors') {
    for (const slot of MONITOR_SLOTS) {
      const clip = activeScene.clips[slot];
      if (!clip) continue;
      const asset = assetById.get(clip.assetId);
      if (!asset) continue;
      occupiedMonitorEntries.push({ slot, clip, asset });
    }
  }

  // Preselect only when opening the sheet or switching scenes; never overwrite user picks on asset reloads.
  useEffect(() => {
    const sceneId = activeScene?.id ?? null;
    const justOpened = open && !prevOpenRef.current;
    const sceneChangedWhileOpen = open && sceneId !== prevSceneIdRef.current;
    prevOpenRef.current = open;
    prevSceneIdRef.current = sceneId;
    if (!justOpened && !sceneChangedWhileOpen) return;
    if (activeScene?.mode !== 'monitors') {
      setSelectedSlot(1);
      return;
    }
    const known = new Set(assets.map((a) => a.id));
    const occupied: MonitorSlot[] = [];
    for (const slot of MONITOR_SLOTS) {
      const clip = activeScene.clips[slot];
      if (clip && known.has(clip.assetId)) occupied.push(slot);
    }
    if (focus !== 'all' && occupied.includes(focus)) {
      setSelectedSlot(focus);
    } else if (occupied.includes(lastMonitorSlot)) {
      setSelectedSlot(lastMonitorSlot);
    } else {
      setSelectedSlot(occupied[0] ?? 1);
    }
  }, [open, activeScene, focus, lastMonitorSlot, assets]);

  const chosenEntry: OccupiedEntry | null =
    activeScene?.mode === 'alle'
      ? alleEntry
      : (occupiedMonitorEntries.find((e) => e.slot === selectedSlot) ??
        occupiedMonitorEntries[0] ??
        null);

  const showReferenceSelector =
    isMonitorsMode && occupiedMonitorEntries.length > 1 && chosenEntry !== null;

  return (
    <MobileBottomSheet open={open} onOpenChange={onOpenChange} title="Wand-Layout für Szene">
      <div className="flex flex-col gap-2.5">
        {chosenEntry && (
          showReferenceSelector ? (
            <section className="flex flex-col gap-1.5" aria-label="Bezugsmedium">
              <span className="text-[12px] font-medium text-zinc-400">Bezugsmedium</span>
              <div className="flex flex-col gap-1.5">
                {occupiedMonitorEntries.map((entry) => {
                  const selected = entry.slot === chosenEntry.slot;
                  return (
                    <button
                      key={entry.slot}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        if (entry.slot !== 'alle') setSelectedSlot(entry.slot);
                      }}
                      className={cn(
                        'flex min-h-[44px] w-full cursor-pointer touch-manipulation items-center gap-2.5 rounded-lg border px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40',
                        selected
                          ? 'border-white/45 bg-white/[0.10]'
                          : 'border-white/10 bg-[#111114] hover:border-white/25 hover:bg-white/[0.04]',
                      )}
                    >
                      <Thumbnail asset={entry.asset} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span
                          className={cn(
                            'text-[12px] font-semibold',
                            selected ? 'text-white' : 'text-zinc-200',
                          )}
                        >
                          Monitor {entry.slot}
                        </span>
                        <span
                          className="truncate text-[11px] leading-snug text-zinc-400"
                          title={entry.asset.originalName}
                        >
                          {entry.asset.originalName}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ) : (
            <div
              aria-label="Bezugsmedium"
              className="flex min-h-[44px] items-center gap-2.5 rounded-lg border border-white/10 bg-[#111114] px-2 py-1.5"
            >
              <Thumbnail asset={chosenEntry.asset} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span
                  className="truncate text-[12px] font-medium text-zinc-200"
                  title={chosenEntry.asset.originalName}
                >
                  {chosenEntry.asset.originalName}
                </span>
                <span className="text-[11px] text-zinc-400">{entryLabel(chosenEntry)}</span>
              </span>
            </div>
          )
        )}

        <LayoutCard
          title="3 Monitore einzeln"
          subtitle="Ideal für Hochformat (9:16) pro Monitor"
          icon={<ThreeColumnsIcon />}
          active={activeScene?.mode === 'monitors'}
          disabled={false}
          onClick={() => {
            onSelectMonitorsMode();
            close();
          }}
        />
        <LayoutCard
          title="Ganze Wand (alle 3)"
          subtitle="Ideal für Querformat (16:9) über alle 3 Monitore"
          icon={<FullWallIcon />}
          active={activeScene?.mode === 'alle'}
          disabled={false}
          mediaPreview={
            chosenEntry
              ? {
                  thumbUrl: thumbUrl(chosenEntry.asset),
                  name: chosenEntry.asset.originalName,
                  label: entryLabel(chosenEntry),
                }
              : undefined
          }
          note={
            isMonitorsMode && monitorClipCount > 1 && chosenEntry
              ? `Übernimmt „${chosenEntry.asset.originalName}“ (${entryLabel(chosenEntry)}) – weitere Monitore werden entfernt`
              : undefined
          }
          onClick={() => {
            onSelectFullWallMode(
              chosenEntry && chosenEntry.slot !== 'alle' ? chosenEntry.slot : undefined,
            );
            close();
          }}
        />
        <LayoutCard
          title="3× Gleich (Synchron)"
          subtitle={
            chosenEntry
              ? `„${chosenEntry.asset.originalName}“ gleichzeitig auf Monitor 1, 2 & 3`
              : 'Zuerst ein Medium auswählen'
          }
          icon={<SyncIcon />}
          active={false}
          disabled={!chosenEntry}
          mediaPreview={
            chosenEntry
              ? { thumbUrl: thumbUrl(chosenEntry.asset), name: chosenEntry.asset.originalName }
              : undefined
          }
          note={
            isMonitorsMode && monitorClipCount > 1 && distinctMonitorAssetCount > 1
              ? 'Überschreibt die anderen Monitore'
              : undefined
          }
          onClick={() => {
            if (!chosenEntry) return;
            onApplySameToAllThree(chosenEntry.asset);
            close();
          }}
        />
      </div>
    </MobileBottomSheet>
  );
}
