import type { MobileScene } from '../../lib/mobileScenes';
import { cn } from '../../lib/ui';
import { MobileBottomSheet } from './MobileBottomSheet';

export interface MobileLayoutSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeScene: MobileScene | null;
  hasActiveAsset: boolean;
  onSelectMonitorsMode: () => void;
  onSelectFullWallMode: () => void;
  onApplySameToAllThree: () => void;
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
          <rect
            x={2 + i * 16}
            y={6}
            width={11}
            height={20}
            rx={2}
            fill="none"
          />
          <rect x={4 + i * 16} y={11} width={7} height={10} fill="currentColor" opacity="0.85" stroke="none" />
        </g>
      ))}
    </svg>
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
}

function LayoutCard({ title, subtitle, icon, active, disabled, onClick, note }: LayoutCardProps) {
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
        {note && (
          <span className="mt-1 text-[12px] leading-snug text-amber-300">{note}</span>
        )}
      </span>
    </button>
  );
}

/** Bottom sheet to choose how the active scene maps onto the three monitors. */
export function MobileLayoutSheet({
  open,
  onOpenChange,
  activeScene,
  hasActiveAsset,
  onSelectMonitorsMode,
  onSelectFullWallMode,
  onApplySameToAllThree,
}: MobileLayoutSheetProps) {
  const close = () => onOpenChange(false);

  const isMonitorsMode = activeScene?.mode === 'monitors';
  const monitorClipCount = isMonitorsMode ? Object.keys(activeScene.clips).length : 0;
  const distinctMonitorAssetCount = isMonitorsMode
    ? new Set(Object.values(activeScene.clips).map((c) => c?.assetId ?? null)).size
    : 0;

  return (
    <MobileBottomSheet open={open} onOpenChange={onOpenChange} title="Wand-Layout für Szene">
      <div className="flex flex-col gap-2.5">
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
          note={
            isMonitorsMode && monitorClipCount > 1
              ? 'Übernimmt nur den ersten Clip (weitere Monitore werden entfernt)'
              : undefined
          }
          onClick={() => {
            onSelectFullWallMode();
            close();
          }}
        />
        <LayoutCard
          title="3× Gleich (Synchron)"
          subtitle={
            hasActiveAsset
              ? 'Aktuelles Medium gleichzeitig auf Monitor 1, 2 & 3'
              : 'Zuerst ein Medium auswählen'
          }
          icon={<SyncIcon />}
          active={false}
          disabled={!hasActiveAsset}
          note={
            isMonitorsMode && monitorClipCount > 1 && distinctMonitorAssetCount > 1
              ? 'Überschreibt alle 3 Monitore'
              : undefined
          }
          onClick={() => {
            onApplySameToAllThree();
            close();
          }}
        />
      </div>
    </MobileBottomSheet>
  );
}
