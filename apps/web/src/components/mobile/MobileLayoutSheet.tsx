import type { Asset, Clip } from '@videowand/shared';
import { assetFileUrl, assetVideoPosterUrl } from '../../api/client';
import type { TrackTarget } from '../../lib/timelineOps';
import { cn } from '../../lib/ui';
import { MobileBottomSheet } from './MobileBottomSheet';

/** Where new media lands: one track, the whole wall, or the same medium on 1·2·3. */
export type PlacementTarget = TrackTarget | 'sync';

export interface MobileLayoutSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Current placement target for new media. */
  target: PlacementTarget;
  /** Selected clip: a choice converts it. Without a selection the choice only sets the target. */
  clip: Clip | null;
  asset: Asset | null;
  /** The selected clip belongs to a Synchron group (same asset on 1·2·3 at the same start). */
  clipIsSync?: boolean;
  onChoose: (choice: PlacementTarget) => void;
}

const MONITOR_SLOTS = [1, 2, 3] as const;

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
            <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-300" title={mediaPreview.name}>
              {mediaPreview.name}
            </span>
            {mediaPreview.label && (
              <span className="shrink-0 rounded bg-black/50 px-1.5 py-0.5 text-[12px] font-medium text-zinc-300">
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

function placementLabel(choice: PlacementTarget): string {
  if (choice === 'alle') return 'Ganze Wand';
  if (choice === 'sync') return 'Monitor 1·2·3';
  return `Monitor ${choice}`;
}

/** Bottom sheet: monitor / whole wall / synchronous layout for the selected clip or the next medium. */
export function MobileLayoutSheet({
  open,
  onOpenChange,
  target,
  clip,
  asset,
  clipIsSync = false,
  onChoose,
}: MobileLayoutSheetProps) {
  const subject = clip && asset ? { clip, asset } : null;
  const current: PlacementTarget = subject ? (clipIsSync ? 'sync' : subject.clip.bereich) : target;
  const choose = (choice: PlacementTarget) => {
    onChoose(choice);
    onOpenChange(false);
  };

  return (
    <MobileBottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Wand-Layout"
      subtitle={subject ? 'Gilt für den ausgewählten Clip' : 'Gilt für das nächste Medium'}
    >
      <div className="flex flex-col gap-2.5">
        {subject && (
          <div
            aria-label="Ausgewählter Clip"
            className="flex min-h-[44px] items-center gap-2.5 rounded-lg border border-white/10 bg-[#111114] px-2 py-1.5"
          >
            <Thumbnail asset={subject.asset} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[12px] font-medium text-zinc-200" title={subject.asset.originalName}>
                {subject.asset.originalName}
              </span>
              <span className="text-[12px] text-zinc-400">{placementLabel(subject.clip.bereich)}</span>
            </span>
          </div>
        )}

        <div
          className={cn(
            'flex flex-col gap-2.5 rounded-xl border p-3.5',
            typeof current === 'number' ? 'border-white/50 bg-white/[0.10]' : 'border-white/10 bg-[#111114]',
          )}
        >
          <div className="flex items-center gap-3.5">
            <span className={cn('shrink-0', typeof current === 'number' ? 'text-white' : 'text-zinc-400')}>
              <ThreeColumnsIcon />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-[14px] font-semibold text-zinc-100">Einzelner Monitor</span>
              <span className="text-[12px] leading-snug text-zinc-400">Ideal für Hochformat (9:16) pro Monitor</span>
            </span>
          </div>
          <div role="group" aria-label="Monitor wählen" className="grid grid-cols-3 gap-2">
            {MONITOR_SLOTS.map((slot) => (
              <button
                key={slot}
                type="button"
                aria-label={`Monitor ${slot}`}
                aria-pressed={current === slot}
                onClick={() => choose(slot)}
                className={cn(
                  'min-h-[44px] cursor-pointer touch-manipulation rounded-lg border font-mono text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40',
                  current === slot
                    ? 'border-white/50 bg-white text-black'
                    : 'border-white/10 bg-black/40 text-zinc-200 hover:border-white/25',
                )}
              >
                {slot}
              </button>
            ))}
          </div>
        </div>

        <LayoutCard
          title="Ganze Wand (alle 3)"
          subtitle="Ideal für Querformat (16:9) über alle 3 Monitore"
          icon={<FullWallIcon />}
          active={current === 'alle'}
          disabled={false}
          onClick={() => choose('alle')}
        />
        <LayoutCard
          title="Synchron auf 1·2·3"
          subtitle={
            subject
              ? `„${subject.asset.originalName}“ gleichzeitig auf Monitor 1, 2 & 3`
              : 'Dasselbe Medium gleichzeitig auf Monitor 1, 2 & 3'
          }
          icon={<SyncIcon />}
          active={current === 'sync'}
          disabled={false}
          mediaPreview={
            subject ? { thumbUrl: thumbUrl(subject.asset), name: subject.asset.originalName } : undefined
          }
          onClick={() => choose('sync')}
        />
      </div>
    </MobileBottomSheet>
  );
}
