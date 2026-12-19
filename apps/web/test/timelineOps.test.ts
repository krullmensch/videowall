import { describe, expect, it } from 'vitest';
import type { Asset, Clip, Timeline } from '@videowand/shared';
import {
  deleteClip,
  findInsertStart,
  hasClipConflict,
  moveClip,
  isPortraitAsset,
  placeAssets,
  resolveDrop,
  setVideoLoops,
  snapTime,
  trimImageClip,
  videoLoopCount,
} from '../src/lib/timelineOps';

const clip = (id: string, bereich: Clip['bereich'], start: number, dauer: number, extra: Partial<Clip> = {}): Clip => ({
  id,
  assetId: 'a',
  bereich,
  start,
  dauer,
  einpassung: 'füllen',
  ...extra,
});
const asset = (id: string, typ: Asset['typ'], dauer?: number, breite = 1920, hoehe = 1080): Asset => ({
  id,
  beitragId: 'b',
  originalName: id,
  typ,
  mimeType: typ === 'video' ? 'video/mp4' : 'image/jpeg',
  breite,
  hoehe,
  dauer,
  groesseBytes: 1,
  pfad: id,
  erstelltAm: '',
});
const tl = (...clips: Clip[]): Timeline => ({ version: 1, clips });

describe('timelineOps', () => {
  it('findInsertStart skips consecutive clips on the track', () => {
    expect(findInsertStart([clip('1', 1, 0, 5), clip('2', 1, 5, 3)], 1, 2, 2)).toBe(8);
  });
  it('findInsertStart is blocked by a wall clip', () => {
    expect(findInsertStart([clip('w', 'alle', 0, 4)], 2, 2, 1)).toBe(4);
  });
  it('resolveDrop snaps to the nearest free start within distance', () => {
    const clips = [clip('x', 1, 0, 5), clip('m', 1, 10, 3)];
    const moving = clip('m', 1, 10, 3);
    expect(resolveDrop(clips, moving, 4.2, 1, 2)).toBe(5);
    expect(resolveDrop(clips, moving, 4.2, 1, 0.5)).toBeNull();
  });
  it('snapTime snaps within tolerance only', () => {
    expect(snapTime(4.93, [5], 0.1)).toBe(5);
    expect(snapTime(4.8, [5], 0.1)).toBe(4.8);
  });
  it('placeAssets distributes images across tracks starting at target', () => {
    const imgs = [asset('i1', 'bild'), asset('i2', 'bild'), asset('i3', 'bild')];
    const { timeline, placedClipIds } = placeAssets(tl(), imgs, 2, 0);
    expect(timeline.clips.map((c) => c.bereich)).toEqual([2, 3, 1]);
    expect(timeline.clips.every((c) => c.start === 0 && c.dauer === 10)).toBe(true);
    expect(placedClipIds).toHaveLength(3);
  });
  it('placeAssets sync places a video on all three tracks at one start', () => {
    const { timeline } = placeAssets(tl(clip('o', 2, 0, 4)), [asset('v', 'video', 12.5)], 'sync', 0);
    expect(timeline.clips.slice(1).map((c) => c.bereich)).toEqual([1, 2, 3]);
    expect(timeline.clips.slice(1).every((c) => c.start === 4 && c.dauer === 12.5)).toBe(true);
  });
  it('trimImageClip stops at the next neighbour and enforces the minimum', () => {
    const t = tl(clip('i', 1, 0, 2), clip('n', 1, 3, 2));
    const grown = trimImageClip(t, 'i', 'end', 3.04);
    expect(grown.clips[0].dauer).toBe(3);
    const shrunk = trimImageClip(t, 'i', 'end', -5);
    expect(shrunk.clips[0].dauer).toBe(0.1);
  });
  it('videoLoopCount and setVideoLoops work on whole cycles', () => {
    const v = asset('v', 'video', 12.5);
    const c = clip('c', 1, 0, 17.5, { inPunkt: 0 });
    expect(videoLoopCount(c, v)).toBe(1.4);
    expect(setVideoLoops(tl(c), 'c', v, 3).clips[0].dauer).toBe(37.5);
    expect(videoLoopCount(clip('i', 1, 0, 10), asset('i', 'bild'))).toBeNull();
  });
  it('isPortraitAsset uses ratio >= 1.2', () => {
    expect(isPortraitAsset({ breite: 1080, hoehe: 1920 })).toBe(true);
    expect(isPortraitAsset({ breite: 3024, hoehe: 4032 })).toBe(true);
    expect(isPortraitAsset({ breite: 4032, hoehe: 3024 })).toBe(false);
  });

  it('findInsertStart returns a start that does not overlap after rounding', () => {
    const clips = [clip('a', 1, 0.1, 5.2)];
    const s = findInsertStart(clips, 1, 2, 0);
    expect(hasClipConflict(clip('n', 1, s, 2), clips)).toBe(false);
    expect(s).toBeCloseTo(5.3, 3);
  });
  it('trimImageClip end/start never overlap neighbours with non-integer times', () => {
    const e = tl(clip('i', 1, 0.1, 0.1), clip('n', 1, 0.3, 2));
    const grown = trimImageClip(e, 'i', 'end', 5);
    expect(hasClipConflict(grown.clips[0], grown.clips)).toBe(false);
    expect(grown.clips[0].dauer).toBeGreaterThan(0.19);
    const s = tl(clip('p', 1, 0, 0.3), clip('i', 1, 0.7, 1.3));
    const left = trimImageClip(s, 'i', 'start', 0);
    expect(hasClipConflict(left.clips[1], left.clips)).toBe(false);
    expect(left.clips[1].start).toBeCloseTo(0.3, 3);
    expect(left.clips[1].start + left.clips[1].dauer).toBeCloseTo(2, 2);
  });
  it('moveClip moves to a free start, and is unchanged when nothing is in reach', () => {
    const t = tl(clip('x', 1, 0, 5), clip('m', 2, 10, 3));
    expect(moveClip(t, 'm', 4.2, 1, 2).clips[1]).toMatchObject({ bereich: 1, start: 5 });
    expect(moveClip(t, 'm', 4.2, 1, 0.5)).toBe(t);
  });
  it('deleteClip removes the clip', () => {
    expect(deleteClip(tl(clip('a', 1, 0, 1), clip('b', 1, 1, 1)), 'a').clips.map((c) => c.id)).toEqual(['b']);
  });
  it('setVideoLoops refuses when growing would overlap and ignores NaN', () => {
    const v = asset('v', 'video', 12.5);
    const t = tl(clip('c', 1, 0, 12.5, { inPunkt: 0 }), clip('n', 1, 20, 2));
    expect(setVideoLoops(t, 'c', v, 2)).toBe(t);
    expect(setVideoLoops(t, 'c', v, NaN)).toBe(t);
  });
});
