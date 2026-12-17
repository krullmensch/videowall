import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TutorialTour } from '../src/tutorial/TutorialTour';
import { TUTORIAL_STEPS } from '../src/tutorial/steps';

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

  it('Enter und Klick auf die Abdunklung erreichen Elemente dahinter nicht', () => {
    const spy = vi.fn();
    const outside = document.createElement('button');
    outside.onclick = spy;
    document.body.appendChild(outside);
    setup(0);
    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(outside, { key: 'Enter' });
    fireEvent.click(screen.getByTestId('tutorial-backdrop'));
    expect(spy).not.toHaveBeenCalled();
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
});
