import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BEZEL_PX,
  MONITOR_HEIGHT,
  MONITOR_WIDTH,
  canvasSize,
  computeFitRect,
  monitorRects,
  normalizeDrehung,
  outputSize,
  pointInRotatedRect,
  resolveClipLayout,
  rotatedBoundingRect,
} from '../src/wallGeometry.js';

describe('wallGeometry', () => {
  it('computes canvas size with bezel', () => {
    expect(DEFAULT_BEZEL_PX).toBe(99);
    expect(canvasSize(99)).toEqual({ width: 3438, height: 1920 });
    expect(canvasSize(0)).toEqual({ width: 3240, height: 1920 });
    expect(outputSize()).toEqual({ width: 3240, height: 1920 });
  });

  it('places three portrait monitors separated by bezelPx', () => {
    const rects = monitorRects(99);
    expect(rects).toEqual([
      { monitor: 1, x: 0, y: 0, width: MONITOR_WIDTH, height: MONITOR_HEIGHT },
      { monitor: 2, x: 1179, y: 0, width: MONITOR_WIDTH, height: MONITOR_HEIGHT },
      { monitor: 3, x: 2358, y: 0, width: MONITOR_WIDTH, height: MONITOR_HEIGHT },
    ]);
  });

  it('fits 16:9 content inside 3438x1920 with contain (einpassen)', () => {
    const target = { x: 0, y: 0, width: 3438, height: 1920 };
    const fit = computeFitRect({ width: 3840, height: 2160 }, target, 'einpassen');
    // 16:9 fitted into 3438x1920 is height-limited: 3413.33 x 1920, centered horizontally.
    expect(fit.height).toBeCloseTo(1920, 3);
    expect(fit.width).toBeCloseTo((1920 * 16) / 9, 3);
    expect(fit.y).toBeCloseTo(0, 3);
    expect(fit.x).toBeCloseTo((3438 - fit.width) / 2, 3);
  });

  it('fills 3438x1920 with 16:9 content and respects versatz clamping', () => {
    const target = { x: 0, y: 0, width: 3438, height: 1920 };
    // 16:9 filling 3438x1920 is width-limited: width = 3438, height = 3438 * 9/16 = 1933.875.
    const centered = computeFitRect({ width: 3840, height: 2160 }, target, 'füllen');
    expect(centered.width).toBeCloseTo(3438, 3);
    expect(centered.height).toBeCloseTo(1933.875, 3);
    expect(centered.x).toBeCloseTo(0, 3);
    expect(centered.y).toBeCloseTo(-(1933.875 - 1920) / 2, 3);

    const top = computeFitRect({ width: 3840, height: 2160 }, target, 'füllen', { x: 0, y: -1 });
    expect(top.y).toBeCloseTo(0, 3);

    const bottom = computeFitRect({ width: 3840, height: 2160 }, target, 'füllen', { x: 0, y: 1 });
    expect(bottom.y + bottom.height).toBeCloseTo(1920, 3);

    // Values beyond [-1, 1] are clamped.
    const clamped = computeFitRect({ width: 3840, height: 2160 }, target, 'füllen', { x: 5, y: 5 });
    expect(clamped).toEqual(bottom);
  });

  it('resolveClipLayout defaults legacy single-monitor clips without projektion to monitor', () => {
    const layout = resolveClipLayout(
      { bereich: 1, einpassung: 'füllen' },
      { width: 1080, height: 1920 },
      99,
    );
    expect(layout.effectiveProjektion).toBe('monitor');
    expect(layout.fitRect).toEqual({ x: 0, y: 0, width: 1080, height: 1920 });
    expect(layout.visibleRect).toEqual({ x: 0, y: 0, width: 1080, height: 1920 });
  });

  it('resolveClipLayout places single-monitor wand clips across full 3-monitor canvas and clips per monitor', () => {
    const rects = monitorRects(99);
    const layouts = ([1, 2, 3] as const).map((bereich) =>
      resolveClipLayout(
        { bereich, projektion: 'wand', einpassung: 'füllen' },
        { width: 1920, height: 1080 },
        99,
      ),
    );

    // All three monitors share identical full-wall destination framing
    expect(layouts[0].destRect).toEqual(layouts[1].destRect);
    expect(layouts[1].destRect).toEqual(layouts[2].destRect);
    expect(layouts[0].destRect.width).toBeCloseTo(3438, 3);
    expect(layouts[0].effectiveProjektion).toBe('wand');

    // Visibility is strictly masked to each monitor rect
    for (let i = 0; i < 3; i++) {
      const { x, y, width, height } = rects[i];
      expect(layouts[i].clipRect).toEqual({ x, y, width, height });
      expect(layouts[i].visibleRect).toEqual({ x, y, width, height });
    }
  });

  it('resolveClipLayout returns null visibleRect when portrait contain clip on wand sits outside monitor 1', () => {
    const layout = resolveClipLayout(
      { bereich: 1, projektion: 'wand', einpassung: 'einpassen' },
      { width: 1080, height: 1920 },
      99,
    );
    // Centered on monitor 2 [1179..2259], outside monitor 1 [0..1080]
    expect(layout.destRect).toEqual({ x: 1179, y: 0, width: 1080, height: 1920 });
    expect(layout.visibleRect).toBeNull();
  });
});

describe('free placement (verschiebung/drehung)', () => {
  it('normalizes angles into [-180, 180)', () => {
    expect(normalizeDrehung(undefined)).toBe(0);
    expect(normalizeDrehung(0)).toBe(0);
    expect(normalizeDrehung(360)).toBe(0);
    expect(normalizeDrehung(190)).toBe(-170);
    expect(normalizeDrehung(-190)).toBe(170);
    expect(normalizeDrehung(180)).toBe(-180);
    expect(normalizeDrehung(Number.NaN)).toBe(0);
  });

  it('leaves legacy layouts unchanged when verschiebung/drehung are absent or zero', () => {
    const legacy = resolveClipLayout({ bereich: 'alle', einpassung: 'einpassen' }, { width: 1920, height: 1080 }, 99);
    const zero = resolveClipLayout(
      { bereich: 'alle', einpassung: 'einpassen', verschiebung: { x: 0, y: 0 }, drehung: 0 },
      { width: 1920, height: 1080 },
      99,
    );
    expect(zero).toEqual(legacy);
    expect(legacy.rotatedRect).toEqual(legacy.destRect);
    expect(legacy.drehung).toBe(0);
  });

  it('translates destRect by verschiebung in wall pixels and recomputes visibility', () => {
    const layout = resolveClipLayout(
      { bereich: 1, projektion: 'monitor', einpassung: 'füllen', verschiebung: { x: 500, y: -100 } },
      { width: 1080, height: 1920 },
      99,
    );
    expect(layout.destRect).toEqual({ x: 500, y: -100, width: 1080, height: 1920 });
    expect(layout.visibleRect).toEqual({ x: 500, y: 0, width: 580, height: 1820 });

    const gone = resolveClipLayout(
      { bereich: 1, projektion: 'monitor', einpassung: 'füllen', verschiebung: { x: 1200, y: 0 } },
      { width: 1080, height: 1920 },
      99,
    );
    expect(gone.visibleRect).toBeNull();
  });

  it('computes the rotated bounding box around the destRect center', () => {
    const r90 = rotatedBoundingRect({ x: 0, y: 0, width: 100, height: 50 }, 90);
    expect(r90.width).toBeCloseTo(50, 6);
    expect(r90.height).toBeCloseTo(100, 6);
    expect(r90.x).toBeCloseTo(25, 6);
    expect(r90.y).toBeCloseTo(-25, 6);

    const r45 = rotatedBoundingRect({ x: 0, y: 0, width: 100, height: 100 }, 45);
    expect(r45.width).toBeCloseTo(100 * Math.SQRT2, 6);

    const layout = resolveClipLayout(
      { bereich: 'alle', einpassung: 'einpassen', drehung: 90 },
      { width: 1080, height: 1920 },
      99,
    );
    expect(layout.drehung).toBe(90);
    expect(layout.rotatedRect.width).toBeCloseTo(1920, 6);
    expect(layout.rotatedRect.height).toBeCloseTo(1080, 6);
  });

  it('hit-tests points inside rotated rects', () => {
    const rect = { x: 0, y: 0, width: 200, height: 20 };
    expect(pointInRotatedRect(190, 10, rect, 0)).toBe(true);
    expect(pointInRotatedRect(190, 10, rect, 90)).toBe(false);
    expect(pointInRotatedRect(100, 95, rect, 90)).toBe(true);
  });
});
