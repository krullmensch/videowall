import { useSyncExternalStore } from 'react';

/** Phones (portrait and landscape) and touch tablets up to 1024 px wide. */
export const MOBILE_MEDIA_QUERY =
  '(max-width: 767px), (pointer: coarse) and (max-height: 500px), (pointer: coarse) and (max-width: 1024px)';

function hasMatchMedia(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function';
}

function subscribe(onChange: () => void): () => void {
  if (!hasMatchMedia()) return () => undefined;
  const mq = window.matchMedia(MOBILE_MEDIA_QUERY);
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }
  mq.addListener?.(onChange);
  return () => mq.removeListener?.(onChange);
}

function getSnapshot(): boolean {
  if (!hasMatchMedia()) return false;
  return Boolean(window.matchMedia(MOBILE_MEDIA_QUERY)?.matches);
}

function getServerSnapshot(): boolean {
  return false;
}

/** Synchronous (no first-render flash) viewport check for the mobile studio branch. */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
