import '@testing-library/jest-dom/vitest';

// jsdom hat keinen Canvas-Kontext; ruhig null liefern statt "Not implemented" zu loggen.
HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext;
