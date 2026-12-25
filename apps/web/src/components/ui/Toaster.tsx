import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { InfoCircle, Xmark } from 'iconoir-react';
import { cn } from '../../lib/ui';

export interface ToastInput {
  /** Same id replaces/dedupes an existing toast. */
  id?: string;
  title: string;
  body?: string;
  durationMs?: number;
  /** Buttons under the text; clicking one runs it and closes the toast. */
  actions?: ToastAction[];
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastItem extends Required<Pick<ToastInput, 'id' | 'title' | 'durationMs'>> {
  body?: string;
  actions?: ToastAction[];
  /** Monotonic revision, bumped on every showToast so timers and countdown restart. */
  rev: number;
}

let toasts: ToastItem[] = [];
const listeners = new Set<() => void>();
let seq = 0;

function emit() {
  for (const l of listeners) l();
}

export function showToast(input: ToastInput): string {
  const id = input.id ?? `toast-${++seq}`;
  const item: ToastItem = {
    id,
    title: input.title,
    body: input.body,
    actions: input.actions,
    durationMs: input.durationMs ?? 9000,
    rev: ++seq,
  };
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

/** Clears every toast (tests/teardown). */
export function clearToasts(): void {
  if (toasts.length === 0) return;
  toasts = [];
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function ToastCard({ toast }: { toast: ToastItem }) {
  const [hover, setHover] = useState(false);
  const remainingRef = useRef(toast.durationMs);
  const startedAtRef = useRef(0);
  const lastRevRef = useRef(toast.rev);

  useEffect(() => {
    // A replaced toast (same id) restarts its full duration and never stays paused.
    if (lastRevRef.current !== toast.rev) {
      lastRevRef.current = toast.rev;
      remainingRef.current = toast.durationMs;
      if (hover) setHover(false);
    }
    if (toast.durationMs <= 0) {
      remainingRef.current = 0;
      return;
    }
    if (hover) return;
    if (remainingRef.current <= 0) {
      dismissToast(toast.id);
      return;
    }
    startedAtRef.current = Date.now();
    const t = window.setTimeout(() => dismissToast(toast.id), remainingRef.current);
    return () => {
      window.clearTimeout(t);
      remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAtRef.current));
    };
  }, [hover, toast.id, toast.durationMs, toast.rev]);

  return (
    <div
      role="status"
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') setHover(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') setHover(false);
      }}
      className={cn(
        'pointer-events-auto relative flex w-full items-start gap-2.5 overflow-hidden rounded-lg border border-sky-400/30 bg-[#0e1116]/95 p-3 pb-3.5 shadow-xl backdrop-blur',
      )}
    >
      <InfoCircle className="mt-0.5 size-4 shrink-0 text-sky-300" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-zinc-100">{toast.title}</p>
        {toast.body && <p className="mt-0.5 text-[12px] leading-snug text-zinc-400">{toast.body}</p>}
        {toast.actions && toast.actions.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {toast.actions.map((action) => (
              <button
                key={action.label}
                type="button"
                onClick={() => {
                  dismissToast(toast.id);
                  action.onClick();
                }}
                className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center rounded-lg border border-white/15 bg-white/[0.06] px-3 text-[13px] font-semibold text-zinc-100 transition-colors hover:bg-white/[0.12] active:bg-white/[0.16] sm:min-h-[32px]"
              >
                {action.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <button
        type="button"
        aria-label="Hinweis schließen"
        onClick={() => dismissToast(toast.id)}
        className="-m-1 inline-flex size-11 sm:size-6 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-500 hover:bg-white/10 hover:text-white"
      >
        <Xmark className="size-3.5" aria-hidden="true" />
      </button>
      {toast.durationMs > 0 && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-white/10"
        >
          <div
            key={toast.rev}
            data-testid="toast-progress-bar"
            className="toast-countdown-bar h-full w-full origin-left bg-sky-400/80 motion-reduce:animate-none"
            style={{
              animationDuration: `${toast.durationMs}ms`,
              animationPlayState: hover ? 'paused' : 'running',
            }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Mount once (App). Phones: top inside the safe area (plus optional `--toaster-top` offset
 * below pinned mobile toolbars/banners so it never covers controls). From `sm` up: top centre
 * below header and one banner, over the preview, clear of the side columns. `--toaster-top` still
 * wins there, since the mobile layout can be active on wider touch devices.
 */
export function Toaster() {
  const items = useSyncExternalStore(subscribe, () => toasts, () => toasts);
  if (typeof document === 'undefined' || items.length === 0) return null;
  return createPortal(
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 top-[var(--toaster-top,calc(env(safe-area-inset-top,0px)+0.5rem))] bottom-auto z-[100] flex flex-col gap-2 sm:top-[var(--toaster-top,6.5rem)] sm:inset-x-0 sm:mx-auto sm:w-[360px]"
    >
      {items.map((t) => (
        <ToastCard key={t.id} toast={t} />
      ))}
    </div>,
    document.body,
  );
}
