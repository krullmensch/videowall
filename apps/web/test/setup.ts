import '@testing-library/jest-dom/vitest';
import { beforeEach } from 'vitest';

// Node >= 25 liefert ein globales localStorage-Getter ohne Backing (undefined) und verdeckt das von jsdom.
if (typeof localStorage === 'undefined') {
  const jsdomWindow = (globalThis as unknown as { jsdom?: { window: Window } }).jsdom?.window;
  if (jsdomWindow) {
    Object.defineProperty(globalThis, 'localStorage', { value: jsdomWindow.localStorage, configurable: true });
  }
}

// Tour nur in eigenen Tests aktiv: Merker vor jedem Test setzen.
// Gespeicherte Entwurfs-IDs dürfen nicht in den nächsten Test durchsickern.
beforeEach(() => {
  try {
    localStorage.setItem('videowand.tutorial.v1', 'done');
    localStorage.removeItem('videowand.mobileDraftId.v1');
  } catch {
    // ignorieren
  }
});

// jsdom hat keinen Canvas-Kontext; ruhig null liefern statt "Not implemented" zu loggen.
HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext;

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
