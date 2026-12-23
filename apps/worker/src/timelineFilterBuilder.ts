import { closeSync, openSync, readSync } from 'node:fs';
import {
  canvasSize,
  computeTimelineDuration,
  computeVideoLoopSegments,
  isVideoClipLooped,
  monitorRects,
  readJpegExifOrientation,
  resolveClipLayout,
  type Asset,
  type Clip,
  type DeviceBeitragRenderJob,
} from '@videowand/shared';
import type { PresetFilterPlan } from './presets/types.js';

export interface BeitragFilterPlanResult {
  plan: PresetFilterPlan;
  durationSec: number;
}

const ORIENTATION_FILTERS: Record<number, string> = {
  2: 'hflip',
  3: 'hflip,vflip',
  4: 'vflip',
  5: 'transpose=0',
  6: 'transpose=1',
  7: 'transpose=3',
  8: 'transpose=2',
};

/** EXIF orientation of a JPEG still (1 for everything else / unreadable); reads only the file header. */
function stillOrientation(asset: Asset, path: string): number {
  if (asset.typ !== 'bild') return 1;
  if (asset.mimeType !== 'image/jpeg' && !/\.jpe?g$/i.test(path)) return 1;
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(128 * 1024);
    const len = readSync(fd, buf, 0, buf.length, 0);
    return readJpegExifOrientation(buf.subarray(0, len));
  } catch {
    return 1;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function isGif(asset: Asset, path: string): boolean {
  return asset.mimeType === 'image/gif' || /\.gif$/i.test(path) || /\.gif$/i.test(asset.originalName);
}

function buildClipInput(clip: Clip, asset: Asset, path: string, fps: number, orientation: number): string[] {
  if (asset.typ === 'bild') {
    // Autorotate is pinned off (`-noautorotate`: `-autorotate 0` would swallow "0" as an output file); the orientation is applied explicitly in the filter chain instead.
    const rotate = orientation > 1 ? ['-noautorotate'] : [];
    if (isGif(asset, path)) {
      // The gif demuxer has no `-loop`/`-framerate`. `-stream_loop` repeats static, animated and play-once GIFs
      // alike and, unlike `-ignore_loop`, also accepts another image format that merely carries a .gif name.
      return [...rotate, '-stream_loop', '-1', '-t', clip.dauer.toFixed(3), '-i', path];
    }
    return [...rotate, '-loop', '1', '-framerate', String(fps), '-t', clip.dauer.toFixed(3), '-i', path];
  }
  const inPunkt = Math.max(0, clip.inPunkt ?? 0);
  return ['-ss', inPunkt.toFixed(3), '-t', clip.dauer.toFixed(3), '-i', path];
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

  let inputIdx = 0;
  let stageIdx = 0;

  for (const clip of clips) {
    const asset = assetsById.get(clip.assetId);
    if (!asset) {
      throw new Error(`Asset "${clip.assetId}" fehlt im Render-Job für Clip "${clip.id}".`);
    }
    const path = assetPaths.get(clip.assetId);
    if (!path) {
      throw new Error(`Lokaler Dateipfad für Asset "${clip.assetId}" (Clip "${clip.id}") fehlt.`);
    }

    const sourceSize = {
      width: asset.breite > 0 ? asset.breite : 1,
      height: asset.hoehe > 0 ? asset.hoehe : 1,
    };
    const layout = resolveClipLayout(clip, sourceSize, job.bezelPx);
    const scaledW = Math.max(2, Math.round(layout.destRect.width));
    const scaledH = Math.max(2, Math.round(layout.destRect.height));
    // Rotation (clockwise degrees, same as canvas ctx.rotate) turns the scaled frame around its center
    // into an integer bounding box; crop/overlay math then works on that box instead of the scaled frame.
    const rotated = layout.drehung !== 0;
    const rad = (layout.drehung * Math.PI) / 180;
    const boxW = rotated
      ? Math.max(2, Math.round(Math.abs(scaledW * Math.cos(rad)) + Math.abs(scaledH * Math.sin(rad))))
      : scaledW;
    const boxH = rotated
      ? Math.max(2, Math.round(Math.abs(scaledW * Math.sin(rad)) + Math.abs(scaledH * Math.cos(rad))))
      : scaledH;
    const destLeft = rotated
      ? Math.round(layout.destRect.x + layout.destRect.width / 2 - boxW / 2)
      : Math.round(layout.destRect.x);
    const destTop = rotated
      ? Math.round(layout.destRect.y + layout.destRect.height / 2 - boxH / 2)
      : Math.round(layout.destRect.y);

    const ox = Math.max(layout.clipRect.x, destLeft);
    const oy = Math.max(layout.clipRect.y, destTop);
    const visRight = Math.min(layout.clipRect.x + layout.clipRect.width, destLeft + boxW);
    const visBottom = Math.min(layout.clipRect.y + layout.clipRect.height, destTop + boxH);
    const visW = visRight - ox;
    const visH = visBottom - oy;
    if (visW <= 0 || visH <= 0) {
      // Clip lies completely outside the selected monitor; omit input & filter so ffmpeg never receives crop=0.
      continue;
    }

    const inPunkt = Math.max(0, clip.inPunkt ?? 0);
    let sourceLabel: string;
    let clipPrefixFilters: string[] = [];
    const orientation = stillOrientation(asset, path);

    if (asset.typ === 'video' && isVideoClipLooped(clip, asset)) {
      if (inPunkt <= 0.001) {
        inputs.push(['-stream_loop', '-1', '-t', clip.dauer.toFixed(3), '-i', path]);
        sourceLabel = `[${inputIdx}:v]`;
        inputIdx += 1;
      } else {
        const segments = computeVideoLoopSegments(clip, asset);
        const segLabels: string[] = [];
        for (const seg of segments) {
          inputs.push(['-ss', inPunkt.toFixed(3), '-t', seg.durationSec.toFixed(3), '-i', path]);
          const segLabel = `[loop_${stageIdx}_${seg.index}]`;
          clipPrefixFilters.push(`[${inputIdx}:v]fps=${job.fps},setpts=PTS-STARTPTS${segLabel}`);
          segLabels.push(segLabel);
          inputIdx += 1;
        }
        sourceLabel = `[loopsrc_${stageIdx}]`;
        clipPrefixFilters.push(`${segLabels.join('')}concat=n=${segments.length}:v=1:a=0${sourceLabel}`);
      }
    } else {
      inputs.push(buildClipInput(clip, asset, path, job.fps, orientation));
      sourceLabel = `[${inputIdx}:v]`;
      inputIdx += 1;
    }

    const cropX = ox - destLeft;
    const cropY = oy - destTop;
    // Convert clip to rgba right after scale so odd dimensions / crop offsets never trigger yuv420p alignment errors.
    const orientFilter = ORIENTATION_FILTERS[orientation];
    const filters = [
      `${sourceLabel}${orientFilter ? `${orientFilter},` : ''}scale=${scaledW}:${scaledH}`,
      'format=rgba',
    ];
    if (rotated) {
      // Transparent fill so the uncovered corners show the layers below (black wall background by default).
      filters.push(`rotate=a=${rad.toFixed(6)}:ow=${boxW}:oh=${boxH}:c=black@0`);
    }
    if (cropX > 0 || cropY > 0 || visW < boxW || visH < boxH) {
      filters.push(`crop=${visW}:${visH}:${cropX}:${cropY}`);
    }

    const start = Math.max(0, clip.start);
    const end = start + clip.dauer;
    const endOp = end >= durationSec ? 'lte' : 'lt';

    filters.push(`fps=${job.fps}`, `setsar=1`, `setpts=PTS-STARTPTS+${start.toFixed(3)}/TB[clip${stageIdx}]`);
    chains.push(...clipPrefixFilters, filters.join(','));
    chains.push(
      `[base${stageIdx}][clip${stageIdx}]overlay=x=${ox}:y=${oy}:eof_action=repeat:enable='gte(t,${start.toFixed(3)})*${endOp}(t,${end.toFixed(3)})'[base${stageIdx + 1}]`,
    );

    stageIdx += 1;
  }

  const finalBase = `base${stageIdx}`;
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
