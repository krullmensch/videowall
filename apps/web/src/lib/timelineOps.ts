import {
  clipsOverlap,
  createThreeMonitorClips,
  defaultAssetDuration,
  defaultProjektionForAsset,
  domainsCollide,
  normalizeDrehung,
  resolveClipLayout,
  videoLoopCycleDuration,
  type Asset,
  type Clip,
  type ClipBereich,
  type Timeline,
  type Versatz,
} from '@videowand/shared';

export type TrackTarget = 1 | 2 | 3 | 'alle';

export const MOBILE_IMAGE_DURATION = 10;
export const MIN_DAUER = 0.1;

const EPS = 1e-6;
const MONITORS: (1 | 2 | 3)[] = [1, 2, 3];

const ms = (n: number) => Math.round(n * 1000) / 1000;
const floorMs = (n: number) => Math.floor(n * 1000 + 1e-6) / 1000;
// `+ 0` turns the -0 that Math.ceil(-1e-6) yields into 0.
const ceilMs = (n: number) => Math.ceil(n * 1000 - 1e-6) / 1000 + 0;

let idCounter = 0;
function newClipId(): string {
  idCounter += 1;
  return `clip-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function buildDefaultClip(asset: Asset, bereich: ClipBereich, start: number, dauer?: number): Clip {
  return {
    id: newClipId(),
    assetId: asset.id,
    bereich,
    projektion: defaultProjektionForAsset(asset, bereich),
    start: ms(Math.max(0, start)),
    dauer: dauer === undefined ? defaultAssetDuration(asset) : ms(dauer),
    inPunkt: asset.typ === 'video' ? 0 : undefined,
    einpassung: 'füllen',
    versatz: { x: 0, y: 0 },
  };
}

export function hasClipConflict(candidate: Clip, clips: readonly Clip[]): boolean {
  return clips.some((c) => c.id !== candidate.id && clipsOverlap(candidate, c));
}

function collides(clips: readonly Clip[], probe: Clip): boolean {
  return hasClipConflict(probe, clips);
}

const probeClip = (bereich: ClipBereich, start: number, dauer: number, id = '__probe__'): Clip => ({
  id,
  assetId: '',
  bereich,
  start,
  dauer,
  einpassung: 'füllen',
});

/** Smallest start >= `at` at which a clip of `dauer` on `bereich` collides with nothing. */
export function findInsertStart(clips: readonly Clip[], bereich: ClipBereich, dauer: number, at: number): number {
  const base = Math.max(0, at);
  const candidates = [base];
  for (const c of clips) {
    if (domainsCollide(bereich, c.bereich) && c.start + c.dauer > base) candidates.push(c.start + c.dauer);
  }
  candidates.sort((a, b) => a - b);
  for (const raw of candidates) {
    // Verify the rounded start: float ends (5.300000000000001) can still collide with a ms-rounded start.
    const s = ceilMs(raw);
    for (const cand of [s, ms(s + 0.001)]) {
      if (!collides(clips, probeClip(bereich, cand, dauer))) return cand;
    }
  }
  // Unreachable: past the end of the last colliding clip nothing collides.
  return ceilMs(candidates[candidates.length - 1]) + 0.001;
}

/** Nearest collision-free start within `maxDistance` of `desiredStart`, or null. */
export function resolveDrop(
  clips: readonly Clip[],
  clip: Clip,
  desiredStart: number,
  bereich: ClipBereich,
  maxDistance: number,
): number | null {
  const others = clips.filter((c) => c.id !== clip.id);
  const candidates = desiredStart < 0 ? [0, desiredStart] : [desiredStart];
  for (const c of others) {
    if (!domainsCollide(bereich, c.bereich)) continue;
    candidates.push(c.start + c.dauer, c.start - clip.dauer);
  }
  let best: number | null = null;
  let bestDist = Infinity;
  for (const raw of candidates) {
    const s = ms(raw);
    if (s < 0) continue;
    const dist = Math.abs(s - desiredStart);
    if (dist > maxDistance + EPS) continue;
    if (collides(others, probeClip(bereich, s, clip.dauer, clip.id))) continue;
    if (dist < bestDist) {
      best = s;
      bestDist = dist;
    }
  }
  return best;
}

/** Feste Einrastpunkte: Anfang und die 1-Minuten-Grenze. */
export const FIXED_SNAP_POINTS = [0, 60] as const;

export function collectSnapPoints(clips: readonly Clip[], excludeId: string | null, playhead: number): number[] {
  const points = new Set<number>([...FIXED_SNAP_POINTS, ms(playhead)]);
  for (const c of clips) {
    if (c.id === excludeId) continue;
    points.add(ms(c.start));
    points.add(ms(c.start + c.dauer));
  }
  return [...points].sort((a, b) => a - b);
}

export function snapTime(t: number, points: readonly number[], tolerance: number): number {
  let best = t;
  let bestDist = Infinity;
  for (const p of points) {
    const d = Math.abs(p - t);
    if (d <= tolerance + EPS && d < bestDist) {
      best = p;
      bestDist = d;
    }
  }
  return best;
}

function assetDauer(asset: Asset): number {
  if (asset.typ !== 'video') return MOBILE_IMAGE_DURATION;
  if (typeof asset.dauer === 'number' && Number.isFinite(asset.dauer) && asset.dauer > 0) return ms(asset.dauer);
  return defaultAssetDuration(asset);
}

/** Mobile clips: a monitor track fits into its monitor, only wall clips span the wall. */
function buildMobileClip(asset: Asset, bereich: ClipBereich, start: number, dauer: number): Clip {
  return { ...buildDefaultClip(asset, bereich, start, dauer), projektion: bereich === 'alle' ? 'wand' : 'monitor' };
}

export function placeAssets(
  timeline: Timeline,
  assets: Asset[],
  target: TrackTarget | 'sync',
  at: number,
): { timeline: Timeline; placedClipIds: string[] } {
  const clips = [...timeline.clips];
  const placedClipIds: string[] = [];
  const push = (clip: Clip) => {
    clips.push(clip);
    placedClipIds.push(clip.id);
  };

  let cursor = Math.max(0, at);
  assets.forEach((asset, i) => {
    const dauer = assetDauer(asset);
    if (target === 'sync') {
      const start = findInsertStart(clips, 'alle', dauer, cursor);
      for (const m of MONITORS) push(buildMobileClip(asset, m, start, dauer));
      cursor = start + dauer;
    } else if (target === 'alle') {
      const start = findInsertStart(clips, 'alle', dauer, cursor);
      push(buildMobileClip(asset, 'alle', start, dauer));
      cursor = start + dauer;
    } else {
      const bereich = MONITORS[(target - 1 + i) % 3];
      push(buildMobileClip(asset, bereich, findInsertStart(clips, bereich, dauer, at), dauer));
    }
  });
  return { timeline: { ...timeline, clips }, placedClipIds };
}

function replaceClip(timeline: Timeline, clipId: string, next: Clip): Timeline {
  return { ...timeline, clips: timeline.clips.map((c) => (c.id === clipId ? next : c)) };
}

export function moveClip(
  timeline: Timeline,
  clipId: string,
  desiredStart: number,
  bereich: ClipBereich,
  maxDistance: number,
): Timeline {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip) return timeline;
  const start = resolveDrop(timeline.clips, clip, desiredStart, bereich, maxDistance);
  if (start === null) return timeline;
  return replaceClip(timeline, clipId, { ...clip, bereich, start });
}

export function trimImageClip(timeline: Timeline, clipId: string, edge: 'start' | 'end', t: number): Timeline {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip || clip.inPunkt !== undefined) return timeline;
  const others = timeline.clips.filter((c) => c.id !== clipId && domainsCollide(clip.bereich, c.bereich));
  const end = clip.start + clip.dauer;

  const fits = (c: Clip) => !hasClipConflict(c, timeline.clips);

  if (edge === 'end') {
    const limit = Math.min(Infinity, ...others.filter((c) => c.start >= end - EPS).map((c) => c.start));
    const newEnd = Math.min(Math.max(t, clip.start + MIN_DAUER), Math.max(limit, clip.start + MIN_DAUER));
    let dauer = Math.max(MIN_DAUER, floorMs(newEnd - clip.start));
    // Rounded values must never overlap the neighbour.
    while (dauer > MIN_DAUER && !fits({ ...clip, dauer })) dauer = ms(dauer - 0.001);
    return replaceClip(timeline, clipId, { ...clip, dauer });
  }
  const limit = Math.max(0, ...others.filter((c) => c.start + c.dauer <= clip.start + EPS).map((c) => c.start + c.dauer));
  let start = ceilMs(Math.max(limit, Math.min(t, end - MIN_DAUER)));
  const build = (st: number): Clip => ({ ...clip, start: st, dauer: Math.max(MIN_DAUER, floorMs(end - st)) });
  while (start < end - MIN_DAUER && !fits(build(start))) start = ms(start + 0.001);
  return replaceClip(timeline, clipId, build(start));
}

export function videoLoopCount(clip: Clip, asset: Asset | undefined): number | null {
  const cycle = videoLoopCycleDuration(clip, asset);
  if (cycle === null) return null;
  return Math.round((clip.dauer / cycle) * 10) / 10;
}

export function setVideoLoops(timeline: Timeline, clipId: string, asset: Asset, loops: number): Timeline {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip) return timeline;
  const cycle = videoLoopCycleDuration(clip, asset);
  if (cycle === null) return timeline;
  if (!Number.isFinite(loops)) return timeline;
  const n = Math.max(1, Math.round(loops));
  const next = { ...clip, dauer: ms(n * cycle) };
  if (next.dauer > clip.dauer && hasClipConflict(next, timeline.clips)) return timeline;
  return replaceClip(timeline, clipId, next);
}

export function deleteClip(timeline: Timeline, clipId: string): Timeline {
  return { ...timeline, clips: timeline.clips.filter((c) => c.id !== clipId) };
}

export function isPortraitAsset(asset: Pick<Asset, 'breite' | 'hoehe'>): boolean {
  return asset.breite > 0 && asset.hoehe / asset.breite >= 1.2;
}

/** Patches one clip; a zero rotation is stored as "no rotation" (field removed). */
export function updateClip(timeline: Timeline, clipId: string, patch: Partial<Clip>): Timeline {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip) return timeline;
  const next: Clip = { ...clip, ...patch, id: clip.id };
  if ('drehung' in patch) {
    const d = normalizeDrehung(patch.drehung);
    if (d === 0) delete next.drehung;
    else next.drehung = d;
  }
  return replaceClip(timeline, clipId, next);
}

/**
 * Moves a clip between monitor tracks and the whole wall (layout switch). Keeps its start when free,
 * otherwise it lands in the next free gap behind it (same rule as placing media).
 */
export function switchClipBereich(timeline: Timeline, clipId: string, bereich: ClipBereich): Timeline {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip || clip.bereich === bereich) return timeline;
  const others = timeline.clips.filter((c) => c.id !== clipId);
  const { verschiebung: _v, ...rest } = clip;
  void _v;
  const next: Clip = {
    ...rest,
    bereich,
    // Layout switch = "fit into this monitor" vs. "span the wall" (as the mobile layout sheet says).
    projektion: bereich === 'alle' ? 'wand' : 'monitor',
    start: findInsertStart(others, bereich, clip.dauer, clip.start),
  };
  return replaceClip(timeline, clipId, next);
}

/**
 * Replaces a clip with the same asset on tracks 1, 2 and 3 at the clip's start and length,
 * keeping its framing (Einpassung, Drehung, Versatz) and video in-point.
 */
export function replaceWithSync(
  timeline: Timeline,
  clipId: string,
  asset: Asset,
): { timeline: Timeline; placedClipIds: string[] } {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip) return { timeline, placedClipIds: [] };
  const others = timeline.clips.filter((c) => c.id !== clipId);
  const start = findInsertStart(others, 'alle', clip.dauer, clip.start);
  const placed = MONITORS.map((m): Clip => {
    const next: Clip = { ...buildMobileClip(asset, m, start, clip.dauer), einpassung: clip.einpassung };
    if (clip.versatz) next.versatz = { ...clip.versatz };
    if (clip.drehung !== undefined) next.drehung = clip.drehung;
    if (clip.inPunkt !== undefined) next.inPunkt = clip.inPunkt;
    return next;
  });
  return { timeline: { ...timeline, clips: [...others, ...placed] }, placedClipIds: placed.map((c) => c.id) };
}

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

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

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

/** True when `clip` is part of a Synchron group: the same asset on tracks 1, 2 and 3 at the same start. */
export function isSyncGroup(clips: readonly Clip[], clip: Clip): boolean {
  if (clip.bereich === 'alle') return false;
  return MONITORS.every((m) =>
    clips.some((c) => c.bereich === m && c.assetId === clip.assetId && Math.abs(c.start - clip.start) < 1e-3),
  );
}

/**
 * Loop count the −/+ steps start from: a count within 0.01 of a whole number snaps to it
 * (stored durations are ms-rounded, so `dauer / cycle` drifts slightly), otherwise null.
 */
export function wholeLoopCount(rawLoops: number): number | null {
  const nearest = Math.round(rawLoops);
  return nearest >= 1 && Math.abs(rawLoops - nearest) < 0.01 ? nearest : null;
}

export interface SnapResult {
  delta: number;
  guide: number | null;
}

/** Adjusts `delta` so that the closest moved edge lands exactly on a snap point within `tolerance`. */
export function snapDelta(
  edges: readonly number[],
  delta: number,
  points: readonly number[],
  tolerance: number,
): SnapResult {
  let best: SnapResult = { delta, guide: null };
  let bestDist = Infinity;
  for (const edge of edges) {
    for (const point of points) {
      const dist = Math.abs(point - (edge + delta));
      if (dist <= tolerance + EPS && dist < bestDist) {
        best = { delta: point - edge, guide: point };
        bestDist = dist;
      }
    }
  }
  return best;
}

/** Start order, simultaneous clips by track (wall first). */
const byStartThenTrack = (a: Clip, b: Clip) =>
  a.start - b.start || (a.bereich === 'alle' ? 0 : a.bereich) - (b.bereich === 'alle' ? 0 : b.bereich);

const applyClips = (timeline: Timeline, changed: readonly Clip[]): Timeline => {
  const map = new Map(changed.map((c) => [c.id, c]));
  return { ...timeline, clips: timeline.clips.map((c) => map.get(c.id) ?? c) };
};

const pickClips = (timeline: Timeline, ids: readonly string[]) => {
  const set = new Set(ids);
  return {
    picked: timeline.clips.filter((c) => set.has(c.id)).sort(byStartThenTrack),
    others: timeline.clips.filter((c) => !set.has(c.id)),
  };
};

/** null = Kollision, nichts wird verschoben. trackDelta wirkt nur auf Einzelmonitor-Clips. */
export function moveClips(
  timeline: Timeline,
  ids: readonly string[],
  delta: number,
  trackDelta: number,
): Timeline | null {
  const { picked, others } = pickClips(timeline, ids);
  if (picked.length === 0) return timeline;
  const tracks = picked.flatMap((c) => (c.bereich === 'alle' ? [] : [c.bereich]));
  const shift = tracks.length ? clamp(trackDelta, 1 - Math.min(...tracks), 3 - Math.max(...tracks)) : 0;
  const base = Math.max(delta, -picked[0].start);

  attempt: for (const d of [base, base + 0.001, base - 0.001]) {
    const moved: Clip[] = [];
    for (const c of picked) {
      const bereich = c.bereich === 'alle' ? c.bereich : ((c.bereich + shift) as 1 | 2 | 3);
      let next: Clip = { ...c, bereich, start: ms(c.start + d) + 0 };
      // Members that touched before can overlap by float noise after rounding.
      if (hasClipConflict(next, moved)) next = { ...next, start: ms(next.start + 0.001) };
      if (next.start < 0 || hasClipConflict(next, moved) || hasClipConflict(next, others)) continue attempt;
      moved.push(next);
    }
    return applyClips(timeline, moved);
  }
  return null;
}

export function deleteClips(timeline: Timeline, ids: readonly string[]): Timeline {
  const set = new Set(ids);
  return { ...timeline, clips: timeline.clips.filter((c) => !set.has(c.id)) };
}

/** Changes the area of all given clips at their current times; null if any of them would collide. */
export function setClipsBereich(
  timeline: Timeline,
  ids: readonly string[],
  bereich: ClipBereich,
  assets: readonly Asset[],
): Timeline | null {
  const { picked, others } = pickClips(timeline, ids);
  const placed: Clip[] = [...others];
  const changed: Clip[] = [];
  for (const clip of picked) {
    let next: Clip = { ...clip, bereich };
    if (bereich === 'alle') {
      delete next.projektion;
    } else if (clip.bereich === 'alle') {
      const asset = assets.find((a) => a.id === clip.assetId);
      next.projektion = asset ? defaultProjektionForAsset(asset, bereich) : 'wand';
    }
    // Neighbours that only touch may overlap by float noise; up to 1 ms of nudging resolves that.
    const rounded = ceilMs(next.start);
    const start = [next.start, rounded, ms(rounded + 0.001)].find((s) => !hasClipConflict({ ...next, start: s }, placed));
    if (start === undefined) return null;
    next = { ...next, start };
    placed.push(next);
    changed.push(next);
  }
  return applyClips(timeline, changed);
}

export interface PlacementResult {
  timeline: Timeline;
  clipIds: string[];
  start: number;
}

/** Places the assets one after another on `bereich`, each in the next fitting gap from `at` on. */
export function insertAssets(
  timeline: Timeline,
  assets: readonly Asset[],
  bereich: ClipBereich,
  at: number,
): PlacementResult {
  const clips = [...timeline.clips];
  const added: Clip[] = [];
  let cursor = Math.max(0, at);
  for (const asset of assets) {
    const clip = buildDefaultClip(asset, bereich, 0);
    clip.start = findInsertStart(clips, bereich, clip.dauer, cursor);
    cursor = clip.start + clip.dauer;
    clips.push(clip);
    added.push(clip);
  }
  return {
    timeline: { ...timeline, clips },
    clipIds: added.map((c) => c.id),
    start: added[0]?.start ?? Math.max(0, at),
  };
}

export function insertThreeMonitors(
  timeline: Timeline,
  assets: readonly [Asset, Asset, Asset],
  at: number,
): PlacementResult {
  const clips = createThreeMonitorClips([...assets]);
  const start = findInsertStart(timeline.clips, 'alle', clips[0].dauer, at);
  const added = clips.map((c) => ({ ...c, start }));
  return {
    timeline: { ...timeline, clips: [...timeline.clips, ...added] },
    clipIds: added.map((c) => c.id),
    start,
  };
}

/** Turns the clips into wall clips, in order; each keeps its start or moves to the next fitting gap. */
export function convertToFullWall(timeline: Timeline, ids: readonly string[]): PlacementResult {
  const { picked, others } = pickClips(timeline, ids);
  const placed: Clip[] = [...others];
  const changed: Clip[] = [];
  let cursor = 0;
  for (const clip of picked) {
    const next: Clip = { ...clip, bereich: 'alle' };
    if (clip.bereich !== 'alle') {
      next.projektion = 'wand';
      delete next.verschiebung;
    }
    next.start = findInsertStart(placed, 'alle', clip.dauer, Math.max(clip.start, cursor));
    cursor = next.start + next.dauer;
    placed.push(next);
    changed.push(next);
  }
  return {
    timeline: applyClips(timeline, changed),
    clipIds: changed.map((c) => c.id),
    start: changed[0]?.start ?? 0,
  };
}

/** Puts three clips side by side on monitors 1, 2, 3 (in time order) at a common start. */
export function arrangeOnMonitors(timeline: Timeline, ids: readonly [string, string, string]): PlacementResult {
  const { picked, others } = pickClips(timeline, ids);
  if (picked.length !== 3) return { timeline, clipIds: [], start: 0 };
  const longest = Math.max(...picked.map((c) => c.dauer));
  const start = findInsertStart(others, 'alle', longest, picked[0].start);
  const changed = picked.map((clip, i): Clip => {
    const next: Clip = { ...clip, bereich: MONITORS[i], projektion: 'monitor', einpassung: 'füllen', start };
    delete next.verschiebung;
    return next;
  });
  return { timeline: applyClips(timeline, changed), clipIds: changed.map((c) => c.id), start };
}
