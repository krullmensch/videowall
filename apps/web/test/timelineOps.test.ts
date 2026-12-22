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
  it('insertAssets lines up two 30s images', () => {
    const r = insertAssets(tl(), [asset('a', 'bild'), asset('b', 'bild')], 1, 0);
    expect(r.timeline.clips.map((c) => [c.assetId, c.start, c.dauer])).toEqual([['a', 0, 30], ['b', 30, 30]]);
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

  it('rastet Anfang und Ende auf genau 60 s ein', () => {
    const points = collectSnapPoints([], null, 0);
    expect(snapTime(59.8, points, 0.3)).toBe(60);
    expect(snapDelta([59.8], 0, points, 0.3)).toEqual({ delta: 60 - 59.8, guide: 60 });
  });
});
