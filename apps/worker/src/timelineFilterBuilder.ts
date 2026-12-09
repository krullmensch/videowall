import {
  canvasSize,
  computeFitRect,
  computeTimelineDuration,
  monitorRects,
  type Asset,
  type Clip,
  type DeviceBeitragRenderJob,
  type Rect,
} from '@videowand/shared';
import type { PresetFilterPlan } from './presets/types.js';

export interface BeitragFilterPlanResult {
  plan: PresetFilterPlan;
  durationSec: number;
}

function buildClipInput(clip: Clip, asset: Asset, path: string, fps: number): string[] {
  if (asset.typ === 'bild') {
    return ['-loop', '1', '-framerate', String(fps), '-t', clip.dauer.toFixed(3), '-i', path];
  }
  const inPunkt = Math.max(0, clip.inPunkt ?? 0);
  return ['-ss', inPunkt.toFixed(3), '-t', clip.dauer.toFixed(3), '-i', path];
}

function resolveTargetRect(clip: Clip, wall: { width: number; height: number }, rects: Rect[]): Rect {
  if (clip.bereich === 'alle') {
    return { x: 0, y: 0, width: wall.width, height: wall.height };
  }
  const rect = rects[clip.bereich - 1];
  if (!rect) {
    throw new Error(`Ungültiger Clip-Bereich "${String(clip.bereich)}" für Clip "${clip.id}".`);
  }
  return rect;
}

/**
 * Translates a `DeviceBeitragRenderJob` timeline into an ffmpeg `filter_complex` graph that composes
 * all clips onto the bezel-aware wall canvas and slices the final 3240×1920 monitor strip.
 */
export function buildBeitragFilterPlan(
  job: DeviceBeitragRenderJob,
  assetPaths: ReadonlyMap<string, string>,
): BeitragFilterPlanResult {
  const wall = canvasSize(job.bezelPx);
  const rects = monitorRects(job.bezelPx);
  const durationSec = Math.max(0.1, computeTimelineDuration(job.timeline));
  const clips = [...job.timeline.clips].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const assetsById = new Map(job.assets.map((asset) => [asset.id, asset]));

  const inputs: string[][] = [];
  const chains: string[] = [
    `color=c=black:s=${wall.width}x${wall.height}:r=${job.fps}:d=${durationSec.toFixed(3)},format=yuv420p[base0]`,
  ];

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i]!;
    const asset = assetsById.get(clip.assetId);
    if (!asset) {
      throw new Error(`Asset "${clip.assetId}" fehlt im Render-Job für Clip "${clip.id}".`);
    }
    const path = assetPaths.get(clip.assetId);
    if (!path) {
      throw new Error(`Lokaler Dateipfad für Asset "${clip.assetId}" (Clip "${clip.id}") fehlt.`);
    }

    inputs.push(buildClipInput(clip, asset, path, job.fps));

    const targetRect = resolveTargetRect(clip, wall, rects);
    const sourceSize = {
      width: asset.breite > 0 ? asset.breite : 1,
      height: asset.hoehe > 0 ? asset.hoehe : 1,
    };
    const dest = computeFitRect(sourceSize, targetRect, clip.einpassung, clip.versatz);
    const scaledW = Math.max(2, Math.round(dest.width));
    const scaledH = Math.max(2, Math.round(dest.height));

    // Convert clip to rgba right after scale so odd dimensions / crop offsets never trigger yuv420p alignment errors.
    const filters = [`[${i}:v]scale=${scaledW}:${scaledH}`, 'format=rgba'];
    let ox: number;
    let oy: number;
    if (clip.einpassung === 'füllen') {
      const cropW = Math.min(scaledW, targetRect.width);
      const cropH = Math.min(scaledH, targetRect.height);
      const cropX = Math.max(0, Math.min(scaledW - cropW, Math.round(targetRect.x - dest.x)));
      const cropY = Math.max(0, Math.min(scaledH - cropH, Math.round(targetRect.y - dest.y)));
      filters.push(`crop=${cropW}:${cropH}:${cropX}:${cropY}`);
      ox = targetRect.x;
      oy = targetRect.y;
    } else {
      ox = Math.round(dest.x);
      oy = Math.round(dest.y);
    }

    const start = Math.max(0, clip.start);
    const end = start + clip.dauer;
    const endOp = end >= durationSec ? 'lte' : 'lt';

    filters.push(`fps=${job.fps}`, `setsar=1`, `setpts=PTS-STARTPTS+${start.toFixed(3)}/TB[clip${i}]`);
    chains.push(filters.join(','));
    chains.push(
      `[base${i}][clip${i}]overlay=x=${ox}:y=${oy}:eof_action=pass:enable='gte(t,${start.toFixed(3)})*${endOp}(t,${end.toFixed(3)})'[base${i + 1}]`,
    );
  }

  const finalBase = `base${clips.length}`;
  if (job.bezelPx > 0) {
    chains.push(`[${finalBase}]split=3[m0][m1][m2]`);
    for (let k = 0; k < 3; k++) {
      const r = rects[k]!;
      chains.push(`[m${k}]crop=${r.width}:${r.height}:${r.x}:${r.y}[s${k}]`);
    }
    chains.push(`[s0][s1][s2]hstack=inputs=3,format=yuv420p[v]`);
  } else {
    chains.push(`[${finalBase}]format=yuv420p[v]`);
  }

  return {
    plan: { inputs, filterComplex: chains.join(';'), outputLabel: 'v' },
    durationSec,
  };
}
