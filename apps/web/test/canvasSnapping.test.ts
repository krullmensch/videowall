import { describe, expect, it } from 'vitest';
import { computePositionSnap, computeRotationSnap, type PositionSnapInput } from '../src/lib/canvasSnapping';

// Bezel 99 => wall 3438 x 1920; monitors at x 0 / 1179 / 2358, each 1080 x 1920.
const PORTRAIT = { width: 1080, height: 1920 };

function snap(overrides: Partial<PositionSnapInput> & Pick<PositionSnapInput, 'rawVerschiebung'>) {
  return computePositionSnap({
    candidateClip: { bereich: 'alle', einpassung: 'einpassen' },
    source: PORTRAIT,
    otherClipRects: [],
    bezelPx: 99,
    thresholdWallPx: 16,
    ...overrides,
  });
}

describe('computePositionSnap', () => {
  it('does not snap a monitor-1 clip across the bezel onto monitor 2 (+100, +40)', () => {
    const result = snap({
      candidateClip: { bereich: 1, projektion: 'monitor', einpassung: 'füllen' },
      rawVerschiebung: { x: 100, y: 40 },
    });
    expect(result).toEqual({ x: 100, y: 40, guides: [] });
  });

  it('snaps a monitor-1 clip back onto its own monitor edges and centre', () => {
    const result = snap({
      candidateClip: { bereich: 1, projektion: 'monitor', einpassung: 'füllen' },
      rawVerschiebung: { x: 10.4, y: -6 },
    });
    expect(result.x).toBe(0);
    expect(result.y).toBe(0);
    const ids = result.guides.map((g) => g.id);
    expect(ids).toEqual(expect.arrayContaining(['x-0-edge', 'x-540-center', 'x-1080-edge', 'y-960-center']));
    // Duplicate lines (monitor 1 left = wall left) are merged into one guide
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('lets wall-projected clips snap to every monitor edge', () => {
    const base = { x: 0, y: 0, width: 1080, height: 1920 };
    const result = snap({ baseDestRect: base, rawVerschiebung: { x: 100, y: 0 } });
    // Right edge 1180 -> monitor 2 left edge 1179
    expect(result.x).toBe(99);
    expect(result.guides.some((g) => g.id === 'x-1179-edge')).toBe(true);
  });

  it('snaps to the wall centre', () => {
    const result = snap({ baseDestRect: { x: 1179, y: 0, width: 1080, height: 1920 }, rawVerschiebung: { x: 5, y: 0 } });
    expect(result.x).toBe(0);
    const centre = result.guides.find((g) => g.id === 'x-1719-center');
    expect(centre).toMatchObject({ axis: 'x', position: 1719, kind: 'center', spanStart: 0, spanEnd: 1920 });
  });

  it('snaps to other clips with a guide spanning both rectangles', () => {
    const result = snap({
      baseDestRect: { x: 200, y: 500, width: 300, height: 300 },
      rawVerschiebung: { x: 95, y: 395 },
      otherClipRects: [{ x: 600, y: 900, width: 200, height: 200 }],
    });
    expect(result.x).toBe(100);
    expect(result.y).toBe(400);
    expect(result.guides.find((g) => g.id === 'x-600-edge')).toMatchObject({ spanStart: 900, spanEnd: 1200 });
    expect(result.guides.find((g) => g.id === 'y-900-edge')).toMatchObject({ spanStart: 300, spanEnd: 800 });
  });

  it('uses the rotated bounding box of rotated clips', () => {
    // 400 x 200 rotated 90° => bounding box 200 x 400 around centre (1200, 600)
    const result = snap({
      candidateClip: { bereich: 'alle', einpassung: 'einpassen', drehung: 90 },
      baseDestRect: { x: 1000, y: 500, width: 400, height: 200 },
      rawVerschiebung: { x: 83, y: 0 },
    });
    // Box left 1183 -> monitor 2 left 1179 (the unrotated left 1083 would have snapped to 1080 instead)
    expect(result.x).toBe(79);
    expect(result.y).toBe(0);
  });

  it('bypasses snapping when disabled (Alt)', () => {
    const result = snap({
      baseDestRect: { x: 1179, y: 0, width: 1080, height: 1920 },
      rawVerschiebung: { x: 5.4, y: 2.6 },
      disabled: true,
    });
    expect(result).toEqual({ x: 5, y: 3, guides: [] });
  });
});

describe('computeRotationSnap', () => {
  it('snaps to 15° steps with Shift', () => {
    expect(computeRotationSnap(37, { shiftSnap: true, disabled: false }).drehung).toBe(30);
    expect(computeRotationSnap(172.6, { shiftSnap: true, disabled: false }).drehung).toBe(-180);
  });

  it('pulls magnetically to cardinal and 45° angles', () => {
    expect(computeRotationSnap(88, { shiftSnap: false, disabled: false })).toEqual({
      drehung: 90,
      snapped: true,
      snappedAngle: 90,
    });
    expect(computeRotationSnap(-46.5, { shiftSnap: false, disabled: false }).drehung).toBe(-45);
    expect(computeRotationSnap(1.2, { shiftSnap: false, disabled: false }).drehung).toBe(0);
    expect(computeRotationSnap(177, { shiftSnap: false, disabled: false })).toMatchObject({
      drehung: -180,
      snapped: true,
      snappedAngle: 180,
    });
    expect(computeRotationSnap(93.6, { shiftSnap: false, disabled: false })).toEqual({ drehung: 93.6, snapped: false });
    expect(computeRotationSnap(85, { shiftSnap: false, disabled: false, thresholdDeg: 6 }).drehung).toBe(90);
  });

  it('rotates freely when disabled', () => {
    expect(computeRotationSnap(88.04, { shiftSnap: false, disabled: true })).toEqual({ drehung: 88, snapped: false });
  });
});
