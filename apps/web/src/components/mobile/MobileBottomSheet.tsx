import { Dialog } from '@base-ui/react/dialog';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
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
  /**
   * When true, the backdrop is a light `bg-black/25` without blur so a live
   * stage preview behind the sheet stays clearly visible.
   */
  compactBackdrop?: boolean;
}

/** Downward drag distance (px) that dismisses the sheet instead of springing back. */
const DRAG_DISMISS_THRESHOLD = 80;

/**
 * Matte black bottom sheet on Base UI Dialog. Tracks `window.visualViewport`
 * while open so the sheet stays within `maxHeightVh`% of the keyboard-safe
 * viewport and lifts above the iOS software keyboard via its `bottom` offset.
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
  compactBackdrop = false,
}: MobileBottomSheetProps) {
  const [availableHeight, setAvailableHeight] = useState(() =>
    window.visualViewport?.height ?? window.innerHeight,
  );
  const [bottomOffset, setBottomOffset] = useState(0);

  useEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    const update = () => {
      const vv = window.visualViewport;
      setAvailableHeight(vv?.height ?? window.innerHeight);
      setBottomOffset(
        vv ? Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop))) : 0,
      );
    };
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

  // --- drag-to-dismiss on the grabber strip -----------------------------------------------------------
  const dragRef = useRef<{ pointerId: number; startY: number } | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const dragging = dragRef.current !== null;

  const isInteractiveTarget = (node: EventTarget | null): boolean =>
    node instanceof Element && node.closest('button, a, input') !== null;

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current || isInteractiveTarget(e.target)) return;
    dragRef.current = { pointerId: e.pointerId, startY: e.clientY };
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    setDragOffsetY(Math.max(0, e.clientY - drag.startY));
  };

  const handlePointerEnd = (e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    const offset = Math.max(0, e.clientY - drag.startY);
    if (!cancelled && offset >= DRAG_DISMISS_THRESHOLD) onOpenChange(false);
    setDragOffsetY(0);
  };

  const popupStyle: CSSProperties = { bottom: `${bottomOffset}px` };
  if (maxHeight) popupStyle.maxHeight = maxHeight;
  if (dragging) {
    popupStyle.transform = `translateY(${dragOffsetY}px)`;
    popupStyle.transition = 'none';
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop
          className={
            compactBackdrop
              ? 'fixed inset-0 z-50 bg-black/25'
              : 'fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px]'
          }
        />
        <Dialog.Popup
          style={popupStyle}
          className="fixed inset-x-0 z-50 flex flex-col rounded-t-2xl border-t border-white/15 bg-[#09090b] text-zinc-50 outline-none overscroll-contain data-[starting-style]:translate-y-4 data-[starting-style]:opacity-0 motion-reduce:transition-none transition-[transform,opacity] duration-200 ease-out"
        >
          <div
            className="touch-none cursor-grab active:cursor-grabbing px-2 pb-1 pt-2 shrink-0"
            role="presentation"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(e) => handlePointerEnd(e, false)}
            onPointerCancel={(e) => handlePointerEnd(e, true)}
          >
            <div className="h-1 w-9 rounded-full bg-white/20 mx-auto" aria-hidden="true" />
            <div className="px-2 pt-2 pb-3 border-b border-white/10 flex items-center justify-between gap-2">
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
          </div>
          <div
            className={
              footer
                ? 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3'
                : 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]'
            }
          >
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
