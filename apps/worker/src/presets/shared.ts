import { MONITOR_HEIGHT, MONITOR_WIDTH } from '@videowand/shared';
import type { PresetBuildContext } from './types.js';

/**
 * The story source as ffmpeg input: looped video or a still image shown for `durationSec`.
 * Decided by `sourceKind` only: `music_thumbnail_fallback` stories have mediaType VIDEO but a JPEG source.
 */
export function sourceInput(ctx: PresetBuildContext): string[] {
  if (ctx.job.sourceKind === 'video') {
    return ctx.loops > 1 ? ['-stream_loop', String(ctx.loops - 1), '-i', ctx.sourcePath] : ['-i', ctx.sourcePath];
  }
  return ['-loop', '1', '-framerate', String(ctx.job.fps), '-t', ctx.durationSec.toFixed(3), '-i', ctx.sourcePath];
}

/** `cover` fit of the source into one monitor (1080×1920). */
export const COVER_MONITOR = `scale=${MONITOR_WIDTH}:${MONITOR_HEIGHT}:force_original_aspect_ratio=increase,crop=${MONITOR_WIDTH}:${MONITOR_HEIGHT},setsar=1`;
