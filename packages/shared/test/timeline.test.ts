import { describe, expect, it } from 'vitest';
import {
  DEFAULT_IMAGE_DURATION_SECONDS,
  clipsOverlap,
  computeTimelineDuration,
  computeVideoLoopSegments,
  createFullWallClip,
  createThreeMonitorClips,
  defaultProjektionForAsset,
  isVideoClipLooped,
  resolveVideoSourceTime,
  validateTimeline,
  videoLoopCycleDuration,
} from '../src/timeline.js';
import type { Asset, Timeline } from '../src/types.js';

const imgA: Pick<Asset, 'id' | 'typ' | 'dauer'> = { id: 'img-a', typ: 'bild' };
const imgB: Pick<Asset, 'id' | 'typ' | 'dauer'> = { id: 'img-b', typ: 'bild' };
const vidA: Pick<Asset, 'id' | 'typ' | 'dauer'> = { id: 'vid-a', typ: 'video', dauer: 12.5 };

describe('clipsOverlap', () => {
  it('detects overlaps on the same track and across "alle" + monitor tracks', () => {
    expect(
      clipsOverlap({ bereich: 1, start: 0, dauer: 10 }, { bereich: 1, start: 5, dauer: 10 }),
    ).toBe(true);
    expect(
      clipsOverlap({ bereich: 'alle', start: 0, dauer: 10 }, { bereich: 2, start: 9.9, dauer: 5 }),
    ).toBe(true);
    expect(
      clipsOverlap({ bereich: 3, start: 5, dauer: 5 }, { bereich: 'alle', start: 0, dauer: 10 }),
    ).toBe(true);
  });

  it('treats float noise at a shared edge as touching, but not a 1 ms overlap', () => {
    // 0.1 + 1.1 === 1.2000000000000002
    const a = { bereich: 1 as const, start: 0.1, dauer: 1.1 };
    expect(clipsOverlap(a, { bereich: 1, start: 1.2, dauer: 1 })).toBe(false);
    expect(clipsOverlap({ bereich: 1, start: 1.2, dauer: 1 }, a)).toBe(false);
    expect(clipsOverlap(a, { bereich: 1, start: 1.199, dauer: 1 })).toBe(true);
    expect(clipsOverlap({ bereich: 1, start: 1.199, dauer: 1 }, a)).toBe(true);
  });

  it('allows back-to-back clips and different individual monitors simultaneously', () => {
    expect(
      clipsOverlap({ bereich: 1, start: 0, dauer: 10 }, { bereich: 1, start: 10, dauer: 5 }),
    ).toBe(false);
    expect(
      clipsOverlap({ bereich: 1, start: 0, dauer: 10 }, { bereich: 3, start: 0, dauer: 10 }),
    ).toBe(false);
  });
});

describe('validateTimeline', () => {
  it('accepts a valid multi-monitor + full-wall timeline', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [
        { id: 'c1', assetId: 'img-a', bereich: 1, start: 0, dauer: 10, einpassung: 'füllen' },
        { id: 'c2', assetId: 'vid-a', bereich: 2, start: 0, dauer: 10, inPunkt: 2, einpassung: 'einpassen' },
        { id: 'c3', assetId: 'img-b', bereich: 'alle', start: 10, dauer: 30, einpassung: 'füllen' },
      ],
    };
    const result = validateTimeline(timeline, [imgA, imgB, vidA]);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(computeTimelineDuration(timeline)).toBe(40);
  });

  it('rejects overlap between "alle" and a monitor track', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [
        { id: 'c1', assetId: 'img-a', bereich: 'alle', start: 0, dauer: 10, einpassung: 'füllen' },
        { id: 'c2', assetId: 'img-b', bereich: 1, start: 5, dauer: 5, einpassung: 'füllen' },
      ],
    };
    const result = validateTimeline(timeline, [imgA, imgB]);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.code === 'overlap')).toBe(true);
  });

  it('rejects unknown asset, invalid duration, invalid inPunkt and allows looped video duration', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [
        { id: 'c1', assetId: 'missing', bereich: 1, start: 0, dauer: 5, einpassung: 'füllen' },
        { id: 'c2', assetId: 'img-a', bereich: 2, start: 0, dauer: 0, einpassung: 'füllen' },
        { id: 'c3', assetId: 'vid-a', bereich: 3, start: 0, dauer: 10, inPunkt: 12.5, einpassung: 'füllen' },
      ],
    };
    const result = validateTimeline(timeline, [imgA, vidA]);
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining(['unknown_asset', 'invalid_duration', 'invalid_in_punkt']),
    );

    const looped: Timeline = {
      version: 1,
      clips: [
        { id: 'c-loop', assetId: 'vid-a', bereich: 1, start: 0, dauer: 30, inPunkt: 2.5, einpassung: 'füllen' },
      ],
    };
    expect(validateTimeline(looped, [vidA]).valid).toBe(true);
  });
});

describe('video loop helpers', () => {
  it('computes cycle duration, looped state and wrapped source timestamps', () => {
    expect(videoLoopCycleDuration({ inPunkt: 0 }, imgA)).toBeNull();
    expect(videoLoopCycleDuration({ inPunkt: 2.5 }, vidA)).toBe(10);
    expect(videoLoopCycleDuration({ inPunkt: 12.48 }, vidA)).toBeNull();

    expect(isVideoClipLooped({ dauer: 12.5, inPunkt: 0 }, vidA)).toBe(false);
    expect(isVideoClipLooped({ dauer: 12.54, inPunkt: 0 }, vidA)).toBe(false);
    expect(isVideoClipLooped({ dauer: 20, inPunkt: 0 }, vidA)).toBe(true);
    expect(isVideoClipLooped({ dauer: 11, inPunkt: 2.5 }, vidA)).toBe(true);
    expect(isVideoClipLooped({ dauer: 60 }, imgA)).toBe(false);

    expect(resolveVideoSourceTime({ inPunkt: 0 }, vidA, 14.5)).toBeCloseTo(2.0, 5);
    expect(resolveVideoSourceTime({ inPunkt: 2.5 }, vidA, 13.0)).toBeCloseTo(5.5, 5);
    expect(resolveVideoSourceTime({ inPunkt: 0 }, imgA, 7)).toBe(7);
  });

  it('slices looped video clips into DAW segments without phantom remainder slivers', () => {
    expect(computeVideoLoopSegments({ dauer: 10, inPunkt: 0 }, vidA)).toEqual([
      { index: 0, offsetSec: 0, durationSec: 10, isLoop: false },
    ]);
    expect(computeVideoLoopSegments({ dauer: 25, inPunkt: 0 }, vidA)).toEqual([
      { index: 0, offsetSec: 0, durationSec: 12.5, isLoop: false },
      { index: 1, offsetSec: 12.5, durationSec: 12.5, isLoop: true },
    ]);
    expect(computeVideoLoopSegments({ dauer: 23, inPunkt: 2.5 }, vidA)).toEqual([
      { index: 0, offsetSec: 0, durationSec: 10, isLoop: false },
      { index: 1, offsetSec: 10, durationSec: 10, isLoop: true },
      { index: 2, offsetSec: 20, durationSec: 3, isLoop: true },
    ]);
    // Tiny floating remainder within tolerance absorbs into previous segment
    expect(computeVideoLoopSegments({ dauer: 25.03, inPunkt: 0 }, vidA)).toEqual([
      { index: 0, offsetSec: 0, durationSec: 12.5, isLoop: false },
      { index: 1, offsetSec: 12.5, durationSec: 12.53, isLoop: true },
    ]);
    expect(computeVideoLoopSegments({ dauer: 60 }, imgA)).toEqual([
      { index: 0, offsetSec: 0, durationSec: 60, isLoop: false },
    ]);
  });
});

describe('quick actions', () => {
  it('createFullWallClip defaults to 15s for images and source duration for videos', () => {
    const cImg = createFullWallClip(imgA);
    expect(cImg.bereich).toBe('alle');
    expect(cImg.einpassung).toBe('füllen');
    expect(DEFAULT_IMAGE_DURATION_SECONDS).toBe(15);
    expect(cImg.dauer).toBe(DEFAULT_IMAGE_DURATION_SECONDS);

    const cVid = createFullWallClip(vidA, 15);
    expect(cVid.start).toBe(15);
    expect(cVid.dauer).toBe(12.5);
  });

  it('createThreeMonitorClips assigns monitors 1..3 with common minimum duration and monitor projection', () => {
    const clips = createThreeMonitorClips([imgA, vidA, imgB], 5);
    expect(clips).toHaveLength(3);
    expect(clips.map((c) => c.bereich)).toEqual([1, 2, 3]);
    expect(clips.every((c) => c.start === 5 && c.dauer === 12.5 && c.projektion === 'monitor')).toBe(true);
  });

  it('validates projektion and defaults to monitor on single tracks, wand on the whole wall', () => {
    expect(defaultProjektionForAsset({ breite: 1920, hoehe: 1080 }, 1)).toBe('monitor');
    expect(defaultProjektionForAsset({ breite: 1080, hoehe: 1920 }, 1)).toBe('monitor');
    expect(defaultProjektionForAsset({ breite: 1920, hoehe: 1080 }, 'alle')).toBe('wand');
    expect(defaultProjektionForAsset({ breite: 1080, hoehe: 1920 }, 'alle')).toBe('wand');

    const bad = {
      version: 1 as const,
      clips: [
        {
          id: 'c1',
          assetId: 'img-a',
          bereich: 1 as const,
          projektion: 'invalid' as 'wand',
          start: 0,
          dauer: 5,
          einpassung: 'füllen' as const,
        },
      ],
    };
    const res = validateTimeline(bad, [imgA]);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.code === 'invalid_projektion')).toBe(true);
  });
});

describe('free placement fields', () => {
  const base = { id: 'c1', assetId: 'img-a', bereich: 1 as const, start: 0, dauer: 5, einpassung: 'füllen' as const };

  it('accepts legacy clips without verschiebung/drehung and valid new values', () => {
    expect(validateTimeline({ version: 1, clips: [base] }, [imgA]).valid).toBe(true);
    const placed: Timeline = {
      version: 1,
      clips: [{ ...base, verschiebung: { x: -250.5, y: 120 }, drehung: -180 }],
    };
    expect(validateTimeline(placed, [imgA]).valid).toBe(true);
    expect(validateTimeline({ version: 1, clips: [{ ...base, drehung: 180 }] }, [imgA]).valid).toBe(true);
  });

  it('rejects out-of-range or non-finite drehung and verschiebung', () => {
    for (const drehung of [181, -200, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = validateTimeline({ version: 1, clips: [{ ...base, drehung }] }, [imgA]);
      expect(res.errors.map((e) => e.code)).toContain('invalid_drehung');
    }
    const badShift = validateTimeline(
      { version: 1, clips: [{ ...base, verschiebung: { x: 20000, y: 0 } }] },
      [imgA],
    );
    expect(badShift.errors.map((e) => e.code)).toContain('invalid_verschiebung');
    const nanShift = validateTimeline(
      { version: 1, clips: [{ ...base, verschiebung: { x: Number.NaN, y: 0 } }] },
      [imgA],
    );
    expect(nanShift.errors.map((e) => e.code)).toContain('invalid_verschiebung');
  });
});
