import { describe, expect, it } from 'vitest';
import type { Asset, Clip, Timeline } from '@videowand/shared';
import {
  DEFAULT_MOBILE_IMAGE_DURATION,
  applyPanDelta,
  assignAssetToFullWall,
  assignAssetToMonitor,
  assignAssetsToMonitors,
  clearAllSceneClips,
  computeClipPanOverhang,
  createEmptyScene,
  isMobileSceneCompatible,
  pruneDeletedAssetFromScenes,
  scenesToTimeline,
  setSceneDuration,
  stepRotation90,
  switchSceneMode,
  timelineToScenes,
  updateAllSceneClips,
} from '../src/lib/mobileScenes';

function makeAsset(overrides: Partial<Asset> = {}): Asset {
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

function makeClip(input: Partial<Clip> & Pick<Clip, 'id' | 'bereich' | 'start' | 'dauer'>): Clip {
  const { projektion, ...rest } = input;
  return {
    assetId: 'asset-1',
    einpassung: 'füllen',
    ...rest,
    projektion: projektion ?? (input.bereich === 'alle' ? 'wand' : 'monitor'),
  };
}

describe('mobileScenes: Timeline <-> MobileScene round trip', () => {
  const cases: Array<[name: string, timeline: Timeline]> = [
    [
      'single monitor',
      {
        version: 1,
        clips: [makeClip({ id: 'c1', bereich: 1, start: 0, dauer: 10 })],
      },
    ],
    [
      '3 monitors',
      {
        version: 1,
        clips: [
          makeClip({ id: 'c1', bereich: 1, start: 0, dauer: 10 }),
          makeClip({ id: 'c2', bereich: 2, start: 0, dauer: 10 }),
          makeClip({ id: 'c3', bereich: 3, start: 0, dauer: 10 }),
        ],
      },
    ],
    [
      'alle',
      {
        version: 1,
        clips: [makeClip({ id: 'c1', bereich: 'alle', start: 0, dauer: 10 })],
      },
    ],
    [
      'multi-scene',
      {
        version: 1,
        clips: [
          makeClip({ id: 'm1', bereich: 1, start: 0, dauer: 10 }),
          makeClip({ id: 'm2', bereich: 2, start: 0, dauer: 10 }),
          makeClip({ id: 'm3', bereich: 3, start: 0, dauer: 10 }),
          makeClip({ id: 'w1', bereich: 'alle', start: 10, dauer: 4 }),
        ],
      },
    ],
  ];

  it.each(cases)('round-trips %s idempotently', (_name, timeline) => {
    const scenes = timelineToScenes(timeline);
    const rebuilt = scenesToTimeline(scenes);

    expect(rebuilt).toEqual(timeline);
    expect(timelineToScenes(rebuilt)).toEqual(scenes);
    expect(scenesToTimeline(timelineToScenes(rebuilt))).toEqual(rebuilt);
    expect(isMobileSceneCompatible(timeline)).toBe(true);
  });
});

describe('mobileScenes: isMobileSceneCompatible', () => {
  const valid = (): Timeline => ({
    version: 1,
    clips: [makeClip({ id: 'c1', bereich: 1, start: 0, dauer: 10 })],
  });

  it('accepts a clean single-monitor timeline', () => {
    expect(isMobileSceneCompatible(valid())).toBe(true);
  });

  it('rejects time gaps between buckets', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [
        makeClip({ id: 'c1', bereich: 1, start: 0, dauer: 10 }),
        makeClip({ id: 'c2', bereich: 1, start: 15, dauer: 10 }),
      ],
    };
    expect(isMobileSceneCompatible(timeline)).toBe(false);
  });

  it('rejects unequal dauer within a bucket', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [
        makeClip({ id: 'c1', bereich: 1, start: 0, dauer: 10 }),
        makeClip({ id: 'c2', bereich: 2, start: 0, dauer: 5 }),
      ],
    };
    expect(isMobileSceneCompatible(timeline)).toBe(false);
  });

  it('rejects mixed alle and monitor clips in the same bucket', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [
        makeClip({ id: 'c1', bereich: 'alle', start: 0, dauer: 10 }),
        makeClip({ id: 'c2', bereich: 1, start: 0, dauer: 10 }),
      ],
    };
    expect(isMobileSceneCompatible(timeline)).toBe(false);
  });

  it('rejects non-zero verschiebung', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [
        makeClip({ id: 'c1', bereich: 1, start: 0, dauer: 10, verschiebung: { x: 12, y: 0 } }),
      ],
    };
    expect(isMobileSceneCompatible(timeline)).toBe(false);
  });

  it('rejects overlapping staggered clips', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [
        makeClip({ id: 'c1', bereich: 1, start: 0, dauer: 10 }),
        makeClip({ id: 'c2', bereich: 2, start: 5, dauer: 10 }),
      ],
    };
    expect(isMobileSceneCompatible(timeline)).toBe(false);
  });
});

describe('mobileScenes: scene mutations', () => {
  it('assignAssetToMonitor forces projektion monitor even for 16:9 landscape assets', () => {
    const landscape = makeAsset({ breite: 1920, hoehe: 1080, originalName: 'quer.jpg' });
    const scene = createEmptyScene('monitors');
    const next = assignAssetToMonitor([scene], scene.id, 1, landscape);
    const updated = next[0]!;

    expect(updated.mode).toBe('monitors');
    expect(updated.dauer).toBe(DEFAULT_MOBILE_IMAGE_DURATION);
    if (updated.mode !== 'monitors') throw new Error('expected monitors scene');
    expect(updated.clips[1]).toMatchObject({
      assetId: landscape.id,
      bereich: 1,
      projektion: 'monitor',
      dauer: DEFAULT_MOBILE_IMAGE_DURATION,
      einpassung: 'füllen',
    });
    expect(updated.clips[1]!.versatz).toEqual({ x: 0, y: 0 });
  });

  it('setSceneDuration updates all clips in the scene identically', () => {
    const asset = makeAsset();
    const first = createEmptyScene('monitors');
    const second = createEmptyScene('monitors');
    let scenes = assignAssetToMonitor([first, second], first.id, 1, asset);
    scenes = assignAssetToMonitor(scenes, first.id, 2, asset);
    scenes = assignAssetToMonitor(scenes, first.id, 3, asset);

    const next = setSceneDuration(scenes, first.id, 7.5);

    const target = next.find((s) => s.id === first.id)!;
    expect(target.dauer).toBe(7.5);
    if (target.mode !== 'monitors') throw new Error('expected monitors scene');
    expect([1, 2, 3].map((slot) => target.clips[slot as 1 | 2 | 3]?.dauer)).toEqual([7.5, 7.5, 7.5]);

    const untouched = next.find((s) => s.id === second.id)!;
    expect(untouched.dauer).toBe(DEFAULT_MOBILE_IMAGE_DURATION);
  });

  it('setSceneDuration also updates a full-wall clip', () => {
    const scene = createEmptyScene('alle');
    const next = setSceneDuration([scene], scene.id, 12.25);
    const updated = next[0]!;
    expect(updated.mode).toBe('alle');
    if (updated.mode !== 'alle') throw new Error('expected alle scene');
    expect(updated.dauer).toBe(12.25);
    expect(updated.clip).toBeNull();
  });
});

describe('mobileScenes: rotation helpers', () => {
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

describe('mobileScenes: pan / overhang geometry', () => {
  it('returns canPan false for an exact 9:16 photo on a 9:16 monitor', () => {
    const asset = makeAsset({ breite: 1080, hoehe: 1920 });
    const clip = makeClip({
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
    const asset = makeAsset({ breite: 1920, hoehe: 1080 });
    const clip = makeClip({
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
    const asset = makeAsset({ breite: 1920, hoehe: 1080 });
    const clip = makeClip({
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

describe('mobileScenes: pruneDeletedAssetFromScenes', () => {
  it('removes deleted-asset clips and drops emptied scenes', () => {
    const deletedId = 'asset-deleted';
    const keptId = 'asset-kept';

    const scenes = [
      {
        id: 'scene-mixed',
        mode: 'monitors' as const,
        clips: {
          1: makeClip({ id: 'c1', assetId: deletedId, bereich: 1, start: 0, dauer: 10 }),
          2: makeClip({ id: 'c2', assetId: keptId, bereich: 2, start: 0, dauer: 10 }),
        },
        dauer: 10,
      },
      {
        id: 'scene-alle-deleted',
        mode: 'alle' as const,
        clip: makeClip({ id: 'c3', assetId: deletedId, bereich: 'alle', start: 10, dauer: 10 }),
        dauer: 10,
      },
      {
        id: 'scene-kept',
        mode: 'monitors' as const,
        clips: {
          3: makeClip({ id: 'c4', assetId: keptId, bereich: 3, start: 20, dauer: 10 }),
        },
        dauer: 10,
      },
      {
        id: 'scene-all-slots-deleted',
        mode: 'monitors' as const,
        clips: {
          1: makeClip({ id: 'c5', assetId: deletedId, bereich: 1, start: 30, dauer: 10 }),
          3: makeClip({ id: 'c6', assetId: deletedId, bereich: 3, start: 30, dauer: 10 }),
        },
        dauer: 10,
      },
    ];

    const result = pruneDeletedAssetFromScenes(scenes, deletedId);

    expect(result.removedCount).toBe(4);
    expect(result.droppedSceneCount).toBe(2);
    expect(result.scenes.map((s) => s.id)).toEqual(['scene-mixed', 'scene-kept']);

    const mixed = result.scenes[0]!;
    expect(mixed.mode).toBe('monitors');
    if (mixed.mode !== 'monitors') throw new Error('expected monitors scene');
    expect(mixed.clips[1]).toBeUndefined();
    expect(mixed.clips[2]).toMatchObject({ id: 'c2', assetId: keptId });

    // Input scenes stay untouched.
    const firstOriginal = scenes[0]!;
    if (firstOriginal.mode !== 'monitors') throw new Error('expected monitors scene');
    expect(firstOriginal.clips[1]).toBeDefined();
    expect(scenes).toHaveLength(4);
  });

  it('returns the original scenes reference when nothing matches', () => {
    const scenes = [
      {
        id: 'scene-1',
        mode: 'monitors' as const,
        clips: { 1: makeClip({ id: 'c1', assetId: 'other', bereich: 1, start: 0, dauer: 10 }) },
        dauer: 10,
      },
    ];

    const result = pruneDeletedAssetFromScenes(scenes, 'asset-missing');
    expect(result.removedCount).toBe(0);
    expect(result.droppedSceneCount).toBe(0);
    expect(result.scenes).toBe(scenes);
  });
});

describe('mobileScenes: assignAssetsToMonitors', () => {
  const a = makeAsset({ id: 'a' });
  const b = makeAsset({ id: 'b' });
  const c = makeAsset({ id: 'c' });
  const d = makeAsset({ id: 'd' });

  function slotAssets(scene: ReturnType<typeof createEmptyScene>) {
    if (scene.mode !== 'monitors') throw new Error('expected monitors scene');
    return [1, 2, 3].map((slot) => scene.clips[slot as 1 | 2 | 3]?.assetId ?? null);
  }

  it('distributes three assets across free slots 1 → 2 → 3 of an empty scene', () => {
    const scene = createEmptyScene('monitors');
    const { scenes, placements } = assignAssetsToMonitors([scene], scene.id, 1, [a, b, c]);

    expect(scenes).toHaveLength(1);
    expect(slotAssets(scenes[0]!)).toEqual(['a', 'b', 'c']);
    expect(placements).toEqual([
      { assetId: 'a', sceneId: scene.id, slot: 1 },
      { assetId: 'b', sceneId: scene.id, slot: 2 },
      { assetId: 'c', sceneId: scene.id, slot: 3 },
    ]);
    const updated = scenes[0]!;
    if (updated.mode !== 'monitors') throw new Error('expected monitors scene');
    expect(updated.clips[1]).toMatchObject({ bereich: 1, projektion: 'monitor' });
    expect(updated.clips[3]).toMatchObject({ bereich: 3, projektion: 'monitor' });
  });

  it('starts at the preferred slot and never overwrites occupied slots', () => {
    const scene = createEmptyScene('monitors');
    const seeded = assignAssetToMonitor([scene], scene.id, 1, d);
    const { scenes, placements } = assignAssetsToMonitors(seeded, scene.id, 2, [a, b]);

    expect(scenes).toHaveLength(1);
    expect(slotAssets(scenes[0]!)).toEqual(['d', 'a', 'b']);
    expect(placements.map((p) => p.slot)).toEqual([2, 3]);
  });

  it('spills into a new monitors scene right after the full one', () => {
    const first = createEmptyScene('monitors');
    const last = createEmptyScene('monitors');
    let seeded = assignAssetToMonitor([first, last], first.id, 1, d);
    seeded = assignAssetToMonitor(seeded, first.id, 2, d);

    const { scenes, placements } = assignAssetsToMonitors(seeded, first.id, 1, [a, b, c]);

    expect(scenes).toHaveLength(3);
    expect(scenes[0]!.id).toBe(first.id);
    expect(scenes[2]!.id).toBe(last.id);
    expect(slotAssets(scenes[0]!)).toEqual(['d', 'd', 'a']);
    expect(slotAssets(scenes[1]!)).toEqual(['b', 'c', null]);
    expect(placements[0]).toEqual({ assetId: 'a', sceneId: first.id, slot: 3 });
    expect(placements[1]).toEqual({ assetId: 'b', sceneId: scenes[1]!.id, slot: 1 });
    expect(placements[2]).toEqual({ assetId: 'c', sceneId: scenes[1]!.id, slot: 2 });
  });

  it('leaves an occupied full-wall scene untouched and fills a new monitors scene after it', () => {
    const wall = createEmptyScene('alle');
    const seeded = assignAssetToFullWall([wall], wall.id, d);
    const { scenes, placements } = assignAssetsToMonitors(seeded, wall.id, 1, [a]);

    expect(scenes).toHaveLength(2);
    expect(scenes[0]).toBe(seeded[0]);
    expect(slotAssets(scenes[1]!)).toEqual(['a', null, null]);
    expect(placements).toEqual([{ assetId: 'a', sceneId: scenes[1]!.id, slot: 1 }]);
  });

  it('returns the input unchanged for no assets or an unknown scene', () => {
    const scene = createEmptyScene('monitors');
    const list = [scene];
    expect(assignAssetsToMonitors(list, scene.id, 1, []).scenes).toBe(list);
    expect(assignAssetsToMonitors(list, 'missing', 1, [a]).scenes).toBe(list);
  });
});

describe('mobileScenes: switchSceneMode preferred slot', () => {
  const a = makeAsset({ id: 'a', originalName: 'a.jpg' });
  const b = makeAsset({ id: 'b', originalName: 'b.jpg' });
  const c = makeAsset({ id: 'c', originalName: 'c.jpg' });

  function threeMonitorScene() {
    const scene = createEmptyScene('monitors');
    let scenes = assignAssetToMonitor([scene], scene.id, 1, a);
    scenes = assignAssetToMonitor(scenes, scene.id, 2, b);
    scenes = assignAssetToMonitor(scenes, scene.id, 3, c);
    return { scenes, sceneId: scene.id };
  }

  it('picks the preferred monitor clip when switching monitors -> alle', () => {
    const { scenes, sceneId } = threeMonitorScene();

    const next = switchSceneMode(scenes, sceneId, 'alle', 2);
    const updated = next[0]!;
    expect(updated.mode).toBe('alle');
    if (updated.mode !== 'alle') throw new Error('expected alle scene');
    expect(updated.clip).toMatchObject({
      assetId: 'b',
      bereich: 'alle',
      projektion: 'wand',
    });

    const third = switchSceneMode(scenes, sceneId, 'alle', 3)[0]!;
    if (third.mode !== 'alle') throw new Error('expected alle scene');
    expect(third.clip?.assetId).toBe('c');
  });

  it('falls back to the first occupied monitor when the preferred slot is empty', () => {
    const scene = createEmptyScene('monitors');
    let scenes = assignAssetToMonitor([scene], scene.id, 2, b);
    scenes = assignAssetToMonitor(scenes, scene.id, 3, c);

    const next = switchSceneMode(scenes, scene.id, 'alle', 1)[0]!;
    if (next.mode !== 'alle') throw new Error('expected alle scene');
    expect(next.clip?.assetId).toBe('b');

    const empty = createEmptyScene('monitors');
    const stillEmpty = switchSceneMode([empty], empty.id, 'alle', 2)[0]!;
    expect(stillEmpty.mode).toBe('alle');
    if (stillEmpty.mode !== 'alle') throw new Error('expected alle scene');
    expect(stillEmpty.clip).toBeNull();
  });
});

describe('mobileScenes: updateAllSceneClips / clearAllSceneClips', () => {
  const a = makeAsset({ id: 'a' });
  const b = makeAsset({ id: 'b' });

  it('updates all occupied monitor clips and leaves empty slots empty', () => {
    const scene = createEmptyScene('monitors');
    let scenes = assignAssetToMonitor([scene], scene.id, 1, a);
    scenes = assignAssetToMonitor(scenes, scene.id, 3, b);

    const next = updateAllSceneClips(scenes, scene.id, () => ({
      einpassung: 'einpassen',
      drehung: 90,
    }));
    const target = next[0]!;
    if (target.mode !== 'monitors') throw new Error('expected monitors scene');
    expect(target.clips[1]).toMatchObject({ assetId: 'a', einpassung: 'einpassen', drehung: 90 });
    expect(target.clips[3]).toMatchObject({ assetId: 'b', einpassung: 'einpassen', drehung: 90 });
    expect(target.clips[2]).toBeUndefined();

    // Patch callback receives each clip (e.g. stepRotation90 per clip).
    const rotated = updateAllSceneClips(next, scene.id, (clip) => ({
      drehung: stepRotation90(clip.drehung),
    }))[0]!;
    if (rotated.mode !== 'monitors') throw new Error('expected monitors scene');
    expect(rotated.clips[1]?.drehung).toBe(-180);
    expect(rotated.clips[3]?.drehung).toBe(-180);

    // Input scenes stay untouched.
    const original = scenes[0]!;
    if (original.mode !== 'monitors') throw new Error('expected monitors scene');
    expect(original.clips[1]!.einpassung).toBe('füllen');
  });

  it('updates the single clip of an alle scene', () => {
    const scene = createEmptyScene('alle');
    const scenes = assignAssetToFullWall([scene], scene.id, a);

    const next = updateAllSceneClips(scenes, scene.id, () => ({ einpassung: 'einpassen' }));
    const target = next[0]!;
    if (target.mode !== 'alle') throw new Error('expected alle scene');
    expect(target.clip).toMatchObject({ assetId: 'a', bereich: 'alle', einpassung: 'einpassen' });

    // An empty alle scene is left unchanged.
    const empty = createEmptyScene('alle');
    const untouched = updateAllSceneClips([empty], empty.id, () => ({ einpassung: 'einpassen' }));
    expect(untouched[0]).toBe(empty);
  });

  it('clearAllSceneClips clears every clip in monitors and alle scenes', () => {
    const monitors = createEmptyScene('monitors');
    let scenes = assignAssetToMonitor([monitors], monitors.id, 1, a);
    scenes = assignAssetToMonitor(scenes, monitors.id, 2, b);
    const wall = createEmptyScene('alle');
    scenes = [...scenes, ...assignAssetToFullWall([wall], wall.id, a)];

    const clearedMonitors = clearAllSceneClips(scenes, monitors.id);
    const m = clearedMonitors[0]!;
    if (m.mode !== 'monitors') throw new Error('expected monitors scene');
    expect(m.clips).toEqual({});
    expect(clearedMonitors[1]).toBe(scenes[1]);

    const clearedWall = clearAllSceneClips(scenes, wall.id);
    const w = clearedWall[1]!;
    if (w.mode !== 'alle') throw new Error('expected alle scene');
    expect(w.clip).toBeNull();
    expect(clearedWall[0]).toBe(scenes[0]);

    // Already-empty scenes keep their identity.
    const emptyMonitors = createEmptyScene('monitors');
    expect(clearAllSceneClips([emptyMonitors], emptyMonitors.id)[0]).toBe(emptyMonitors);
    const emptyWall = createEmptyScene('alle');
    expect(clearAllSceneClips([emptyWall], emptyWall.id)[0]).toBe(emptyWall);
  });
});
