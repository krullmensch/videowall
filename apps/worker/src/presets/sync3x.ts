import { sourceInput, COVER_MONITOR } from './shared.js';
import type { StoryRenderPreset } from './types.js';

/** The same story, frame-accurate, on all three monitors. */
export const sync3xPreset: StoryRenderPreset = {
  id: 'sync_3x',
  async buildFilterComplex(ctx) {
    const filterComplex =
      `[0:v]fps=${ctx.job.fps},${COVER_MONITOR},split=3[a][b][c];` +
      `[a][b][c]hstack=inputs=3,format=yuv420p[v]`;
    return { inputs: [sourceInput(ctx)], filterComplex, outputLabel: 'v' };
  },
};
