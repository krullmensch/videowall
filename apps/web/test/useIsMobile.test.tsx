import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MOBILE_MEDIA_QUERY, useIsMobile } from '../src/hooks/useIsMobile';

const originalMatchMedia: typeof window.matchMedia | undefined = window.matchMedia;

function Probe() {
  const isMobile = useIsMobile();
  return <div data-testid="is-mobile">{String(isMobile)}</div>;
}

function restoreMatchMedia() {
  if (originalMatchMedia === undefined) {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia;
  } else {
    window.matchMedia = originalMatchMedia;
  }
}

afterEach(() => {
  cleanup();
  restoreMatchMedia();
});

describe('useIsMobile', () => {
  it('covers phones, landscape phones and touch tablets up to 1024 px, but no mouse desktops', () => {
    expect(MOBILE_MEDIA_QUERY.split(', ')).toEqual([
      '(max-width: 767px)',
      '(pointer: coarse) and (max-height: 500px)',
      '(pointer: coarse) and (max-width: 1024px)',
    ]);
  });

  it('returns false when window.matchMedia is missing', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: undefined,
    });

    expect(typeof window.matchMedia).toBe('undefined');
    render(<Probe />);
    expect(screen.getByTestId('is-mobile')).toHaveTextContent('false');
  });

  it('supports legacy addListener/removeListener-only matchMedia stubs and reacts to changes', () => {
    let matches = false;
    const listeners = new Set<() => void>();
    const addListener = vi.fn((listener: () => void) => {
      listeners.add(listener);
    });
    const removeListener = vi.fn((listener: () => void) => {
      listeners.delete(listener);
    });
    const legacyMql = {
      get matches() {
        return matches;
      },
      media: MOBILE_MEDIA_QUERY,
      addListener,
      removeListener,
    };

    window.matchMedia = vi.fn(() => legacyMql) as unknown as typeof window.matchMedia;

    const { unmount } = render(<Probe />);
    expect(window.matchMedia).toHaveBeenCalledWith(MOBILE_MEDIA_QUERY);
    expect(screen.getByTestId('is-mobile')).toHaveTextContent('false');
    expect(addListener).toHaveBeenCalled();

    act(() => {
      matches = true;
      listeners.forEach((listener) => listener());
    });
    expect(screen.getByTestId('is-mobile')).toHaveTextContent('true');

    act(() => {
      matches = false;
      listeners.forEach((listener) => listener());
    });
    expect(screen.getByTestId('is-mobile')).toHaveTextContent('false');

    unmount();
    expect(removeListener).toHaveBeenCalled();
  });

  it('supports standard addEventListener/removeEventListener matchMedia stubs and reacts to changes', () => {
    let matches = true;
    const listeners = new Set<(event: Event) => void>();
    const addEventListener = vi.fn((type: string, listener: (event: Event) => void) => {
      if (type === 'change') listeners.add(listener);
    });
    const removeEventListener = vi.fn((type: string, listener: (event: Event) => void) => {
      if (type === 'change') listeners.delete(listener);
    });
    const modernMql = {
      get matches() {
        return matches;
      },
      media: MOBILE_MEDIA_QUERY,
      onchange: null,
      addEventListener,
      removeEventListener,
      dispatchEvent: vi.fn(),
    };

    window.matchMedia = vi.fn(() => modernMql) as unknown as typeof window.matchMedia;

    const { unmount } = render(<Probe />);
    expect(window.matchMedia).toHaveBeenCalledWith(MOBILE_MEDIA_QUERY);
    expect(screen.getByTestId('is-mobile')).toHaveTextContent('true');
    expect(addEventListener).toHaveBeenCalledWith('change', expect.any(Function));

    act(() => {
      matches = false;
      listeners.forEach((listener) => listener(new Event('change')));
    });
    expect(screen.getByTestId('is-mobile')).toHaveTextContent('false');

    act(() => {
      matches = true;
      listeners.forEach((listener) => listener(new Event('change')));
    });
    expect(screen.getByTestId('is-mobile')).toHaveTextContent('true');

    unmount();
    expect(removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
  });
});
