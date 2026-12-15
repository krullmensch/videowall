import { Popover } from '@base-ui/react/popover';
import type { ReactNode } from 'react';
import { cn, ui } from '../../lib/ui';

export interface PopoverPanelProps {
  trigger: ReactNode;
  triggerLabel?: string;
  triggerClassName?: string;
  disabled?: boolean;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  className?: string;
  children: ReactNode;
}

/** Accessible popover built on Base UI Popover for secondary controls (e.g. offset sliders). */
export function PopoverPanel({
  trigger,
  triggerLabel,
  triggerClassName,
  disabled = false,
  side = 'left',
  align = 'center',
  className,
  children,
}: PopoverPanelProps) {
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={triggerLabel}
        disabled={disabled}
        className={triggerClassName ?? ui.secondary}
      >
        {trigger}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side={side} align={align} sideOffset={8} className="z-50">
          <Popover.Popup
            className={cn(
              'w-64 max-w-[calc(100vw-2rem)] rounded-md border border-white/10 bg-[#111114] p-3 shadow-xl shadow-black/70 outline-none',
              className,
            )}
          >
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
