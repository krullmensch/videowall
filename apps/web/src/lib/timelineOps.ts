import {
  clipsOverlap,
  defaultAssetDuration,
  defaultProjektionForAsset,
  domainsCollide,
  videoLoopCycleDuration,
  type Asset,
  type Clip,
  type ClipBereich,
  type Timeline,
} from '@videowand/shared';

export type TrackTarget = 1 | 2 | 3 | 'alle';

export const MOBILE_IMAGE_DURATION = 10;
export const MIN_DAUER = 0.1;

const EPS = 1e-6;
const MONITORS: (1 | 2 | 3)[] = [1, 2, 3];

const ms = (n: number) => Math.round(n * 1000) / 1000;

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
  for (const s of candidates) {
    if (!collides(clips, probeClip(bereich, s, dauer))) return ms(s);
  }
  // Unreachable: the end of the last colliding clip is always free.
  return ms(candidates[candidates.length - 1]);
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
  const candidates = [desiredStart];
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

export function collectSnapPoints(clips: readonly Clip[], excludeId: string | null, playhead: number): number[] {
  const points = new Set<number>([0, ms(playhead)]);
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
  return asset.typ === 'video' ? defaultAssetDuration(asset) : MOBILE_IMAGE_DURATION;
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
      for (const m of MONITORS) push(buildDefaultClip(asset, m, start, dauer));
      cursor = start + dauer;
    } else if (target === 'alle') {
      const start = findInsertStart(clips, 'alle', dauer, cursor);
      push(buildDefaultClip(asset, 'alle', start, dauer));
      cursor = start + dauer;
    } else {
      const bereich = MONITORS[(target - 1 + i) % 3];
      push(buildDefaultClip(asset, bereich, findInsertStart(clips, bereich, dauer, at), dauer));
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

  if (edge === 'end') {
    const limit = Math.min(Infinity, ...others.filter((c) => c.start >= end - EPS).map((c) => c.start));
    const newEnd = Math.min(Math.max(t, clip.start + MIN_DAUER), Math.max(limit, clip.start + MIN_DAUER));
    return replaceClip(timeline, clipId, { ...clip, dauer: ms(newEnd - clip.start) });
  }
  const limit = Math.max(0, ...others.filter((c) => c.start + c.dauer <= clip.start + EPS).map((c) => c.start + c.dauer));
  const newStart = Math.max(limit, Math.min(t, end - MIN_DAUER));
  return replaceClip(timeline, clipId, { ...clip, start: ms(newStart), dauer: ms(end - newStart) });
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
