import type { Asset, Clip, ClipBereich, ClipProjektion, Timeline } from './types.js';

export const DEFAULT_IMAGE_DURATION_SECONDS = 15;
export const DURATION_TOLERANCE_SECONDS = 0.05;
/** Upper bound for free clip translation in wall pixels (about three wall widths). */
export const MAX_VERSCHIEBUNG_PX = 10000;

export type TimelineValidationCode =
  | 'invalid_version'
  | 'duplicate_clip_id'
  | 'invalid_start'
  | 'invalid_duration'
  | 'invalid_bereich'
  | 'invalid_projektion'
  | 'invalid_einpassung'
  | 'invalid_versatz'
  | 'invalid_verschiebung'
  | 'invalid_drehung'
  | 'invalid_in_punkt'
  | 'unknown_asset'
  | 'exceeds_source_duration'
  | 'overlap';

export interface TimelineValidationError {
  code: TimelineValidationCode;
  clipId?: string;
  otherClipId?: string;
  message: string;
}

export interface TimelineValidationResult {
  valid: boolean;
  errors: TimelineValidationError[];
}

export function domainsCollide(a: ClipBereich, b: ClipBereich): boolean {
  return a === 'alle' || b === 'alle' || a === b;
}

/** Clip edges closer than this count as touching: 0.1 + 1.1 is 1.2000000000000002. */
const EDGE_TOLERANCE_SECONDS = 1e-6;

export function clipsOverlap(
  a: Pick<Clip, 'bereich' | 'start' | 'dauer'>,
  b: Pick<Clip, 'bereich' | 'start' | 'dauer'>,
): boolean {
  if (!domainsCollide(a.bereich, b.bereich)) {
    return false;
  }
  const aEnd = a.start + a.dauer;
  const bEnd = b.start + b.dauer;
  return a.start < bEnd - EDGE_TOLERANCE_SECONDS && b.start < aEnd - EDGE_TOLERANCE_SECONDS;
}

export function computeTimelineDuration(timeline: Timeline): number {
  let maxEnd = 0;
  for (const clip of timeline.clips) {
    const end = clip.start + clip.dauer;
    if (end > maxEnd) {
      maxEnd = end;
    }
  }
  return Math.round(maxEnd * 1000) / 1000;
}

function isValidBereich(value: unknown): value is ClipBereich {
  return value === 'alle' || value === 1 || value === 2 || value === 3;
}

export function validateTimeline(
  timeline: Timeline,
  assets: ReadonlyArray<Pick<Asset, 'id' | 'typ' | 'dauer'>>,
): TimelineValidationResult {
  const errors: TimelineValidationError[] = [];

  if (!timeline || timeline.version !== 1 || !Array.isArray(timeline.clips)) {
    return {
      valid: false,
      errors: [{ code: 'invalid_version', message: 'Timeline muss Version 1 mit Clip-Liste haben.' }],
    };
  }

  const assetMap = new Map(assets.map((asset) => [asset.id, asset]));
  const seenIds = new Set<string>();

  for (const clip of timeline.clips) {
    if (!clip.id || seenIds.has(clip.id)) {
      errors.push({
        code: 'duplicate_clip_id',
        clipId: clip.id,
        message: `Clip-ID "${clip.id}" ist leer oder doppelt vergeben.`,
      });
    } else {
      seenIds.add(clip.id);
    }

    if (!isValidBereich(clip.bereich)) {
      errors.push({
        code: 'invalid_bereich',
        clipId: clip.id,
        message: `Ungültiger Bereich für Clip "${clip.id}".`,
      });
    }

    if (clip.projektion !== undefined && clip.projektion !== 'wand' && clip.projektion !== 'monitor') {
      errors.push({
        code: 'invalid_projektion',
        clipId: clip.id,
        message: `Ungültige Projektion für Clip "${clip.id}".`,
      });
    }

    if (clip.einpassung !== 'füllen' && clip.einpassung !== 'einpassen') {
      errors.push({
        code: 'invalid_einpassung',
        clipId: clip.id,
        message: `Ungültige Einpassung für Clip "${clip.id}".`,
      });
    }

    if (!Number.isFinite(clip.start) || clip.start < 0) {
      errors.push({
        code: 'invalid_start',
        clipId: clip.id,
        message: `Startzeit von Clip "${clip.id}" muss >= 0 sein.`,
      });
    }

    if (!Number.isFinite(clip.dauer) || clip.dauer <= 0) {
      errors.push({
        code: 'invalid_duration',
        clipId: clip.id,
        message: `Dauer von Clip "${clip.id}" muss > 0 sein.`,
      });
    }

    if (clip.versatz !== undefined) {
      const { x, y } = clip.versatz;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < -1 || x > 1 || y < -1 || y > 1) {
        errors.push({
          code: 'invalid_versatz',
          clipId: clip.id,
          message: `Versatz von Clip "${clip.id}" muss zwischen -1 und 1 liegen.`,
        });
      }
    }

    if (clip.verschiebung !== undefined) {
      const v = clip.verschiebung as Partial<{ x: unknown; y: unknown }> | null;
      const x = v?.x;
      const y = v?.y;
      if (
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        Math.abs(x) > MAX_VERSCHIEBUNG_PX ||
        Math.abs(y) > MAX_VERSCHIEBUNG_PX
      ) {
        errors.push({
          code: 'invalid_verschiebung',
          clipId: clip.id,
          message: `Position von Clip "${clip.id}" muss zwischen -${MAX_VERSCHIEBUNG_PX} und ${MAX_VERSCHIEBUNG_PX} px liegen.`,
        });
      }
    }

    if (clip.drehung !== undefined) {
      if (typeof clip.drehung !== 'number' || !Number.isFinite(clip.drehung) || clip.drehung < -180 || clip.drehung > 180) {
        errors.push({
          code: 'invalid_drehung',
          clipId: clip.id,
          message: `Drehung von Clip "${clip.id}" muss zwischen -180° und 180° liegen.`,
        });
      }
    }

    const inPunkt = clip.inPunkt ?? 0;
    if (!Number.isFinite(inPunkt) || inPunkt < 0) {
      errors.push({
        code: 'invalid_in_punkt',
        clipId: clip.id,
        message: `In-Punkt von Clip "${clip.id}" muss >= 0 sein.`,
      });
    }

    const asset = assetMap.get(clip.assetId);
    if (!asset) {
      errors.push({
        code: 'unknown_asset',
        clipId: clip.id,
        message: `Asset "${clip.assetId}" gehört nicht zu diesem Beitrag.`,
      });
    } else if (asset.typ === 'video' && typeof asset.dauer === 'number' && asset.dauer > 0) {
      if (Number.isFinite(inPunkt) && inPunkt >= asset.dauer - DURATION_TOLERANCE_SECONDS) {
        errors.push({
          code: 'invalid_in_punkt',
          clipId: clip.id,
          message: `In-Punkt von Clip "${clip.id}" muss kleiner als die Videolänge (${asset.dauer.toFixed(1)} s) sein.`,
        });
      }
    }
  }

  for (let i = 0; i < timeline.clips.length; i++) {
    for (let j = i + 1; j < timeline.clips.length; j++) {
      const a = timeline.clips[i];
      const b = timeline.clips[j];
      if (clipsOverlap(a, b)) {
        errors.push({
          code: 'overlap',
          clipId: a.id,
          otherClipId: b.id,
          message: `Clip "${a.id}" überschneidet sich mit Clip "${b.id}".`,
        });
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

let clipCounter = 0;

function makeClipId(): string {
  clipCounter += 1;
  return `clip-${Date.now().toString(36)}-${clipCounter.toString(36)}`;
}

export function defaultAssetDuration(asset: Pick<Asset, 'typ' | 'dauer'>): number {
  if (asset.typ === 'video' && typeof asset.dauer === 'number' && asset.dauer > 0) {
    return Math.round(asset.dauer * 100) / 100;
  }
  return DEFAULT_IMAGE_DURATION_SECONDS;
}

/** A single monitor shows the whole medium; only "Ganze Wand" clips are projected across the wall. */
export function defaultProjektionForAsset(
  _asset: Pick<Asset, 'breite' | 'hoehe'>,
  bereich: ClipBereich,
): ClipProjektion {
  return bereich === 'alle' ? 'wand' : 'monitor';
}

export function createFullWallClip(
  asset: Pick<Asset, 'id' | 'typ' | 'dauer'>,
  start: number = 0,
): Clip {
  return {
    id: makeClipId(),
    assetId: asset.id,
    bereich: 'alle',
    start,
    dauer: defaultAssetDuration(asset),
    inPunkt: asset.typ === 'video' ? 0 : undefined,
    einpassung: 'füllen',
    versatz: { x: 0, y: 0 },
  };
}

export function createThreeMonitorClips(
  assets: [
    Pick<Asset, 'id' | 'typ' | 'dauer'>,
    Pick<Asset, 'id' | 'typ' | 'dauer'>,
    Pick<Asset, 'id' | 'typ' | 'dauer'>,
  ],
  start: number = 0,
): Clip[] {
  const duration = Math.min(
    defaultAssetDuration(assets[0]),
    defaultAssetDuration(assets[1]),
    defaultAssetDuration(assets[2]),
  );

  return ([1, 2, 3] as const).map((monitor, index) => {
    const asset = assets[index];
    return {
      id: makeClipId(),
      assetId: asset.id,
      bereich: monitor,
      projektion: 'monitor',
      start,
      dauer: duration,
      inPunkt: asset.typ === 'video' ? 0 : undefined,
      einpassung: 'füllen',
      versatz: { x: 0, y: 0 },
    };
  });
}

export interface VideoLoopSegment {
  index: number;
  offsetSec: number;
  durationSec: number;
  isLoop: boolean;
}

/**
 * Duration of one loop cycle for a video clip from `inPunkt` to source end, or `null` when
 * the asset is not a finite-duration video.
 */
export function videoLoopCycleDuration(
  clip: Pick<Clip, 'inPunkt'>,
  asset: Pick<Asset, 'typ' | 'dauer'> | undefined,
): number | null {
  if (!asset || asset.typ !== 'video' || typeof asset.dauer !== 'number' || !Number.isFinite(asset.dauer) || asset.dauer <= 0) {
    return null;
  }
  const remaining = asset.dauer - Math.max(0, clip.inPunkt ?? 0);
  return remaining > DURATION_TOLERANCE_SECONDS ? remaining : null;
}

/** True when a video clip stretches beyond one full loop cycle of its source. */
export function isVideoClipLooped(
  clip: Pick<Clip, 'dauer' | 'inPunkt'>,
  asset: Pick<Asset, 'typ' | 'dauer'> | undefined,
): boolean {
  const cycle = videoLoopCycleDuration(clip, asset);
  return cycle !== null && clip.dauer > cycle + DURATION_TOLERANCE_SECONDS;
}

/** Wraps clip-local `elapsedSec` into `[inPunkt, asset.dauer)` when a video clip loops. */
export function resolveVideoSourceTime(
  clip: Pick<Clip, 'inPunkt'>,
  asset: Pick<Asset, 'typ' | 'dauer'> | undefined,
  elapsedSec: number,
): number {
  const inPunkt = Math.max(0, clip.inPunkt ?? 0);
  const safeElapsed = Math.max(0, elapsedSec);
  const cycle = videoLoopCycleDuration(clip, asset);
  if (cycle === null) return inPunkt + safeElapsed;
  return inPunkt + (safeElapsed % cycle);
}

const roundMs = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Slices a clip's timeline span into DAW-style loop segments (`[original, loop 2, loop 3, ...]`).
 * Returns a single non-loop segment when the clip fits within one source cycle.
 */
export function computeVideoLoopSegments(
  clip: Pick<Clip, 'dauer' | 'inPunkt'>,
  asset: Pick<Asset, 'typ' | 'dauer'> | undefined,
): VideoLoopSegment[] {
  const cycle = videoLoopCycleDuration(clip, asset);
  if (cycle === null || clip.dauer <= cycle + DURATION_TOLERANCE_SECONDS) {
    return [{ index: 0, offsetSec: 0, durationSec: roundMs(clip.dauer), isLoop: false }];
  }

  const segments: VideoLoopSegment[] = [];
  let offset = 0;
  let index = 0;
  while (offset < clip.dauer - DURATION_TOLERANCE_SECONDS) {
    const remaining = clip.dauer - offset;
    if (remaining <= cycle + DURATION_TOLERANCE_SECONDS) {
      segments.push({
        index,
        offsetSec: roundMs(offset),
        durationSec: roundMs(remaining),
        isLoop: index > 0,
      });
      break;
    }
    segments.push({
      index,
      offsetSec: roundMs(offset),
      durationSec: roundMs(cycle),
      isLoop: index > 0,
    });
    offset += cycle;
    index += 1;
  }
  return segments;
}
