import type { ClipEinpassung, Versatz } from './types.js';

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
