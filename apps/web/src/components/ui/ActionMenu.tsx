import { Menu } from '@base-ui/react/menu';
import { Fragment, type ReactNode } from 'react';
import { cn, ui } from '../../lib/ui';

export interface ActionMenuItem {
  id: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export interface ActionMenuProps {
  triggerLabel: string;
  triggerContent: ReactNode;
  triggerClassName?: string;
  items: ActionMenuItem[];
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  disabled?: boolean;
}

/** Accessible dropdown menu built on Base UI Menu for progressive disclosure of secondary actions. */
export function ActionMenu({
  triggerLabel,
  triggerContent,
  triggerClassName,
  items,
  side = 'bottom',
  align = 'end',
  disabled = false,
}: ActionMenuProps) {
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={triggerLabel}
        title={triggerLabel}
        disabled={disabled}
        className={triggerClassName ?? ui.icon}
      >
        {triggerContent}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side={side} align={align} sideOffset={6} className="z-50">
          <Menu.Popup className="min-w-48 rounded-md border border-white/10 bg-[#111114] p-1 shadow-xl shadow-black/70 outline-none">
            {items.map((item) => (
              <Fragment key={item.id}>
                {item.separatorBefore && <Menu.Separator className="my-1 h-px bg-white/10" />}
                <Menu.Item
                  disabled={item.disabled}
                  onClick={item.onSelect}
                  className={cn(
                    'flex min-h-9 w-full cursor-pointer select-none items-center gap-2 rounded px-2 py-2 text-left sm:min-h-0 sm:py-1.5 text-[12px] outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-40',
                    item.destructive
                      ? 'text-red-400 data-[highlighted]:bg-red-500/10 data-[highlighted]:text-red-300'
                      : 'text-zinc-300 data-[highlighted]:bg-white/[0.08] data-[highlighted]:text-white',
                  )}
                >
                  {item.icon && <span className="shrink-0">{item.icon}</span>}
                  <span className="flex flex-1 flex-col">
                    <span>{item.label}</span>
                    {item.hint && <span className="text-[11px] text-zinc-500">{item.hint}</span>}
                  </span>
                </Menu.Item>
              </Fragment>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
