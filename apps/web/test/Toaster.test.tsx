import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Toaster, clearToasts, showToast } from '../src/components/ui/Toaster';

function renderTwoToasts(): HTMLElement {
  render(<Toaster />);
  act(() => {
    showToast({ title: 'Erste Meldung' });
    showToast({ title: 'Zweite Meldung' });
  });
  return screen.getAllByRole('status')[0].parentElement as HTMLElement;
}

describe('Toaster placement', () => {
  afterEach(() => act(() => clearToasts()));

  it('sits top centre on desktop, not over the right column', () => {
    const classes = renderTwoToasts().className.split(' ');
    expect(classes).toEqual(
      expect.arrayContaining(['sm:top-[var(--toaster-top,6.5rem)]', 'sm:inset-x-0', 'sm:mx-auto', 'sm:w-[360px]']),
    );
    expect(classes.filter((c) => /^sm:(bottom|left|right)-/.test(c))).toEqual([]);
  });

  it('keeps the phone placement', () => {
    const classes = renderTwoToasts().className.split(' ');
    expect(classes).toEqual(
      expect.arrayContaining([
        'inset-x-3',
        'top-[var(--toaster-top,calc(env(safe-area-inset-top,0px)+0.5rem))]',
        'bottom-auto',
      ]),
    );
  });

  it('stacks several toasts in one column with a gap', () => {
    const container = renderTwoToasts();
    expect(container.children).toHaveLength(2);
    expect(container.className.split(' ')).toEqual(expect.arrayContaining(['flex', 'flex-col', 'gap-2']));
  });
});
