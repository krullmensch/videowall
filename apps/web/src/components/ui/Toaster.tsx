import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { InfoCircle, Xmark } from 'iconoir-react';
import { cn } from '../../lib/ui';

export interface ToastInput {
  /** Same id replaces/dedupes an existing toast. */
  id?: string;
  title: string;
  body?: string;
  durationMs?: number;
}

interface ToastItem extends Required<Pick<ToastInput, 'id' | 'title' | 'durationMs'>> {
  body?: string;
}

let toasts: ToastItem[] = [];
const listeners = new Set<() => void>();
let seq = 0;

function emit() {
  for (const l of listeners) l();
}

export function showToast(input: ToastInput): string {
  const id = input.id ?? `toast-${++seq}`;
  const item: ToastItem = { id, title: input.title, body: input.body, durationMs: input.durationMs ?? 9000 };
  toasts = [...toasts.filter((t) => t.id !== id), item];
  emit();
  return id;
}

export function dismissToast(id: string): void {
  const next = toasts.filter((t) => t.id !== id);
  if (next.length === toasts.length) return;
  toasts = next;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function ToastCard({ toast }: { toast: ToastItem }) {
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (hover || toast.durationMs <= 0) return;
    const t = window.setTimeout(() => dismissToast(toast.id), toast.durationMs);
    return () => window.clearTimeout(t);
  }, [hover, toast.id, toast.durationMs]);

  return (
    <div
      role="status"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className={cn(
        'pointer-events-auto flex w-full items-start gap-2.5 rounded-lg border border-sky-400/30 bg-[#0e1116]/95 p-3 shadow-xl backdrop-blur',
      )}
    >
      <InfoCircle className="mt-0.5 size-4 shrink-0 text-sky-300" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-zinc-100">{toast.title}</p>
        {toast.body && <p className="mt-0.5 text-[12px] leading-snug text-zinc-400">{toast.body}</p>}
      </div>
      <button
        type="button"
        aria-label="Hinweis schließen"
        onClick={() => dismissToast(toast.id)}
        className="-m-1 inline-flex size-11 sm:size-6 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-500 hover:bg-white/10 hover:text-white"
      >
        <Xmark className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/** Mount once (App). Renders toasts bottom-right (bottom, full width on phones). */
export function Toaster() {
  const items = useSyncExternalStore(subscribe, () => toasts, () => toasts);
  if (typeof document === 'undefined' || items.length === 0) return null;
  return createPortal(
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-[var(--toaster-bottom,1rem)] z-[100] flex flex-col gap-2 sm:left-auto sm:right-4 sm:w-[360px]"
    >
      {items.map((t) => (
        <ToastCard key={t.id} toast={t} />
      ))}
    </div>,
    document.body,
  );
}
