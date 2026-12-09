import type { StoryPresetId } from '@videowand/shared';
import { centerBlurQrPreset } from './centerBlurQr.js';
import { sync3xPreset } from './sync3x.js';
import type { StoryRenderPreset } from './types.js';

export type { PresetBuildContext, PresetFilterPlan, StoryRenderPreset } from './types.js';

/** New story presets plug in here (plus the id in `@videowand/shared`). */
export const STORY_RENDER_PRESETS: ReadonlyMap<StoryPresetId, StoryRenderPreset> = new Map<StoryPresetId, StoryRenderPreset>([
  [sync3xPreset.id, sync3xPreset],
  [centerBlurQrPreset.id, centerBlurQrPreset],
]);
