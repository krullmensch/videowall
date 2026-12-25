import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react';

export interface NumberFieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'type' | 'role' | 'min' | 'max' | 'step'> {
  value: number;
  min?: number;
  max?: number;
  /** Step of the arrow keys. */
  step?: number;
  /** Runs on Enter, blur and arrow keys with a valid number inside [min, max]. */
  onCommit: (value: number) => boolean | void;
}

function parse(text: string): number | null {
  const normalized = text.trim().replace(',', '.');
  if (normalized === '') return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/**
 * Number input that can be emptied and retyped: what is typed stays a draft until Enter or blur.
 * Invalid text and Escape restore the current value; a number outside the range is limited to it.
 */
export function NumberField({
  value,
  min = -Infinity,
  max = Infinity,
  step = 1,
  onCommit,
  onBlur,
  onKeyDown,
  ...rest
}: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  // Keeps the callback of the edited item: a selection change may swap the props before blur arrives.
  const pendingRef = useRef<{ text: string; commit: (value: number) => boolean | void; value: number } | null>(null);

  const limit = (n: number) => Math.min(max, Math.max(min, n));

  const flush = () => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending) return;
    const parsed = parse(pending.text);
    if (parsed === null) return;
    const next = limit(parsed);
    if (next !== pending.value) pending.commit(next);
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  // Closing the inspector while typing must not lose the entry.
  useEffect(() => () => flushRef.current(), []);

  const finish = () => {
    flush();
    setDraft(null);
  };

  return (
    <input
      {...rest}
      type="text"
      inputMode={rest.inputMode ?? 'decimal'}
      autoComplete="off"
      role="spinbutton"
      aria-valuenow={value}
      aria-valuemin={Number.isFinite(min) ? min : undefined}
      aria-valuemax={Number.isFinite(max) ? max : undefined}
      value={draft ?? String(value)}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        pendingRef.current = pendingRef.current
          ? { ...pendingRef.current, text }
          : { text, commit: onCommit, value };
      }}
      onBlur={(e) => {
        finish();
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          finish();
        } else if (e.key === 'Escape' && draft !== null) {
          e.preventDefault();
          e.stopPropagation();
          pendingRef.current = null;
          setDraft(null);
        } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !rest.readOnly) {
          e.preventDefault();
          const base = (draft !== null ? parse(draft) : null) ?? value;
          const next = limit(Math.round((base + (e.key === 'ArrowUp' ? step : -step)) * 1000) / 1000);
          pendingRef.current = null;
          setDraft(null);
          if (next !== value) onCommit(next);
        }
      }}
    />
  );
}
