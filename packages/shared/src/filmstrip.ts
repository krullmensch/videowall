import type { Asset } from './types.js';

export const FILMSTRIP_FRAME_HEIGHT = 96;
const FILMSTRIP_MAX_FRAMES = 60;

export interface FilmstripLayout {
  frames: number;
  frameWidth: number;
  frameHeight: typeof FILMSTRIP_FRAME_HEIGHT;
  /** Seconds between sampled frames. */
  interval: number;
}

/** Sprite geometry for a video asset's filmstrip; null for images or videos without a known duration. */
export function filmstripLayout(asset: Pick<Asset, 'typ' | 'dauer' | 'breite' | 'hoehe'>): FilmstripLayout | null {
  if (asset.typ !== 'video' || !asset.dauer || !Number.isFinite(asset.dauer) || asset.dauer <= 0) return null;
  if (!(asset.breite > 0) || !(asset.hoehe > 0)) return null;
  const frames = Math.min(FILMSTRIP_MAX_FRAMES, Math.max(1, Math.ceil(asset.dauer)));
  const frameWidth = Math.max(1, Math.round((FILMSTRIP_FRAME_HEIGHT * asset.breite) / asset.hoehe));
  return { frames, frameWidth, frameHeight: FILMSTRIP_FRAME_HEIGHT, interval: asset.dauer / frames };
}
