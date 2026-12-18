import { HelpCircle, MoreHoriz } from 'iconoir-react';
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
  /** Status-page draft: the destructive item withdraws the Beitrag instead of discarding a local draft. */
  isStatusPageDraft?: boolean;
  onOpenHelp?: () => void;
  onStartTutorial?: () => void;
}

const OVER_LIMIT_SECONDS = 60;

/** `0:15` — minutes without padding, seconds always two digits (same format as the scene strip). */
export function formatClockDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds + 1e-6 : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Pinned studio bar: menu on the left, duration + autosave in the middle, the single
 * white "Weiter" CTA on the right. Sits inside the safe-area inset, 48 px tall.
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
  isStatusPageDraft = false,
  onOpenHelp,
  onStartTutorial,
}: MobileTopBarProps) {
  const items: ActionMenuItem[] = [];
  if (onOpenHelp) items.push({ id: 'help', label: 'Kurzhilfe', onSelect: onOpenHelp });
  items.push(
    { id: 'admin', label: 'Admin-Bereich', onSelect: onNavigateAdmin },
    { id: 'datenschutz', label: 'Datenschutz', onSelect: onNavigateDatenschutz },
  );
  if (privateLink && onCopyLink) {
    items.push({ id: 'copy-link', label: 'Status-Link kopieren', hint: privateLink, onSelect: onCopyLink });
  }
  if (canReset) {
    items.push({
      id: 'reset',
      label: isStatusPageDraft ? 'Beitrag zurückziehen' : 'Entwurf verwerfen',
      destructive: true,
      separatorBefore: true,
      onSelect: onRequestReset,
    });
  }

  const overLimit = totalDuration > OVER_LIMIT_SECONDS;
  // Background autosave never disables "Weiter": the submit sheet itself waits for the save.
  const submitDisabled = !hasClips || hasActiveUploads;

  return (
    <div className="shrink-0 bg-black pt-safe">
      <div className="box-content flex h-12 min-h-[48px] shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-black px-3">
        <div className="flex shrink-0 items-center">
          <ActionMenu
            triggerLabel="Menü"
            triggerContent={<MoreHoriz className="size-5" aria-hidden="true" />}
            triggerClassName="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/[0.07] hover:text-white active:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
            items={items}
          />
          {onStartTutorial && (
            <button
              type="button"
              onClick={onStartTutorial}
              aria-label="Tutorial starten"
              title="Tutorial starten"
              className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/[0.07] hover:text-white active:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
            >
              <HelpCircle className="size-5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex min-w-0 flex-col items-center justify-center gap-0.5">
          <div className="flex items-baseline gap-1 leading-none">
            <span
              className={cn(
                'font-mono text-[13px] tabular-nums',
                overLimit ? 'text-amber-300' : 'text-zinc-200',
              )}
            >
              {formatClockDuration(totalDuration)}
            </span>
            {overLimit && (
              <span className="text-[9px] font-medium uppercase tracking-wide text-amber-400/80">
                &gt; 60s
              </span>
            )}
          </div>
          <div aria-live="polite" className="flex max-w-full items-center justify-center">
            {saveStatus === 'error' ? (
              <button
                type="button"
                onClick={onRetrySave}
                title={saveError ?? 'Entwurf konnte nicht gespeichert werden.'}
                className="-my-3 min-h-[36px] max-w-full cursor-pointer truncate px-2 text-[11px] font-medium leading-none text-amber-300 underline-offset-2 hover:text-amber-200 active:underline"
              >
                Fehler · Erneut
              </button>
            ) : saveStatus === 'saving' || saveStatus === 'dirty' ? (
              <span className="text-[11px] leading-none text-zinc-400">Speichert…</span>
            ) : saveStatus === 'saved' ? (
              <span className="text-[11px] leading-none text-zinc-400">Gespeichert</span>
            ) : null}
          </div>
        </div>

        <button
          type="button"
          data-tour="mobile-weiter"
          onClick={onOpenSubmit}
          disabled={submitDisabled}
          className="inline-flex h-10 min-h-[40px] min-w-[76px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-white px-4 text-[13px] font-semibold text-black transition-colors active:bg-zinc-200 disabled:pointer-events-none disabled:opacity-40"
        >
          {hasActiveUploads ? `Lädt (${activeUploadCount})…` : 'Weiter'}
        </button>
      </div>
    </div>
  );
}
