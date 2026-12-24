import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Database } from 'better-sqlite3';
import { readConfig } from '../src/config.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';
import { openDatabase } from '../src/db/schema.js';
import { BeitraegeRepo } from '../src/db/beitraegeRepo.js';
import { QueueRepo } from '../src/db/queueRepo.js';
import { EinstellungenRepo } from '../src/db/einstellungenRepo.js';
import { PlayerStatusRepo } from '../src/db/playerStatusRepo.js';
import { SessionRepo } from '../src/db/sessionRepo.js';

let db: Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

describe('password hashing', () => {
  it('verifies the right password and rejects a wrong password', () => {
    const stored = hashPassword('correct horse battery staple');
    expect(verifyPassword('correct horse battery staple', stored)).toBe(true);
    expect(verifyPassword('wrong password', stored)).toBe(false);
  });

  it('uses a fresh salt for each hash of the same password', () => {
    expect(hashPassword('same password')).not.toBe(hashPassword('same password'));
  });

  it('rejects malformed stored hashes without throwing', () => {
    expect(verifyPassword('anything', 'not-a-valid-hash')).toBe(false);
  });
});

const igEnv = {
  ADMIN_PASSWORD: 'admin-secret',
  DEVICE_TOKEN: 'device-secret',
  IG_APP_ID: 'app-id',
  IG_APP_SECRET: 'app-secret',
  IG_TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
  PUBLIC_BASE_URL: 'https://wall.example.test',
};

describe('server configuration', () => {
  it('uses documented defaults and explicit credentials', () => {
    const config = readConfig({ ADMIN_PASSWORD: 'admin-secret', DEVICE_TOKEN: 'device-secret' });
    expect(config).toMatchObject({
      host: '0.0.0.0',
      port: 3000,
      adminPassword: 'admin-secret',
      deviceToken: 'device-secret',
    });
    expect(config.dbPath).toBe(`${config.dataDir}/wall.sqlite`);
  });

  it('returns instagram: null when no Instagram variable is set', () => {
    expect(readConfig({ ADMIN_PASSWORD: 'a', DEVICE_TOKEN: 'b' }).instagram).toBeNull();
    expect(readConfig({ ADMIN_PASSWORD: 'a', DEVICE_TOKEN: 'b', IG_APP_ID: '  ', PUBLIC_BASE_URL: '' }).instagram).toBeNull();
  });

  it('reads a complete Instagram configuration', () => {
    const config = readConfig({ ...igEnv });
    expect(config.instagram).toEqual({
      appId: 'app-id',
      appSecret: 'app-secret',
      encryptionKey: 'a'.repeat(64),
      publicBaseUrl: 'https://wall.example.test',
    });
  });

  it('rejects a partially configured Instagram setup naming the missing variables', () => {
    const { IG_APP_SECRET: _omit, ...partial } = igEnv;
    expect(() => readConfig(partial)).toThrow(/IG_APP_SECRET/);
    expect(() => readConfig({ ...igEnv, PUBLIC_BASE_URL: '' })).toThrow(/PUBLIC_BASE_URL/);
  });

  it('rejects an invalid encryption key and non-https or malformed PUBLIC_BASE_URL', () => {
    expect(() => readConfig({ ...igEnv, IG_TOKEN_ENCRYPTION_KEY: 'short' })).toThrow(/IG_TOKEN_ENCRYPTION_KEY/);
    expect(() => readConfig({ ...igEnv, PUBLIC_BASE_URL: 'http://wall.example.test' })).toThrow(/PUBLIC_BASE_URL.*https/);
    expect(() => readConfig({ ...igEnv, PUBLIC_BASE_URL: 'not a url' })).toThrow(/PUBLIC_BASE_URL/);
  });

  it('reads TRUST_PROXY as switch or address list and refuses hop counts', () => {
    const read = (TRUST_PROXY?: string) => readConfig({ ADMIN_PASSWORD: 'a', DEVICE_TOKEN: 'b', TRUST_PROXY }).trustProxy;
    for (const off of [undefined, '', '  ', 'false', '0']) expect(read(off), String(off)).toBe(false);
    expect(read('true')).toBe(true);
    for (const hops of ['1', ' 2 ']) expect(() => read(hops)).toThrow(/TRUST_PROXY.*hop counts/);
    expect(read('loopback')).toBe('loopback');
    expect(read('127.0.0.1')).toBe('127.0.0.1');
    expect(read('127.0.0.1, 10.0.0.0/8,')).toEqual(['127.0.0.1', '10.0.0.0/8']);
  });

  it('rejects invalid ports and missing credentials', () => {
    expect(() => readConfig({ ADMIN_PASSWORD: 'a', DEVICE_TOKEN: 'b', PORT: '70000' })).toThrow(/PORT/);
    expect(() => readConfig({ DEVICE_TOKEN: 'b' })).toThrow(/ADMIN_PASSWORD/);
    expect(() => readConfig({ ADMIN_PASSWORD: 'a' })).toThrow(/DEVICE_TOKEN/);
  });
});

describe('SQLite repositories', () => {
it('adds the active-items columns to an existing playlist_meta and keeps its revision', () => {
  const dir = mkdtempSync(join(tmpdir(), 'videowand-active-items-'));
  const path = join(dir, 'wall.sqlite');
  try {
    db = openDatabase(path, 'pw');
    new QueueRepo(db).bumpRevision();
    db.exec('ALTER TABLE playlist_meta DROP COLUMN last_active_items_json');
    db.exec('ALTER TABLE playlist_meta DROP COLUMN last_active_revision');
    db.close();

    // Reopened twice: the upgrade must be idempotent.
    openDatabase(path, 'pw').close();
    db = openDatabase(path, 'pw');
    const queue = new QueueRepo(db);
    expect(queue.syncActiveItemsRevision(['a'])).toBe(1);
    expect(queue.syncActiveItemsRevision(['a'])).toBe(1);
    expect(queue.syncActiveItemsRevision([])).toBe(2);
    expect(queue.syncActiveItemsRevision([])).toBe(2);
  } finally {
    db?.close();
    db = undefined;
    rmSync(dir, { recursive: true, force: true });
  }
});

it('enables the runtime progress bar on new databases and on ones without the column', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'videowand-db-test-'));
  try {
    const path = join(dir, 'wall.sqlite');
    db = openDatabase(path, 'secret');
    expect(new EinstellungenRepo(db).get().laufzeitbalken).toBe(true);
    db.exec('ALTER TABLE einstellungen DROP COLUMN laufzeitbalken');
    db.close();
    db = openDatabase(path, 'secret');
    const settings = new EinstellungenRepo(db);
    expect(settings.get().laufzeitbalken).toBe(true);
    expect(settings.update({ laufzeitbalken: false }).laufzeitbalken).toBe(false);
    expect(settings.update({ fps: 25 }).laufzeitbalken).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

  it('turns the render window off on new databases and on ones without the column', () => {
    const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'videowand-db-test-'));
    try {
      const path = join(dir, 'wall.sqlite');
      db = openDatabase(path, 'secret');
      expect(new EinstellungenRepo(db).get().renderFensterAktiv).toBe(false);
      new EinstellungenRepo(db).update({ renderFensterStart: '22:00', renderFensterEnde: '04:00' });
      db.exec('ALTER TABLE einstellungen DROP COLUMN render_fenster_aktiv');
      db.close();
      db = openDatabase(path, 'secret');
      expect(new EinstellungenRepo(db).get()).toMatchObject({ renderFensterAktiv: false, renderFensterStart: '22:00', renderFensterEnde: '04:00' });
      expect(new EinstellungenRepo(db).update({ renderFensterAktiv: true }).renderFensterAktiv).toBe(true);
      db.close();
      // The migration must not reset a later choice of the admin.
      db = openDatabase(path, 'secret');
      expect(new EinstellungenRepo(db).get().renderFensterAktiv).toBe(true);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('initializes schema, enables foreign keys, and seeds singleton settings once', () => {
    db = openDatabase(':memory:', 'first-secret');
    const settings = new EinstellungenRepo(db);

    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(settings.get()).toMatchObject({
      bezelPx: 99,
      fps: 30,
      notfallBeitragId: null,
      renderFensterAktiv: false,
      renderFensterStart: '01:00',
      renderFensterEnde: '06:00',
      archivZiel: '',
      drehungProMonitor: ['cw', 'cw', 'cw'],
    });
    expect(verifyPassword('first-secret', settings.getPasswordHash())).toBe(true);
  });

  it('keeps seeded settings when an existing database is reopened', () => {
    const directory = mkdtempSync(join(tmpdir(), 'videowand-sqlite-test-'));
    const dbPath = join(directory, 'wall.sqlite');
    let originalHash = '';
    try {
      const first = openDatabase(dbPath, 'original-secret');
      originalHash = new EinstellungenRepo(first).getPasswordHash();
      expect(first.pragma('journal_mode', { simple: true })).toBe('wal');
      first.close();

      const reopened = openDatabase(dbPath, 'replacement-secret');
      const settings = new EinstellungenRepo(reopened);
      expect(settings.getPasswordHash()).toBe(originalHash);
      expect(verifyPassword('original-secret', settings.getPasswordHash())).toBe(true);
      expect(verifyPassword('replacement-secret', settings.getPasswordHash())).toBe(false);
      expect(reopened.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toHaveLength(11);
      reopened.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('creates unguessable drafts, persists assets, and cascades asset deletion', () => {
    db = openDatabase(':memory:', 'secret');
    const repo = new BeitraegeRepo(db);
    const draft = repo.createDraft({ titel: 'Testbeitrag', einreicherName: 'Ada', kontakt: 'ada@example.test' });

    expect(draft.id.length).toBeGreaterThanOrEqual(20);
    expect(draft.status).toBe('entwurf');
    expect(draft.timeline).toEqual({ version: 1, clips: [] });
    const asset = repo.addAsset(draft.id, {
      originalName: 'clip.mp4', typ: 'video', mimeType: 'video/mp4', breite: 1920, hoehe: 1080,
      dauer: 12.5, groesseBytes: 4096, pfad: '/media/clip.mp4',
    });

    expect(repo.findById(draft.id)?.assets).toEqual([asset]);
    expect(repo.listAssets(draft.id)).toEqual([asset]);
    expect(repo.findAssetById(asset.id)).toEqual(asset);
    expect(repo.listAll()).toHaveLength(1);
    expect(repo.listByStatus('entwurf')).toHaveLength(1);
    expect(repo.updateDraft(draft.id, { titel: 'Updated', kontakt: undefined })?.titel).toBe('Updated');
    expect(repo.setStatus(draft.id, 'eingereicht')?.status).toBe('eingereicht');
    expect(repo.setRenderState(draft.id, { renderStatus: 'laeuft', renderFortschritt: 35 })?.renderFortschritt).toBe(35);
    expect(repo.markSofortRendern(draft.id)?.sofortRendern).toBe(true);
    expect(repo.deleteById(draft.id)).toBe(true);
    expect(repo.listAssets(draft.id)).toEqual([]);
    expect(repo.findAssetById(asset.id)).toBeNull();
  });

  it('tracks submission time and rejection reason across status changes', () => {
    db = openDatabase(':memory:', 'secret');
    let now = '2026-05-01T00:00:00.000Z';
    const repo = new BeitraegeRepo(db, () => new Date(now));
    const { id } = repo.createDraft();
    expect(repo.findById(id)).not.toHaveProperty('eingereichtAm');

    now = '2026-05-02T00:00:00.000Z';
    expect(repo.setStatus(id, 'eingereicht')?.eingereichtAm).toBe(now);
    now = '2026-05-03T00:00:00.000Z';
    expect(repo.setStatus(id, 'abgelehnt', { ablehnungsgrund: 'Zu lang' })).toMatchObject({
      abgelehntAm: now, ablehnungsgrund: 'Zu lang', eingereichtAm: '2026-05-02T00:00:00.000Z',
    });

    now = '2026-05-04T00:00:00.000Z';
    const restored = repo.setStatus(id, 'eingereicht', { preserveEingereichtAm: true });
    expect(restored).toMatchObject({ eingereichtAm: '2026-05-02T00:00:00.000Z', aktualisiertAm: now });
    expect(restored).not.toHaveProperty('abgelehntAm');
    expect(restored).not.toHaveProperty('ablehnungsgrund');
    expect(repo.setStatus(id, 'eingereicht')?.eingereichtAm).toBe(now);

    // Rejected before the column existed: the creation time keeps its place in the inbox.
    const old = repo.createDraft();
    repo.setStatus(old.id, 'abgelehnt');
    now = '2026-05-05T00:00:00.000Z';
    expect(repo.setStatus(old.id, 'eingereicht', { preserveEingereichtAm: true })).toMatchObject({
      eingereichtAm: old.erstelltAm, aktualisiertAm: now,
    });
  });

  it('lists the inbox first come, first served and other statuses newest first', () => {
    db = openDatabase(':memory:', 'secret');
    let now = '';
    const repo = new BeitraegeRepo(db, () => new Date(now));
    const create = (at: string) => { now = at; return repo.createDraft().id; };
    const a = create('2026-05-01T00:00:00.000Z');
    const b = create('2026-05-02T00:00:00.000Z');
    const c = create('2026-05-03T00:00:00.000Z');
    expect(repo.listByStatus('entwurf').map((x) => x.id)).toEqual([c, b, a]);

    now = '2026-05-10T00:00:00.000Z';
    repo.setStatus(b, 'eingereicht');
    now = '2026-05-11T00:00:00.000Z';
    repo.setStatus(a, 'eingereicht');
    repo.setStatus(c, 'eingereicht');
    // Submitted before the column existed: falls back to the creation time.
    db.prepare('UPDATE beitraege SET eingereicht_am = NULL WHERE id = ?').run(c);
    expect(repo.listByStatus('eingereicht').map((x) => x.id)).toEqual([c, b, a]);
  });

  it('adds submission time and rejection reason to an existing database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'videowand-moderation-'));
    const path = join(dir, 'wall.sqlite');
    try {
      db = openDatabase(path, 'pw');
      const { id } = new BeitraegeRepo(db).createDraft({ titel: 'Alt' });
      db.exec('ALTER TABLE beitraege DROP COLUMN eingereicht_am');
      db.exec('ALTER TABLE beitraege DROP COLUMN ablehnungsgrund');
      db.close();

      // Reopened twice: the upgrade must be idempotent.
      openDatabase(path, 'pw').close();
      db = openDatabase(path, 'pw');
      const repo = new BeitraegeRepo(db);
      expect(repo.findById(id)).toMatchObject({ titel: 'Alt' });
      expect(repo.setStatus(id, 'abgelehnt', { ablehnungsgrund: 'Grund' })?.ablehnungsgrund).toBe('Grund');
    } finally {
      db?.close();
      db = undefined;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('updates and removes assets independently and safely handles missing records', () => {
    db = openDatabase(':memory:', 'secret');
    const repo = new BeitraegeRepo(db);
    const draft = repo.createDraft();
    const asset = repo.addAsset(draft.id, {
      originalName: 'still.png', typ: 'bild', mimeType: 'image/png', breite: 800, hoehe: 600,
      groesseBytes: 128, pfad: '/media/still.png',
    });

    expect(repo.deleteAsset(asset.id)).toBe(true);
    expect(repo.deleteAsset(asset.id)).toBe(false);
    expect(repo.findById('missing')).toBeNull();
    expect(repo.updateDraft('missing', { titel: 'x' })).toBeNull();
    expect(repo.setStatus('missing', 'abgelehnt')).toBeNull();
    expect(repo.setRenderState('missing', { renderStatus: 'fehler' })).toBeNull();
    expect(repo.markSofortRendern('missing')).toBeNull();
    expect(repo.deleteById('missing')).toBe(false);
  });

  it('updates queue order, play-now state, and revision only for actual changes', () => {
    db = openDatabase(':memory:', 'secret');
    const beitragRepo = new BeitraegeRepo(db);
    const queue = new QueueRepo(db);
    const one = beitragRepo.createDraft().id;
    const two = beitragRepo.createDraft().id;
    const three = beitragRepo.createDraft().id;

    expect(queue.appendIfAbsent(one).revision).toBe(1);
    expect(queue.appendIfAbsent(one).revision).toBe(1);
    expect(queue.appendIfAbsent(two).revision).toBe(2);
    expect(queue.replaceOrder([two, one, three])).toMatchObject({ items: [two, one, three], revision: 3 });
    expect(queue.setPlayNow(three)).toMatchObject({ playNow: three, revision: 4 });
    expect(queue.remove(one)).toMatchObject({ items: [two, three], playNow: three, revision: 5 });
    expect(queue.remove(three)).toMatchObject({ items: [two], playNow: null, revision: 6 });
    expect(queue.remove('missing').revision).toBe(6);
    expect(queue.list()).toEqual([two]);
  });

  it('updates singleton settings while preserving omitted values and password hash', () => {
    db = openDatabase(':memory:', 'secret');
    const repo = new EinstellungenRepo(db);
    const hash = repo.getPasswordHash();
    expect(repo.update({ bezelPx: 125, drehungProMonitor: ['ccw', 'cw', 'ccw'] })).toMatchObject({
      bezelPx: 125,
      fps: 30,
      drehungProMonitor: ['ccw', 'cw', 'ccw'],
    });
    repo.setPasswordHash('replacement-hash');
    expect(repo.getPasswordHash()).toBe('replacement-hash');
    expect(repo.update({ archivZiel: '/archive' }).bezelPx).toBe(125);
    expect(hash).not.toBe('');
  });

  it('stores and reads the singleton player heartbeat', () => {
    db = openDatabase(':memory:', 'secret');
    const at = new Date();
    const repo = new PlayerStatusRepo(db, () => at);
    expect(repo.get()).toBeNull();
    const saved = repo.saveHeartbeat({
      currentBeitragId: 'contribution-1', positionSeconds: 42.25, ndiActive: true,
      diskUsedBytes: 1000, diskFreeBytes: 2000, hasPreviewImage: true,
    });
    expect(saved).toMatchObject({
      currentBeitragId: 'contribution-1', positionSeconds: 42.25, ndiActive: true,
      diskUsedBytes: 1000, diskFreeBytes: 2000, hasPreviewImage: true,
    });
    expect(Date.parse(saved.updatedAt)).not.toBeNaN();
    expect(repo.get()).toEqual(saved);
  });

  it('expires sessions and allows explicit deletion', () => {
    db = openDatabase(':memory:', 'secret');
    let now = 1_000;
    const repo = new SessionRepo(db, () => now);
    const token = repo.create(500);
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(repo.isValid(token)).toBe(true);
    expect(repo.isValid('unknown')).toBe(false);
    now += 501;
    expect(repo.isValid(token)).toBe(false);

    const next = repo.create(500);
    repo.delete(next);
    expect(repo.isValid(next)).toBe(false);
  });
});
