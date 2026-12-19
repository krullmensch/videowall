import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TutorialTour } from '../src/tutorial/TutorialTour';
import { MOBILE_TUTORIAL_STEPS, TUTORIAL_STEPS } from '../src/tutorial/steps';

function setup(stepIndex = 0) {
  const props = {
    steps: TUTORIAL_STEPS,
    stepIndex,
    onStepChange: vi.fn(),
    onFinish: vi.fn(),
    onSkip: vi.fn(),
  };
  const view = render(<TutorialTour {...props} />);
  return { ...props, ...view };
}

describe('TutorialTour', () => {
  beforeEach(() => {
    for (const s of TUTORIAL_STEPS) {
      const el = document.createElement('div');
      el.setAttribute('data-tour', s.id);
      document.body.appendChild(el);
    }
  });
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('rendert Dialog mit Titel und Schrittzähler, ohne Zurück im ersten Schritt', () => {
    setup(0);
    expect(screen.getByRole('dialog', { name: 'Medien hochladen' })).toBeInTheDocument();
    expect(screen.getByText('Schritt 1 von 5')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Zurück' })).toBeNull();
  });

  it('Weiter ruft onStepChange, letzter Schritt zeigt Fertig', () => {
    const a = setup(0);
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(a.onStepChange).toHaveBeenCalledWith(1);
    cleanup();
    const b = setup(4);
    expect(screen.queryByRole('button', { name: 'Weiter' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Fertig' }));
    expect(b.onFinish).toHaveBeenCalledTimes(1);
  });

  it('Überspringen und Zurück funktionieren', () => {
    const a = setup(2);
    fireEvent.click(screen.getByRole('button', { name: 'Zurück' }));
    expect(a.onStepChange).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button', { name: 'Überspringen' }));
    expect(a.onSkip).toHaveBeenCalledTimes(1);
  });

  it('Tastatur: Escape, ArrowRight, ArrowLeft', () => {
    const a = setup(2);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(a.onSkip).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(a.onStepChange).toHaveBeenLastCalledWith(3);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(a.onStepChange).toHaveBeenLastCalledWith(1);
  });

  it('Weiter hat nach dem Rendern den Fokus', () => {
    setup(0);
    expect(screen.getByRole('button', { name: 'Weiter' })).toHaveFocus();
  });

  it('Enter/Space auf Elementen außerhalb der Karte werden verhindert, in der Karte nicht', () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    setup(0);
    expect(fireEvent.keyDown(outside, { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(outside, { key: ' ' })).toBe(false);
    expect(fireEvent.keyDown(window, { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Weiter' }), { key: 'Enter' })).toBe(true);
  });

  it('Events von Abdunklung und Karte erreichen Handler des Renderers nicht', () => {
    const parent = vi.fn();
    render(
      <div
        onClick={parent}
        onPointerDown={parent}
        onMouseDown={parent}
        onKeyDown={parent}
        onDrop={parent}
        onDragOver={parent}
        onContextMenu={parent}
      >
        <TutorialTour steps={TUTORIAL_STEPS} stepIndex={0} onStepChange={vi.fn()} onFinish={vi.fn()} onSkip={vi.fn()} />
      </div>,
    );
    const backdrop = screen.getByTestId('tutorial-backdrop');
    const card = screen.getByRole('dialog');
    for (const el of [backdrop, card]) {
      fireEvent.click(el);
      fireEvent.pointerDown(el);
      fireEvent.mouseDown(el);
      fireEvent.contextMenu(el);
      fireEvent.keyDown(el, { key: 'a' });
      fireEvent.drop(el);
    }
    expect(fireEvent.dragOver(backdrop)).toBe(false);
    expect(fireEvent.drop(backdrop)).toBe(false);
    expect(parent).not.toHaveBeenCalled();
  });

  it('gibt den Fokus beim Unmount zurück', () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    const { unmount } = setup(0);
    expect(outside).not.toHaveFocus();
    unmount();
    expect(outside).toHaveFocus();
  });

  it('Tastatur-Listener ist nach Unmount entfernt', () => {
    const a = setup(0);
    a.unmount();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(a.onSkip).not.toHaveBeenCalled();
  });

  it('funktioniert ohne Ziel-Element', () => {
    document.body.innerHTML = '';
    setup(1);
    expect(screen.getByRole('dialog', { name: 'Auf der Wand anordnen' })).toBeInTheDocument();
  });

  it('nutzt das Fallback-Ziel, wenn das Hauptziel keine Größe hat', () => {
    const rect = (top: number, left: number, width: number, height: number) =>
      ({ top, left, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
    const primary = document.querySelector('[data-tour="timeline"]') as HTMLElement;
    const fallback = document.querySelector('[data-tour="wand"]') as HTMLElement;
    primary.getBoundingClientRect = () => rect(0, 0, 0, 0);
    fallback.getBoundingClientRect = () => rect(100, 50, 300, 200);
    const scrollPrimary = vi.fn();
    const scrollFallback = vi.fn();
    primary.scrollIntoView = scrollPrimary;
    fallback.scrollIntoView = scrollFallback;
    setup(2);
    const spot = document.querySelector('[data-target-id]') as HTMLElement;
    expect(spot.getAttribute('data-target-id')).toBe('wand');
    expect(spot.style.top).toBe('94px');
    expect(spot.style.left).toBe('44px');
    expect(scrollFallback).toHaveBeenCalled();
    expect(scrollPrimary).not.toHaveBeenCalled();
  });
  describe('Dock-Position auf kleinen Screens', () => {
    const rect = (top: number, height: number) =>
      ({ top, left: 20, width: 300, height, right: 320, bottom: top + height, x: 20, y: top, toJSON: () => ({}) }) as DOMRect;
    const origMM = window.matchMedia;
    const origH = window.innerHeight;
    beforeEach(() => {
      window.matchMedia = ((q: string) => ({ matches: false, media: q, addListener: vi.fn(), removeListener: vi.fn() })) as unknown as typeof window.matchMedia;
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    });
    afterEach(() => {
      window.matchMedia = origMM;
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origH });
    });

    it('dockt oben, wenn das Ziel in der unteren Viewport-Hälfte liegt', () => {
      const wand = document.querySelector('[data-tour="wand"]') as HTMLElement;
      wand.getBoundingClientRect = () => rect(613, 237);
      wand.scrollIntoView = vi.fn();
      setup(2);
      expect(screen.getByRole('dialog')).toHaveAttribute('data-dock', 'top');
    });

    it('dockt unten, wenn das Ziel in der oberen Viewport-Hälfte liegt', () => {
      const wand = document.querySelector('[data-tour="wand"]') as HTMLElement;
      wand.getBoundingClientRect = () => rect(100, 100);
      wand.scrollIntoView = vi.fn();
      setup(2);
      expect(screen.getByRole('dialog')).toHaveAttribute('data-dock', 'bottom');
    });
  });

  it('klemmt Spotlight bei vollbreitem Ziel innerhalb [2, vw - 2]', () => {
    const vw = window.innerWidth;
    const wand = document.querySelector('[data-tour="wand"]') as HTMLElement;
    wand.getBoundingClientRect = () =>
      ({ top: 100, left: 0, width: vw, height: 200, right: vw, bottom: 300, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    wand.scrollIntoView = vi.fn();
    setup(2);
    const spot = document.querySelector('[data-target-id]') as HTMLElement;
    expect(spot.style.left).toBe('2px');
    expect(spot.style.width).toBe(`${vw - 4}px`);
    expect(parseFloat(spot.style.left)).toBeGreaterThanOrEqual(0);
    expect(parseFloat(spot.style.left) + parseFloat(spot.style.width)).toBeLessThanOrEqual(vw);
  });

  it('zielt den Mobile-Schritt „Vorschau & Clips“ auf [data-tour="mobile-clips"]', () => {
    for (const s of MOBILE_TUTORIAL_STEPS) {
      const el = document.createElement('div');
      el.setAttribute('data-tour', s.id);
      document.body.appendChild(el);
    }
    const clipsTarget = document.querySelector('[data-tour="mobile-clips"]') as HTMLElement;
    clipsTarget.getBoundingClientRect = () =>
      ({ top: 100, left: 20, width: 300, height: 120, right: 320, bottom: 220, x: 20, y: 100, toJSON: () => ({}) }) as DOMRect;
    clipsTarget.scrollIntoView = vi.fn();

    render(
      <TutorialTour
        steps={MOBILE_TUTORIAL_STEPS}
        stepIndex={2}
        onStepChange={vi.fn()}
        onFinish={vi.fn()}
        onSkip={vi.fn()}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Vorschau & Clips' })).toBeInTheDocument();
    const spot = document.querySelector('[data-target-id="mobile-clips"]');
    expect(spot).not.toBeNull();
  });

  describe('Mobile Touch-Ziele', () => {
    const origMM = window.matchMedia;
    beforeEach(() => {
      window.matchMedia = ((q: string) => ({ matches: false, media: q, addListener: vi.fn(), removeListener: vi.fn() })) as unknown as typeof window.matchMedia;
    });
    afterEach(() => {
      window.matchMedia = origMM;
    });

    it('Aktions-Buttons haben min-h-[44px] und touch-manipulation', () => {
      setup(2);
      for (const name of ['Überspringen', 'Zurück', 'Weiter']) {
        const btn = screen.getByRole('button', { name });
        expect(btn).toHaveClass('min-h-[44px]', 'touch-manipulation');
      }
    });
  });
});
