# Task 1 report: EXIF orientation fix

## Implemented
- `probe.ts`: new `readJpegExifOrientation(filePath)` (APP1/TIFF parser, no dependency); for mjpeg stills, orientation 5-8 swaps `breite/hoehe`. ffprobe 9.1 exposes no orientation for the fixture (no side data/tags), so direct parsing was required.
- `orientationBackfill.ts`: `runOrientationBackfill(ctx)` re-probes stored image/jpeg assets, updates dims that differ, persists done-flag `migration.exifOrientation.v1`, returns `{fixed}`.
- Persistence: `einstellungen` is a typed singleton table (no key/value store), so a small `migrations(key, done_at)` table was added in `schema.ts` with `isMigrationDone/markMigrationDone` on `EinstellungenRepo`. `BeitraegeRepo` got `listImageAssets` and `updateAssetDimensions`.
- Startup: `index.ts` fires the backfill after `listen` (fire-and-forget, logs count / warning). Not in `buildApp`, so tests are unaffected.
- Fixture `apps/server/test/fixtures/portrait-exif6.jpg` generated with Python Pillow 13 (40x30, Orientation=6).
- Render check: `ffmpeg -loop 1 -i fixture -frames:v 1 o.png` yields 30x40, i.e. ffmpeg autorotates; worker has no `-noautorotate`. No worker change.
- `db.test.ts`: table count 10 -> 11 for the new `migrations` table.

## Tests
- Env note: default Node 26 mismatches better-sqlite3 (ABI 115); ran with `PATH=/usr/local/bin:$PATH` (Node 20.14).
- RED: with probe.ts reverted, probe test failed (40x30 returned). GREEN: `pnpm --filter @videowand/server exec vitest run test/probeOrientation.test.ts --reporter=dot` -> 3/3 pass.
- Full server suite: all pass after db.test.ts count update; `tsc --noEmit` clean.

## Concerns
- Backfill covers only `image/jpeg` assets (EXIF reader is JPEG-only). Existing already-rendered Beitraege are not re-rendered (per constraints).

## Fix report (review round 1)
- probe.ts: video rotation swap moved after the image branch; stills ignore ffprobe rotation and swap exactly once via the EXIF reader. Test with a fake ffprobe (side_data rotation -90 + EXIF-6 fixture) -> 30x40. Added orientation 8 (swap) and 3 (no swap) tests.
- orientationBackfill.ts: counts failures, logs fixed/skipped via ctx.log, sets done-flag only when failures === 0. Test: throwing prober -> flag unset, next run fixes and sets flag.
- Command: `PATH=/usr/local/bin:$PATH pnpm --filter @videowand/server exec vitest run --reporter=dot` -> 201/201 passed; `tsc --noEmit` clean.
