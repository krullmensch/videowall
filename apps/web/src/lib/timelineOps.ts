import {
  DEFAULT_IMAGE_DURATION_SECONDS,
  clipsOverlap,
  createThreeMonitorClips,
  defaultAssetDuration,
  defaultProjektionForAsset,
  domainsCollide,
  normalizeDrehung,
  isVideoClipLooped,
  resolveClipLayout,
  videoLoopCycleDuration,
  type Asset,
  type Clip,
  type ClipBereich,
  type Timeline,
  type Versatz,
} from '@videowand/shared';

export type TrackTarget = 1 | 2 | 3 | 'alle';

export const MOBILE_IMAGE_DURATION = DEFAULT_IMAGE_DURATION_SECONDS;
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

/** Edges of all clips except `excludeIds` (the clip or clips being edited), the playhead and the fixed points. */
export function collectSnapPoints(
  clips: readonly Clip[],
  excludeIds: string | readonly string[] | null,
  playhead: number,
): number[] {
  const excluded = new Set(typeof excludeIds === 'string' ? [excludeIds] : excludeIds);
  const points = new Set<number>([...FIXED_SNAP_POINTS, ms(playhead)]);
  for (const c of clips) {
    if (excluded.has(c.id)) continue;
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

/** Aspect ratio (either way) from which a medium counts as portrait or landscape. */
const ORIENTATION_RATIO = 1.2;

function isLandscapeAsset(asset: Pick<Asset, 'breite' | 'hoehe'>): boolean {
  return asset.hoehe > 0 && asset.breite / asset.hoehe >= ORIENTATION_RATIO;
}

/** Portrait medium filling the whole wall: only a narrow strip of it stays visible. */
export function isPortraitOnWallCropped(clip: Clip, asset: Asset | undefined): boolean {
  return clip.bereich === 'alle' && clip.einpassung === 'füllen' && asset !== undefined && isPortraitAsset(asset);
}

/** Progress of one automatically laid out multi-file batch. */
export interface SmartBatchState {
  /** The next wall medium or row of portraits goes here or later. */
  cursor: number;
  /**
   * Portraits side by side, `size` of them at most. `used` monitors are taken; with `clipIds` they are
   * read from the timeline instead, because the user may have moved those clips.
   */
  row: { start: number; used: number; size: number; clipIds?: string[] } | null;
}

/** Earliest start >= `at` at which a clip of `dauer` fits on every one of the monitors. */
function findRowStart(clips: readonly Clip[], monitors: readonly (1 | 2 | 3)[], dauer: number, at: number): number {
  let start = Math.max(0, at);
  for (;;) {
    const next = monitors.reduce((s, m) => findInsertStart(clips, m, dauer, s), start);
    if (next === start) return start;
    start = next;
  }
}

/** Monitors the clips of a row are on right now; a clip on the whole wall takes no place in the row. */
function rowMonitors(clips: readonly Clip[], clipIds: readonly string[]): Set<ClipBereich> {
  return new Set(clips.filter((c) => c.bereich !== 'alle' && clipIds.includes(c.id)).map((c) => c.bereich));
}

/**
 * Lays out the next medium of a multi-file batch by its aspect ratio: portraits side by side on
 * monitors 1, 2, 3 from a common start, everything else on the whole wall, one after another.
 * Works file by file because uploads finish one by one. `rowSize`: portraits that can still follow
 * (including this one); `rowDauer`: longest of them, if already known.
 */
export function placeSmartBatchAsset(
  timeline: Timeline,
  state: SmartBatchState,
  asset: Asset,
  rowSize: number,
  rowDauer = 0,
): { timeline: Timeline; clip: Clip; state: SmartBatchState } {
  const { clips } = timeline;
  const dauer = assetDauer(asset);
  let row = state.row;
  let clip: Clip;
  if (isPortraitAsset(asset)) {
    let taken = row?.clipIds && rowMonitors(clips, row.clipIds);
    if (!row || (taken?.size ?? row.used) >= row.size) {
      const size = Math.max(1, Math.min(MONITORS.length, rowSize));
      const start = findRowStart(clips, MONITORS.slice(0, size), Math.max(dauer, rowDauer), state.cursor);
      row = { start, used: 0, size, clipIds: [] };
      taken = new Set();
    }
    const bereich = MONITORS.find((m) => taken && !taken.has(m)) ?? MONITORS[row.used % MONITORS.length];
    clip = buildMobileClip(asset, bereich, findInsertStart(clips, bereich, dauer, row.start), dauer);
    row = { ...row, used: (taken?.size ?? row.used) + 1, clipIds: row.clipIds && [...row.clipIds, clip.id] };
  } else {
    clip = buildWallClip(asset, findInsertStart(clips, 'alle', dauer, state.cursor), dauer);
  }
  return {
    timeline: { ...timeline, clips: [...clips, clip] },
    clip,
    state: { cursor: Math.max(state.cursor, clip.start + clip.dauer), row },
  };
}

/** End of the batch clips that still exist, as they are now; `baseAt` when none is left. */
export function batchCursor(timeline: Timeline, batchClipIds: readonly string[], baseAt: number): number {
  const ids = new Set(batchClipIds);
  const alive = timeline.clips.filter((c) => ids.has(c.id));
  return alive.length > 0 ? Math.max(baseAt, ...alive.map((c) => c.start + c.dauer)) : Math.max(0, baseAt);
}

/**
 * Brings a batch state up to date with the timeline: the user may have trimmed, moved or deleted
 * clips of the batch while its next file was still uploading.
 */
export function reconcileSmartBatchState(
  timeline: Timeline,
  state: SmartBatchState,
  batchClipIds: readonly string[],
  baseAt: number,
): SmartBatchState {
  const cursor = batchCursor(timeline, batchClipIds, baseAt);
  const { row } = state;
  if (!row?.clipIds || row.clipIds.length === 0) return { cursor, row };
  const rowIds = new Set(row.clipIds);
  // Deleted clips and clips moved to the whole wall have left the row and free their monitor.
  const inRow = timeline.clips.filter((c) => c.bereich !== 'alle' && rowIds.has(c.id));
  if (inRow.length === 0) return { cursor, row: null };
  const clipIds = inRow.map((c) => c.id);
  return {
    cursor,
    row: {
      ...row,
      start: Math.min(...inRow.map((c) => c.start)),
      used: rowMonitors(inRow, clipIds).size,
      clipIds,
    },
  };
}

/** Wall clip; near-square media are shown completely instead of being cropped to a strip. */
function buildWallClip(asset: Asset, start: number, dauer: number): Clip {
  return {
    ...buildMobileClip(asset, 'alle', start, dauer),
    einpassung: isLandscapeAsset(asset) ? 'füllen' : 'einpassen',
  };
}

/**
 * Places media where their format fits best, unless the user chose a target (`explicitTarget`):
 * one landscape → whole wall, one portrait → synchronous on 1·2·3, one near-square → whole wall
 * uncropped, several files → see `placeSmartBatchAsset`. `chosenTarget` is where the first one went.
 */
export function smartPlaceAssets(
  timeline: Timeline,
  assets: Asset[],
  at: number,
  opts?: { explicitTarget?: TrackTarget | 'sync' | null },
): { timeline: Timeline; placedClipIds: string[]; chosenTarget: TrackTarget | 'sync' } {
  const explicit = opts?.explicitTarget;
  if (explicit !== null && explicit !== undefined) {
    return { ...placeAssets(timeline, assets, explicit, at), chosenTarget: explicit };
  }
  if (assets.length === 0) return { timeline, placedClipIds: [], chosenTarget: 'alle' };
  if (assets.length === 1 && isPortraitAsset(assets[0])) {
    return { ...placeAssets(timeline, assets, 'sync', at), chosenTarget: 'sync' };
  }

  const portraits = assets.filter(isPortraitAsset);
  let current = timeline;
  let state: SmartBatchState = { cursor: Math.max(0, at), row: null };
  let portraitsPlaced = 0;
  const placed: Clip[] = [];
  for (const asset of assets) {
    const upcoming = portraits.slice(portraitsPlaced, portraitsPlaced + MONITORS.length);
    const longest = Math.max(0, ...upcoming.map(assetDauer));
    const result = placeSmartBatchAsset(current, state, asset, upcoming.length, longest);
    if (isPortraitAsset(asset)) portraitsPlaced += 1;
    current = result.timeline;
    state = result.state;
    placed.push(result.clip);
  }
  return { timeline: current, placedClipIds: placed.map((c) => c.id), chosenTarget: placed[0].bereich };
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

/** New length for a right-edge trim to `t`: up to the next neighbour, at least MIN_DAUER. */
function trimClipEnd(timeline: Timeline, clip: Clip, t: number): Timeline {
  const end = clip.start + clip.dauer;
  const limit = Math.min(
    Infinity,
    ...timeline.clips
      .filter((c) => c.id !== clip.id && domainsCollide(clip.bereich, c.bereich) && c.start >= end - EPS)
      .map((c) => c.start),
  );
  const newEnd = Math.min(Math.max(t, clip.start + MIN_DAUER), Math.max(limit, clip.start + MIN_DAUER));
  let dauer = Math.max(MIN_DAUER, floorMs(newEnd - clip.start));
  // Rounded values must never overlap the neighbour.
  while (dauer > MIN_DAUER && hasClipConflict({ ...clip, dauer }, timeline.clips)) dauer = ms(dauer - 0.001);
  return replaceClip(timeline, clip.id, { ...clip, dauer });
}

/** Earliest start a left-edge trim can reach: the end of the previous neighbour, or 0. */
function trimStartLimit(timeline: Timeline, clip: Clip): number {
  return Math.max(
    0,
    ...timeline.clips
      .filter((c) => c.id !== clip.id && domainsCollide(clip.bereich, c.bereich))
      .map((c) => c.start + c.dauer)
      .filter((end) => end <= clip.start + EPS),
  );
}

export function trimImageClip(timeline: Timeline, clipId: string, edge: 'start' | 'end', t: number): Timeline {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip || clip.inPunkt !== undefined) return timeline;
  if (edge === 'end') return trimClipEnd(timeline, clip, t);

  const end = clip.start + clip.dauer;
  let start = ceilMs(Math.max(trimStartLimit(timeline, clip), Math.min(t, end - MIN_DAUER)));
  const build = (st: number): Clip => ({ ...clip, start: st, dauer: Math.max(MIN_DAUER, floorMs(end - st)) });
  while (start < end - MIN_DAUER && hasClipConflict(build(start), timeline.clips)) start = ms(start + 0.001);
  return replaceClip(timeline, clipId, build(start));
}

/** Source length of a video, or null while it is unknown (still probing). */
function sourceDauer(asset: Asset): number | null {
  return typeof asset.dauer === 'number' && Number.isFinite(asset.dauer) && asset.dauer > 0 ? asset.dauer : null;
}

/** Latest in-point that still leaves MIN_DAUER of the source. */
function maxInPunkt(asset: Asset): number {
  const source = sourceDauer(asset);
  return source === null ? Infinity : Math.max(0, floorMs(source - MIN_DAUER));
}

/**
 * Trims a video clip. The left edge moves `start` and `inPunkt` together, so the picture under the
 * remaining part stays put; the right edge changes the length and may loop past the source end.
 */
export function trimVideoClip(
  timeline: Timeline,
  clipId: string,
  asset: Asset,
  edge: 'start' | 'end',
  t: number,
): Timeline {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip || asset.typ !== 'video' || !Number.isFinite(t)) return timeline;
  if (edge === 'end') return trimClipEnd(timeline, clip, t);

  const end = clip.start + clip.dauer;
  const inPunkt = Math.max(0, clip.inPunkt ?? 0);
  const min = ceilMs(Math.max(trimStartLimit(timeline, clip), clip.start - inPunkt));
  const max = floorMs(Math.min(end - MIN_DAUER, clip.start + maxInPunkt(asset) - inPunkt));
  if (min > max) return timeline;
  const build = (start: number): Clip => ({
    ...clip,
    start,
    inPunkt: Math.max(0, ms(inPunkt + start - clip.start)),
    dauer: Math.max(MIN_DAUER, floorMs(end - start)),
  });
  let start = clamp(ms(t), min, max);
  if (Math.abs(start - clip.start) < EPS) return timeline;
  while (start < max && hasClipConflict(build(start), timeline.clips)) start = ms(start + 0.001);
  return replaceClip(timeline, clipId, build(start));
}

/** Trims an image or video clip, whichever `asset` is. */
export function trimClip(
  timeline: Timeline,
  clipId: string,
  asset: Asset | undefined,
  edge: 'start' | 'end',
  t: number,
): Timeline {
  return asset?.typ === 'video'
    ? trimVideoClip(timeline, clipId, asset, edge, t)
    : trimImageClip(timeline, clipId, edge, t);
}

/** Trims clips of a Synchron group to the same edge: the most restricted one sets the limit for all. */
export function trimClipsTogether(
  timeline: Timeline,
  clipIds: readonly string[],
  asset: Asset | undefined,
  edge: 'start' | 'end',
  t: number,
): Timeline {
  if (clipIds.length === 1) return trimClip(timeline, clipIds[0], asset, edge, t);
  const edges = clipIds.flatMap((id) => {
    const c = trimClip(timeline, id, asset, edge, t).clips.find((x) => x.id === id);
    return c ? [edge === 'start' ? c.start : c.start + c.dauer] : [];
  });
  const common = edge === 'start' ? Math.max(...edges) : Math.min(...edges);
  return clipIds.reduce((acc, id) => trimClip(acc, id, asset, edge, common), timeline);
}

/** Cuts a video clip to at most `maxSec` from its current beginning; shorter clips stay unchanged. */
export function shortenVideoTo(timeline: Timeline, clipId: string, asset: Asset, maxSec: number): Timeline {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip || asset.typ !== 'video' || !Number.isFinite(maxSec) || clip.dauer <= maxSec) return timeline;
  return replaceClip(timeline, clipId, { ...clip, dauer: Math.max(MIN_DAUER, floorMs(maxSec)) });
}

/**
 * Starts the video at another point of its source; the clip stays at its place on the timeline.
 * An unlooped clip gets shorter when it would run past the source end; the length never grows.
 */
export function setVideoInPunkt(timeline: Timeline, clipId: string, asset: Asset, inPunkt: number): Timeline {
  const clip = timeline.clips.find((c) => c.id === clipId);
  const source = sourceDauer(asset);
  if (!clip || asset.typ !== 'video' || source === null || !Number.isFinite(inPunkt)) return timeline;
  const current = Math.max(0, clip.inPunkt ?? 0);
  const nextIn = clamp(ms(inPunkt), 0, maxInPunkt(asset));
  if (nextIn === current) return timeline;
  const next: Clip = { ...clip, inPunkt: nextIn };
  if (isVideoClipLooped(clip, asset)) return replaceClip(timeline, clipId, next);

  const remaining = Math.max(MIN_DAUER, floorMs(source - nextIn));
  return replaceClip(timeline, clipId, clip.dauer > remaining ? { ...next, dauer: remaining } : next);
}

/** `setVideoInPunkt` for a Synchron group: all clips get the same in-point and the shortest resulting length. */
export function setVideoInPunktTogether(
  timeline: Timeline,
  clipIds: readonly string[],
  asset: Asset,
  inPunkt: number,
): Timeline {
  if (clipIds.length <= 1) {
    return clipIds.length === 0 ? timeline : setVideoInPunkt(timeline, clipIds[0], asset, inPunkt);
  }
  const candidates = clipIds.flatMap((id) => {
    const c = setVideoInPunkt(timeline, id, asset, inPunkt).clips.find((x) => x.id === id);
    return c ? [c] : [];
  });
  const commonDauer = Math.min(...candidates.map((c) => c.dauer));
  return candidates.reduce((acc, c) => replaceClip(acc, c.id, { ...c, dauer: commonDauer }), timeline);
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
  return asset.breite > 0 && asset.hoehe / asset.breite >= ORIENTATION_RATIO;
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
 * Clips a length edit of `clip` applies to: all three of a Synchron group that is still identical
 * (same length and in-point), otherwise just the clip itself.
 */
export function lengthEditClipIds(clips: readonly Clip[], clip: Clip): string[] {
  if (!isSyncGroup(clips, clip)) return [clip.id];
  const group = clips.filter(
    (c) => c.bereich !== 'alle' && c.assetId === clip.assetId && Math.abs(c.start - clip.start) < 1e-3,
  );
  const same = group.every(
    (c) => Math.abs(c.dauer - clip.dauer) < 2e-3 && Math.abs((c.inPunkt ?? 0) - (clip.inPunkt ?? 0)) < 2e-3,
  );
  return same ? group.map((c) => c.id) : [clip.id];
}

/**
 * Applies an inspector edit of one clip. Start, length and in-point reach an intact Synchron group as a
 * whole; `einzeln` changes only this clip and thereby splits the group. `null`: a clip would overlap.
 */
export function applyClipEdit(clips: readonly Clip[], next: Clip, opts: { einzeln?: boolean } = {}): Clip[] | null {
  const prev = clips.find((c) => c.id === next.id);
  if (!prev) return [...clips];
  const timeChanged =
    prev.start !== next.start || prev.dauer !== next.dauer || (prev.inPunkt ?? 0) !== (next.inPunkt ?? 0);
  const ids = new Set(timeChanged && !opts.einzeln ? lengthEditClipIds(clips, prev) : [next.id]);
  const result = clips.map((c) => {
    if (c.id === next.id) return next;
    if (!ids.has(c.id)) return c;
    const changed: Clip = { ...c, start: next.start, dauer: next.dauer };
    if (next.inPunkt !== undefined) changed.inPunkt = next.inPunkt;
    return changed;
  });
  return result.some((c) => ids.has(c.id) && hasClipConflict(c, result)) ? null : result;
}

/** The clips of a selection when it is exactly one intact Synchron group, otherwise `null`. */
export function selectedSyncGroup(clips: readonly Clip[], selectedIds: readonly string[]): Clip[] | null {
  const first = clips.find((c) => c.id === selectedIds[0]);
  if (!first || selectedIds.length !== 3) return null;
  const ids = lengthEditClipIds(clips, first);
  return ids.length === 3 && ids.every((id) => selectedIds.includes(id)) ? clips.filter((c) => ids.includes(c.id)) : null;
}

/** Keeps only `clipId` of its Synchron group (the layout changes from 1·2·3 to a single place). */
export function collapseSyncGroup(timeline: Timeline, clipId: string): Timeline {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip || !isSyncGroup(timeline.clips, clip)) return timeline;
  return {
    ...timeline,
    clips: timeline.clips.filter(
      (c) =>
        c.id === clipId ||
        c.bereich === 'alle' ||
        c.assetId !== clip.assetId ||
        Math.abs(c.start - clip.start) >= 1e-3,
    ),
  };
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
