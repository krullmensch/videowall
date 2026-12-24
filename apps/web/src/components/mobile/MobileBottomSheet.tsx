import { Dialog } from '@base-ui/react/dialog';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { Xmark } from 'iconoir-react';
import { cn } from '../../lib/ui';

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

/** Viewport shrinkage (px) that counts as an open keyboard; collapsing browser bars stay below it. */
const KEYBOARD_THRESHOLD = 100;
/** Space (px) kept free below the focused field for the floating iOS accessory bar. */
const ACCESSORY_BAR_RESERVE = 72;
const FIELD_MARGIN = 8;
/** With less visible height (px) than this (phone in landscape) the header shrinks to one row. */
const SHORT_VIEWPORT = 260;
/** The viewport is re-read a few times, because iOS reports it before its keyboard animation has settled. */
const SETTLE_INTERVAL_MS = 150;
const SETTLE_PASSES = 4;

const FIELD_SELECTOR =
  'input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"], [type="color"], [type="button"], [type="submit"], [type="reset"]), textarea, select, [contenteditable="true"]';

interface ViewportMetrics {
  height: number;
  /** Part of the layout viewport hidden below the visual viewport (0 where the layout viewport itself shrinks). */
  bottomOffset: number;
  keyboardOpen: boolean;
}

function readViewport(): Omit<ViewportMetrics, 'keyboardOpen'> {
  const vv = window.visualViewport;
  return {
    height: vv?.height ?? window.innerHeight,
    bottomOffset: vv ? Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop))) : 0,
  };
}

function focusedField(popup: HTMLElement | null): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && popup?.contains(active) && active.matches(FIELD_SELECTOR)
    ? active
    : null;
}

/**
 * Scrolls only the sheet body until the focused field and its label are visible.
 * `scrollIntoView` would also move the page behind the sheet.
 */
function revealField(field: HTMLElement, scroller: HTMLElement, footer: HTMLElement | null, keyboardOpen: boolean) {
  const vv = window.visualViewport;
  const box = scroller.getBoundingClientRect();
  const viewTop = vv?.offsetTop ?? 0;
  const top = Math.max(box.top, viewTop) + FIELD_MARGIN;
  let bottom = Math.min(box.bottom, viewTop + (vv?.height ?? window.innerHeight));
  // Without keyboard the footer is sticky and covers the end of the body.
  if (footer && !keyboardOpen) bottom = Math.min(bottom, footer.getBoundingClientRect().top);
  bottom -= keyboardOpen ? Math.min(ACCESSORY_BAR_RESERVE, (bottom - top) / 4) : FIELD_MARGIN;
  if (bottom <= top) return;

  const fieldBox = field.getBoundingClientRect();
  let targetTop = fieldBox.top;
  let targetBottom = fieldBox.bottom;
  const label = (field as HTMLInputElement).labels?.[0]?.getBoundingClientRect();
  if (label) {
    const unionTop = Math.min(targetTop, label.top);
    const unionBottom = Math.max(targetBottom, label.bottom);
    if (unionBottom - unionTop <= bottom - top) {
      targetTop = unionTop;
      targetBottom = unionBottom;
    }
  }
  let delta = 0;
  if (targetBottom > bottom) delta = targetBottom - bottom;
  if (targetTop - delta < top) delta = targetTop - top;
  if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
}

/**
 * Matte black bottom sheet on Base UI Dialog. Tracks `window.visualViewport`
 * while open so the sheet stays within `maxHeightVh`% of the keyboard-safe
 * viewport and lifts above the iOS software keyboard via its `bottom` offset.
 * While the keyboard is open the sheet may use the whole visible height, the
 * footer scrolls with the content, and the focused field is kept in view.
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
  const [viewportMetrics, setViewportMetrics] = useState<ViewportMetrics>(() => ({
    ...readViewport(),
    keyboardOpen: false,
  }));
  const { height: availableHeight, bottomOffset, keyboardOpen } = viewportMetrics;
  const popupRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  /** False once the user touches the sheet, so that a later pass does not undo their scrolling. */
  const mayRevealRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    if (!viewport) {
      setViewportMetrics({ ...readViewport(), keyboardOpen: false });
      return;
    }

    const baseScrollX = window.scrollX;
    const baseScrollY = window.scrollY;
    // Unzoomed height, so that pinch zoom is not mistaken for a keyboard.
    const visibleHeight = () => viewport.height * viewport.scale;
    let fullWidth = window.innerWidth;
    let fullHeight = Math.max(window.innerHeight, visibleHeight());
    let isOpen = false;
    let pinPage = false;
    let settleTimer: number | undefined;

    // iOS pans the page behind the sheet to reveal a focused field despite the scroll lock,
    // which shifts fixed elements and leaves `offsetTop` unreliable.
    const restorePageScroll = () => {
      if (!pinPage || viewport.scale !== 1) return;
      if (window.scrollX === baseScrollX && window.scrollY === baseScrollY) return;
      window.scrollTo({ left: baseScrollX, top: baseScrollY, behavior: 'instant' });
    };

    const update = () => {
      const height = visibleHeight();
      if (window.innerWidth !== fullWidth) {
        // Rotated: an open keyboard stays open until the viewport grows again.
        fullWidth = window.innerWidth;
        fullHeight = Math.max(window.innerHeight, isOpen ? height + KEYBOARD_THRESHOLD + 1 : 0);
      }
      fullHeight = Math.max(fullHeight, height);
      // Blur alone does not end keyboard mode: a layout change between touch and click would
      // move a tapped button away from the finger.
      isOpen =
        fullHeight - height > KEYBOARD_THRESHOLD &&
        (isOpen || focusedField(popupRef.current) !== null);
      if (isOpen) pinPage = true;
      restorePageScroll();
      setViewportMetrics({ ...readViewport(), keyboardOpen: isOpen });
    };

    const updateUntilSettled = () => {
      window.clearTimeout(settleTimer);
      let passes = SETTLE_PASSES;
      const pass = () => {
        update();
        passes -= 1;
        if (passes > 0) settleTimer = window.setTimeout(pass, SETTLE_INTERVAL_MS);
      };
      settleTimer = window.setTimeout(pass, SETTLE_INTERVAL_MS);
      update();
    };

    const handleResize = () => {
      mayRevealRef.current = true;
      updateUntilSettled();
    };
    // Also covers the previous/next arrows of the accessory bar, which cause no viewport event.
    const handleFocusIn = () => {
      if (!focusedField(popupRef.current)) return;
      mayRevealRef.current = true;
      updateUntilSettled();
    };
    const handleFocusOut = () => {
      if (isOpen) updateUntilSettled();
    };
    const handlePointerDown = () => {
      mayRevealRef.current = false;
    };

    update();
    viewport.addEventListener('resize', handleResize);
    viewport.addEventListener('scroll', update);
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', update);
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      window.clearTimeout(settleTimer);
      viewport.removeEventListener('resize', handleResize);
      viewport.removeEventListener('scroll', update);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', update);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      document.removeEventListener('pointerdown', handlePointerDown, true);
      mayRevealRef.current = false;
      restorePageScroll();
    };
  }, [open]);

  // Runs after every viewport reading, once the new sheet height is in the DOM.
  useLayoutEffect(() => {
    const field = focusedField(popupRef.current);
    if (!mayRevealRef.current || !field || !scrollerRef.current?.contains(field)) return;
    revealField(field, scrollerRef.current, footerRef.current, viewportMetrics.keyboardOpen);
  }, [viewportMetrics]);

  const maxHeight =
    (keyboardOpen
      ? availableHeight - FIELD_MARGIN
      : Math.min(availableHeight * (maxHeightVh / 100), availableHeight - 16)) || undefined;
  const compactHeader = keyboardOpen && availableHeight < SHORT_VIEWPORT;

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
          ref={popupRef}
          style={popupStyle}
          className="fixed inset-x-0 z-50 flex flex-col rounded-t-2xl border-t border-white/15 bg-[#09090b] text-zinc-50 outline-none overscroll-contain data-[starting-style]:translate-y-4 data-[starting-style]:opacity-0 motion-reduce:transition-none transition-[transform,opacity] duration-200 ease-out"
        >
          <div
            className={cn(
              'touch-none cursor-grab active:cursor-grabbing px-2 shrink-0',
              !compactHeader && 'pb-1 pt-2',
            )}
            role="presentation"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(e) => handlePointerEnd(e, false)}
            onPointerCancel={(e) => handlePointerEnd(e, true)}
          >
            {!compactHeader && (
              <div className="h-1 w-9 rounded-full bg-white/20 mx-auto" aria-hidden="true" />
            )}
            <div
              className={cn(
                'px-2 border-b border-white/10 flex items-center justify-between gap-2',
                !compactHeader && 'pt-2 pb-3',
              )}
            >
              <div className="min-w-0">
                <Dialog.Title className="text-[15px] font-semibold text-zinc-50 truncate">
                  {title}
                </Dialog.Title>
                {subtitle && !compactHeader && (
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
            ref={scrollerRef}
            className={cn(
              'min-h-0 flex-1 overflow-y-auto overscroll-contain',
              keyboardOpen ? 'pb-16' : footer && 'scroll-pb-36',
            )}
          >
            <div
              className={
                footer ? 'px-4 py-3' : 'px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]'
              }
            >
              {children}
            </div>
            {footer && (
              <div
                ref={footerRef}
                className={cn(
                  'border-t border-white/10 bg-[#09090b] px-4 pt-3',
                  keyboardOpen
                    ? 'pb-3'
                    : 'sticky bottom-0 z-10 pb-[max(0.75rem,env(safe-area-inset-bottom))]',
                )}
              >
                {footer}
              </div>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
