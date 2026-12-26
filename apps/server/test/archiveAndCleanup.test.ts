import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import Database from 'better-sqlite3';
import { MAX_UPLOAD_BYTES } from '@videowand/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { readConfig } from '../src/config.js';
import { openDatabase } from '../src/db/schema.js';
import { BeitraegeRepo } from '../src/db/beitraegeRepo.js';
import { QueueRepo } from '../src/db/queueRepo.js';
import { exportBeitragToArchive } from '../src/media/archiveExport.js';
import { MediaStorage } from '../src/media/storage.js';
import { createTestApp, TEST_DEVICE_TOKEN } from './helpers.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

function makeTempDir(prefix = 'videowand-archive-test-'): string {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpg')]);
const devAuth = { authorization: `Bearer ${TEST_DEVICE_TOKEN}` };

describe('config, schema migration, repositories and storage', () => {
  it('reads archive and filebrowser config options with proper trimming and defaults', () => {
    const empty = readConfig({
      ADMIN_PASSWORD: 'a',
      DEVICE_TOKEN: 'b',
      ARCHIVE_ROOT: '   ',
      FILEBROWSER_INDEX_URL: '',
      FILEBROWSER_INDEX_TOKEN: '  ',
    });
    expect(empty.archiveRoot).toBeNull();
    expect(empty.filebrowserIndexUrl).toBeNull();
    expect(empty.filebrowserIndexToken).toBeNull();

    const configured = readConfig({
      ADMIN_PASSWORD: 'a',
      DEVICE_TOKEN: 'b',
      ARCHIVE_ROOT: ' ./archive-rel ',
      FILEBROWSER_INDEX_URL: ' http://127.0.0.1:8080/reindex ',
      FILEBROWSER_INDEX_TOKEN: ' secret-tok ',
    });
    expect(configured.archiveRoot).toMatch(/\/archive-rel$/);
    expect(configured.filebrowserIndexUrl).toBe('http://127.0.0.1:8080/reindex');
    expect(configured.filebrowserIndexToken).toBe('secret-tok');
  });

  it('migrates an older SQLite schema idempotently without losing data', () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'legacy.sqlite');
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE beitraege (
        id TEXT PRIMARY KEY,
        titel TEXT NOT NULL DEFAULT '',
        einreicher_name TEXT NOT NULL DEFAULT '',
        kontakt TEXT,
        status TEXT NOT NULL DEFAULT 'entwurf',
        erstellt_am TEXT NOT NULL,
        aktualisiert_am TEXT NOT NULL,
        timeline_json TEXT NOT NULL DEFAULT '{"version":1,"clips":[]}',
        render_status TEXT NOT NULL DEFAULT 'ausstehend',
        render_fortschritt REAL,
        render_fehler TEXT,
        sofort_rendern INTEGER NOT NULL DEFAULT 0,
        dauer REAL NOT NULL DEFAULT 0,
        vorschau_bild TEXT
      );
      CREATE TABLE playlist_meta (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        revision INTEGER NOT NULL DEFAULT 0,
        play_now_beitrag_id TEXT
      );
      INSERT INTO beitraege (id, titel, einreicher_name, erstellt_am, aktualisiert_am)
      VALUES ('legacy-1', 'Alt', 'Ada', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO playlist_meta (singleton, revision, play_now_beitrag_id) VALUES (1, 7, NULL);
    `);
    legacy.close();

    const migrated = openDatabase(dbPath, 'secret');
    try {
      const beitragCols = (migrated.prepare('PRAGMA table_info(beitraege)').all() as Array<{ name: string }>).map((c) => c.name);
      expect(beitragCols).toEqual(expect.arrayContaining([
        'archiv_status', 'archiv_pfad', 'archiv_fehler', 'archiviert_am', 'abgelehnt_am', 'rendered_pfad',
        'abspiel_von', 'abspiel_bis', 'abspiel_wochentage',
      ]));
      const metaCols = (migrated.prepare('PRAGMA table_info(playlist_meta)').all() as Array<{ name: string }>).map((c) => c.name);
      expect(metaCols).toContain('calibration_active');

      const repo = new BeitraegeRepo(migrated);
      expect(repo.findById('legacy-1')?.titel).toBe('Alt');
      expect(repo.findById('legacy-1')).not.toHaveProperty('abspielVon');
      const updated = repo.updateDraft('legacy-1', { abspielVon: '2027-01-15', abspielBis: '2027-01-31' });
      expect(updated).toMatchObject({ abspielVon: '2027-01-15', abspielBis: '2027-01-31' });
      const queue = new QueueRepo(migrated);
      expect(queue.getCalibrationActive()).toBe(false);
      expect(queue.getPlaylistState().revision).toBe(7);
    } finally {
      migrated.close();
    }

    const reopened = openDatabase(dbPath, 'secret');
    reopened.close();
  });

  it('uses injected clock in BeitraegeRepo and supports requeue/replan/calibration', () => {
    const db = openDatabase(':memory:', 'secret');
    cleanups.push(async () => { db.close(); });
    let now = new Date('2026-05-01T10:00:00.000Z');
    const repo = new BeitraegeRepo(db, () => now);
    const queue = new QueueRepo(db);

    const b1 = repo.createDraft({ titel: 'One', einreicherName: 'A' });
    expect(b1.erstelltAm).toBe('2026-05-01T10:00:00.000Z');
    now = new Date('2026-05-01T10:05:00.000Z');
    repo.setStatus(b1.id, 'freigegeben');
    repo.setRenderState(b1.id, { renderStatus: 'laeuft', renderFortschritt: 50 });
    expect(repo.findById(b1.id)?.aktualisiertAm).toBe('2026-05-01T10:05:00.000Z');

    const b2 = repo.createDraft({ titel: 'Two', einreicherName: 'B' });
    repo.setStatus(b2.id, 'freigegeben');
    repo.setRenderState(b2.id, { renderStatus: 'fertig', renderFortschritt: 100 });
    queue.appendIfAbsent(b2.id);

    now = new Date('2026-05-01T10:08:00.000Z');
    repo.setRenderState(b2.id, { renderStatus: 'fehler', renderFehler: 'boom' });

    const b3 = repo.createDraft({ titel: 'Three', einreicherName: 'C' });
    now = new Date('2026-05-01T10:09:00.000Z');
    repo.setStatus(b3.id, 'freigegeben');
    repo.setRenderState(b3.id, { renderStatus: 'laeuft', renderFortschritt: 10 });

    // Requeue only b1 (updated at 10:05 < 10:06), not b3 (10:09)
    now = new Date('2026-05-01T10:11:00.000Z');
    expect(repo.requeueStaleRunningBeitraege('2026-05-01T10:06:00.000Z')).toBe(1);
    expect(repo.findById(b1.id)?.renderStatus).toBe('geplant');
    expect(repo.findById(b3.id)?.renderStatus).toBe('laeuft');

    // Replan approved non-running (b1 & b2), leaving b3 running and queue untouched
    expect(repo.replanAllApproved()).toBe(2);
    expect(repo.findById(b2.id)?.renderStatus).toBe('geplant');
    expect(repo.findById(b2.id)?.renderFehler).toBeUndefined();
    expect(repo.findById(b3.id)?.renderStatus).toBe('laeuft');
    expect(queue.list()).toEqual([b2.id]);

    // Rejected & archived timestamps
    now = new Date('2026-05-02T00:00:00.000Z');
    expect(repo.setStatus(b1.id, 'abgelehnt')?.abgelehntAm).toBe('2026-05-02T00:00:00.000Z');
    expect(repo.setStatus(b2.id, 'archiviert')?.archiviertAm).toBe('2026-05-02T00:00:00.000Z');

    // Queue calibration and revision semantics
    const revBefore = queue.getPlaylistState().revision;
    expect(queue.setCalibrationActive(false).revision).toBe(revBefore);
    expect(queue.setCalibrationActive(true).revision).toBe(revBefore + 1);
    expect(queue.getCalibrationActive()).toBe(true);
    expect(queue.setCalibrationActive(true).revision).toBe(revBefore + 1);
    queue.bumpRevision();
    expect(queue.getPlaylistState().revision).toBe(revBefore + 2);
  });

  it('tracks renderedDir in MediaStorage and blocks symlink escapes', () => {
    const dir = makeTempDir();
    const storage = new MediaStorage(join(dir, 'media'));
    expect(existsSync(storage.renderedDir)).toBe(true);

    const renderedFile = storage.renderedPath('abc-123');
    writeFileSync(renderedFile, '1234567');
    expect(storage.resolveRenderedPath(renderedFile)).toBe(renderedFile);
    expect(storage.measureUsedBytes()).toBe(7);

    const outside = join(dir, 'outside.mp4');
    writeFileSync(outside, 'secret');
    const link = storage.renderedPath('evil-link');
    symlinkSync(outside, link);
    expect(() => storage.resolveRenderedPath(link)).toThrow('Ungültiger Medienpfad.');
    expect(() => storage.deleteFile(link)).toThrow('Ungültiger Medienpfad.');
    expect(() => storage.renderedPath('../escape')).toThrow('Ungültiger Medienpfad.');

    storage.deleteFile(renderedFile);
    expect(existsSync(renderedFile)).toBe(false);
    expect(storage.measureUsedBytes()).toBe(0);
  });
});

describe('archive export, device upload, calibration and cleanup endpoints', () => {
  it('enforces auth on all new admin and device routes', async () => {
    const t = await createTestApp();
    cleanups.push(t.cleanup);

    for (const [method, url] of [
      ['POST', '/api/admin/kalibrierung'],
      ['POST', '/api/admin/cleanup'],
      ['POST', '/api/admin/archiv/cleanup'],
      ['POST', '/api/admin/beitraege/neu-rendern'],
      ['POST', '/api/admin/beitraege/x/archiv-export'],
    ] as const) {
      const res = await t.app.inject({ method, url, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }

    for (const [method, url] of [
      ['GET', '/api/device/archive-uploads/next'],
      ['PUT', '/api/device/beitraege/x/rendered'],
      ['POST', '/api/device/beitraege/x/rendered-missing'],
    ] as const) {
      const noToken = await t.app.inject({
        method,
        url,
        headers: method === 'PUT' ? { 'content-type': 'video/mp4' } : undefined,
        payload: method === 'GET' ? undefined : method === 'PUT' ? Buffer.from('x') : {},
      });
      expect(noToken.statusCode, `${method} ${url}`).toBe(401);
      const badToken = await t.app.inject({
        method,
        url,
        headers: {
          authorization: 'Bearer wrong',
          ...(method === 'PUT' ? { 'content-type': 'video/mp4' } : {}),
        },
        payload: method === 'GET' ? undefined : method === 'PUT' ? Buffer.from('x') : {},
      });
      expect(badToken.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it('archives rendered contribution via worker video upload, notifies filebrowser and cleans server storage', async () => {
    const archiveRoot = makeTempDir('videowand-archive-root-');
    let now = new Date('2026-12-09T14:00:00.000Z');

    const indexCalls: Array<{ method?: string; auth?: string }> = [];
    const indexServer = createServer((req, res) => {
      indexCalls.push({ method: req.method, auth: req.headers.authorization });
      res.writeHead(204).end();
    });
    await new Promise<void>((resolve) => indexServer.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => indexServer.close(() => resolve())));
    const addr = indexServer.address() as { port: number };

    const t = await createTestApp({
      now: () => now,
      archiveRoot,
      filebrowserIndexUrl: `http://127.0.0.1:${addr.port}/reindex`,
      filebrowserIndexToken: 'fb-token',
    });
    cleanups.push(t.cleanup);
    const cookie = await t.loginAdmin();

    // Create contribution with colliding original asset names + path traversal in name + preview
    const b = t.app.ctx.beitraege.createDraft({
      titel: 'Grüße aus Öl & Übermaß ' + 'x'.repeat(60),
      einreicherName: 'Max Weiß',
      kontakt: 'max@hsbi.de',
    });
    const p1 = t.app.ctx.storage.assetPath('a1.png');
    const p2 = t.app.ctx.storage.assetPath('a2.png');
    const p3 = t.app.ctx.storage.assetPath('a3.png');
    writeFileSync(p1, 'img1');
    writeFileSync(p2, 'img2');
    writeFileSync(p3, 'img3');
    const a1 = t.app.ctx.beitraege.addAsset(b.id, {
      originalName: '../../photo.png', typ: 'bild', mimeType: 'image/png', breite: 100, hoehe: 100, groesseBytes: 4, pfad: p1,
    });
    now = new Date('2026-12-09T14:00:01.000Z');
    const a2 = t.app.ctx.beitraege.addAsset(b.id, {
      originalName: 'photo.png', typ: 'bild', mimeType: 'image/png', breite: 100, hoehe: 100, groesseBytes: 4, pfad: p2,
    });
    now = new Date('2026-12-09T14:00:02.000Z');
    const a3 = t.app.ctx.beitraege.addAsset(b.id, {
      originalName: 'PHOTO.png', typ: 'bild', mimeType: 'image/png', breite: 100, hoehe: 100, groesseBytes: 4, pfad: p3,
    });
    now = new Date('2026-12-09T14:00:03.000Z');
    const previewPath = t.app.ctx.storage.writePreview(b.id, PNG, 'image/png');
    t.app.ctx.beitraege.setStatus(b.id, 'freigegeben');
    t.app.ctx.beitraege.setRenderState(b.id, {
      renderStatus: 'fertig', renderFortschritt: 100, dauer: 15, vorschauBild: `/api/beitraege/${b.id}/preview`,
    });
    t.app.ctx.queue.appendIfAbsent(b.id);
    await t.app.inject({ method: 'PATCH', url: '/api/admin/einstellungen', headers: { cookie }, payload: { archivZiel: '/2026/Winter' } });

    const dashBefore = (await t.app.inject({ url: '/api/admin/dashboard', headers: { cookie } })).json();
    expect(dashBefore.archiveConfigured).toBe(true);
    expect(dashBefore.kalibrierungAktiv).toBe(false);

    // Archive: enters warte_auf_video
    const archRes = await t.app.inject({
      method: 'POST',
      url: `/api/admin/beitraege/${b.id}/archivieren`,
      headers: { cookie },
    });
    expect(archRes.statusCode).toBe(200);
    expect(archRes.json().beitrag).toMatchObject({ status: 'archiviert', archivStatus: 'warte_auf_video' });

    const pl = (await t.app.inject({ url: '/api/device/playlist', headers: devAuth })).json();
    expect(pl.keepArchiveIds).toEqual([b.id]);

    const nextUpload = await t.app.inject({ url: '/api/device/archive-uploads/next', headers: devAuth });
    expect(nextUpload.statusCode).toBe(200);
    expect(nextUpload.json()).toEqual({ beitragId: b.id });

    // Upload rendered MP4
    const uploadRes = await t.app.inject({
      method: 'PUT',
      url: `/api/device/beitraege/${b.id}/rendered`,
      headers: { ...devAuth, 'content-type': 'video/mp4' },
      payload: Buffer.from('fake-mp4-bytes'),
    });
    expect(uploadRes.statusCode).toBe(200);
    const exportedBeitrag = uploadRes.json().beitrag;
    expect(exportedBeitrag.archivStatus).toBe('exportiert');
    expect(exportedBeitrag.archivPfad).toMatch(/^2026\/Winter\/2026-12_gruesse-aus-oel-uebermass-[a-z0-9-]+_max-weiss$/);
    const folderName = exportedBeitrag.archivPfad.split('/').pop()!;
    const slugPart = folderName.split('_')[1];
    expect(slugPart.length).toBeLessThanOrEqual(50);

    const exportedDir = join(archiveRoot, exportedBeitrag.archivPfad);
    expect(readFileSync(join(exportedDir, 'video.mp4'), 'utf8')).toBe('fake-mp4-bytes');
    expect(readFileSync(join(exportedDir, 'vorschau.png')).equals(PNG)).toBe(true);
    expect(readFileSync(join(exportedDir, 'originale', 'photo.png'), 'utf8')).toBe('img1');
    expect(readFileSync(join(exportedDir, 'originale', '1_photo.png'), 'utf8')).toBe('img2');
    expect(readFileSync(join(exportedDir, 'originale', '2_PHOTO.png'), 'utf8')).toBe('img3');

    const meta = JSON.parse(readFileSync(join(exportedDir, 'beitrag.json'), 'utf8'));
    expect(meta).toMatchObject({
      id: b.id,
      einreicherName: 'Max Weiß',
      kontakt: 'max@hsbi.de',
      archiviertAm: '2026-12-09T14:00:03.000Z',
      laufzeitraum: { von: '2026-12-09T14:00:00.000Z', bis: '2026-12-09T14:00:03.000Z' },
      dauer: 15,
      enthaeltGerendertesVideo: true,
    });
    expect(meta.assets.map((x: { id: string; dateiname: string }) => [x.id, x.dateiname])).toEqual([
      [a1.id, 'originale/photo.png'],
      [a2.id, 'originale/1_photo.png'],
      [a3.id, 'originale/2_PHOTO.png'],
    ]);

    // Server files & asset rows cleaned up
    expect(existsSync(p1)).toBe(false);
    expect(existsSync(p2)).toBe(false);
    expect(existsSync(p3)).toBe(false);
    expect(existsSync(previewPath)).toBe(false);
    expect(readdirSync(t.app.ctx.storage.renderedDir)).toEqual([]);
    expect(t.app.ctx.beitraege.listAssets(b.id)).toEqual([]);
    expect(t.app.ctx.beitraege.getRenderedPath(b.id)).toBeNull();
    expect(exportedBeitrag.vorschauBild).toBeUndefined();

    // Pending uploads empty now
    expect((await t.app.inject({ url: '/api/device/archive-uploads/next', headers: devAuth })).statusCode).toBe(204);
    expect((await t.app.inject({ url: '/api/device/playlist', headers: devAuth })).json().keepArchiveIds).toEqual([]);

    // Filebrowser webhook called once with Bearer token
    expect(indexCalls).toEqual([{ method: 'POST', auth: 'Bearer fb-token' }]);

    // Folder collision appends short ID
    const bDup = t.app.ctx.beitraege.createDraft({
      titel: 'Grüße aus Öl & Übermaß ' + 'x'.repeat(60),
      einreicherName: 'Max Weiß',
    });
    t.app.ctx.beitraege.setStatus(bDup.id, 'archiviert');
    const dupExport = await exportBeitragToArchive(t.app.ctx, bDup.id, { allowWithoutVideo: true });
    expect(dupExport.exported).toBe(true);
    expect(dupExport.path).toBe(`${exportedBeitrag.archivPfad}-${bDup.id.slice(0, 8)}`);
  });

  it('keeps the playNow command revision when unrelated changes bump the playlist revision', async () => {
    const t = await createTestApp();
    cleanups.push(t.cleanup);
    const b = t.app.ctx.beitraege.createDraft({ titel: 'P', einreicherName: 'N' });
    t.app.ctx.queue.appendIfAbsent(b.id);
    t.app.ctx.queue.setPlayNow(b.id);
    const get = async () => (await t.app.inject({ url: '/api/device/playlist', headers: devAuth })).json();
    const first = await get();
    expect(first.playNowRevision).toBe(first.revision);
    t.app.ctx.queue.bumpRevision();
    const second = await get();
    expect(second.revision).toBeGreaterThan(first.revision);
    expect(second.playNowRevision).toBe(first.playNowRevision);
  });

  it('waits for the video of a queued, re-planned render and never exports an archived Beitrag twice', async () => {
    const archiveRoot = makeTempDir('videowand-archive-root-');
    const t = await createTestApp({ archiveRoot });
    cleanups.push(t.cleanup);
    const cookie = await t.loginAdmin();
    const b = t.app.ctx.beitraege.createDraft({ titel: 'Neu', einreicherName: 'N' });
    t.app.ctx.beitraege.setStatus(b.id, 'freigegeben');
    t.app.ctx.beitraege.setRenderState(b.id, { renderStatus: 'geplant' }); // re-planned after a bezel change
    t.app.ctx.queue.appendIfAbsent(b.id); // old render still playing

    const archived = await t.app.inject({ method: 'POST', url: `/api/admin/beitraege/${b.id}/archivieren`, headers: { cookie } });
    expect(archived.json().beitrag.archivStatus).toBe('warte_auf_video');
    // "Export erneut versuchen" keeps waiting for the video.
    const retry = await t.app.inject({ method: 'POST', url: `/api/admin/beitraege/${b.id}/archiv-export`, headers: { cookie } });
    expect(retry.json().beitrag.archivStatus).toBe('warte_auf_video');

    const ohneVideo = await t.app.inject({
      method: 'POST', url: `/api/admin/beitraege/${b.id}/archiv-export`, headers: { cookie }, payload: { ohneVideo: true },
    });
    const pfad = ohneVideo.json().beitrag.archivPfad as string;

    // Upload that was already running when the admin exported without video.
    const late = await t.app.inject({
      method: 'PUT', url: `/api/device/beitraege/${b.id}/rendered`,
      headers: { ...devAuth, 'content-type': 'video/mp4' }, payload: Buffer.from('late-video'),
    });
    expect(late.statusCode).toBe(200);
    expect(late.json().beitrag.archivPfad).toBe(pfad);
    expect(readdirSync(join(archiveRoot, 'Videowand'))).toHaveLength(1);
    expect(readdirSync(t.app.ctx.storage.renderedDir)).toEqual([]);
    // Archiving an exported Beitrag again must not reset it.
    const again = await t.app.inject({ method: 'POST', url: `/api/admin/beitraege/${b.id}/archivieren`, headers: { cookie } });
    expect(again.statusCode).toBe(409);
    expect(t.app.ctx.beitraege.findById(b.id)?.archivStatus).toBe('exportiert');
  });

  it('handles rendered-missing, ohneVideo, validation errors on PUT /rendered, and filebrowser failure resilience', async () => {
    const archiveRoot = makeTempDir('videowand-archive-root-');
    const t = await createTestApp({
      archiveRoot,
      filebrowserIndexUrl: 'http://127.0.0.1:1/unreachable', // connection refused -> best effort warn only
    });
    cleanups.push(t.cleanup);
    const cookie = await t.loginAdmin();

    // Draft / unarchived rejections
    const draft = t.app.ctx.beitraege.createDraft({ titel: '', einreicherName: '' });
    expect((await t.app.inject({
      method: 'PUT',
      url: '/api/device/beitraege/missing/rendered',
      headers: { ...devAuth, 'content-type': 'video/mp4' },
      payload: Buffer.from('x'),
    })).statusCode).toBe(404);
    expect((await t.app.inject({
      method: 'PUT',
      url: `/api/device/beitraege/${draft.id}/rendered`,
      headers: { ...devAuth, 'content-type': 'video/mp4' },
      payload: Buffer.from('x'),
    })).statusCode).toBe(409);
    expect((await t.app.inject({
      method: 'POST',
      url: '/api/device/beitraege/missing/rendered-missing',
      headers: devAuth,
    })).statusCode).toBe(404);
    expect((await t.app.inject({
      method: 'POST',
      url: `/api/device/beitraege/${draft.id}/rendered-missing`,
      headers: devAuth,
    })).statusCode).toBe(409);

    // Prepare rendered contribution waiting for video
    t.app.ctx.beitraege.setStatus(draft.id, 'freigegeben');
    t.app.ctx.beitraege.setRenderState(draft.id, { renderStatus: 'fertig' });
    t.app.ctx.storage.writePreview(draft.id, JPG, 'image/jpeg');
    await t.app.inject({ method: 'POST', url: `/api/admin/beitraege/${draft.id}/archivieren`, headers: { cookie } });

    // Empty body -> 400, no .tmp left
    const emptyRes = await t.app.inject({
      method: 'PUT',
      url: `/api/device/beitraege/${draft.id}/rendered`,
      headers: { ...devAuth, 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(0),
    });
    expect(emptyRes.statusCode).toBe(400);
    expect(readdirSync(t.app.ctx.storage.renderedDir)).toEqual([]);

    // exportBeitragToArchive without allowWithoutVideo fails if video is missing
    const noVidFail = await exportBeitragToArchive(t.app.ctx, draft.id);
    expect(noVidFail).toEqual({ exported: false, error: 'Gerendertes Video nicht gefunden.' });
    expect(t.app.ctx.beitraege.findById(draft.id)?.archivStatus).toBe('fehler');

    // Content-Length > MAX_UPLOAD_BYTES -> 413
    const hugeRes = await t.app.inject({
      method: 'PUT',
      url: `/api/device/beitraege/${draft.id}/rendered`,
      headers: {
        ...devAuth,
        'content-type': 'video/mp4',
        'content-length': String(MAX_UPLOAD_BYTES + 1),
      },
      payload: Readable.from([Buffer.from('chunk')]),
    });
    expect(hugeRes.statusCode).toBe(413);
    expect(readdirSync(t.app.ctx.storage.renderedDir)).toEqual([]);

    // rendered-missing exports without video and survives unreachable filebrowser URL
    const missingRes = await t.app.inject({
      method: 'POST',
      url: `/api/device/beitraege/${draft.id}/rendered-missing`,
      headers: devAuth,
    });
    expect(missingRes.statusCode).toBe(200);
    expect(missingRes.json().beitrag.archivStatus).toBe('exportiert');
    // Default archivZiel ('') -> 'Videowand', empty titel/einreicher -> 'beitrag'/'unbekannt'
    expect(missingRes.json().beitrag.archivPfad).toMatch(/^Videowand\/\d{4}-\d{2}_beitrag_unbekannt$/);
    const dir = join(archiveRoot, missingRes.json().beitrag.archivPfad);
    expect(existsSync(join(dir, 'video.mp4'))).toBe(false);
    expect(existsSync(join(dir, 'vorschau.jpg'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'beitrag.json'), 'utf8')).enthaeltGerendertesVideo).toBe(false);

    // Archiving with ohneVideo: true exports directly without warte_auf_video
    const b2 = t.app.ctx.beitraege.createDraft({ titel: 'Sofort', einreicherName: 'Bo' });
    t.app.ctx.beitraege.setStatus(b2.id, 'freigegeben');
    t.app.ctx.beitraege.setRenderState(b2.id, { renderStatus: 'fertig' });
    const archOhne = await t.app.inject({
      method: 'POST',
      url: `/api/admin/beitraege/${b2.id}/archivieren`,
      headers: cookie ? { cookie } : {},
      payload: { ohneVideo: true },
    });
    expect(archOhne.statusCode).toBe(200);
    expect(archOhne.json().beitrag.archivStatus).toBe('exportiert');
  });

  it('rejects path traversal and symlink escapes in archivZiel and allows retry via archiv-export', async () => {
    const outer = makeTempDir('videowand-outer-');
    const archiveRoot = join(outer, 'archive');
    mkdirSync(archiveRoot, { recursive: true });
    const outsideTarget = join(outer, 'outside');
    mkdirSync(outsideTarget, { recursive: true });
    symlinkSync(outsideTarget, join(archiveRoot, 'escape-link'));

    const t = await createTestApp({ archiveRoot });
    cleanups.push(t.cleanup);
    const cookie = await t.loginAdmin();

    // archiv-export error codes
    expect((await t.app.inject({ method: 'POST', url: '/api/admin/beitraege/nope/archiv-export', headers: { cookie } })).statusCode).toBe(404);
    const unarchived = t.app.ctx.beitraege.createDraft({ titel: 'Draft', einreicherName: 'A' });
    expect((await t.app.inject({ method: 'POST', url: `/api/admin/beitraege/${unarchived.id}/archiv-export`, headers: { cookie } })).statusCode).toBe(409);

    // Traversal in archivZiel -> fehler
    await t.app.inject({ method: 'PATCH', url: '/api/admin/einstellungen', headers: { cookie }, payload: { archivZiel: '../outside' } });
    const res1 = await t.app.inject({ method: 'POST', url: `/api/admin/beitraege/${unarchived.id}/archivieren`, headers: { cookie } });
    expect(res1.statusCode).toBe(200);
    expect(res1.json().beitrag).toMatchObject({
      status: 'archiviert',
      archivStatus: 'fehler',
      archivFehler: 'Ungültiger Archiv-Zielpfad.',
    });
    expect(readdirSync(outsideTarget)).toEqual([]);

    // Symlink inside archiveRoot pointing outside -> fehler without writing into outsideTarget
    await t.app.inject({ method: 'PATCH', url: '/api/admin/einstellungen', headers: { cookie }, payload: { archivZiel: 'escape-link/sub' } });
    const res2 = await t.app.inject({ method: 'POST', url: `/api/admin/beitraege/${unarchived.id}/archiv-export`, headers: { cookie } });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().beitrag).toMatchObject({
      archivStatus: 'fehler',
      archivFehler: 'Ungültiger Archiv-Zielpfad.',
    });
    expect(readdirSync(outsideTarget)).toEqual([]);

    // Fix archivZiel and retry archiv-export
    await t.app.inject({ method: 'PATCH', url: '/api/admin/einstellungen', headers: { cookie }, payload: { archivZiel: 'valid/sub' } });
    const res3 = await t.app.inject({ method: 'POST', url: `/api/admin/beitraege/${unarchived.id}/archiv-export`, headers: { cookie } });
    expect(res3.statusCode).toBe(200);
    expect(res3.json().beitrag.archivStatus).toBe('exportiert');
    expect(res3.json().beitrag.archivFehler).toBeUndefined();
    expect(res3.json().beitrag.archivPfad).toMatch(/^valid\/sub\//);

    // Without archiveRoot: archiv-export returns 400
    const noRoot = await createTestApp();
    cleanups.push(noRoot.cleanup);
    const cookie2 = await noRoot.loginAdmin();
    const b2 = noRoot.app.ctx.beitraege.createDraft({ titel: 'X', einreicherName: 'Y' });
    noRoot.app.ctx.beitraege.setStatus(b2.id, 'archiviert');
    expect((await noRoot.app.inject({
      method: 'POST',
      url: `/api/admin/beitraege/${b2.id}/archiv-export`,
      headers: { cookie: cookie2 },
    })).statusCode).toBe(400);
  });

  it('handles calibration mode, settings revision bumps, replanning, stale job recovery and rendered delete', async () => {
    let now = new Date('2026-06-01T03:00:00.000Z');
    const t = await createTestApp({ now: () => now });
    cleanups.push(t.cleanup);
    const cookie = await t.loginAdmin();

    // Calibration validation and playlist state
    expect((await t.app.inject({
      method: 'POST', url: '/api/admin/kalibrierung', headers: { cookie }, payload: { active: 'yes' },
    })).statusCode).toBe(400);

    const calOn = await t.app.inject({
      method: 'POST', url: '/api/admin/kalibrierung', headers: { cookie }, payload: { active: true },
    });
    expect(calOn.statusCode).toBe(200);
    expect(calOn.json().active).toBe(true);
    const revAfterCal = calOn.json().playlist.revision;

    const dash = (await t.app.inject({ url: '/api/admin/dashboard', headers: { cookie } })).json();
    expect(dash.kalibrierungAktiv).toBe(true);
    expect(dash.archiveConfigured).toBe(false);

    const pl1 = (await t.app.inject({ url: '/api/device/playlist', headers: devAuth })).json();
    expect(pl1.calibration).toEqual({ active: true, bezelPx: 99 });

    // Prepare approved fertig contribution in queue & running contribution
    const fertig = t.app.ctx.beitraege.createDraft({ titel: 'Done', einreicherName: 'A' });
    t.app.ctx.beitraege.setStatus(fertig.id, 'freigegeben');
    t.app.ctx.beitraege.setRenderState(fertig.id, { renderStatus: 'fertig', renderFortschritt: 100 });
    t.app.ctx.queue.appendIfAbsent(fertig.id);

    const running = t.app.ctx.beitraege.createDraft({ titel: 'Run', einreicherName: 'B' });
    t.app.ctx.beitraege.setStatus(running.id, 'freigegeben');
    t.app.ctx.beitraege.setRenderState(running.id, { renderStatus: 'laeuft', renderFortschritt: 20 });

    const revBeforePatch = t.app.ctx.queue.getPlaylistState().revision;

    // Changing rotation bumps revision without replanning
    await t.app.inject({
      method: 'PATCH', url: '/api/admin/einstellungen', headers: { cookie }, payload: { drehungProMonitor: ['ccw', 'cw', 'cw'] },
    });
    expect(t.app.ctx.queue.getPlaylistState().revision).toBe(revBeforePatch + 1);
    expect(t.app.ctx.beitraege.findById(fertig.id)?.renderStatus).toBe('fertig');

    // Changing bezelPx replans approved non-running without removing from queue or bumping revision
    await t.app.inject({
      method: 'PATCH', url: '/api/admin/einstellungen', headers: { cookie }, payload: { bezelPx: 50 },
    });
    expect(t.app.ctx.queue.getPlaylistState().revision).toBe(revBeforePatch + 1);
    expect(t.app.ctx.beitraege.findById(fertig.id)?.renderStatus).toBe('geplant');
    expect(t.app.ctx.beitraege.findById(running.id)?.renderStatus).toBe('laeuft');
    expect(t.app.ctx.queue.list()).toEqual([fertig.id]);

    // Changing fps bumps revision and replans
    t.app.ctx.beitraege.setRenderState(fertig.id, { renderStatus: 'fertig' });
    await t.app.inject({
      method: 'PATCH', url: '/api/admin/einstellungen', headers: { cookie }, payload: { fps: 25 },
    });
    expect(t.app.ctx.queue.getPlaylistState().revision).toBe(revBeforePatch + 2);
    expect(t.app.ctx.beitraege.findById(fertig.id)?.renderStatus).toBe('geplant');

    // Changing notfallBeitragId bumps revision
    t.app.ctx.beitraege.setRenderState(fertig.id, { renderStatus: 'fertig' });
    await t.app.inject({
      method: 'PATCH', url: '/api/admin/einstellungen', headers: { cookie }, payload: { notfallBeitragId: fertig.id },
    });
    expect(t.app.ctx.queue.getPlaylistState().revision).toBe(revBeforePatch + 3);

    // neu-rendern endpoint
    const neuRendern = await t.app.inject({ method: 'POST', url: '/api/admin/beitraege/neu-rendern', headers: { cookie } });
    expect(neuRendern.statusCode).toBe(200);
    expect(neuRendern.json()).toEqual({ count: 1 });
    expect(t.app.ctx.beitraege.findById(fertig.id)?.renderStatus).toBe('geplant');
    expect(t.app.ctx.queue.list()).toEqual([fertig.id]);

    // Stale running job gets requeued on /api/device/render-jobs/next after 5 min
    t.app.ctx.beitraege.setRenderState(fertig.id, { renderStatus: 'fertig' });
    now = new Date('2026-06-01T03:06:00.000Z'); // 6 min after 03:00
    const nextJob = await t.app.inject({ url: '/api/device/render-jobs/next', headers: devAuth });
    expect(nextJob.statusCode).toBe(200);
    expect(nextJob.json().job.beitragId).toBe(running.id);
    expect(t.app.ctx.beitraege.findById(running.id)?.renderStatus).toBe('geplant');

    // DELETE removes renderedPfad if present
    const rp = t.app.ctx.storage.renderedPath(running.id);
    writeFileSync(rp, 'mp4');
    t.app.ctx.beitraege.setArchiveState(running.id, { renderedPfad: rp });
    expect((await t.app.inject({ method: 'DELETE', url: `/api/admin/beitraege/${running.id}`, headers: { cookie } })).statusCode).toBe(200);
    expect(existsSync(rp)).toBe(false);
    expect(revAfterCal).toBeGreaterThan(0);
  });

  it('cleans up old drafts, old rejected media, and stale tus uploads via endpoint and runs maintenance scheduler', async () => {
    let now = new Date('2026-07-20T12:00:00.000Z');
    const t = await createTestApp({ now: () => now, enableMaintenanceSchedulers: true });
    cleanups.push(t.cleanup);
    const cookie = await t.loginAdmin();

    // 1. Old draft (> 7d) vs fresh draft (< 7d)
    now = new Date('2026-07-10T12:00:00.000Z'); // 10d ago
    const oldDraft = t.app.ctx.beitraege.createDraft({ titel: 'Old draft', einreicherName: 'A' });
    const oldDraftAsset = t.app.ctx.storage.assetPath('old-draft.png');
    writeFileSync(oldDraftAsset, Buffer.alloc(100, 1));
    t.app.ctx.beitraege.addAsset(oldDraft.id, {
      originalName: 'a.png', typ: 'bild', mimeType: 'image/png', breite: 1, hoehe: 1, groesseBytes: 100, pfad: oldDraftAsset,
    });
    const oldDraftPreview = t.app.ctx.storage.writePreview(oldDraft.id, PNG, 'image/png');

    now = new Date('2026-07-15T12:00:00.000Z'); // 5d ago
    const freshDraft = t.app.ctx.beitraege.createDraft({ titel: 'Fresh draft', einreicherName: 'B' });
    const freshDraftAsset = t.app.ctx.storage.assetPath('fresh-draft.png');
    writeFileSync(freshDraftAsset, Buffer.alloc(50, 2));
    t.app.ctx.beitraege.addAsset(freshDraft.id, {
      originalName: 'b.png', typ: 'bild', mimeType: 'image/png', breite: 1, hoehe: 1, groesseBytes: 50, pfad: freshDraftAsset,
    });

    // 2. Old rejected (> 14d) vs fresh rejected (< 14d)
    now = new Date('2026-07-01T12:00:00.000Z'); // 19d ago
    const oldRej = t.app.ctx.beitraege.createDraft({ titel: 'Old rej', einreicherName: 'C' });
    const oldRejAsset = t.app.ctx.storage.assetPath('old-rej.png');
    writeFileSync(oldRejAsset, Buffer.alloc(200, 3));
    t.app.ctx.beitraege.addAsset(oldRej.id, {
      originalName: 'c.png', typ: 'bild', mimeType: 'image/png', breite: 1, hoehe: 1, groesseBytes: 200, pfad: oldRejAsset,
    });
    const oldRejPreview = t.app.ctx.storage.writePreview(oldRej.id, JPG, 'image/jpeg');
    t.app.ctx.beitraege.setStatus(oldRej.id, 'abgelehnt');
    t.app.ctx.beitraege.setRenderState(oldRej.id, { vorschauBild: `/api/beitraege/${oldRej.id}/preview` });
    // Force abgelehnt_am back to 2026-07-01 because setRenderState only touched aktualisiert_am
    t.app.ctx.db.prepare('UPDATE beitraege SET abgelehnt_am = ? WHERE id = ?').run('2026-07-01T12:00:00.000Z', oldRej.id);

    now = new Date('2026-07-10T12:00:00.000Z'); // 10d ago
    const freshRej = t.app.ctx.beitraege.createDraft({ titel: 'Fresh rej', einreicherName: 'D' });
    const freshRejAsset = t.app.ctx.storage.assetPath('fresh-rej.png');
    writeFileSync(freshRejAsset, Buffer.alloc(80, 4));
    t.app.ctx.beitraege.addAsset(freshRej.id, {
      originalName: 'd.png', typ: 'bild', mimeType: 'image/png', breite: 1, hoehe: 1, groesseBytes: 80, pfad: freshRejAsset,
    });
    t.app.ctx.beitraege.setStatus(freshRej.id, 'abgelehnt');

    // 3. Stale uploads (> 7d), fresh upload (< 7d), subdirectory, and symlink in uploadsDir
    now = new Date('2026-07-20T12:00:00.000Z');
    const staleUpload = t.app.ctx.storage.uploadPath('stale-upload-1');
    writeFileSync(staleUpload, Buffer.alloc(300, 5));
    const oldTime = new Date('2026-07-10T12:00:00.000Z');
    utimesSync(staleUpload, oldTime, oldTime);

    const freshUpload = t.app.ctx.storage.uploadPath('fresh-upload-1');
    writeFileSync(freshUpload, Buffer.alloc(60, 6));
    const recentTime = new Date('2026-07-19T12:00:00.000Z');
    utimesSync(freshUpload, recentTime, recentTime);

    const subDir = join(t.app.ctx.storage.uploadsDir, 'nested-dir');
    mkdirSync(subDir);
    const outsideFile = join(makeTempDir('outside-'), 'keep.txt');
    writeFileSync(outsideFile, 'keep');
    const uploadLink = join(t.app.ctx.storage.uploadsDir, 'link-entry');
    symlinkSync(outsideFile, uploadLink);

    const cleanupRes = await t.app.inject({ method: 'POST', url: '/api/admin/cleanup', headers: { cookie } });
    expect(cleanupRes.statusCode).toBe(200);
    const expectedFreed = 100 + PNG.length + 200 + JPG.length + 300;
    expect(cleanupRes.json()).toEqual({
      deletedDrafts: 1,
      cleanedRejectedAssets: 1,
      deletedStaleUploads: 1,
      freedBytes: expectedFreed,
    });

    // Verify old draft deleted, fresh draft kept
    expect(t.app.ctx.beitraege.findById(oldDraft.id)).toBeNull();
    expect(existsSync(oldDraftAsset)).toBe(false);
    expect(existsSync(oldDraftPreview)).toBe(false);
    expect(t.app.ctx.beitraege.findById(freshDraft.id)).not.toBeNull();
    expect(existsSync(freshDraftAsset)).toBe(true);

    // Verify old rejected DB row kept, media cleaned, fresh rejected kept
    const cleanedRej = t.app.ctx.beitraege.findById(oldRej.id);
    expect(cleanedRej).not.toBeNull();
    expect(cleanedRej?.status).toBe('abgelehnt');
    expect(cleanedRej?.assets).toEqual([]);
    expect(cleanedRej?.vorschauBild).toBeUndefined();
    expect(existsSync(oldRejAsset)).toBe(false);
    expect(existsSync(oldRejPreview)).toBe(false);
    expect(t.app.ctx.beitraege.findById(freshRej.id)?.assets).toHaveLength(1);
    expect(existsSync(freshRejAsset)).toBe(true);

    // Verify uploads dir state
    expect(existsSync(staleUpload)).toBe(false);
    expect(existsSync(freshUpload)).toBe(true);
    expect(existsSync(subDir)).toBe(true);
    expect(lstatSync(uploadLink).isSymbolicLink()).toBe(true);
    expect(readFileSync(outsideFile, 'utf8')).toBe('keep');

    // Second run is a no-op
    const secondRun = await t.app.inject({ method: 'POST', url: '/api/admin/cleanup', headers: { cookie } });
    expect(secondRun.json()).toEqual({
      deletedDrafts: 0,
      cleanedRejectedAssets: 0,
      deletedStaleUploads: 0,
      freedBytes: 0,
    });
  });

  it('immediately purges archived and rejected contributions but keeps exported archive folders', async () => {
    const archiveRoot = makeTempDir('videowand-archive-root-');
    const t = await createTestApp({ archiveRoot });
    cleanups.push(t.cleanup);
    const cookie = await t.loginAdmin();
    const ctx = t.app.ctx;

    const exported = join(archiveRoot, 'Archiv-Beitrag');
    mkdirSync(exported);
    writeFileSync(join(exported, 'video.mp4'), 'exported');

    const make = (titel: string, status: 'archiviert' | 'abgelehnt' | 'freigegeben', bytes: number) => {
      const b = ctx.beitraege.createDraft({ titel, einreicherName: 'X' });
      const pfad = ctx.storage.assetPath(`${titel}.png`);
      writeFileSync(pfad, Buffer.alloc(bytes, 1));
      const asset = ctx.beitraege.addAsset(b.id, {
        originalName: `${titel}.png`, typ: 'bild', mimeType: 'image/png', breite: 1, hoehe: 1, groesseBytes: bytes, pfad,
      });
      const preview = ctx.storage.writePreview(b.id, PNG, 'image/png');
      ctx.beitraege.setStatus(b.id, status);
      return { id: b.id, pfad, preview, asset };
    };

    const arch = make('arch', 'archiviert', 10);
    const rej = make('rej', 'abgelehnt', 20);
    const keep = make('keep', 'freigegeben', 30);

    // archived item with a stored rendered file, queued and used as emergency item
    const renderedPath = ctx.storage.renderedPath(arch.id);
    writeFileSync(renderedPath, Buffer.alloc(40, 2));
    ctx.beitraege.setArchiveState(arch.id, { renderedPfad: renderedPath });
    ctx.queue.appendIfAbsent(arch.id);
    ctx.einstellungen.update({ notfallBeitragId: arch.id });

    const res = await t.app.inject({ method: 'POST', url: '/api/admin/archiv/cleanup', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      deletedArchived: 1,
      deletedRejected: 1,
      deletedFiles: 5, // 2 assets + 2 previews + 1 rendered
      freedBytes: 10 + 20 + 40 + 2 * PNG.length,
    });

    expect(ctx.beitraege.findById(arch.id)).toBeNull();
    expect(ctx.beitraege.findById(rej.id)).toBeNull();
    expect(existsSync(arch.pfad)).toBe(false);
    expect(existsSync(rej.pfad)).toBe(false);
    expect(existsSync(arch.preview)).toBe(false);
    expect(existsSync(rej.preview)).toBe(false);
    expect(existsSync(renderedPath)).toBe(false);
    expect(ctx.queue.list()).toEqual([]);
    expect(ctx.einstellungen.get().notfallBeitragId).toBeNull();

    // other statuses and exported archive folders stay
    expect(ctx.beitraege.findById(keep.id)).not.toBeNull();
    expect(existsSync(keep.pfad)).toBe(true);
    expect(readFileSync(join(exported, 'video.mp4'), 'utf8')).toBe('exported');

    const again = await t.app.inject({ method: 'POST', url: '/api/admin/archiv/cleanup', headers: { cookie } });
    expect(again.json()).toEqual({ deletedArchived: 0, deletedRejected: 0, deletedFiles: 0, freedBytes: 0 });
  });
});
