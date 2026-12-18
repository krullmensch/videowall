import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn, ui } from '../lib/ui';
import type { TutorialStep } from './steps';

export interface TutorialTourProps {
  steps: TutorialStep[];
  stepIndex: number;
  onStepChange: (i: number) => void;
  onFinish: () => void;
  onSkip: () => void;
  /** 'docked' forces bottom/top bar (e.g. mobile landscape), 'floating' forces desktop card. */
  variant?: 'auto' | 'docked' | 'floating';
}

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
  targetId?: string;
}

const PAD = 6;
const EDGE = 2;
const TOUCH = 'min-h-[44px] touch-manipulation';
const MARGIN = 12;
const FALLBACK_CARD = { w: 360, h: 220 };

function media(query: string): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  } catch {
    return false;
  }
}

function isVisible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/** Hauptziel, sonst Fallback-Ziel – jeweils nur wenn sichtbar (Größe > 0). */
function resolveTarget(step: TutorialStep): { id: string; el: Element } | null {
  for (const id of [step.id, step.fallbackId]) {
    if (!id) continue;
    const el = document.querySelector(`[data-tour="${id}"]`);
    if (el && isVisible(el)) return { id, el };
  }
  return null;
}

function toBox(el: Element): Box {
  const r = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(EDGE, r.left - PAD);
  const top = Math.max(EDGE, r.top - PAD);
  const right = Math.min(vw - EDGE, r.right + PAD);
  const bottom = Math.min(vh - EDGE, r.bottom + PAD);
  return {
    top,
    left,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(v, Math.max(min, max)));
}

function cardPosition(target: Box | null, cardW: number, cardH: number): { top: number; left: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (!target) return { top: (vh - cardH) / 2, left: (vw - cardW) / 2 };
  const below = target.top + target.height + MARGIN;
  const above = target.top - cardH - MARGIN;
  const right = target.left + target.width + MARGIN;
  let top: number;
  let left: number;
  if (below + cardH <= vh - MARGIN) {
    top = below;
    left = target.left;
  } else if (above >= MARGIN) {
    top = above;
    left = target.left;
  } else if (right + cardW <= vw - MARGIN) {
    top = target.top;
    left = right;
  } else {
    // Ziel füllt den Viewport: Karte über das Ziel legen, unten im Viewport.
    top = vh - cardH - MARGIN;
    left = target.left;
  }
  return {
    top: clamp(top, MARGIN, vh - cardH - MARGIN),
    left: clamp(left, MARGIN, vw - cardW - MARGIN),
  };
}

// Portal-Events bubbeln durch den React-Baum zum Renderer (z. B. Drag&Drop-Handler der Seite).
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
const stopAndPrevent = (e: { stopPropagation: () => void; preventDefault: () => void }) => {
  e.preventDefault();
  e.stopPropagation();
};

export function TutorialTour({ steps, stepIndex, onStepChange, onFinish, onSkip, variant = 'auto' }: TutorialTourProps) {
  const step = steps[stepIndex];
  const total = steps.length;
  const isLast = stepIndex === total - 1;
  const isFirst = stepIndex === 0;
  const titleId = useId();
  const bodyId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [dockTop, setDockTop] = useState(false);
  const [desktop, setDesktop] = useState(() => media('(min-width: 768px)'));
  const [reducedMotion] = useState(() => media('(prefers-reduced-motion: reduce)'));

  // Aktuelle Werte für den (einmalig registrierten) Tastatur-Listener.
  const live = useRef({ stepIndex, isLast, isFirst, onStepChange, onFinish, onSkip });
  live.current = { stepIndex, isLast, isFirst, onStepChange, onFinish, onSkip };

  const reposition = useCallback(() => {
    if (!step) return;
    const resolved = resolveTarget(step);
    const next = resolved ? { ...toBox(resolved.el), targetId: resolved.id } : null;
    const card = cardRef.current;
    const w = card?.offsetWidth || FALLBACK_CARD.w;
    const h = card?.offsetHeight || FALLBACK_CARD.h;
    setDesktop(media('(min-width: 768px)'));
    // Kleine Screens: liegt das Ziel in der unteren Viewport-Hälfte, oben andocken.
    setDockTop(!!next && next.top + next.height / 2 > window.innerHeight / 2);
    setBox(next);
    setPos(cardPosition(next, w, h));
  }, [step]);

  // Ziel in Sicht holen und Position neu berechnen (resize/scroll/ResizeObserver, per rAF gebündelt).
  useLayoutEffect(() => {
    if (!step) return;
    const target = resolveTarget(step)?.el ?? null;
    target?.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' });
    reposition();
    let raf = 0;
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(reposition);
    };
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', schedule);
    vv?.addEventListener('scroll', schedule);
    const ro = new ResizeObserver(schedule);
    if (target) ro.observe(target);
    ro.observe(document.documentElement);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      vv?.removeEventListener('resize', schedule);
      vv?.removeEventListener('scroll', schedule);
      ro.disconnect();
    };
  }, [step, reposition, reducedMotion]);

  // Fokus beim Öffnen/Schrittwechsel auf „Weiter“/„Fertig“; beim Unmount zurück.
  const previousFocus = useRef<Element | null>(null);
  if (previousFocus.current === null && typeof document !== 'undefined') {
    previousFocus.current = document.activeElement;
  }
  useEffect(() => {
    nextRef.current?.focus();
  }, [stepIndex]);
  useEffect(() => {
    const prev = previousFocus.current;
    return () => {
      if (prev instanceof HTMLElement) prev.focus();
    };
  }, []);

  // Tastatur-Capture: nur solange die Tour gemountet ist.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const s = live.current;
      const card = cardRef.current;
      const inCard = !!card && e.target instanceof Node && card.contains(e.target);
      const swallow = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      switch (e.key) {
        case 'Escape':
          swallow();
          s.onSkip();
          return;
        case 'ArrowRight':
          swallow();
          if (s.isLast) s.onFinish();
          else s.onStepChange(s.stepIndex + 1);
          return;
        case 'ArrowLeft':
          swallow();
          if (!s.isFirst) s.onStepChange(s.stepIndex - 1);
          return;
        case 'Tab': {
          if (!card) return;
          const focusables = Array.from(card.querySelectorAll<HTMLElement>('button:not([disabled])'));
          if (focusables.length === 0) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement;
          if (!inCard || !card.contains(active)) {
            swallow();
            (e.shiftKey ? last : first).focus();
          } else if (e.shiftKey && active === first) {
            swallow();
            last.focus();
          } else if (!e.shiftKey && active === last) {
            swallow();
            first.focus();
          }
          return;
        }
        case 'Enter':
        case ' ':
          if (!inCard) swallow();
          return;
        default:
          return;
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  if (!step) return null;

  const isDesktopLayout = variant === 'docked' ? false : variant === 'floating' ? true : desktop;
  const cardStyle = isDesktopLayout && pos ? { top: pos.top, left: pos.left } : undefined;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] overflow-hidden"
      onPointerDown={stop}
      onMouseDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onKeyDown={stop}
      onContextMenu={stop}
      onTouchStart={stop}
      onDragOver={stopAndPrevent}
      onDrop={stopAndPrevent}
    >
      <div
        data-testid="tutorial-backdrop"
        className={cn('absolute inset-0', !box && 'bg-black/75')}
        onMouseDown={(e) => e.preventDefault()}
      />
      {box && (
        <div
          aria-hidden="true"
          data-target-id={box.targetId}
          className={cn(
            'pointer-events-none absolute rounded-lg ring-1 ring-white/40 shadow-[0_0_0_9999px_rgba(0,0,0,0.75)]',
            !reducedMotion && 'transition-[top,left,width,height] duration-200 ease-out',
          )}
          style={{ top: box.top, left: box.left, width: box.width, height: box.height }}
        />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        data-dock={isDesktopLayout ? undefined : dockTop ? 'top' : 'bottom'}
        style={cardStyle}
        className={cn(
          'border border-white/15 bg-[#111114] p-4 shadow-2xl shadow-black/80',
          isDesktopLayout
            ? 'absolute w-[360px] max-w-[calc(100vw-24px)] rounded-lg'
            : dockTop
              ? 'fixed inset-x-0 top-0 rounded-b-xl border-x-0 border-t-0 pt-[max(1rem,env(safe-area-inset-top))]'
              : 'fixed inset-x-0 bottom-0 rounded-t-xl border-x-0 border-b-0 pb-[max(1rem,env(safe-area-inset-bottom))]',
          isDesktopLayout && !pos && 'invisible',
        )}
      >
        <p className={ui.label}>
          Schritt {stepIndex + 1} von {total}
        </p>
        <h2 id={titleId} className="mt-1 text-[15px] font-semibold text-zinc-50 text-balance">
          {step.title}
        </h2>
        <p id={bodyId} className="mt-2 text-[13px] text-zinc-400 text-pretty">
          {step.body}
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <button type="button" className={cn(ui.ghost, !isDesktopLayout && TOUCH)} onClick={onSkip}>
            Überspringen
          </button>
          <div className="flex items-center gap-2">
            {!isFirst && (
              <button type="button" className={cn(ui.secondary, !isDesktopLayout && TOUCH)} onClick={() => onStepChange(stepIndex - 1)}>
                Zurück
              </button>
            )}
            <button
              ref={nextRef}
              type="button"
              className={cn(ui.primary, !isDesktopLayout && TOUCH)}
              onClick={() => (isLast ? onFinish() : onStepChange(stepIndex + 1))}
            >
              {isLast ? 'Fertig' : 'Weiter'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
