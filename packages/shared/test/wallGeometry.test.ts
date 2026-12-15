import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BEZEL_PX,
  MONITOR_HEIGHT,
  MONITOR_WIDTH,
  canvasSize,
  computeFitRect,
  monitorRects,
  outputSize,
  resolveClipLayout,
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
