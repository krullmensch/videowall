import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export const HeaderSlotContext = createContext<HTMLDivElement | null>(null);

/** Portals route-specific status pills and primary actions into the single 48px studio header. */
export function HeaderActions({ children }: { children: ReactNode }) {
  const target = useContext(HeaderSlotContext);
  if (!target) return null;
  return createPortal(children, target);
}
