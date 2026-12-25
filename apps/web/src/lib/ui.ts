import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** Shared Sweetsplat-inspired studio recipes (matte B&W monochrome, hairline borders, no glow). */
export const ui = {
  primary:
    'inline-flex items-center justify-center gap-1.5 h-11 sm:h-9 px-3 sm:px-3.5 rounded-md whitespace-nowrap [&_svg]:shrink-0 bg-white text-black text-[13px] font-medium hover:bg-zinc-200 active:bg-zinc-300 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50',
  secondary:
    'inline-flex items-center justify-center gap-1.5 h-11 sm:h-9 px-3 sm:px-3.5 rounded-md whitespace-nowrap [&_svg]:shrink-0 border border-white/10 bg-[#111114] text-zinc-200 text-[13px] hover:bg-white/[0.06] hover:text-white disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50',
  ghost:
    'inline-flex items-center justify-center gap-1.5 h-11 sm:h-8 px-2.5 rounded-md whitespace-nowrap [&_svg]:shrink-0 text-zinc-400 text-[13px] hover:bg-white/[0.06] hover:text-white disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50',
  icon:
    'inline-flex items-center justify-center size-11 sm:size-8 shrink-0 rounded-md text-zinc-400 hover:bg-white/[0.07] hover:text-white disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50',
  chip:
    'inline-flex items-center justify-center gap-1.5 h-11 sm:h-8 px-2.5 rounded-md whitespace-nowrap [&_svg]:shrink-0 border border-white/10 bg-black/60 text-[13px] text-zinc-300 tabular-nums hover:bg-white/[0.08] hover:text-white disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50',
  chipActive: 'border-white/40 bg-white/[0.10] text-white',
  dangerGhost:
    'inline-flex items-center justify-center gap-1.5 h-11 sm:h-8 px-2.5 rounded-md whitespace-nowrap [&_svg]:shrink-0 text-red-400 text-[13px] hover:bg-red-500/10 hover:text-red-300 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/70',
  input:
    'h-11 sm:h-9 w-full rounded-md border border-white/10 bg-black px-3 text-[16px] sm:text-[13px] text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-white/50 focus:ring-2 focus:ring-white/50 aria-invalid:focus:border-red-400 disabled:opacity-50 transition-colors',
  inputSm:
    'h-11 sm:h-8 w-full rounded-md border border-white/10 bg-black px-2.5 font-mono text-[16px] sm:text-[12px] text-zinc-100 tabular-nums placeholder:text-zinc-500 outline-none focus:border-white/50 focus:ring-2 focus:ring-white/50 aria-invalid:focus:border-red-400 disabled:opacity-50 transition-colors',
  select:
    'h-11 sm:h-9 w-full rounded-md border border-white/10 bg-black px-3 text-[16px] sm:text-[13px] text-zinc-100 outline-none focus:border-white/50 focus:ring-2 focus:ring-white/50 aria-invalid:focus:border-red-400 disabled:opacity-50 transition-colors',
  selectSm:
    'h-11 sm:h-8 w-full rounded-md border border-white/10 bg-black px-2.5 text-[16px] sm:text-[12px] text-zinc-100 outline-none focus:border-white/50 focus:ring-2 focus:ring-white/50 aria-invalid:focus:border-red-400 disabled:opacity-50 transition-colors',
  /** Wrap a button's text label so it only shows from `sm` up; give the button aria-label + title with the full text. */
  srLabel: 'hidden sm:inline',
  label: 'text-[12px] font-medium text-zinc-300',
  badge:
    'inline-flex h-6 items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 text-[12px] text-zinc-300 whitespace-nowrap',
  panel: 'bg-[#09090b] border border-white/10 rounded-lg',
  card: 'bg-[#111114] border border-white/10 rounded-lg p-3',
};
