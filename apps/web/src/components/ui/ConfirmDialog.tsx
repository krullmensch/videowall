import { AlertDialog } from '@base-ui/react/alert-dialog';
import type { ReactNode } from 'react';
import { cn, ui } from '../../lib/ui';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  /** Blocks only the confirm button; cancelling stays possible. */
  confirmDisabled?: boolean;
  onConfirm: () => void;
  /** Extra content between the description and the buttons. */
  children?: ReactNode;
}

/** Accessible confirmation dialog built on Base UI AlertDialog for destructive actions. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = 'Bestätigen',
  cancelLabel = 'Abbrechen',
  destructive = true,
  busy = false,
  confirmDisabled = false,
  onConfirm,
  children,
}: ConfirmDialogProps) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-40 bg-black/75" />
        <AlertDialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,420px)] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-white/15 bg-[#111114] p-5 shadow-2xl shadow-black/80 outline-none">
          <AlertDialog.Title className="text-[15px] font-semibold text-zinc-50 text-balance">
            {title}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-[13px] text-zinc-400 text-pretty">
            {description}
          </AlertDialog.Description>
          {children}
          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            <AlertDialog.Close
              type="button"
              disabled={busy}
              className={ui.secondary}
            >
              {cancelLabel}
            </AlertDialog.Close>
            <button
              type="button"
              disabled={busy || confirmDisabled}
              onClick={onConfirm}
              className={cn(
                'inline-flex h-10 sm:h-9 items-center justify-center rounded-md px-3 sm:px-3.5 whitespace-nowrap text-[13px] font-medium transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2',
                destructive
                  ? 'bg-red-500 text-white hover:bg-red-400 focus-visible:ring-red-400/50'
                  : ui.primary,
              )}
            >
              {confirmLabel}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
