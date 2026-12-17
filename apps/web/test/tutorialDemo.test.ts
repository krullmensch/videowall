import { describe, expect, it } from 'vitest';
import { applyFullWallTemplate } from '../src/components/TimelineEditor';
import {
  TUTORIAL_DEMO_ASSET_ID,
  TUTORIAL_DEMO_FORM,
  TUTORIAL_DEMO_POSTER_URL,
  TUTORIAL_DEMO_VIDEO_URL,
  createTutorialDemoAsset,
  createTutorialDemoTimeline,
  isTutorialDemoAsset,
} from '../src/tutorial/demo';

describe('tutorial demo data', () => {
  it('exposes fixed ids and urls', () => {
    expect(TUTORIAL_DEMO_ASSET_ID).toBe('__tutorial_demo__');
    expect(TUTORIAL_DEMO_VIDEO_URL).toBe('/tutorial/werkschau.mp4');
    expect(TUTORIAL_DEMO_POSTER_URL).toBe('/tutorial/werkschau-poster.jpg');
    expect(isTutorialDemoAsset('__tutorial_demo__')).toBe(true);
    expect(isTutorialDemoAsset('x')).toBe(false);
    expect(isTutorialDemoAsset(null)).toBe(false);
    expect(isTutorialDemoAsset(undefined)).toBe(false);
  });

  it('sizes the asset to the wall canvas', () => {
    const a = createTutorialDemoAsset(99);
    expect(a).toMatchObject({ id: '__tutorial_demo__', typ: 'video', mimeType: 'video/mp4', breite: 3438, hoehe: 1920, dauer: 30 });
    expect(createTutorialDemoAsset(120).breite).toBe(3 * 1080 + 2 * 120);
  });

  it('builds a one-clip full-wall timeline', () => {
    const asset = createTutorialDemoAsset(99);
    const { timeline, clipId } = createTutorialDemoTimeline(asset);
    const ref = applyFullWallTemplate({ version: 1, clips: [] }, [asset], []);
    if (!ref.ok) throw new Error('template failed');
    expect(timeline.clips).toHaveLength(1);
    const clip = timeline.clips[0]!;
    expect(clip.id).toBe(clipId);
    expect(clip.assetId).toBe('__tutorial_demo__');
    expect(clip.start).toBe(0);
    expect(clip.dauer).toBe(30);
    expect(clip.bereich).toEqual(ref.timeline.clips[0]!.bereich);
  });

  it('has the demo form values', () => {
    expect(TUTORIAL_DEMO_FORM).toEqual({
      titel: 'Werkschau Gestaltung',
      einreicherName: 'Alex Beispiel',
      kontakt: '',
      abspielVon: '',
      abspielBis: '',
    });
  });
});
