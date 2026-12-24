import { describe, expect, it } from 'vitest';
import { validateTimeline, type Asset, type Clip, type Timeline } from '@videowand/shared';
import { collectSnapPoints, FIXED_SNAP_POINTS,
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
  applyPanDelta,
  computeClipPanOverhang,
  stepRotation90,
  replaceWithSync,
  switchClipBereich,
  updateClip,
  arrangeOnMonitors,
  convertToFullWall,
  deleteClips,
  insertAssets,
  insertThreeMonitors,
  moveClips,
  setClipsBereich,
  snapDelta,
  collapseSyncGroup,
  isPortraitOnWallCropped,
  lengthEditClipIds,
  MOBILE_IMAGE_DURATION,
  placeSmartBatchAsset,
  batchCursor,
  reconcileSmartBatchState,
  setVideoInPunkt,
  setVideoInPunktTogether,
  shortenVideoTo,
  smartPlaceAssets,
  trimClip,
  trimClipsTogether,
  trimVideoClip,
  type SmartBatchState,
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
  it('findInsertStart leaves no 1 ms gap behind a float end (0.1 + 1.1)', () => {
    expect(findInsertStart([clip('a', 1, 0.1, 1.1)], 1, 1, 0.5)).toBe(1.2);
  });
  it('findInsertStart returns +0 (not -0) at the timeline start', () => {
    expect(Object.is(findInsertStart([], 1, 2, 0), 0)).toBe(true);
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
    expect(timeline.clips.every((c) => c.start === 0 && c.dauer === 15)).toBe(true);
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

function geomAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: 'asset-1',
    beitragId: 'b-1',
    originalName: 'bild.jpg',
    typ: 'bild',
    mimeType: 'image/jpeg',
    breite: 1080,
    hoehe: 1920,
    groesseBytes: 123456,
    pfad: '/tmp/bild.jpg',
    erstelltAm: '2026-12-09T10:00:00.000Z',
    ...overrides,
  };
}

function geomClip(input: Partial<Clip> & Pick<Clip, 'id' | 'bereich' | 'start' | 'dauer'>): Clip {
  return { assetId: 'asset-1', einpassung: 'füllen', projektion: input.bereich === 'alle' ? 'wand' : 'monitor', ...input };
}

describe('timelineOps: rotation helpers', () => {
  it('stepRotation90 cycles normalized 0 -> 90 -> -180 -> -90 -> 0', () => {
    expect(stepRotation90(0)).toBe(90);
    expect(stepRotation90(90)).toBe(-180);
    expect(stepRotation90(-180)).toBe(-90);
    expect(stepRotation90(-90)).toBe(0);
  });

  it('stepRotation90 snaps arbitrary desktop angles to the next 90° step', () => {
    expect(stepRotation90(37)).toBe(90);
    expect(stepRotation90(undefined)).toBe(90);
    expect(stepRotation90(270)).toBe(0);
  });
});

describe('timelineOps: pan / overhang geometry', () => {
  it('returns canPan false for an exact 9:16 photo on a 9:16 monitor', () => {
    const asset = geomAsset({ breite: 1080, hoehe: 1920 });
    const clip = geomClip({
      id: 'c1',
      bereich: 1,
      start: 0,
      dauer: 10,
      einpassung: 'füllen',
      versatz: { x: 0, y: 0 },
    });

    const overhang = computeClipPanOverhang(clip, asset, 99);
    expect(overhang.overhangX).toBeCloseTo(0, 5);
    expect(overhang.overhangY).toBeCloseTo(0, 5);
    expect(overhang.canPan).toBe(false);
  });

  it('returns canPan false when the clip is rotated', () => {
    const asset = geomAsset({ breite: 1920, hoehe: 1080 });
    const clip = geomClip({
      id: 'c1',
      bereich: 1,
      start: 0,
      dauer: 10,
      einpassung: 'füllen',
      drehung: 90,
    });

    const overhang = computeClipPanOverhang(clip, asset, 99);
    expect(overhang.overhangX).toBeGreaterThan(1);
    expect(overhang.canPan).toBe(false);
  });

  it('returns canPan true for a 16:9 landscape photo on a 9:16 monitor with füllen', () => {
    const asset = geomAsset({ breite: 1920, hoehe: 1080 });
    const clip = geomClip({
      id: 'c1',
      bereich: 1,
      start: 0,
      dauer: 10,
      einpassung: 'füllen',
    });

    const overhang = computeClipPanOverhang(clip, asset, 99);
    expect(overhang.overhangX).toBeGreaterThan(1);
    expect(overhang.overhangY).toBeCloseTo(0, 5);
    expect(overhang.canPan).toBe(true);
  });

  it('applyPanDelta inverts the drag direction and clamps to [-1, 1]', () => {
    const overhang = { overhangX: 200, overhangY: 100 };

    expect(applyPanDelta({ x: 0, y: 0 }, { x: 50, y: 25 }, overhang)).toEqual({
      x: -0.5,
      y: -0.5,
    });
    expect(applyPanDelta({ x: 0, y: 0 }, { x: 999, y: 999 }, overhang)).toEqual({
      x: -1,
      y: -1,
    });
    expect(applyPanDelta({ x: 0, y: 0 }, { x: -999, y: -999 }, overhang)).toEqual({
      x: 1,
      y: 1,
    });
    expect(applyPanDelta({ x: 0.9, y: -0.9 }, { x: -50, y: 50 }, overhang)).toEqual({
      x: 1,
      y: -1,
    });
    expect(applyPanDelta(undefined, { x: 10, y: 0 }, { overhangX: 0, overhangY: 100 })).toEqual({
      x: 0,
      y: 0,
    });
  });
});

describe('timelineOps: mobile clip edits', () => {
  it('updateClip patches one clip and drops a zero rotation', () => {
    const t = tl(clip('a', 1, 0, 5, { drehung: 90 }), clip('b', 2, 0, 5));
    const next = updateClip(t, 'a', { drehung: 0, einpassung: 'einpassen' });
    expect(next.clips[0]).not.toHaveProperty('drehung');
    expect(next.clips[0]!.einpassung).toBe('einpassen');
    expect(next.clips[1]).toBe(t.clips[1]);
    expect(updateClip(t, 'missing', { einpassung: 'einpassen' })).toBe(t);
  });

  it('switchClipBereich turns a monitor clip into a wall clip with wand projection', () => {
    const t = tl(clip('a', 2, 3, 5, { projektion: 'monitor', verschiebung: { x: 1, y: 0 } }));
    const next = switchClipBereich(t, 'a', 'alle');
    expect(next.clips[0]).toMatchObject({ id: 'a', bereich: 'alle', projektion: 'wand', start: 3, dauer: 5 });
    expect(next.clips[0]).not.toHaveProperty('verschiebung');
  });

  it('switchClipBereich moves to the next free gap when the target is occupied', () => {
    const t = tl(clip('a', 'alle', 0, 4), clip('b', 3, 2, 4));
    const next = switchClipBereich(t, 'a', 3);
    expect(next.clips.find((c) => c.id === 'a')).toMatchObject({ bereich: 3, start: 6, projektion: 'monitor' });
  });

  it('switchClipBereich fits a (landscape) wall clip into the monitor when moved onto a track', () => {
    const t = tl(clip('a', 'alle', 0, 4, { projektion: 'wand' }));
    expect(switchClipBereich(t, 'a', 2).clips[0]).toMatchObject({ bereich: 2, projektion: 'monitor', start: 0 });
  });

  it('replaceWithSync replaces a wall clip with three monitor clips at the same start and length', () => {
    const a = asset('p', 'bild', undefined, 1080, 1920);
    const t = tl(clip('w', 'alle', 2, 7, { assetId: 'p' }), clip('x', 1, 9, 3));
    const { timeline, placedClipIds } = replaceWithSync(t, 'w', a);
    expect(timeline.clips.find((c) => c.id === 'w')).toBeUndefined();
    const placed = timeline.clips.filter((c) => placedClipIds.includes(c.id));
    expect(placed.map((c) => [c.bereich, c.start, c.dauer, c.assetId])).toEqual([
      [1, 2, 7, 'p'],
      [2, 2, 7, 'p'],
      [3, 2, 7, 'p'],
    ]);
    expect(timeline.clips.find((c) => c.id === 'x')).toBeDefined();
  });
});

describe('timelineOps: mobile placement projection', () => {
  const landscape = asset('l', 'bild', undefined, 1920, 1080);

  it('placeAssets gives monitor-track clips projektion monitor, wall clips wand', () => {
    expect(placeAssets(tl(), [landscape], 1, 0).timeline.clips[0]).toMatchObject({ bereich: 1, projektion: 'monitor' });
    const sync = placeAssets(tl(), [landscape], 'sync', 0).timeline.clips;
    expect(sync.map((c) => c.projektion)).toEqual(['monitor', 'monitor', 'monitor']);
    expect(placeAssets(tl(), [landscape], 'alle', 0).timeline.clips[0]).toMatchObject({ projektion: 'wand' });
  });

  it('replaceWithSync uses projektion monitor and keeps the source framing', () => {
    const t = tl(
      clip('w', 'alle', 0, 5, {
        assetId: 'l',
        projektion: 'wand',
        einpassung: 'einpassen',
        drehung: 90,
        versatz: { x: 0.3, y: -0.2 },
      }),
    );
    const clips = replaceWithSync(t, 'w', landscape).timeline.clips;
    expect(clips).toHaveLength(3);
    for (const c of clips) {
      expect(c).toMatchObject({ projektion: 'monitor', einpassung: 'einpassen', drehung: 90, versatz: { x: 0.3, y: -0.2 } });
    }
  });

  it('replaceWithSync keeps the inPunkt of a video clip', () => {
    const video = asset('v', 'video', 12.5);
    const t = tl(clip('w', 'alle', 0, 10.5, { assetId: 'v', inPunkt: 2 }));
    expect(replaceWithSync(t, 'w', video).timeline.clips.every((c) => c.inPunkt === 2)).toBe(true);
  });
});

const byId = (t: Timeline, id: string) => t.clips.find((c) => c.id === id)!;
const errorsOf = (t: Timeline) => validateTimeline(t, [asset('a', 'bild')]).errors;

describe('timelineOps: snapDelta', () => {
  it('snaps the closest edge onto a point', () => {
    expect(snapDelta([10, 15], 4.9, [20], 0.2)).toEqual({ delta: 5, guide: 20 });
  });
  it('leaves the delta unchanged outside the tolerance', () => {
    expect(snapDelta([10, 15], 4.5, [20], 0.2)).toEqual({ delta: 4.5, guide: null });
  });
  it('prefers the nearer of two hits', () => {
    expect(snapDelta([10], 0, [9.85, 10.1], 0.2)).toEqual({ delta: 10.1 - 10, guide: 10.1 });
  });
});

describe('timelineOps: group move and delete', () => {
  it('keeps distances and stops the earliest clip at 0', () => {
    const t = tl(clip('a', 1, 2, 2), clip('b', 1, 5, 2));
    const next = moveClips(t, ['a', 'b'], -3, 0)!;
    expect(next.clips.map((c) => c.start)).toEqual([0, 3]);
    expect(t.clips.map((c) => c.start)).toEqual([2, 5]);
  });
  it('shifts monitor clips together, limited to tracks 1..3, wall clips stay wall clips', () => {
    const t = tl(clip('a', 1, 0, 2), clip('b', 2, 0, 2), clip('w', 'alle', 5, 2));
    const next = moveClips(t, ['a', 'b', 'w'], 0, 2)!;
    expect(next.clips.map((c) => c.bereich)).toEqual([2, 3, 'alle']);
  });
  it('returns null when one member hits a foreign clip', () => {
    const t = tl(clip('a', 1, 0, 2), clip('b', 2, 0, 2), clip('x', 2, 4, 2));
    expect(moveClips(t, ['a', 'b'], 3, 0)).toBeNull();
  });
  it('ignores the old places of the moved clips', () => {
    const t = tl(clip('a', 1, 0, 5), clip('b', 1, 5, 5));
    expect(moveClips(t, ['a', 'b'], 2, 0)!.clips.map((c) => c.start)).toEqual([2, 7]);
  });
  it('lets a snapped clip touch a predecessor with a float end', () => {
    const t = tl(clip('p', 1, 0.1, 5.2), clip('m', 1, 10, 2));
    const next = moveClips(t, ['m'], 5.3 - 10, 0);
    expect(next).not.toBeNull();
    expect(errorsOf(next!)).toEqual([]);
    expect(Math.abs(byId(next!, 'm').start - (0.1 + 5.2))).toBeLessThanOrEqual(0.002);
  });
  it('lets a snapped clip touch a successor', () => {
    const t = tl(clip('m', 1, 0, 0.2), clip('n', 1, 0.3, 2));
    const next = moveClips(t, ['m'], 0.1, 0)!;
    expect(errorsOf(next)).toEqual([]);
    expect(Math.abs(byId(next, 'm').start - 0.1)).toBeLessThanOrEqual(0.002);
  });
  it('keeps touching group members free of conflicts after rounding', () => {
    const t = tl(clip('a', 1, 0, 0.2), clip('b', 1, 0.2, 1));
    const next = moveClips(t, ['a', 'b'], 0.1, 0)!;
    expect(next).not.toBeNull();
    expect(errorsOf(next)).toEqual([]);
    expect(Math.abs(byId(next, 'b').start - 0.3)).toBeLessThanOrEqual(0.002);
  });
  it('deleteClips removes all given clips', () => {
    const t = tl(clip('a', 1, 0, 1), clip('b', 2, 0, 1), clip('c', 3, 0, 1));
    expect(deleteClips(t, ['a', 'c']).clips.map((c) => c.id)).toEqual(['b']);
    expect(t.clips).toHaveLength(3);
  });
});

describe('timelineOps: setClipsBereich', () => {
  const tall = asset('a', 'bild', undefined, 1080, 1920);
  it('returns null when clips would collide with each other', () => {
    const t = tl(clip('a', 1, 0, 5), clip('b', 2, 0, 5));
    expect(setClipsBereich(t, ['a', 'b'], 3, [tall])).toBeNull();
  });
  it('removes projektion for the wall and sets the default coming from the wall', () => {
    const wall = setClipsBereich(tl(clip('a', 1, 0, 5, { projektion: 'monitor' })), ['a'], 'alle', [tall])!;
    expect(wall.clips[0]!.bereich).toBe('alle');
    expect(wall.clips[0]).not.toHaveProperty('projektion');
    const mon = setClipsBereich(tl(clip('a', 'alle', 0, 5)), ['a'], 2, [tall])!;
    expect(mon.clips[0]).toMatchObject({ bereich: 2, projektion: 'monitor' });
  });
  it('keeps projektion between monitors', () => {
    const t = tl(clip('a', 1, 0, 5, { projektion: 'wand' }));
    expect(setClipsBereich(t, ['a'], 3, [tall])!.clips[0]).toMatchObject({ bereich: 3, projektion: 'wand' });
  });
  it('accepts clips that only touch with float noise', () => {
    const t = tl(clip('p', 1, 0.1, 5.2), clip('m', 2, 5.3, 2));
    const next = setClipsBereich(t, ['m'], 1, [tall])!;
    expect(next).not.toBeNull();
    expect(errorsOf(next)).toEqual([]);
    expect(Math.abs(byId(next, 'm').start - 5.3)).toBeLessThanOrEqual(0.002);
  });
});

describe('timelineOps: insert and templates', () => {
  it('insertAssets lines up two 15s images', () => {
    const r = insertAssets(tl(), [asset('a', 'bild'), asset('b', 'bild')], 1, 0);
    expect(r.timeline.clips.map((c) => [c.assetId, c.start, c.dauer])).toEqual([['a', 0, 15], ['b', 15, 15]]);
    expect(r.clipIds).toEqual(r.timeline.clips.map((c) => c.id));
    expect(r.start).toBe(0);
  });
  it('insertAssets skips a gap that is too small', () => {
    const t = tl(clip('x', 1, 10, 5));
    const r = insertAssets(t, [asset('a', 'bild')], 1, 0);
    expect(r.start).toBe(15);
    expect(t.clips).toHaveLength(1);
  });
  it('insertThreeMonitors uses the shortest duration at a common start', () => {
    const three = [asset('a', 'bild'), asset('v', 'video', 12), asset('c', 'bild')] as const;
    const r = insertThreeMonitors(tl(clip('x', 2, 0, 4)), three, 0);
    const placed = r.timeline.clips.filter((c) => r.clipIds.includes(c.id));
    expect(placed.map((c) => [c.bereich, c.start, c.dauer, c.projektion])).toEqual([
      [1, 4, 12, 'monitor'],
      [2, 4, 12, 'monitor'],
      [3, 4, 12, 'monitor'],
    ]);
    expect(r.start).toBe(4);
  });
  it('convertToFullWall lays simultaneous clips one after another, by start then track', () => {
    const t = tl(clip('b', 2, 0, 5, { verschiebung: { x: 1, y: 0 } }), clip('a', 1, 0, 5));
    const r = convertToFullWall(t, ['b', 'a']);
    expect(r.clipIds).toEqual(['a', 'b']);
    expect(byId(r.timeline, 'a')).toMatchObject({ bereich: 'alle', projektion: 'wand', start: 0 });
    expect(byId(r.timeline, 'b')).toMatchObject({ bereich: 'alle', projektion: 'wand', start: 5 });
    expect(byId(r.timeline, 'b')).not.toHaveProperty('verschiebung');
    expect(r.start).toBe(0);
    expect(t.clips[0]!.bereich).toBe(2);
  });
  it('arrangeOnMonitors puts three clips side by side at the earliest start', () => {
    const t = tl(clip('c', 1, 60, 3), clip('a', 1, 0, 5), clip('b', 1, 30, 4, { einpassung: 'einpassen' }));
    const r = arrangeOnMonitors(t, ['a', 'b', 'c']);
    expect(r.clipIds).toEqual(['a', 'b', 'c']);
    expect(r.clipIds.map((id) => byId(r.timeline, id)).map((c) => [c.bereich, c.start, c.dauer])).toEqual([
      [1, 0, 5],
      [2, 0, 4],
      [3, 0, 3],
    ]);
    expect(byId(r.timeline, 'b')).toMatchObject({ projektion: 'monitor', einpassung: 'füllen' });
    expect(r.start).toBe(0);
  });
  it('arrangeOnMonitors takes the next common gap for the longest duration', () => {
    const t = tl(clip('a', 1, 0, 5), clip('b', 2, 0, 2), clip('c', 3, 0, 2), clip('x', 2, 3, 4));
    const r = arrangeOnMonitors(t, ['a', 'b', 'c']);
    expect(r.start).toBe(7);
    expect(r.clipIds.map((id) => byId(r.timeline, id).start)).toEqual([7, 7, 7]);
  });
});

describe('60-s-Einrastpunkt', () => {
  it('ist immer dabei, auch ohne Clips', () => {
    expect(FIXED_SNAP_POINTS).toEqual([0, 60]);
    expect(collectSnapPoints([], null, 12)).toEqual([0, 12, 60]);
  });

  it('lässt eine, mehrere oder keine Clip-Kanten aus', () => {
    const clips = [clip('a', 1, 1, 2), clip('b', 2, 5, 2), clip('c', 3, 10, 2)];
    expect(collectSnapPoints(clips, ['a', 'b'], 0)).toEqual([0, 10, 12, 60]);
    expect(collectSnapPoints(clips, 'a', 0)).toEqual([0, 5, 7, 10, 12, 60]);
    expect(collectSnapPoints(clips, null, 0)).toEqual([0, 1, 3, 5, 7, 10, 12, 60]);
  });

  it('rastet Anfang und Ende auf genau 60 s ein', () => {
    const points = collectSnapPoints([], null, 0);
    expect(snapTime(59.8, points, 0.3)).toBe(60);
    expect(snapDelta([59.8], 0, points, 0.3)).toEqual({ delta: 60 - 59.8, guide: 60 });
  });
});

describe('timelineOps: smartPlaceAssets', () => {
  const landscape = asset('l', 'bild');
  const portrait = (id: string, typ: Asset['typ'] = 'bild', dauer?: number) => asset(id, typ, dauer, 1080, 1920);
  const square = asset('q', 'bild', undefined, 1080, 1080);
  const summary = (t: Timeline) => t.clips.map((c) => [c.assetId, c.bereich, c.start, c.dauer]);

  it('uses one image length on every device', () => {
    expect(MOBILE_IMAGE_DURATION).toBe(15);
  });
  it('does nothing without assets', () => {
    const t = tl();
    expect(smartPlaceAssets(t, [], 0)).toEqual({ timeline: t, placedClipIds: [], chosenTarget: 'alle' });
  });
  it('puts one landscape on the whole wall, filled', () => {
    const r = smartPlaceAssets(tl(), [landscape], 0);
    expect(r.chosenTarget).toBe('alle');
    expect(r.timeline.clips).toHaveLength(1);
    expect(r.timeline.clips[0]).toMatchObject({ bereich: 'alle', projektion: 'wand', einpassung: 'füllen' });
  });
  it.each(['bild', 'video'] as const)('puts one portrait %s on 1·2·3', (typ) => {
    const r = smartPlaceAssets(tl(), [portrait('p', typ, 8)], 0);
    expect(r.chosenTarget).toBe('sync');
    expect(r.timeline.clips.map((c) => [c.bereich, c.start, c.projektion])).toEqual([
      [1, 0, 'monitor'],
      [2, 0, 'monitor'],
      [3, 0, 'monitor'],
    ]);
    expect(r.placedClipIds).toHaveLength(3);
  });
  it('shows a near-square medium completely on the wall', () => {
    const r = smartPlaceAssets(tl(), [square], 0);
    expect(r.chosenTarget).toBe('alle');
    expect(r.timeline.clips[0]).toMatchObject({ bereich: 'alle', einpassung: 'einpassen' });
  });
  it('puts two or three portraits side by side at one start', () => {
    const three = smartPlaceAssets(tl(), [portrait('a'), portrait('b'), portrait('c')], 0);
    expect(three.chosenTarget).toBe(1);
    expect(summary(three.timeline)).toEqual([['a', 1, 0, 15], ['b', 2, 0, 15], ['c', 3, 0, 15]]);
    expect(three.timeline.clips.every((c) => c.projektion === 'monitor')).toBe(true);
    const two = smartPlaceAssets(tl(), [portrait('a'), portrait('b')], 0);
    expect(two.timeline.clips.map((c) => c.bereich)).toEqual([1, 2]);
  });
  it('finds a common start that also fits the longest portrait', () => {
    // Monitor 2 is free for 20 s only: enough for the image, not for the 40 s video.
    const t = tl(clip('x', 2, 20, 5));
    const r = smartPlaceAssets(t, [portrait('a'), portrait('v', 'video', 40)], 0);
    expect(summary(r.timeline).slice(1)).toEqual([['a', 1, 25, 15], ['v', 2, 25, 40]]);
  });
  it('lays mixed files out one after another by format', () => {
    const r = smartPlaceAssets(tl(), [landscape, portrait('a'), portrait('b'), square], 0);
    expect(summary(r.timeline)).toEqual([
      ['l', 'alle', 0, 15],
      ['a', 1, 15, 15],
      ['b', 2, 15, 15],
      ['q', 'alle', 30, 15],
    ]);
    expect(r.chosenTarget).toBe('alle');
    expect(validateTimeline(r.timeline, [landscape, portrait('a'), portrait('b'), square]).errors).toEqual([]);
  });
  it('starts a new row after three portraits', () => {
    const r = smartPlaceAssets(tl(), ['a', 'b', 'c', 'd', 'e'].map((id) => portrait(id)), 0);
    expect(summary(r.timeline).map((x) => [x[1], x[2]])).toEqual([[1, 0], [2, 0], [3, 0], [1, 15], [2, 15]]);
  });
  it('placing file by file (uploads) gives the same layout as all at once', () => {
    const files = [landscape, portrait('a'), square, portrait('b'), portrait('c'), portrait('d')];
    let t = tl();
    let state: SmartBatchState = { cursor: 0, row: null };
    files.forEach((file, i) => {
      const r = placeSmartBatchAsset(t, state, file, files.length - i);
      t = r.timeline;
      state = r.state;
    });
    expect(summary(t)).toEqual(summary(smartPlaceAssets(tl(), files, 0).timeline));
  });
  it('respects an explicit target', () => {
    const r = smartPlaceAssets(tl(), [portrait('p')], 0, { explicitTarget: 2 });
    expect(r.chosenTarget).toBe(2);
    expect(summary(r.timeline)).toEqual([['p', 2, 0, 15]]);
    expect(smartPlaceAssets(tl(), [portrait('p')], 0, { explicitTarget: null }).chosenTarget).toBe('sync');
  });
  it('isPortraitOnWallCropped: filled portrait images and videos on the wall only', () => {
    const wall = clip('w', 'alle', 0, 5);
    expect(isPortraitOnWallCropped(wall, portrait('p'))).toBe(true);
    expect(isPortraitOnWallCropped(wall, portrait('p', 'video', 5))).toBe(true);
    expect(isPortraitOnWallCropped({ ...wall, einpassung: 'einpassen' }, portrait('p'))).toBe(false);
    expect(isPortraitOnWallCropped({ ...wall, bereich: 1 }, portrait('p'))).toBe(false);
    expect(isPortraitOnWallCropped(wall, landscape)).toBe(false);
    expect(isPortraitOnWallCropped(wall, undefined)).toBe(false);
  });
});

describe('timelineOps: video trimming', () => {
  const v = asset('v', 'video', 20);
  const vc = (start: number, dauer: number, inPunkt = 0) => clip('c', 1, start, dauer, { assetId: 'v', inPunkt });
  const errors = (t: Timeline) => validateTimeline(t, [v, asset('a', 'bild')]).errors;

  it('left edge moves start and inPunkt together', () => {
    const next = trimVideoClip(tl(vc(5, 20)), 'c', v, 'start', 8);
    expect(next.clips[0]).toMatchObject({ start: 8, inPunkt: 3, dauer: 17 });
    // ... and back again, but not before the beginning of the source.
    expect(trimVideoClip(next, 'c', v, 'start', 0).clips[0]).toMatchObject({ start: 5, inPunkt: 0, dauer: 20 });
  });
  it('left edge keeps the minimum length and an in-point inside the source', () => {
    const short = trimVideoClip(tl(vc(0, 4)), 'c', v, 'start', 99);
    expect(short.clips[0]).toMatchObject({ start: 3.9, inPunkt: 3.9, dauer: 0.1 });
    const looped = trimVideoClip(tl(vc(0, 60)), 'c', v, 'start', 50);
    expect(looped.clips[0]).toMatchObject({ start: 19.9, inPunkt: 19.9 });
    expect(errors(short)).toEqual([]);
    expect(errors(looped)).toEqual([]);
  });
  it('left edge stops at the previous neighbour', () => {
    const t = tl(clip('p', 1, 0, 4), vc(6, 10, 5));
    const next = trimVideoClip(t, 'c', v, 'start', 1);
    expect(next.clips[1]).toMatchObject({ start: 4, inPunkt: 3, dauer: 12 });
    expect(errors(next)).toEqual([]);
  });
  it('left edge works without a known source length', () => {
    const probing = asset('v', 'video');
    expect(trimVideoClip(tl(vc(0, 10)), 'c', probing, 'start', 4).clips[0]).toMatchObject({ start: 4, inPunkt: 4, dauer: 6 });
  });
  it('right edge shortens, loops past the source end and stops at the next neighbour', () => {
    expect(trimVideoClip(tl(vc(0, 20)), 'c', v, 'end', 12).clips[0]).toMatchObject({ start: 0, inPunkt: 0, dauer: 12 });
    expect(trimVideoClip(tl(vc(0, 20)), 'c', v, 'end', 50).clips[0]!.dauer).toBe(50);
    expect(trimVideoClip(tl(vc(0, 20), clip('n', 1, 30, 5)), 'c', v, 'end', 50).clips[0]!.dauer).toBe(30);
    expect(trimVideoClip(tl(vc(0, 20)), 'c', v, 'end', -3).clips[0]!.dauer).toBe(0.1);
  });
  it('trimClip picks the operation by the asset type', () => {
    expect(trimClip(tl(vc(0, 20)), 'c', v, 'start', 2).clips[0]).toMatchObject({ start: 2, inPunkt: 2 });
    const image = trimClip(tl(clip('i', 1, 0, 10)), 'i', asset('a', 'bild'), 'start', 2).clips[0]!;
    expect(image).toMatchObject({ start: 2, dauer: 8 });
    expect(image.inPunkt).toBeUndefined();
  });
  it('shortenVideoTo keeps start and inPunkt and never makes a clip longer', () => {
    expect(shortenVideoTo(tl(vc(3, 90, 2)), 'c', v, 45).clips[0]).toMatchObject({ start: 3, inPunkt: 2, dauer: 45 });
    const t = tl(vc(0, 20));
    expect(shortenVideoTo(t, 'c', v, 45)).toBe(t);
    expect(shortenVideoTo(t, 'c', v, 0).clips[0]!.dauer).toBe(0.1);
  });
  it('setVideoInPunkt keeps the place, only shortens at the source end and never grows', () => {
    const later = setVideoInPunkt(tl(vc(3, 20)), 'c', v, 5);
    expect(later.clips[0]).toMatchObject({ start: 3, inPunkt: 5, dauer: 15 });
    expect(setVideoInPunkt(later, 'c', v, 0).clips[0]).toMatchObject({ start: 3, inPunkt: 0, dauer: 15 });
    // A cut clip that does not reach the end keeps its length, a looped one too.
    expect(setVideoInPunkt(tl(vc(0, 8)), 'c', v, 5).clips[0]).toMatchObject({ inPunkt: 5, dauer: 8 });
    expect(setVideoInPunkt(tl(vc(0, 60)), 'c', v, 5).clips[0]).toMatchObject({ inPunkt: 5, dauer: 60 });
    const max = setVideoInPunkt(tl(vc(0, 20)), 'c', v, 99);
    expect(max.clips[0]!.inPunkt).toBe(19.9);
    expect(errors(max)).toEqual([]);
  });
});

describe('timelineOps: in-point after shortening', () => {
  it('a clip cut to 45 s stays at 45 s when its in-point moves back from the source end', () => {
    const long = asset('v', 'video', 120);
    const cut = shortenVideoTo(tl(clip('c', 1, 0, 120, { assetId: 'v', inPunkt: 0 })), 'c', long, 45);
    const atEnd = setVideoInPunkt(cut, 'c', long, 75);
    expect(atEnd.clips[0]).toMatchObject({ inPunkt: 75, dauer: 45 });
    expect(setVideoInPunkt(atEnd, 'c', long, 70).clips[0]).toMatchObject({ inPunkt: 70, dauer: 45 });
    expect(setVideoInPunkt(atEnd, 'c', long, 0).clips[0]).toMatchObject({ inPunkt: 0, dauer: 45 });
  });
});

describe('timelineOps: batch state after user edits', () => {
  const v1 = asset('v1', 'video', 120);
  const v2 = asset('v2', 'video', 30);
  const portrait = (id: string) => asset(id, 'bild', undefined, 1080, 1920);

  it('batchCursor follows the current ends of the batch clips', () => {
    const t = tl(clip('a', 'alle', 10, 45), clip('foreign', 'alle', 200, 5));
    expect(batchCursor(t, ['a', 'gone'], 10)).toBe(55);
    expect(batchCursor(t, ['gone'], 10)).toBe(10);
    expect(batchCursor(t, ['a'], 80)).toBe(80);
  });
  it('the next wall medium moves up behind a shortened or deleted predecessor', () => {
    const first = placeSmartBatchAsset(tl(), { cursor: 0, row: null }, v1, 2);
    const ids = [first.clip.id];
    const cut = shortenVideoTo(first.timeline, first.clip.id, v1, 45);
    const placeNext = (t: Timeline) =>
      placeSmartBatchAsset(t, reconcileSmartBatchState(t, first.state, ids, 0), v2, 1).clip.start;
    expect(placeNext(first.timeline)).toBe(120);
    expect(placeNext(cut)).toBe(45);
    expect(placeNext(deleteClip(first.timeline, first.clip.id))).toBe(0);
  });
  it('a portrait row follows its moved clips and restarts when they are gone', () => {
    const first = placeSmartBatchAsset(tl(), { cursor: 0, row: null }, portrait('p1'), 2);
    const ids = [first.clip.id];
    const moved = updateClip(first.timeline, first.clip.id, { start: 20 });
    const next = placeSmartBatchAsset(moved, reconcileSmartBatchState(moved, first.state, ids, 0), portrait('p2'), 1);
    expect(next.clip).toMatchObject({ bereich: 2, start: 20 });
    expect(next.state.row?.clipIds).toEqual([first.clip.id, next.clip.id]);

    const empty = reconcileSmartBatchState(tl(), first.state, ids, 0);
    expect(empty).toEqual({ cursor: 0, row: null });
    expect(placeSmartBatchAsset(tl(), empty, portrait('p2'), 1).clip).toMatchObject({ bereich: 1, start: 0 });
  });

  describe('a row of portraits never leaves Monitor 1 empty', () => {
    /** Uploads the portraits one by one like the upload hooks; `edits[n]` changes the timeline after the n-th one. */
    const upload = (count: number, edits: Record<number, (t: Timeline, ids: string[]) => Timeline>) => {
      let t = tl();
      let state: SmartBatchState = { cursor: 0, row: null };
      const ids: string[] = [];
      for (let n = 1; n <= count; n++) {
        const r = placeSmartBatchAsset(t, reconcileSmartBatchState(t, state, ids, 0), portrait(`p${n}`), count - ids.length);
        state = r.state;
        ids.push(r.clip.id);
        t = edits[n]?.(r.timeline, ids) ?? r.timeline;
      }
      return t.clips.map((c) => [c.assetId, c.bereich, c.start]);
    };

    it('P1 moved to Monitor 2: P2 and P3 take Monitors 1 and 3', () => {
      expect(upload(3, { 1: (t, ids) => updateClip(t, ids[0]!, { bereich: 2 }) })).toEqual([
        ['p1', 2, 0], ['p2', 1, 0], ['p3', 3, 0],
      ]);
    });
    it('P1 moved to the whole wall: P2 and P3 start a new row behind it', () => {
      const toWall = (t: Timeline, ids: string[]) => updateClip(t, ids[0]!, { bereich: 'alle' });
      expect(upload(3, { 1: toWall })).toEqual([['p1', 'alle', 0], ['p2', 1, 15], ['p3', 2, 15]]);
    });
    it('P1 moved to the whole wall behind P2: P3 takes the free Monitor 1', () => {
      const toWall = (t: Timeline, ids: string[]) => updateClip(t, ids[0]!, { bereich: 'alle', start: 15 });
      expect(upload(3, { 2: toWall })).toEqual([['p1', 'alle', 15], ['p2', 2, 0], ['p3', 1, 0]]);
    });
    it('P1 deleted before P2: the row starts again on Monitor 1', () => {
      expect(upload(3, { 1: (t, ids) => deleteClip(t, ids[0]!) })).toEqual([['p2', 1, 0], ['p3', 2, 0]]);
    });
    it('P1 deleted before P3: P3 takes the free Monitor 1, P4 fills the row', () => {
      expect(upload(4, { 2: (t, ids) => deleteClip(t, ids[0]!) })).toEqual([['p2', 2, 0], ['p3', 1, 0], ['p4', 3, 0]]);
    });
    it('unchanged rows still fill up in order and wrap after three', () => {
      expect(upload(4, {})).toEqual([['p1', 1, 0], ['p2', 2, 0], ['p3', 3, 0], ['p4', 1, 15]]);
    });
    it('a row without clip ids continues by its counter', () => {
      const row = { start: 0, used: 1, size: 3 };
      const second = placeSmartBatchAsset(tl(), { cursor: 0, row }, portrait('p2'), 2);
      const third = placeSmartBatchAsset(second.timeline, second.state, portrait('p3'), 1);
      expect([second.clip.bereich, third.clip.bereich]).toEqual([2, 3]);
    });
  });
});

describe('timelineOps: Synchron groups', () => {
  const v = asset('v', 'video', 20);
  const group = ([1, 2, 3] as const).map((m) => clip(`s${m}`, m, 0, 20, { assetId: 'v', inPunkt: 0 }));

  it('length edits cover an identical group, otherwise only the clip', () => {
    expect(lengthEditClipIds(group, group[1]!)).toEqual(['s1', 's2', 's3']);
    const uneven = [group[0]!, group[1]!, { ...group[2]!, dauer: 5 }];
    expect(lengthEditClipIds(uneven, group[0]!)).toEqual(['s1']);
  });
  it('trimClipsTogether stays in sync when one monitor is blocked', () => {
    const t = tl(...group, clip('n', 2, 25, 5));
    const next = trimClipsTogether(t, ['s1', 's2', 's3'], v, 'end', 40);
    expect(next.clips.slice(0, 3).map((c) => c.dauer)).toEqual([25, 25, 25]);
  });
  it('setVideoInPunktTogether keeps the group identical next to a neighbour', () => {
    const cut = group.map((c) => ({ ...c, inPunkt: 5, dauer: 15 }));
    const ids = cut.map((c) => c.id);
    for (const [inPunkt, dauer] of [[0, 15], [12, 8]] as const) {
      const next = setVideoInPunktTogether(tl(...cut, clip('n', 1, 15, 5)), ids, v, inPunkt);
      expect(next.clips.slice(0, 3).map((c) => [c.inPunkt, c.dauer])).toEqual(Array(3).fill([inPunkt, dauer]));
      expect(lengthEditClipIds(next.clips, next.clips[1]!)).toEqual(ids);
      expect(validateTimeline(next, [v, asset('a', 'bild')]).errors).toEqual([]);
    }
    expect(setVideoInPunktTogether(tl(...cut), ['s2'], v, 12).clips.map((c) => c.inPunkt)).toEqual([5, 12, 5]);
  });
  it('setVideoInPunktTogether gives clips of different length the shortest one', () => {
    const uneven = [{ ...group[0]!, dauer: 6 }, group[1]!, group[2]!];
    const next = setVideoInPunktTogether(tl(...uneven), ['s1', 's2', 's3'], v, 4);
    expect(next.clips.map((c) => [c.inPunkt, c.dauer])).toEqual([[4, 6], [4, 6], [4, 6]]);
  });
  it('collapseSyncGroup keeps only the given clip and foreign clips', () => {
    const t = tl(...group, clip('x', 2, 30, 5, { assetId: 'v' }));
    expect(collapseSyncGroup(t, 's1').clips.map((c) => c.id)).toEqual(['s1', 'x']);
    const single = tl(group[0]!);
    expect(collapseSyncGroup(single, 's1')).toBe(single);
  });
});
