import { useId } from 'react';
import { cn } from '../../lib/ui';

export interface SettingSwitchProps {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

/** Labelled on/off switch for one setting. */
export function SettingSwitch({ label, hint, checked, disabled, onChange }: SettingSwitchProps) {
  const labelId = useId();
  const hintId = useId();

  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={labelId} className="text-[13px] font-medium text-zinc-100">
          {label}
        </span>
        <span id={hintId} className="text-[11px] leading-snug text-zinc-400">
          {hint}
        </span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={hintId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          // The invisible frame enlarges the touch target to 44 px.
          'relative h-6 w-11 shrink-0 touch-manipulation rounded-full border border-white/15 transition-colors before:absolute before:-inset-x-px before:-inset-y-[11px] disabled:opacity-50',
          checked ? 'bg-emerald-600' : 'bg-zinc-800',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'absolute top-0.5 left-0.5 size-[18px] rounded-full bg-white transition-transform',
            checked && 'translate-x-5',
          )}
        />
      </button>
    </div>
  );
}
