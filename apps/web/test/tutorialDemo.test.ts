import { createFullWallClip } from '@videowand/shared';
import { describe, expect, it } from 'vitest';
import {
  TUTORIAL_DEMO_ASSET_ID,
  TUTORIAL_DEMO_FORM,
  TUTORIAL_DEMO_POSTER_URL,
  TUTORIAL_DEMO_VIDEO_URL,
  createMobileTutorialDemo,
  createTutorialDemoAsset,
  createTutorialDemoTimeline,
  isTutorialDemoAsset,
} from '../src/tutorial/demo';
import { MOBILE_TUTORIAL_STEPS, TUTORIAL_STEPS } from '../src/tutorial/steps';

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
    const ref = createFullWallClip(asset, 0);
    expect(timeline.clips).toHaveLength(1);
    const clip = timeline.clips[0]!;
    expect(clip.id).toBe(clipId);
    expect(clip.assetId).toBe('__tutorial_demo__');
    expect(clip.start).toBe(0);
    expect(clip.dauer).toBe(30);
    expect(clip.bereich).toEqual(ref.bereich);
  });

  it('explains the area choice in the timeline step', () => {
    expect(TUTORIAL_STEPS.find((s) => s.id === 'timeline')!.body).toBe(
      'In der Timeline bestimmst du, wann und wie lange etwas läuft. Darüber wählst du, ob ein Clip auf Monitor 1, 2, 3 oder auf allen erscheint.',
    );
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

  it('builds the mobile tutorial demo (one full-wall clip)', () => {
    const demo = createMobileTutorialDemo(99);
    expect(demo.asset.id).toBe('__tutorial_demo__');
    expect(demo.fullWallTimeline.clips).toHaveLength(1);
    expect(demo.fullWallTimeline.clips[0]).toMatchObject({
      id: demo.clipId,
      assetId: '__tutorial_demo__',
      bereich: 'alle',
      projektion: 'wand',
      start: 0,
      dauer: 30,
    });
    expect(demo.fullWallTotalDuration).toBe(30);
  });

  it('defines five unique mobile tutorial steps', () => {
    expect(MOBILE_TUTORIAL_STEPS).toHaveLength(5);
    const ids = MOBILE_TUTORIAL_STEPS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(['mobile-medien', 'mobile-wand', 'mobile-clips', 'mobile-werkzeuge', 'mobile-weiter']);
    expect(MOBILE_TUTORIAL_STEPS[2]).toMatchObject({
      id: 'mobile-clips',
      title: 'Vorschau & Clips',
    });
    expect(MOBILE_TUTORIAL_STEPS[2]!.body).toBe(
      'Hier startest und spulst du die Vorschau. Spuren 1, 2 und 3 zeigen, was auf welchem Bildschirm läuft. Tippe einen Clip an, um ihn zu verschieben, zu kürzen oder mit ✕ zu löschen.',
    );
    for (const step of MOBILE_TUTORIAL_STEPS) {
      expect(step.title.length).toBeGreaterThan(0);
      expect(step.body.length).toBeGreaterThan(0);
    }
    expect(MOBILE_TUTORIAL_STEPS[2]!.fallbackId).toBe('mobile-wand');
  });
});
