import { canvasSize, type Asset, type Timeline } from '@videowand/shared';
import { applyFullWallTemplate } from '../components/TimelineEditor';

export const TUTORIAL_DEMO_ASSET_ID = '__tutorial_demo__';
export const TUTORIAL_DEMO_VIDEO_URL = '/tutorial/werkschau.mp4';
export const TUTORIAL_DEMO_POSTER_URL = '/tutorial/werkschau-poster.jpg';

const DEMO_DAUER = 30;

export function isTutorialDemoAsset(id: string | null | undefined): boolean {
  return id === TUTORIAL_DEMO_ASSET_ID;
}

export function createTutorialDemoAsset(bezelPx: number): Asset {
  const size = canvasSize(bezelPx);
  return {
    id: TUTORIAL_DEMO_ASSET_ID,
    beitragId: '',
    originalName: 'werkschau-beispiel.mp4',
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

export const TUTORIAL_DEMO_FORM = {
  titel: 'Werkschau Gestaltung',
  einreicherName: 'Alex Beispiel',
  kontakt: '',
  abspielVon: '',
  abspielBis: '',
};
