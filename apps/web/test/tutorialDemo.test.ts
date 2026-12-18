import { describe, expect, it } from 'vitest';
import { applyFullWallTemplate } from '../src/components/TimelineEditor';
import { scenesToTimeline } from '../src/lib/mobileScenes';
import {
  MOBILE_TUTORIAL_EMPTY_SCENE_ID,
  MOBILE_TUTORIAL_FULL_SCENE_ID,
  TUTORIAL_DEMO_ASSET_ID,
  TUTORIAL_DEMO_FORM,
  TUTORIAL_DEMO_POSTER_URL,
  TUTORIAL_DEMO_VIDEO_URL,
  createMobileTutorialDemo,
  createTutorialDemoAsset,
  createTutorialDemoTimeline,
  isTutorialDemoAsset,
} from '../src/tutorial/demo';
import { MOBILE_TUTORIAL_STEPS } from '../src/tutorial/steps';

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
      titel: 'Beispiel Clip',
      einreicherName: 'Alex Beispiel',
      kontakt: '',
      abspielVon: '',
      abspielBis: '',
    });
  });

  it('builds the mobile tutorial demo (empty scene + full wall)', () => {
    const demo = createMobileTutorialDemo(99);
    expect(demo.asset.id).toBe('__tutorial_demo__');
    expect(demo.emptyScenes).toHaveLength(1);
    const empty = demo.emptyScenes[0]!;
    expect(empty).toMatchObject({ id: MOBILE_TUTORIAL_EMPTY_SCENE_ID, mode: 'monitors', clips: {} });
    expect(Object.keys((empty as { clips: Record<string, unknown> }).clips)).toHaveLength(0);
    expect(demo.fullWallScenes).toHaveLength(1);
    const full = demo.fullWallScenes[0]!;
    expect(full.mode).toBe('alle');
    if (full.mode !== 'alle') throw new Error('expected alle scene');
    expect(full).toMatchObject({ id: MOBILE_TUTORIAL_FULL_SCENE_ID, dauer: 30 });
    expect(full.clip).toMatchObject({ assetId: '__tutorial_demo__', start: 0, dauer: 30 });
    expect(full.clip!.id).toBe(demo.clipId);
    expect(demo.fullWallTotalDuration).toBe(30);
    expect(scenesToTimeline(demo.fullWallScenes)).toEqual(demo.fullWallTimeline);
  });

  it('defines five unique mobile tutorial steps', () => {
    expect(MOBILE_TUTORIAL_STEPS).toHaveLength(5);
    const ids = MOBILE_TUTORIAL_STEPS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(['mobile-medien', 'mobile-wand', 'mobile-szenen', 'mobile-werkzeuge', 'mobile-weiter']);
    for (const step of MOBILE_TUTORIAL_STEPS) {
      expect(step.title.length).toBeGreaterThan(0);
      expect(step.body.length).toBeGreaterThan(0);
    }
    expect(MOBILE_TUTORIAL_STEPS[2]!.fallbackId).toBe('mobile-wand');
  });
});
