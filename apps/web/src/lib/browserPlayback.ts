import type { Asset } from '@videowand/shared';

/** Short file type label for status texts, e.g. "MOV". */
export function fileTypeLabel(asset: Pick<Asset, 'originalName'>): string {
  const m = /\.([a-z0-9]+)$/i.exec(asset.originalName);
  return m ? m[1].toUpperCase() : 'Video';
}
