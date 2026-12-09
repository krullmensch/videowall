import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Asset } from '@videowand/shared';
import type { AppContext } from '../app.js';

export interface ArchiveExportResult {
  exported: boolean;
  path?: string;
  error?: string;
}

interface ExportedAssetMetadata {
  id: string;
  originalName: string;
  dateiname: string;
  typ: Asset['typ'];
  mimeType: string;
  breite: number;
  hoehe: number;
  dauer?: number;
  groesseBytes: number;
  erstelltAm: string;
}

function slug(value: string, fallback: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '');
  return cleaned || fallback;
}

function isWithinRoot(rootReal: string, candidate: string): boolean {
  const rel = relative(rootReal, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function resolveArchiveParent(rootReal: string, rawSub: string): string {
  if (rawSub.includes('\0')) throw new Error('Ungültiger Archiv-Zielpfad.');
  const resolved = resolve(rootReal, rawSub);
  if (!isWithinRoot(rootReal, resolved)) throw new Error('Ungültiger Archiv-Zielpfad.');
  const rel = relative(rootReal, resolved);
  if (rel !== '') {
    let current = rootReal;
    for (const segment of rel.split(sep)) {
      current = join(current, segment);
      try {
        lstatSync(current);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') break;
        throw err;
      }
      let segmentReal: string;
      try {
        segmentReal = realpathSync(current);
      } catch {
        throw new Error('Ungültiger Archiv-Zielpfad.');
      }
      if (!isWithinRoot(rootReal, segmentReal)) {
        throw new Error('Ungültiger Archiv-Zielpfad.');
      }
    }
  }
  mkdirSync(resolved, { recursive: true });
  const targetReal = realpathSync(resolved);
  if (!isWithinRoot(rootReal, targetReal)) {
    throw new Error('Ungültiger Archiv-Zielpfad.');
  }
  return targetReal;
}

function safeExportFileName(originalName: string, index: number): string {
  const base = basename(originalName.replace(/\\/g, '/')).replace(/[\0/\\]/g, '_').trim();
  if (!base || base === '.' || base === '..') return `asset_${index}`;
  return base;
}

function chmodTree(dir: string): void {
  try { chmodSync(dir, 0o755); } catch { /* best-effort permissions */ }
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const entryPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        chmodTree(entryPath);
      } else if (entry.isFile()) {
        try { chmodSync(entryPath, 0o644); } catch { /* best-effort permissions */ }
      }
    }
  } catch { /* best-effort permissions */ }
}

function removeQuietly(ctx: AppContext, path: string): void {
  try { ctx.storage.deleteFile(path); } catch { /* already missing or outside storage */ }
}

function formatYearMonth(isoTimestamp: string, fallbackNow: Date): string {
  const parsed = new Date(isoTimestamp);
  const d = Number.isNaN(parsed.getTime()) ? fallbackNow : parsed;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Export an archived contribution (metadata, originals, preview, and optional rendered MP4)
 * atomically into `ctx.archiveRoot` and purge its temporary server storage afterwards.
 */
export async function exportBeitragToArchive(
  ctx: AppContext,
  beitragId: string,
  options?: { allowWithoutVideo?: boolean },
): Promise<ArchiveExportResult> {
  if (!ctx.archiveRoot) return { exported: false };
  const beitrag = ctx.beitraege.findById(beitragId);
  if (!beitrag) return { exported: false, error: 'Beitrag nicht gefunden.' };
  // Sources are purged after the first export; a second run would write an empty folder over it.
  if (beitrag.archivStatus === 'exportiert') return { exported: true, path: beitrag.archivPfad };

  let stageDir: string | null = null;
  try {
    mkdirSync(ctx.archiveRoot, { recursive: true });
    const rootReal = realpathSync(ctx.archiveRoot);
    const rawSub = (ctx.einstellungen.get().archivZiel.trim() || 'Videowand').replace(/^\/+/, '') || 'Videowand';
    const parentDir = resolveArchiveParent(rootReal, rawSub);

    const archiviertAm = beitrag.archiviertAm ?? ctx.now().toISOString();
    const yearMonth = formatYearMonth(archiviertAm, ctx.now());
    const baseName = `${yearMonth}_${slug(beitrag.titel, 'beitrag')}_${slug(beitrag.einreicherName, 'unbekannt')}`;

    let finalDir = join(parentDir, baseName);
    if (existsSync(finalDir)) {
      const withId = join(parentDir, `${baseName}-${beitrag.id.slice(0, 8)}`);
      if (!existsSync(withId)) {
        finalDir = withId;
      } else {
        let counter = 2;
        while (existsSync(join(parentDir, `${baseName}-${beitrag.id.slice(0, 8)}-${counter}`))) {
          counter += 1;
        }
        finalDir = join(parentDir, `${baseName}-${beitrag.id.slice(0, 8)}-${counter}`);
      }
    }

    stageDir = `${finalDir}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    const originalsDir = join(stageDir, 'originale');
    mkdirSync(originalsDir, { recursive: true });

    const usedNames = new Set<string>();
    const exportedAssets: ExportedAssetMetadata[] = [];
    for (let i = 0; i < beitrag.assets.length; i += 1) {
      const asset = beitrag.assets[i];
      let resolvedAsset: string | null = null;
      try {
        const candidate = ctx.storage.resolveAssetPath(asset.pfad);
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          resolvedAsset = candidate;
        }
      } catch {
        resolvedAsset = null;
      }
      if (!resolvedAsset) continue;

      const baseFileName = safeExportFileName(asset.originalName, i);
      let uniqueName = baseFileName;
      let counter = 1;
      while (usedNames.has(uniqueName.toLowerCase())) {
        uniqueName = `${counter}_${baseFileName}`;
        counter += 1;
      }
      usedNames.add(uniqueName.toLowerCase());

      copyFileSync(resolvedAsset, join(originalsDir, uniqueName));
      exportedAssets.push({
        id: asset.id,
        originalName: asset.originalName,
        dateiname: `originale/${uniqueName}`,
        typ: asset.typ,
        mimeType: asset.mimeType,
        breite: asset.breite,
        hoehe: asset.hoehe,
        ...(asset.dauer === undefined ? {} : { dauer: asset.dauer }),
        groesseBytes: asset.groesseBytes,
        erstelltAm: asset.erstelltAm,
      });
    }

    const renderedPath = ctx.beitraege.getRenderedPath(beitragId);
    let resolvedRendered: string | null = null;
    if (renderedPath) {
      try {
        const candidate = ctx.storage.resolveRenderedPath(renderedPath);
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          resolvedRendered = candidate;
        }
      } catch {
        resolvedRendered = null;
      }
    }
    if (!resolvedRendered && !options?.allowWithoutVideo) {
      throw new Error('Gerendertes Video nicht gefunden.');
    }
    let enthaeltGerendertesVideo = false;
    if (resolvedRendered) {
      copyFileSync(resolvedRendered, join(stageDir, 'video.mp4'));
      enthaeltGerendertesVideo = true;
    }

    const preview = ctx.storage.findPreview(beitragId);
    if (preview) {
      const ext = preview.mimeType === 'image/png' ? 'png' : 'jpg';
      copyFileSync(preview.path, join(stageDir, `vorschau.${ext}`));
    }

    const metadata = {
      id: beitrag.id,
      titel: beitrag.titel,
      einreicherName: beitrag.einreicherName,
      kontakt: beitrag.kontakt ?? null,
      erstelltAm: beitrag.erstelltAm,
      archiviertAm,
      laufzeitraum: { von: beitrag.erstelltAm, bis: archiviertAm },
      dauer: beitrag.dauer,
      timeline: beitrag.timeline,
      assets: exportedAssets,
      enthaeltGerendertesVideo,
    };
    writeFileSync(join(stageDir, 'beitrag.json'), JSON.stringify(metadata, null, 2), 'utf8');

    chmodTree(stageDir);
    renameSync(stageDir, finalDir);
    stageDir = null;

    for (const asset of beitrag.assets) removeQuietly(ctx, asset.pfad);
    if (preview) removeQuietly(ctx, preview.path);
    if (renderedPath) removeQuietly(ctx, renderedPath);

    ctx.beitraege.deleteAssetsForBeitrag(beitragId);
    ctx.beitraege.setRenderState(beitragId, { vorschauBild: null });
    const relativePath = relative(rootReal, finalDir);
    ctx.beitraege.setArchiveState(beitragId, {
      archivStatus: 'exportiert',
      archivPfad: relativePath,
      archivFehler: null,
      renderedPfad: null,
    });

    if (ctx.filebrowserIndexUrl) {
      try {
        const res = await fetch(ctx.filebrowserIndexUrl, {
          method: 'POST',
          headers: ctx.filebrowserIndexToken ? { Authorization: `Bearer ${ctx.filebrowserIndexToken}` } : undefined,
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
          (ctx.log ?? console.warn)(`Filebrowser-Indexierung fehlgeschlagen: HTTP ${res.status}`);
        }
      } catch (err) {
        (ctx.log ?? console.warn)(`Filebrowser-Indexierung fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return { exported: true, path: relativePath };
  } catch (err) {
    if (stageDir) rmSync(stageDir, { recursive: true, force: true });
    const message = err instanceof Error && err.message ? err.message : 'Archiv-Export fehlgeschlagen.';
    ctx.beitraege.setArchiveState(beitragId, {
      archivStatus: 'fehler',
      archivFehler: message,
    });
    return { exported: false, error: message };
  }
}
