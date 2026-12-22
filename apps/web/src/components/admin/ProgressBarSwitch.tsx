import { useId } from 'react';
import type { AdminDashboardController } from '../../hooks/useAdminDashboardController';
import { cn } from '../../lib/ui';

/** Shared setting `laufzeitbalken`: saves at once and leaves other unsaved settings as drafts. */
export function ProgressBarSwitch({ controller }: { controller: AdminDashboardController }) {
  const { dashboard, busy, handleSavePartialSettings } = controller;
  const labelId = useId();
  const hintId = useId();
  // Older servers do not send the field: the bar is on there.
  const enabled = dashboard?.einstellungen.laufzeitbalken ?? true;

  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex flex-col gap-0.5">
        <span id={labelId} className="text-[13px] font-medium text-zinc-100">
          Laufzeitbalken
        </span>
        <span id={hintId} className="text-[11px] leading-snug text-zinc-500">
          Zeigt am unteren Rand der Wand, wie lange ein Beitrag noch läuft.
        </span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-labelledby={labelId}
        aria-describedby={hintId}
        disabled={busy}
        onClick={() => {
          void handleSavePartialSettings(
            { laufzeitbalken: !enabled },
            enabled ? 'Laufzeitbalken ausgeschaltet.' : 'Laufzeitbalken eingeschaltet.',
          );
        }}
        className={cn(
          'relative h-6 w-11 shrink-0 rounded-full border border-white/15 transition-colors disabled:opacity-50',
          enabled ? 'bg-emerald-600' : 'bg-zinc-800',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'absolute top-0.5 left-0.5 size-[18px] rounded-full bg-white transition-transform',
            enabled && 'translate-x-5',
          )}
        />
      </button>
    </div>
  );
}
