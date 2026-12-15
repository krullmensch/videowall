import type { Clip, ClipEinpassung, ClipProjektion, Versatz } from './types.js';

export const MONITOR_WIDTH = 1080;
export const MONITOR_HEIGHT = 1920;
export const MONITOR_COUNT = 3;
export const DEFAULT_BEZEL_PX = 99;
export const DEFAULT_FPS = 30;
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MonitorRect extends Rect {
  monitor: 1 | 2 | 3;
}

export function canvasSize(bezelPx: number = DEFAULT_BEZEL_PX): Size {
  return {
    width: MONITOR_COUNT * MONITOR_WIDTH + (MONITOR_COUNT - 1) * bezelPx,
    height: MONITOR_HEIGHT,
  };
}

export function outputSize(): Size {
  return {
    width: MONITOR_COUNT * MONITOR_WIDTH,
    height: MONITOR_HEIGHT,
  };
}

export function monitorRects(bezelPx: number = DEFAULT_BEZEL_PX): MonitorRect[] {
  const step = MONITOR_WIDTH + bezelPx;
  return [
    { monitor: 1, x: 0, y: 0, width: MONITOR_WIDTH, height: MONITOR_HEIGHT },
    { monitor: 2, x: step, y: 0, width: MONITOR_WIDTH, height: MONITOR_HEIGHT },
    { monitor: 3, x: step * 2, y: 0, width: MONITOR_WIDTH, height: MONITOR_HEIGHT },
  ];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Computes the destination rectangle for placing `source` inside `target` with cover (`füllen`)
 * or contain (`einpassen`) semantics. For `füllen`, `versatz` in [-1, 1] shifts the cropped
 * region within the overhang (-1 = left/top edge aligned, 0 = centered, +1 = right/bottom aligned).
 */
export function computeFitRect(
  source: Size,
  target: Rect,
  einpassung: ClipEinpassung,
  versatz?: Versatz,
): Rect {
  if (source.width <= 0 || source.height <= 0 || target.width <= 0 || target.height <= 0) {
    return { ...target };
  }

  const scaleX = target.width / source.width;
  const scaleY = target.height / source.height;
  const scale = einpassung === 'füllen' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);

  const width = source.width * scale;
  const height = source.height * scale;

  if (einpassung === 'einpassen') {
    return {
      x: target.x + (target.width - width) / 2,
      y: target.y + (target.height - height) / 2,
      width,
      height,
    };
  }

  const vx = clamp(versatz?.x ?? 0, -1, 1);
  const vy = clamp(versatz?.y ?? 0, -1, 1);
  const overhangX = Math.max(0, width - target.width);
  const overhangY = Math.max(0, height - target.height);

  // vx = -1 -> shift 0 (left aligned); vx = 0 -> centered; vx = +1 -> right aligned
  const x = target.x - ((vx + 1) / 2) * overhangX;
  const y = target.y - ((vy + 1) / 2) * overhangY;

  return { x, y, width, height };
}

export interface ClipLayout {
  wallRect: Rect;
  clipRect: Rect;
  fitRect: Rect;
  /** Unrotated placement of the scaled media (after `versatz` and `verschiebung`). */
  destRect: Rect;
  /** Axis-aligned bounding box of `destRect` rotated by `drehung` around its center (equals `destRect` for 0°). */
  rotatedRect: Rect;
  /** Normalized rotation in degrees (clockwise, -180..180). */
  drehung: number;
  visibleRect: Rect | null;
  effectiveProjektion: ClipProjektion;
}

/** Normalizes an angle in degrees to the half-open range [-180, 180). Non-finite values become 0. */
export function normalizeDrehung(deg: number | undefined): number {
  if (deg === undefined || !Number.isFinite(deg)) return 0;
  const n = ((((deg + 180) % 360) + 360) % 360) - 180;
  return Object.is(n, -0) ? 0 : n;
}

/** Axis-aligned bounding box of `rect` rotated by `deg` (clockwise) around its center. */
export function rotatedBoundingRect(rect: Rect, deg: number): Rect {
  const d = normalizeDrehung(deg);
  if (d === 0) return { ...rect };
  const rad = (d * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const width = rect.width * cos + rect.height * sin;
  const height = rect.width * sin + rect.height * cos;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return { x: cx - width / 2, y: cy - height / 2, width, height };
}

/** True when wall point (px, py) lies inside `rect` rotated by `deg` around its center. */
export function pointInRotatedRect(px: number, py: number, rect: Rect, deg: number): boolean {
  const rad = (-normalizeDrehung(deg) * Math.PI) / 180;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const dx = px - cx;
  const dy = py - cy;
  const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
  return Math.abs(lx) <= rect.width / 2 && Math.abs(ly) <= rect.height / 2;
}

/**
 * Resolves the wall-aware placement and monitor-clipped visibility rectangle for a clip
 * so canvas preview and ffmpeg worker share identical geometry.
 */
export function resolveClipLayout(
  clip: Pick<Clip, 'bereich' | 'einpassung' | 'versatz' | 'projektion'> &
    Partial<Pick<Clip, 'verschiebung' | 'drehung'>>,
  source: Size,
  bezelPx: number = DEFAULT_BEZEL_PX,
): ClipLayout {
  const wall = canvasSize(bezelPx);
  const wallRect: Rect = { x: 0, y: 0, width: wall.width, height: wall.height };
  const rects = monitorRects(bezelPx);
  const mon = clip.bereich === 'alle' ? null : rects[clip.bereich - 1];
  const clipRect: Rect = mon ? { x: mon.x, y: mon.y, width: mon.width, height: mon.height } : wallRect;
  // Missing projektion defaults to 'monitor' so legacy timelines retain exact original framing.
  const effectiveProjektion: ClipProjektion =
    clip.bereich === 'alle' ? 'wand' : (clip.projektion ?? 'monitor');
  const fitRect = effectiveProjektion === 'wand' ? wallRect : clipRect;
  const fitted = computeFitRect(source, fitRect, clip.einpassung, clip.versatz);
  const dx = Number.isFinite(clip.verschiebung?.x) ? clip.verschiebung!.x : 0;
  const dy = Number.isFinite(clip.verschiebung?.y) ? clip.verschiebung!.y : 0;
  const destRect: Rect = dx === 0 && dy === 0 ? fitted : { ...fitted, x: fitted.x + dx, y: fitted.y + dy };
  const drehung = normalizeDrehung(clip.drehung);
  const rotatedRect = rotatedBoundingRect(destRect, drehung);

  const left = Math.max(clipRect.x, rotatedRect.x);
  const top = Math.max(clipRect.y, rotatedRect.y);
  const right = Math.min(clipRect.x + clipRect.width, rotatedRect.x + rotatedRect.width);
  const bottom = Math.min(clipRect.y + clipRect.height, rotatedRect.y + rotatedRect.height);
  const width = right - left;
  const height = bottom - top;

  return {
    wallRect,
    clipRect,
    fitRect,
    destRect,
    rotatedRect,
    drehung,
    visibleRect: width > 0 && height > 0 ? { x: left, y: top, width, height } : null,
    effectiveProjektion,
  };
}
