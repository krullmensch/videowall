import type { Asset } from '@videowand/shared';

type VideoAsset = Pick<Asset, 'typ' | 'mimeType' | 'originalName'>;

const canPlayCache = new Map<string, boolean>();

function canPlayMime(mime: string): boolean {
  if (typeof document === 'undefined') return false;
  const cached = canPlayCache.get(mime);
  if (cached !== undefined) return cached;
  let result = false;
  try {
    result = document.createElement('video').canPlayType(mime) !== '';
  } catch {
    result = false;
  }
  canPlayCache.set(mime, result);
  return result;
}

function isQuickTime(asset: VideoAsset): boolean {
  return asset.mimeType === 'video/quicktime' || /\.(mov|hevc)$/i.test(asset.originalName);
}

/**
 * True when this browser can play the uploaded original itself, so the editor need not wait for the server's
 * H.264 preview copy. Only used for QuickTime/MOV (e.g. iPhone HEVC), which Safari plays natively;
 * MP4 is left to the server, which already serves browser-safe MP4 directly.
 */
export function canPlayOriginalDirectly(asset: VideoAsset): boolean {
  return asset.typ === 'video' && isQuickTime(asset) && canPlayMime('video/quicktime');
}

/** Hint shown when another browser would play this file right away instead of waiting for the conversion. */
export function fasterBrowserHint(asset: VideoAsset): string | null {
  if (asset.typ !== 'video' || !isQuickTime(asset) || canPlayOriginalDirectly(asset)) return null;
  return 'Safari spielt MOV-/iPhone-Videos direkt ab – dort musst du nicht auf die Vorschau warten.';
}

/** Short file type label for status texts, e.g. "MOV". */
export function fileTypeLabel(asset: Pick<Asset, 'originalName'>): string {
  const m = /\.([a-z0-9]+)$/i.exec(asset.originalName);
  return m ? m[1].toUpperCase() : 'Video';
}
