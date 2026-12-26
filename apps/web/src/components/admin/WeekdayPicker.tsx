import { normalizeAbspielWochentage } from '@videowand/shared';
import { cn, ui } from '../../lib/ui';

export interface WeekdayPickerProps {
  /** ISO weekdays 1 (Mo) to 7 (So); `null` means the contribution runs every day. */
  value: number[] | null;
  onChange: (next: number[] | null) => void;
  disabled?: boolean;
}

const DAYS = [
  ['Mo', 'Montag'],
  ['Di', 'Dienstag'],
  ['Mi', 'Mittwoch'],
  ['Do', 'Donnerstag'],
  ['Fr', 'Freitag'],
  ['Sa', 'Samstag'],
  ['So', 'Sonntag'],
] as const;

const WORKDAYS = [1, 2, 3, 4, 5];

const chip =
  'inline-flex min-h-[40px] min-w-[40px] cursor-pointer touch-manipulation items-center justify-center rounded-md border px-2 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 disabled:cursor-default disabled:opacity-40 sm:min-h-8 sm:min-w-9';
const chipOn = 'border-white bg-white text-black';
const chipOff = 'border-white/10 bg-[#111114] text-zinc-300 hover:border-white/30';

/** Toggle chips for the weekdays a contribution repeats on. */
export function WeekdayPicker({ value, onChange, disabled = false }: WeekdayPickerProps) {
  const selected = value ?? [];
  const emit = (days: number[]) => {
    const result = normalizeAbspielWochentage(days);
    if (result.ok) onChange(result.value);
  };
  const isWorkdays = selected.join() === WORKDAYS.join();

  const preset = (label: string, active: boolean, days: number[]) => (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={() => emit(days)}
      className={cn(chip, active ? 'border-white/40 bg-white/[0.10] text-white' : chipOff)}
    >
      {label}
    </button>
  );

  return (
    <div role="group" aria-label="Wochentage" className="flex flex-col gap-1.5">
      <div className={ui.label}>Wochentage</div>
      <div className="flex flex-wrap gap-1">
        {DAYS.map(([short, long], index) => {
          const iso = index + 1;
          const active = selected.includes(iso);
          return (
            <button
              key={iso}
              type="button"
              aria-pressed={active}
              title={long}
              disabled={disabled}
              onClick={() => emit(active ? selected.filter((d) => d !== iso) : [...selected, iso])}
              className={cn(chip, active ? chipOn : chipOff)}
            >
              {short}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-1">
        {preset('Jeden Tag', selected.length === 0, [])}
        {preset('Mo–Fr', isWorkdays, WORKDAYS)}
      </div>
    </div>
  );
}
