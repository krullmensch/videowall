import type { DeviceInstagramStoryRenderJob, StoryPresetId } from '@videowand/shared';

export interface PresetBuildContext {
  job: DeviceInstagramStoryRenderJob;
  /** Local path of the downloaded story source (video or image). */
  sourcePath: string;
  /** ffprobe duration of the source; `null` for still images. */
  sourceDurationSec: number | null;
  /** Whole-number repeats of a video source (1 for images). */
  loops: number;
  /** Total length of the rendered output in seconds. */
  durationSec: number;
  /** Scratch directory the preset may write helper files (e.g. the QR PNG) into. */
  workDir: string;
}

export interface PresetFilterPlan {
  /** Complete `ffmpeg` argument groups, one per input (e.g. `['-stream_loop','2','-i','src.mp4']`). */
  inputs: string[][];
  filterComplex: string;
  /** Label of the final 3240×1920 video stream inside `filterComplex` (e.g. `v`). */
  outputLabel: string;
}

export interface StoryRenderPreset {
  id: StoryPresetId;
  buildFilterComplex(ctx: PresetBuildContext): Promise<PresetFilterPlan>;
}
