import type { AppContext } from '../app.js';

const MIGRATION_KEY = 'migration.exifOrientation.v1';

/**
 * One-off fix for image assets stored before probe() honoured EXIF orientation: re-probes every
 * stored image and corrects breite/hoehe when they differ. Guarded by a persisted done-flag.
 */
export async function runOrientationBackfill(ctx: AppContext): Promise<{ fixed: number }> {
  if (ctx.einstellungen.isMigrationDone(MIGRATION_KEY)) return { fixed: 0 };
  let fixed = 0;
  for (const asset of ctx.beitraege.listImageAssets()) {
    if (asset.mimeType !== 'image/jpeg') continue;
    try {
      const probed = await ctx.mediaProber.probe(ctx.storage.resolveAssetPath(asset.pfad), asset.originalName);
      if (probed.typ === 'bild' && (probed.breite !== asset.breite || probed.hoehe !== asset.hoehe)) {
        ctx.beitraege.updateAssetDimensions(asset.id, probed.breite, probed.hoehe);
        fixed++;
      }
    } catch {
      // Missing or unreadable file: leave the stored dimensions untouched.
    }
  }
  ctx.einstellungen.markMigrationDone(MIGRATION_KEY);
  return { fixed };
}
