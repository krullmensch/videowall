import { Dialog } from '@base-ui/react/dialog';
import { useEffect, useState, type ReactNode } from 'react';
import { Xmark } from 'iconoir-react';

export interface MobileBottomSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  headerRight?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Maximum height of the sheet as a percentage of the available viewport height (default 85). */
  maxHeightVh?: number;
}

function availableViewportHeight(): number {
  return window.visualViewport?.height ?? window.innerHeight;
}

/**
 * Matte black bottom sheet on Base UI Dialog. Tracks `window.visualViewport`
 * while open so the sheet never covers more than `maxHeightVh`% of the
 * keyboard-safe viewport.
 */
export function MobileBottomSheet({
  open,
  onOpenChange,
  title,
  subtitle,
  headerRight,
  children,
  footer,
  maxHeightVh = 85,
}: MobileBottomSheetProps) {
  const [availableHeight, setAvailableHeight] = useState(() => availableViewportHeight());

  useEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    const update = () => setAvailableHeight(availableViewportHeight());
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    return () => {
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
    };
  }, [open]);

  const maxHeight =
    Math.min(availableHeight * (maxHeightVh / 100), availableHeight - 16) || undefined;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px]" />
        <Dialog.Popup
          style={maxHeight ? { maxHeight } : undefined}
          className="fixed inset-x-0 bottom-0 z-50 flex flex-col rounded-t-2xl border-t border-white/15 bg-[#09090b] text-zinc-50 outline-none overscroll-contain"
        >
          <div className="w-9 h-1 rounded-full bg-white/20 mx-auto my-2 shrink-0" aria-hidden="true" />
          <div className="px-4 pb-3 border-b border-white/10 shrink-0 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <Dialog.Title className="text-[15px] font-semibold text-zinc-50 truncate">
                {title}
              </Dialog.Title>
              {subtitle && (
                <p className="mt-0.5 text-[12px] text-zinc-400 truncate">{subtitle}</p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {headerRight}
              <Dialog.Close
                type="button"
                aria-label="Schließen"
                title="Schließen"
                className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.07] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
              >
                <Xmark className="size-4" aria-hidden="true" />
              </Dialog.Close>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
            {children}
          </div>
          {footer && (
            <div className="shrink-0 border-t border-white/10 bg-[#09090b] px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              {footer}
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
