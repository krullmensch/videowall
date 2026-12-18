import { canvasSize, type Asset, type Timeline } from '@videowand/shared';
import { applyFullWallTemplate } from '../components/TimelineEditor';
import { DEFAULT_MOBILE_IMAGE_DURATION, type MobileScene } from '../lib/mobileScenes';

import { TUTORIAL_DEMO_ASSET_ID } from './demoIds';

export {
  TUTORIAL_DEMO_ASSET_ID,
  TUTORIAL_DEMO_VIDEO_URL,
  TUTORIAL_DEMO_POSTER_URL,
  isTutorialDemoAsset,
} from './demoIds';

const DEMO_DAUER = 30;

export function createTutorialDemoAsset(bezelPx: number): Asset {
  const size = canvasSize(bezelPx);
  return {
    id: TUTORIAL_DEMO_ASSET_ID,
    beitragId: '',
    originalName: 'beispiel-clip.mp4',
    typ: 'video',
    mimeType: 'video/mp4',
    breite: size.width,
    hoehe: size.height,
    dauer: DEMO_DAUER,
    groesseBytes: 0,
    pfad: '',
    erstelltAm: '2026-01-01T00:00:00.000Z',
  };
}

export function createTutorialDemoTimeline(asset: Asset): { timeline: Timeline; clipId: string } {
  const result = applyFullWallTemplate({ version: 1, clips: [] }, [asset], []);
  if (!result.ok) throw new Error('Tutorial-Demo-Timeline konnte nicht erzeugt werden.');
  const timeline: Timeline = {
    ...result.timeline,
    clips: result.timeline.clips.map((c) => ({ ...c, dauer: DEMO_DAUER })),
  };
  return { timeline, clipId: result.selectedClipId };
}

export const MOBILE_TUTORIAL_EMPTY_SCENE_ID = '__tutorial_scene_empty__';
export const MOBILE_TUTORIAL_FULL_SCENE_ID = '__tutorial_scene_full__';

export interface MobileTutorialDemo {
  asset: Asset;
  clipId: string;
  emptyScenes: MobileScene[];
  fullWallScenes: MobileScene[];
  fullWallTimeline: Timeline;
  fullWallTotalDuration: number;
}

export function createMobileTutorialDemo(bezelPx: number): MobileTutorialDemo {
  const asset = createTutorialDemoAsset(bezelPx);
  const { timeline, clipId } = createTutorialDemoTimeline(asset);
  // `scenesToTimeline` normalisiert Wand-Clips auf `projektion: 'wand'`; Timeline entsprechend ausrichten.
  const fullWallTimeline: Timeline = {
    ...timeline,
    clips: timeline.clips.map((c) => (c.bereich === 'alle' ? { ...c, projektion: 'wand' as const } : c)),
  };
  const fullClip = fullWallTimeline.clips[0];
  if (!fullClip) throw new Error('Tutorial-Demo-Clip konnte nicht erzeugt werden.');
  const emptyScenes: MobileScene[] = [
    { id: MOBILE_TUTORIAL_EMPTY_SCENE_ID, mode: 'monitors', clips: {}, dauer: DEFAULT_MOBILE_IMAGE_DURATION },
  ];
  const fullWallScenes: MobileScene[] = [
    { id: MOBILE_TUTORIAL_FULL_SCENE_ID, mode: 'alle', clip: fullClip, dauer: DEMO_DAUER },
  ];
  return { asset, clipId, emptyScenes, fullWallScenes, fullWallTimeline, fullWallTotalDuration: DEMO_DAUER };
}

export const TUTORIAL_DEMO_FORM = {
  titel: 'Beispiel Clip',
  einreicherName: 'Alex Beispiel',
  kontakt: '',
  abspielVon: '',
  abspielBis: '',
};
