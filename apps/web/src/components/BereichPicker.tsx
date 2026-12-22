import type { ClipBereich } from '@videowand/shared';
import { cn, ui } from '../lib/ui';

const OPTIONS: { value: ClipBereich; label: string }[] = [
  { value: 'alle', label: 'Alle' },
  { value: 1, label: '1' },
  { value: 2, label: '2' },
  { value: 3, label: '3' },
];

export interface BereichPickerProps {
  /** null = gemischte Auswahl, kein Feld aktiv. */
  value: ClipBereich | null;
  onChange: (bereich: ClipBereich) => void;
  disabled?: boolean;
}

export function BereichPicker({ value, onChange, disabled }: BereichPickerProps) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Bereich">
      {OPTIONS.map((opt) => (
        <button
          key={String(opt.value)}
          type="button"
          disabled={disabled}
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
          className={cn(ui.chip, 'h-8 min-w-8 px-2 font-mono', value === opt.value && ui.chipActive)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
