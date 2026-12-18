import {
  DURATION_TOLERANCE_SECONDS,
  normalizeDrehung,
  resolveClipLayout,
  type Asset,
  type Clip,
  type Timeline,
  type Versatz,
} from '@videowand/shared';

export type MonitorSlot = 1 | 2 | 3;

export type MobileScene =
  | { id: string; mode: 'alle'; clip: Clip | null; dauer: number }
  | { id: string; mode: 'monitors'; clips: Partial<Record<MonitorSlot, Clip>>; dauer: number };

export const DEFAULT_MOBILE_IMAGE_DURATION = 10;
const MIN_SCENE_DURATION = 0.1;
const SLOTS: readonly MonitorSlot[] = [1, 2, 3];

export function roundMs(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

let idCounter = 0;
function uniqueId(prefix: string): string {
  idCounter += 1;
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${rand}`;
}

// ---------------------------------------------------------------------------
// Scene helpers
// ---------------------------------------------------------------------------

/** Clips of a scene in slot order (monitors) or the single full-wall clip. */
export function sceneClips(scene: MobileScene): Clip[] {
  if (scene.mode === 'alle') return scene.clip ? [scene.clip] : [];
  const out: Clip[] = [];
  for (const slot of SLOTS) {
    const c = scene.clips[slot];
    if (c) out.push(c);
  }
  return out;
}

export function isSceneEmpty(scene: MobileScene): boolean {
  return sceneClips(scene).length === 0;
}

function sceneDuration(scene: MobileScene): number {
  return roundMs(Math.max(MIN_SCENE_DURATION, scene.dauer));
}

function effectiveProjektion(clip: Pick<Clip, 'bereich' | 'projektion'>): 'wand' | 'monitor' {
  return clip.bereich === 'alle' ? 'wand' : (clip.projektion ?? 'monitor');
}

function hasShift(clip: Clip): boolean {
  const v = clip.verschiebung;
  if (!v) return false;
  return !(Math.abs(v.x) <= 0.01 && Math.abs(v.y) <= 0.01);
}

// ---------------------------------------------------------------------------
// Scene <-> Timeline
// ---------------------------------------------------------------------------

function normalizeSceneClip(
  clip: Clip,
  bereich: Clip['bereich'],
  start: number,
  dauer: number,
  usedIds: Set<string>,
): Clip {
  let id = clip.id && !usedIds.has(clip.id) ? clip.id : '';
  if (!id) {
    const base = clip.id || 'clip';
    let n = 2;
    id = `${base}-${n}`;
    while (usedIds.has(id)) {
      n += 1;
      id = `${base}-${n}`;
    }
  }
  usedIds.add(id);

  const { verschiebung: _verschiebung, drehung, ...rest } = clip;
  void _verschiebung;
  const next: Clip = {
    ...rest,
    id,
    bereich,
    projektion: bereich === 'alle' ? 'wand' : 'monitor',
    start,
    dauer,
  };
  const d = normalizeDrehung(drehung);
  if (d !== 0) next.drehung = d;
  return next;
}

export function scenesToTimeline(scenes: MobileScene[]): Timeline {
  const clips: Clip[] = [];
  const usedIds = new Set<string>();
  let cursor = 0;
  for (const scene of scenes) {
    if (isSceneEmpty(scene)) continue;
    const start = roundMs(cursor);
    const dauer = sceneDuration(scene);
    if (scene.mode === 'alle') {
      if (scene.clip) clips.push(normalizeSceneClip(scene.clip, 'alle', start, dauer, usedIds));
    } else {
      for (const slot of SLOTS) {
        const c = scene.clips[slot];
        if (c) clips.push(normalizeSceneClip(c, slot, start, dauer, usedIds));
      }
    }
    cursor = roundMs(cursor + dauer);
  }
  return { version: 1, clips };
}

function bucketClips(clips: Clip[]): Clip[][] {
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  const buckets: Clip[][] = [];
  for (const clip of sorted) {
    const current = buckets[buckets.length - 1];
    if (current && Math.abs(clip.start - current[0]!.start) <= DURATION_TOLERANCE_SECONDS) {
      current.push(clip);
    } else {
      buckets.push([clip]);
    }
  }
  return buckets;
}

export function timelineToScenes(timeline: Timeline): MobileScene[] {
  if (timeline.clips.length === 0) return [];
  return bucketClips(timeline.clips).map((bucket): MobileScene => {
    const first = bucket[0]!;
    const dauer = roundMs(Math.max(...bucket.map((c) => c.dauer)));
    const id = `scene-${first.id}`;
    const alle = bucket.find((c) => c.bereich === 'alle');
    if (alle) return { id, mode: 'alle', clip: { ...alle }, dauer };
    const clips: Partial<Record<MonitorSlot, Clip>> = {};
    for (const c of bucket) {
      if (c.bereich === 1 || c.bereich === 2 || c.bereich === 3) {
        if (!clips[c.bereich]) clips[c.bereich] = { ...c };
      }
    }
    return { id, mode: 'monitors', clips, dauer };
  });
}

/** True only when the timeline survives a Scene round-trip without silent shifts or data loss. */
export function isMobileSceneCompatible(timeline: Timeline): boolean {
  const tol = DURATION_TOLERANCE_SECONDS;
  if (timeline.clips.length === 0) return true;
  const seenIds = new Set<string>();
  for (const c of timeline.clips) {
    if (!c.id || seenIds.has(c.id)) return false;
    seenIds.add(c.id);
    if (!Number.isFinite(c.start) || !Number.isFinite(c.dauer) || c.dauer < MIN_SCENE_DURATION) return false;
  }

  const buckets = bucketClips(timeline.clips);
  let expectedStart = 0;
  for (const bucket of buckets) {
    const start = bucket[0]!.start;
    const dauer = bucket[0]!.dauer;
    if (Math.abs(start - expectedStart) > tol) return false;

    for (const c of bucket) {
      if (Math.abs(c.start - start) > tol) return false;
      if (Math.abs(c.dauer - dauer) > tol) return false;
      if (hasShift(c)) return false;
      if (c.bereich === 'alle') {
        if (c.projektion === 'monitor') return false;
      } else if (c.projektion !== undefined && c.projektion !== 'monitor') {
        return false;
      }
    }

    const hasAlle = bucket.some((c) => c.bereich === 'alle');
    if (hasAlle) {
      if (bucket.length !== 1) return false;
    } else {
      const slots = new Set<unknown>();
      for (const c of bucket) {
        if (c.bereich !== 1 && c.bereich !== 2 && c.bereich !== 3) return false;
        if (slots.has(c.bereich)) return false;
        slots.add(c.bereich);
      }
    }
    expectedStart = start + dauer;
  }

  // Exact round trip.
  const roundTrip = scenesToTimeline(timelineToScenes(timeline));
  if (roundTrip.clips.length !== timeline.clips.length) return false;
  const byId = new Map(roundTrip.clips.map((c) => [c.id, c]));
  if (byId.size !== roundTrip.clips.length) return false;
  for (const orig of timeline.clips) {
    const rt = byId.get(orig.id);
    if (!rt) return false;
    if (rt.assetId !== orig.assetId) return false;
    if (rt.bereich !== orig.bereich) return false;
    if (effectiveProjektion(rt) !== effectiveProjektion(orig)) return false;
    if (Math.abs(rt.start - orig.start) > tol) return false;
    if (Math.abs(rt.dauer - orig.dauer) > tol) return false;
    if (rt.einpassung !== orig.einpassung) return false;
    if (Math.abs((rt.inPunkt ?? 0) - (orig.inPunkt ?? 0)) > tol) return false;
    if (Math.abs((rt.versatz?.x ?? 0) - (orig.versatz?.x ?? 0)) > 1e-6) return false;
    if (Math.abs((rt.versatz?.y ?? 0) - (orig.versatz?.y ?? 0)) > 1e-6) return false;
    if (Math.abs(normalizeDrehung(rt.drehung) - normalizeDrehung(orig.drehung)) > 0.01) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

export interface SceneBounds {
  id: string;
  start: number;
  end: number;
  dauer: number;
  isEmpty: boolean;
}

export function getSceneBounds(scenes: MobileScene[]): { bounds: SceneBounds[]; totalDuration: number } {
  const bounds: SceneBounds[] = [];
  let cursor = 0;
  for (const scene of scenes) {
    if (isSceneEmpty(scene)) {
      bounds.push({ id: scene.id, start: cursor, end: cursor, dauer: scene.dauer, isEmpty: true });
      continue;
    }
    const dauer = sceneDuration(scene);
    const start = roundMs(cursor);
    const end = roundMs(cursor + dauer);
    bounds.push({ id: scene.id, start, end, dauer, isEmpty: false });
    cursor = end;
  }
  return { bounds, totalDuration: cursor };
}

export function findActiveSceneIndex(scenes: MobileScene[], currentTime: number): number {
  const { bounds, totalDuration } = getSceneBounds(scenes);
  let lastNonEmpty = -1;
  let match = -1;
  bounds.forEach((b, i) => {
    if (b.isEmpty) return;
    lastNonEmpty = i;
    if (currentTime >= b.start && currentTime < b.end) match = i;
  });
  if (lastNonEmpty < 0) return 0;
  if (match >= 0) return match;
  if (currentTime >= totalDuration) return lastNonEmpty;
  return 0;
}

// ---------------------------------------------------------------------------
// Mutations (pure)
// ---------------------------------------------------------------------------

function durationForAsset(asset: Pick<Asset, 'typ' | 'dauer'>): number {
  return asset.typ === 'video' && typeof asset.dauer === 'number' && asset.dauer > 0
    ? roundMs(asset.dauer)
    : DEFAULT_MOBILE_IMAGE_DURATION;
}

function makeClip(asset: Asset, bereich: Clip['bereich'], dauer: number): Clip {
  const clip: Clip = {
    id: uniqueId('clip'),
    assetId: asset.id,
    bereich,
    projektion: bereich === 'alle' ? 'wand' : 'monitor',
    start: 0,
    dauer,
    einpassung: 'füllen',
    versatz: { x: 0, y: 0 },
  };
  if (asset.typ === 'video') clip.inPunkt = 0;
  return clip;
}

function mapScene(scenes: MobileScene[], sceneId: string, fn: (scene: MobileScene) => MobileScene): MobileScene[] {
  let changed = false;
  const next = scenes.map((s) => {
    if (s.id !== sceneId) return s;
    changed = true;
    return fn(s);
  });
  return changed ? next : scenes;
}

export function createEmptyScene(mode: 'monitors' | 'alle' = 'monitors'): MobileScene {
  const id = uniqueId('scene');
  return mode === 'alle'
    ? { id, mode: 'alle', clip: null, dauer: DEFAULT_MOBILE_IMAGE_DURATION }
    : { id, mode: 'monitors', clips: {}, dauer: DEFAULT_MOBILE_IMAGE_DURATION };
}

function toMonitorsScene(scene: MobileScene): Extract<MobileScene, { mode: 'monitors' }> {
  if (scene.mode === 'monitors') return scene;
  if (!scene.clip) return { id: scene.id, mode: 'monitors', clips: {}, dauer: scene.dauer };
  const { verschiebung: _v, ...rest } = scene.clip;
  void _v;
  return {
    id: scene.id,
    mode: 'monitors',
    clips: { 1: { ...rest, bereich: 1, projektion: 'monitor' } },
    dauer: scene.dauer,
  };
}

function toAlleScene(
  scene: MobileScene,
  preferredSlot?: MonitorSlot,
): Extract<MobileScene, { mode: 'alle' }> {
  if (scene.mode === 'alle') return scene;
  const preferred = preferredSlot ? scene.clips[preferredSlot] : undefined;
  const first = preferred ?? sceneClips(scene)[0];
  if (!first) return { id: scene.id, mode: 'alle', clip: null, dauer: scene.dauer };
  const { verschiebung: _v, ...rest } = first;
  void _v;
  return {
    id: scene.id,
    mode: 'alle',
    clip: { ...rest, bereich: 'alle', projektion: 'wand' },
    dauer: scene.dauer,
  };
}

export function assignAssetToMonitor(
  scenes: MobileScene[],
  sceneId: string,
  slot: MonitorSlot,
  asset: Asset,
): MobileScene[] {
  return mapScene(scenes, sceneId, (scene) => {
    const wasEmpty = isSceneEmpty(scene);
    const monitors = toMonitorsScene(scene);
    const dauer = wasEmpty ? durationForAsset(asset) : monitors.dauer;
    return {
      ...monitors,
      dauer,
      clips: { ...monitors.clips, [slot]: makeClip(asset, slot, dauer) },
    };
  });
}

export interface MultiMonitorPlacement {
  assetId: string;
  sceneId: string;
  slot: MonitorSlot;
}

/**
 * Auto-places several assets onto free monitor slots without overwriting existing clips.
 * Starts at `preferredSlot` in the target scene (an empty `alle` scene becomes `monitors`; an occupied
 * `alle` scene is left untouched and new `monitors` scenes follow it). When no free slot remains,
 * a new empty `monitors` scene is appended after the current one and filled from slot 1.
 */
export function assignAssetsToMonitors(
  scenes: MobileScene[],
  sceneId: string,
  preferredSlot: MonitorSlot,
  assets: Asset[],
): { scenes: MobileScene[]; placements: MultiMonitorPlacement[] } {
  if (assets.length === 0) return { scenes, placements: [] };
  let index = scenes.findIndex((s) => s.id === sceneId);
  if (index < 0) return { scenes, placements: [] };

  const next = [...scenes];
  const placements: MultiMonitorPlacement[] = [];

  const first = next[index]!;
  if (first.mode === 'alle') {
    if (isSceneEmpty(first)) {
      next[index] = toMonitorsScene(first);
    } else {
      next.splice(index + 1, 0, createEmptyScene('monitors'));
      index += 1;
    }
  }

  let order: MonitorSlot[] = [preferredSlot, ...SLOTS.filter((s) => s !== preferredSlot)];
  for (const asset of assets) {
    let scene = next[index] as Extract<MobileScene, { mode: 'monitors' }>;
    let slot = order.find((s) => !scene.clips[s]);
    if (slot === undefined) {
      next.splice(index + 1, 0, createEmptyScene('monitors'));
      index += 1;
      scene = next[index] as Extract<MobileScene, { mode: 'monitors' }>;
      order = [...SLOTS];
      slot = 1;
    }
    const wasEmpty = isSceneEmpty(scene);
    const dauer = wasEmpty ? durationForAsset(asset) : scene.dauer;
    next[index] = { ...scene, dauer, clips: { ...scene.clips, [slot]: makeClip(asset, slot, dauer) } };
    placements.push({ assetId: asset.id, sceneId: scene.id, slot });
  }
  return { scenes: next, placements };
}

export function assignAssetToFullWall(scenes: MobileScene[], sceneId: string, asset: Asset): MobileScene[] {
  return mapScene(scenes, sceneId, (scene) => {
    const dauer = isSceneEmpty(scene) ? durationForAsset(asset) : scene.dauer;
    return { id: scene.id, mode: 'alle', clip: makeClip(asset, 'alle', dauer), dauer };
  });
}

export function applySameAssetToAllThree(scenes: MobileScene[], sceneId: string, asset: Asset): MobileScene[] {
  return mapScene(scenes, sceneId, (scene) => {
    const dauer = isSceneEmpty(scene) ? durationForAsset(asset) : scene.dauer;
    return {
      id: scene.id,
      mode: 'monitors',
      dauer,
      clips: { 1: makeClip(asset, 1, dauer), 2: makeClip(asset, 2, dauer), 3: makeClip(asset, 3, dauer) },
    };
  });
}

export function switchSceneMode(
  scenes: MobileScene[],
  sceneId: string,
  nextMode: 'monitors' | 'alle',
  preferredSlot?: MonitorSlot,
): MobileScene[] {
  return mapScene(scenes, sceneId, (scene) => {
    if (scene.mode === nextMode) return scene;
    return nextMode === 'alle' ? toAlleScene(scene, preferredSlot) : toMonitorsScene(scene);
  });
}

export function clearSceneSlot(scenes: MobileScene[], sceneId: string, slot: MonitorSlot | 'alle'): MobileScene[] {
  return mapScene(scenes, sceneId, (scene) => {
    if (scene.mode === 'alle') {
      return slot === 'alle' ? { ...scene, clip: null } : scene;
    }
    if (slot === 'alle') return scene;
    const { [slot]: _removed, ...rest } = scene.clips;
    void _removed;
    return { ...scene, clips: rest };
  });
}

export function deleteScene(scenes: MobileScene[], sceneId: string): MobileScene[] {
  return scenes.filter((s) => s.id !== sceneId);
}

export function reorderScene(scenes: MobileScene[], fromIndex: number, toIndex: number): MobileScene[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    fromIndex >= scenes.length ||
    toIndex < 0 ||
    toIndex >= scenes.length
  ) {
    return scenes;
  }
  const next = [...scenes];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

export function setSceneDuration(scenes: MobileScene[], sceneId: string, dauer: number): MobileScene[] {
  const value = roundMs(Math.max(MIN_SCENE_DURATION, Number.isFinite(dauer) ? dauer : MIN_SCENE_DURATION));
  return mapScene(scenes, sceneId, (scene) => {
    if (scene.mode === 'alle') {
      return { ...scene, dauer: value, clip: scene.clip ? { ...scene.clip, dauer: value } : null };
    }
    const clips: Partial<Record<MonitorSlot, Clip>> = {};
    for (const slot of SLOTS) {
      const c = scene.clips[slot];
      if (c) clips[slot] = { ...c, dauer: value };
    }
    return { ...scene, dauer: value, clips };
  });
}

function patchClip(clip: Clip, patch: Partial<Clip>, asset?: Asset): Clip {
  const next: Clip = { ...clip, ...patch, id: clip.id };
  if (patch.inPunkt !== undefined) {
    const max =
      asset && typeof asset.dauer === 'number' && asset.dauer > 0
        ? Math.max(0, asset.dauer - DURATION_TOLERANCE_SECONDS - 0.01)
        : Number.POSITIVE_INFINITY;
    next.inPunkt = clamp(Number.isFinite(patch.inPunkt) ? patch.inPunkt : 0, 0, max);
  }
  if (patch.versatz !== undefined) {
    next.versatz = { x: clamp(patch.versatz.x, -1, 1), y: clamp(patch.versatz.y, -1, 1) };
  }
  if ('drehung' in patch) {
    const d = normalizeDrehung(patch.drehung);
    if (d === 0) delete next.drehung;
    else next.drehung = d;
  }
  return next;
}

export function updateSceneClip(
  scenes: MobileScene[],
  sceneId: string,
  clipId: string,
  patch: Partial<Clip>,
  asset?: Asset,
): MobileScene[] {
  return mapScene(scenes, sceneId, (scene) => {
    if (scene.mode === 'alle') {
      if (!scene.clip || scene.clip.id !== clipId) return scene;
      return { ...scene, clip: patchClip(scene.clip, patch, asset) };
    }
    const clips: Partial<Record<MonitorSlot, Clip>> = { ...scene.clips };
    let changed = false;
    for (const slot of SLOTS) {
      const c = clips[slot];
      if (c && c.id === clipId) {
        clips[slot] = patchClip(c, patch, asset);
        changed = true;
      }
    }
    return changed ? { ...scene, clips } : scene;
  });
}

/** Patches every occupied clip of a scene at once (full-wall clip or all monitor slots). */
export function updateAllSceneClips(
  scenes: MobileScene[],
  sceneId: string,
  getPatch: (clip: Clip) => Partial<Clip>,
  assetById?: ReadonlyMap<string, Asset>,
): MobileScene[] {
  return mapScene(scenes, sceneId, (scene) => {
    if (scene.mode === 'alle') {
      if (!scene.clip) return scene;
      return { ...scene, clip: patchClip(scene.clip, getPatch(scene.clip), assetById?.get(scene.clip.assetId)) };
    }
    let changed = false;
    const clips: Partial<Record<MonitorSlot, Clip>> = {};
    for (const slot of SLOTS) {
      const c = scene.clips[slot];
      if (!c) continue;
      clips[slot] = patchClip(c, getPatch(c), assetById?.get(c.assetId));
      changed = true;
    }
    return changed ? { ...scene, clips } : scene;
  });
}

/** Removes every clip of a scene (full-wall clip or all occupied monitor slots). */
export function clearAllSceneClips(scenes: MobileScene[], sceneId: string): MobileScene[] {
  return mapScene(scenes, sceneId, (scene) => {
    if (scene.mode === 'alle') {
      return scene.clip === null ? scene : { ...scene, clip: null };
    }
    if (Object.keys(scene.clips).length === 0) return scene;
    return { ...scene, clips: {} };
  });
}

export function pruneDeletedAssetFromScenes(
  scenes: MobileScene[],
  assetId: string,
): { scenes: MobileScene[]; removedCount: number; droppedSceneCount: number } {
  let removedCount = 0;
  let droppedSceneCount = 0;
  const next: MobileScene[] = [];
  for (const scene of scenes) {
    if (scene.mode === 'alle') {
      if (scene.clip?.assetId === assetId) {
        removedCount += 1;
        droppedSceneCount += 1;
        continue;
      }
      next.push(scene);
      continue;
    }
    const clips: Partial<Record<MonitorSlot, Clip>> = {};
    let removedHere = 0;
    let remaining = 0;
    for (const slot of SLOTS) {
      const c = scene.clips[slot];
      if (!c) continue;
      if (c.assetId === assetId) {
        removedHere += 1;
      } else {
        clips[slot] = c;
        remaining += 1;
      }
    }
    if (removedHere === 0) {
      next.push(scene);
      continue;
    }
    removedCount += removedHere;
    if (remaining === 0) {
      droppedSceneCount += 1;
      continue;
    }
    next.push({ ...scene, clips });
  }
  return { scenes: removedCount === 0 ? scenes : next, removedCount, droppedSceneCount };
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

/** Next clockwise 90° step using the normalized cycle 0 → 90 → -180 → -90 → 0. */
export function stepRotation90(current?: number): number {
  const n = normalizeDrehung(current);
  return normalizeDrehung((Math.floor(n / 90 + 1e-9) + 1) * 90);
}

export function computeClipPanOverhang(
  clip: Clip,
  asset: Asset,
  bezelPx: number,
): { overhangX: number; overhangY: number; canPan: boolean } {
  const layout = resolveClipLayout(clip, { width: asset.breite || 1, height: asset.hoehe || 1 }, bezelPx);
  const overhangX = Math.max(0, layout.destRect.width - layout.clipRect.width);
  const overhangY = Math.max(0, layout.destRect.height - layout.clipRect.height);
  const canPan =
    clip.einpassung === 'füllen' &&
    normalizeDrehung(clip.drehung ?? 0) === 0 &&
    (overhangX >= 1 || overhangY >= 1);
  return { overhangX, overhangY, canPan };
}

export function applyPanDelta(
  currentVersatz: Versatz | undefined,
  deltaWallPx: { x: number; y: number },
  overhang: { overhangX: number; overhangY: number },
): Versatz {
  const vx = currentVersatz?.x ?? 0;
  const vy = currentVersatz?.y ?? 0;
  const x = overhang.overhangX >= 1 ? clamp(vx - (2 * deltaWallPx.x) / overhang.overhangX, -1, 1) : 0;
  const y = overhang.overhangY >= 1 ? clamp(vy - (2 * deltaWallPx.y) / overhang.overhangY, -1, 1) : 0;
  return { x, y };
}
