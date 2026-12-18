import { MoreHoriz } from 'iconoir-react';
import { ActionMenu, type ActionMenuItem } from '../ui/ActionMenu';
import type { SaveStatus } from '../../hooks/useStudioController';
import { cn } from '../../lib/ui';

export interface MobileTopBarProps {
  totalDuration: number;
  hasClips: boolean;
  hasActiveUploads: boolean;
  activeUploadCount: number;
  saveStatus: SaveStatus;
  saveError: string | null;
  onRetrySave?: () => void;
  canReset: boolean;
  onRequestReset: () => void;
  onOpenSubmit: () => void;
  privateLink?: string;
  onCopyLink?: () => void;
  onNavigateAdmin: () => void;
  onNavigateDatenschutz: () => void;
}

const OVER_LIMIT_SECONDS = 60;

/** `0:15` — minutes without padding, seconds always two digits. */
function formatBadgeDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Pinned studio bar: menu on the left, duration + autosave in the middle, the single
 * white "Weiter" CTA on the right. Sits inside the safe-area inset, 44 px tall.
 */
export function MobileTopBar({
  totalDuration,
  hasClips,
  hasActiveUploads,
  activeUploadCount,
  saveStatus,
  saveError,
  onRetrySave,
  canReset,
  onRequestReset,
  onOpenSubmit,
  privateLink,
  onCopyLink,
  onNavigateAdmin,
  onNavigateDatenschutz,
}: MobileTopBarProps) {
  const items: ActionMenuItem[] = [
    { id: 'admin', label: 'Admin-Bereich', onSelect: onNavigateAdmin },
    { id: 'datenschutz', label: 'Datenschutz', onSelect: onNavigateDatenschutz },
  ];
  if (privateLink && onCopyLink) {
    items.push({ id: 'copy-link', label: 'Status-Link kopieren', hint: privateLink, onSelect: onCopyLink });
  }
  if (canReset) {
    items.push({
      id: 'reset',
      label: 'Entwurf verwerfen',
      destructive: true,
      separatorBefore: true,
      onSelect: onRequestReset,
    });
  }

  const overLimit = totalDuration > OVER_LIMIT_SECONDS;
  const submitDisabled = !hasClips || hasActiveUploads || saveStatus === 'saving';

  return (
    <div className="shrink-0 bg-black pt-safe">
      <div className="box-content flex h-11 shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-black px-3">
        <ActionMenu
          triggerLabel="Menü"
          triggerContent={<MoreHoriz className="size-5" aria-hidden="true" />}
          triggerClassName="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/[0.07] hover:text-white active:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
          items={items}
        />

        <div className="flex min-w-0 flex-col items-center justify-center gap-0.5">
          <div className="flex items-baseline gap-1 leading-none">
            <span
              className={cn(
                'font-mono text-[13px] tabular-nums',
                overLimit ? 'text-amber-300' : 'text-zinc-200',
              )}
            >
              {formatBadgeDuration(totalDuration)}
            </span>
            {overLimit && (
              <span className="text-[9px] font-medium uppercase tracking-wide text-amber-400/80">
                &gt; 60s
              </span>
            )}
          </div>
          {saveStatus === 'error' ? (
            <button
              type="button"
              onClick={onRetrySave}
              title={saveError ?? 'Entwurf konnte nicht gespeichert werden.'}
              className="cursor-pointer text-[10px] font-medium leading-none text-amber-300 underline-offset-2 hover:text-amber-200 active:underline"
            >
              Fehler · Erneut
            </button>
          ) : saveStatus === 'saving' || saveStatus === 'dirty' ? (
            <span className="text-[10px] leading-none text-zinc-500">Speichert…</span>
          ) : saveStatus === 'saved' ? (
            <span className="text-[10px] leading-none text-zinc-500">Gespeichert</span>
          ) : null}
        </div>

        <button
          type="button"
          onClick={onOpenSubmit}
          disabled={submitDisabled}
          aria-label="Weiter"
          className="inline-flex h-9 min-w-[76px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-white px-4 text-[13px] font-semibold text-black transition-colors active:bg-zinc-200 disabled:pointer-events-none disabled:opacity-40"
        >
          {hasActiveUploads ? `Lädt (${activeUploadCount})…` : 'Weiter'}
        </button>
      </div>
    </div>
  );
}
