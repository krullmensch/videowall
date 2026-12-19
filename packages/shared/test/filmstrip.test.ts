import { describe, expect, it } from 'vitest';
import { FILMSTRIP_FRAME_HEIGHT, filmstripLayout } from '../src/index.js';

describe('filmstripLayout', () => {
  it('lays out a portrait video', () => {
    const l = filmstripLayout({ typ: 'video', dauer: 12.4, breite: 1080, hoehe: 1920 });
    expect(l).toMatchObject({ frames: 13, frameWidth: 54, frameHeight: 96 });
    expect(l!.interval).toBeCloseTo(12.4 / 13);
    expect(FILMSTRIP_FRAME_HEIGHT).toBe(96);
  });
  it('caps frames at 60', () => {
    expect(filmstripLayout({ typ: 'video', dauer: 200, breite: 1920, hoehe: 1080 })!.frames).toBe(60);
  });
  it('returns null for images and missing duration', () => {
    expect(filmstripLayout({ typ: 'bild', dauer: 5, breite: 10, hoehe: 10 })).toBeNull();
    expect(filmstripLayout({ typ: 'video', breite: 10, hoehe: 10 })).toBeNull();
    expect(filmstripLayout({ typ: 'video', dauer: 0, breite: 10, hoehe: 10 })).toBeNull();
  });
});
