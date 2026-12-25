/**
 * Touch-first recipes for the mobile admin UI — deliberately independent of `lib/ui.ts`
 * so the desktop admin stays untouched. Matte B&W monochrome: 44 px+ targets, 16 px inputs
 * (no iOS zoom), `active:` states instead of `hover:`, `touch-manipulation` everywhere.
 */
export const adminMobileUi = {
  btnPrimary:
    'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-white px-4 text-[14px] font-semibold text-black active:bg-zinc-200 disabled:opacity-40 disabled:pointer-events-none touch-manipulation transition-colors',
  btnSecondary:
    'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#111114] px-3.5 text-[14px] font-medium text-zinc-100 active:bg-white/[0.08] disabled:opacity-40 disabled:pointer-events-none touch-manipulation transition-colors',
  btnDanger:
    'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-red-500/35 bg-red-500/10 px-4 text-[14px] font-semibold text-red-300 active:bg-red-500/20 disabled:opacity-40 disabled:pointer-events-none touch-manipulation transition-colors',
  btnDangerSolid:
    'inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-red-600 px-4 text-[15px] font-semibold text-white active:bg-red-500 disabled:opacity-40 disabled:pointer-events-none touch-manipulation transition-colors',
  btnGhost:
    'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-3 text-[13px] font-medium text-zinc-300 active:bg-white/[0.08] disabled:opacity-40 disabled:pointer-events-none touch-manipulation transition-colors',
  btnIcon:
    'inline-flex size-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[#111114] text-zinc-200 active:bg-white/[0.1] disabled:opacity-35 disabled:pointer-events-none touch-manipulation transition-colors',
  card: 'rounded-2xl border border-white/10 bg-[#09090b] p-3.5',
  cardInner: 'rounded-xl border border-white/10 bg-[#111114] p-3',
  input:
    'h-11 min-h-[44px] w-full rounded-xl border border-white/15 bg-black px-3 text-[16px] text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-white/50 focus:ring-2 focus:ring-white/50 aria-invalid:focus:border-red-400 disabled:opacity-50',
  select:
    'h-11 min-h-[44px] w-full rounded-xl border border-white/15 bg-black px-3 text-[16px] text-zinc-100 outline-none focus:border-white/50 focus:ring-2 focus:ring-white/50 aria-invalid:focus:border-red-400 disabled:opacity-50',
  sectionLabel: 'text-[12px] font-semibold text-zinc-400',
  pillActive: 'border-white bg-white text-black',
  pillInactive: 'border-white/10 bg-[#111114] text-zinc-300 active:bg-white/[0.06]',
} as const;

export type AdminMobileUi = typeof adminMobileUi;
