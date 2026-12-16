import {
  canvasSize,
  monitorRects,
  normalizeDrehung,
  resolveClipLayout,
  rotatedBoundingRect,
  type Clip,
  type Rect,
  type Size,
} from '@videowand/shared';

/** A magnetic guide line in wall pixels. `axis: 'x'` = vertical line at x = position (spans along y). */
export interface SnapGuide {
  id: string;
  axis: 'x' | 'y';
  position: number;
  spanStart: number;
  spanEnd: number;
  kind: 'center' | 'edge';
}

export interface PositionSnapInput {
  candidateClip: Pick<Clip, 'bereich' | 'projektion' | 'einpassung' | 'versatz' | 'drehung'>;
  source: Size;
  /** Unrotated destRect of the clip with `verschiebung = {0, 0}`; computed from clip + source when omitted. */
  baseDestRect?: Rect;
  rawVerschiebung: { x: number; y: number };
  otherClipRects: Rect[];
  bezelPx: number;
  thresholdWallPx: number;
  /** Alt/Option held: no snapping. */
  disabled?: boolean;
}

export interface PositionSnapResult {
  x: number;
  y: number;
  guides: SnapGuide[];
}

interface SnapLine {
  position: number;
  kind: 'center' | 'edge';
  /** Extent of the reference along the other axis. */
  spanStart: number;
  spanEnd: number;
}

const EPS = 0.5;

function addLines(target: SnapLine[], start: number, size: number, spanStart: number, spanEnd: number) {
  target.push(
    { position: start, kind: 'edge', spanStart, spanEnd },
    { position: start + size / 2, kind: 'center', spanStart, spanEnd },
    { position: start + size, kind: 'edge', spanStart, spanEnd },
  );
}

interface AxisResult {
  delta: number;
  matches: { line: SnapLine; draggedKind: 'center' | 'edge' }[];
}

function snapAxis(dragged: [number, number, number], lines: SnapLine[], threshold: number): AxisResult | null {
  let best: number | null = null;
  for (const line of lines) {
    for (const value of dragged) {
      const delta = line.position - value;
      if (Math.abs(delta) <= threshold && (best === null || Math.abs(delta) < Math.abs(best))) best = delta;
    }
  }
  if (best === null) return null;
  const matches: AxisResult['matches'] = [];
  for (const line of lines) {
    dragged.forEach((value, i) => {
      if (Math.abs(value + best! - line.position) <= EPS) {
        matches.push({ line, draggedKind: i === 1 ? 'center' : 'edge' });
      }
    });
  }
  return { delta: best, matches };
}

function guidesFor(
  axis: 'x' | 'y',
  result: AxisResult,
  draggedSpan: [number, number],
): SnapGuide[] {
  const byId = new Map<string, SnapGuide>();
  for (const { line, draggedKind } of result.matches) {
    const kind = draggedKind === 'center' || line.kind === 'center' ? 'center' : 'edge';
    const id = `${axis}-${Math.round(line.position)}-${kind}`;
    const spanStart = Math.min(line.spanStart, draggedSpan[0]);
    const spanEnd = Math.max(line.spanEnd, draggedSpan[1]);
    const prev = byId.get(id);
    if (prev) {
      prev.spanStart = Math.min(prev.spanStart, spanStart);
      prev.spanEnd = Math.max(prev.spanEnd, spanEnd);
    } else {
      byId.set(id, { id, axis, position: line.position, spanStart, spanEnd, kind });
    }
  }
  return Array.from(byId.values());
}

/**
 * Figma-style magnetic snapping of a clip's free shift (`verschiebung`). Compares the rotated bounding box
 * (start/center/end per axis) against monitor, wall and other-clip lines. Single-monitor clips projected onto
 * their own monitor only snap to that monitor's lines (plus wall + other clips), so they never jump across a bezel.
 */
export function computePositionSnap(input: PositionSnapInput): PositionSnapResult {
  const { candidateClip: clip, rawVerschiebung: raw, disabled } = input;
  if (disabled) return { x: Math.round(raw.x), y: Math.round(raw.y), guides: [] };

  const wall = canvasSize(input.bezelPx);
  const base =
    input.baseDestRect ??
    resolveClipLayout({ ...clip, verschiebung: { x: 0, y: 0 } }, input.source, input.bezelPx).destRect;
  const moved: Rect = { ...base, x: base.x + raw.x, y: base.y + raw.y };
  const box = rotatedBoundingRect(moved, normalizeDrehung(clip.drehung));

  const effectiveProjektion = clip.bereich === 'alle' ? 'wand' : (clip.projektion ?? 'monitor');
  const rects = monitorRects(input.bezelPx);
  const monitors =
    clip.bereich !== 'alle' && effectiveProjektion === 'monitor'
      ? rects.filter((r) => r.monitor === clip.bereich)
      : rects;

  const xLines: SnapLine[] = [];
  const yLines: SnapLine[] = [];
  addLines(xLines, 0, wall.width, 0, wall.height);
  addLines(yLines, 0, wall.height, 0, wall.width);
  for (const m of monitors) addLines(xLines, m.x, m.width, m.y, m.y + m.height);
  for (const r of input.otherClipRects) {
    addLines(xLines, r.x, r.width, r.y, r.y + r.height);
    addLines(yLines, r.y, r.height, r.x, r.x + r.width);
  }

  const threshold = Math.max(0, input.thresholdWallPx);
  const sx = snapAxis([box.x, box.x + box.width / 2, box.x + box.width], xLines, threshold);
  const sy = snapAxis([box.y, box.y + box.height / 2, box.y + box.height], yLines, threshold);

  const dx = sx?.delta ?? 0;
  const dy = sy?.delta ?? 0;
  const guides: SnapGuide[] = [];
  if (sx) guides.push(...guidesFor('x', sx, [box.y + dy, box.y + dy + box.height]));
  if (sy) guides.push(...guidesFor('y', sy, [box.x + dx, box.x + dx + box.width]));

  return { x: Math.round(raw.x + dx), y: Math.round(raw.y + dy), guides };
}

export interface RotationSnapResult {
  drehung: number;
  snapped: boolean;
  snappedAngle?: number;
}

const MAGNET_ANGLES = [0, 45, 90, 135, 180, -180, -135, -90, -45];

const round1 = (deg: number) => {
  const n = Math.round(normalizeDrehung(deg) * 10) / 10;
  return Object.is(n, -0) ? 0 : n;
};

/** Rotation snapping: Shift = 15° steps, otherwise magnetic pull to 0/45/90/…° unless disabled (Alt). */
export function computeRotationSnap(
  rawDeg: number,
  opts: { shiftSnap: boolean; disabled: boolean; thresholdDeg?: number },
): RotationSnapResult {
  if (opts.shiftSnap) {
    const step = Math.round(rawDeg / 15) * 15;
    const drehung = round1(step);
    return { drehung, snapped: true, snappedAngle: drehung };
  }
  if (!opts.disabled) {
    const threshold = opts.thresholdDeg ?? 3.5;
    let best: number | null = null;
    let bestDist = Infinity;
    for (const a of MAGNET_ANGLES) {
      const dist = Math.abs(normalizeDrehung(rawDeg - a));
      if (dist <= threshold && dist < bestDist) {
        best = a;
        bestDist = dist;
      }
    }
    if (best !== null) {
      const drehung = round1(best);
      return { drehung, snapped: true, snappedAngle: Math.abs(drehung) === 180 ? 180 : drehung };
    }
  }
  return { drehung: round1(rawDeg), snapped: false };
}
