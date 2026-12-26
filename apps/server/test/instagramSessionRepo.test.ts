import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { DEFAULT_INSTAGRAM_SETTINGS } from '@videowand/shared';
import { readConfig } from '../src/config.js';
import { InstagramRepo } from '../src/db/instagramRepo.js';
import { openDatabase } from '../src/db/schema.js';

const KEY = 'a'.repeat(64);
const BASE_ENV = { ADMIN_PASSWORD: 'admin', DEVICE_TOKEN: 'device' };
const META_ENV = { IG_APP_ID: 'app-id', IG_APP_SECRET: 'app-secret', PUBLIC_BASE_URL: 'https://wall.example.test' };

describe('Instagram configuration (session key decoupled from Meta OAuth)', () => {
  it('is null without any Instagram variable', () => {
    expect(readConfig({ ...BASE_ENV }).instagram).toBeNull();
  });

  it('enables only the session mode when just the encryption key is set', () => {
    expect(readConfig({ ...BASE_ENV, IG_TOKEN_ENCRYPTION_KEY: KEY }).instagram).toEqual({ encryptionKey: KEY, meta: null });
  });

  it('enables Meta when all four variables are set and keeps the optional config id', () => {
    const env = { ...BASE_ENV, ...META_ENV, IG_TOKEN_ENCRYPTION_KEY: KEY };
    const meta = { appId: 'app-id', appSecret: 'app-secret', publicBaseUrl: 'https://wall.example.test' };
    expect(readConfig(env).instagram).toEqual({ encryptionKey: KEY, meta });
    expect(readConfig({ ...env, IG_CONFIG_ID: 'cfg' }).instagram!.meta).toEqual({ ...meta, configId: 'cfg' });
  });

  it('still refuses to start with partial Meta variables, naming what is missing', () => {
    expect(() => readConfig({ ...BASE_ENV, IG_TOKEN_ENCRYPTION_KEY: KEY, IG_APP_ID: 'app-id' })).toThrow(/IG_APP_SECRET.*PUBLIC_BASE_URL/);
    expect(() => readConfig({ ...BASE_ENV, IG_APP_ID: 'app-id' })).toThrow(/IG_APP_SECRET/);
    expect(() => readConfig({ ...BASE_ENV, ...META_ENV })).toThrow(/IG_TOKEN_ENCRYPTION_KEY/);
  });

  it('validates the encryption key in session-only setups too', () => {
    expect(() => readConfig({ ...BASE_ENV, IG_TOKEN_ENCRYPTION_KEY: 'short' })).toThrow(/IG_TOKEN_ENCRYPTION_KEY/);
  });
});

describe('InstagramRepo dummy session storage', () => {
  let db: Database.Database;
  let repo: InstagramRepo;
  let current: Date;

  beforeEach(() => {
    current = new Date('2026-12-26T10:00:00.000Z');
    db = openDatabase(':memory:', 'secret');
    repo = new InstagramRepo(db, () => current);
  });
  afterEach(() => { db.close(); });

  it('defaults to the Meta provider and persists a switch without touching other settings', () => {
    expect(DEFAULT_INSTAGRAM_SETTINGS.providerMode).toBe('meta');
    expect(repo.getSettings()).toEqual(DEFAULT_INSTAGRAM_SETTINGS);
    expect(repo.updateSettings({ providerMode: 'session' }).providerMode).toBe('session');
    expect(repo.updateSettings({ pollIntervalMinutes: 15 })).toEqual({
      ...DEFAULT_INSTAGRAM_SETTINGS, providerMode: 'session', pollIntervalMinutes: 15,
    });
  });

  it('round-trips save, status update and clear; the public info never carries the session', () => {
    const empty = { configured: false, status: 'disconnected', username: null, updatedAt: null, error: null };
    expect(repo.getDummySessionRecord()).toEqual({ sessionEnc: null, info: empty });

    const saved = repo.saveDummySession({ sessionEnc: 'v1:enc', status: 'connected', username: 'dummy_hsbi' });
    expect(saved).toEqual({
      configured: true, status: 'connected', username: 'dummy_hsbi', updatedAt: '2026-12-26T10:00:00.000Z', error: null,
    });
    expect(repo.getDummySessionRecord()).toEqual({ sessionEnc: 'v1:enc', info: saved });

    current = new Date('2026-12-26T11:00:00.000Z');
    expect(repo.updateDummySessionStatus({ status: 'checkpoint', error: 'Bestätigung nötig' })).toEqual({
      configured: true, status: 'checkpoint', username: 'dummy_hsbi', updatedAt: '2026-12-26T11:00:00.000Z', error: 'Bestätigung nötig',
    });
    expect(repo.getDummySessionRecord().sessionEnc).toBe('v1:enc');
    // A new outcome replaces the old error; a new cookie does not inherit the old account name.
    expect(repo.updateDummySessionStatus({ status: 'connected' }).error).toBeNull();
    expect(repo.saveDummySession({ sessionEnc: 'v1:other', status: 'error', error: 'x' }).username).toBeNull();

    expect(repo.clearDummySession()).toMatchObject({ configured: false, status: 'disconnected', username: null, error: null });
    expect(repo.getDummySessionRecord().sessionEnc).toBeNull();
  });

  it('keeps web_user_id separate from the Meta connection and across disconnectChannel()', () => {
    const { id } = repo.findChannelByHandle('design_hsbi')!;
    repo.setChannelToken(id, {
      igUserId: 'meta-ig-id', accessTokenEnc: 'v1:meta-token', tokenExpiresAt: '2027-02-01T00:00:00.000Z', tokenRefreshedAt: '2026-12-01T00:00:00.000Z',
    });
    const connection = repo.getChannelConnection(id);
    expect(repo.getChannelWebUserId(id)).toBeNull();

    repo.setChannelWebUserId(id, '424242');
    expect(repo.getChannelWebUserId(id)).toBe('424242');
    expect(repo.getChannelConnection(id)).toEqual(connection);

    repo.disconnectChannel(id);
    expect(repo.getChannelConnection(id)).toBeNull();
    expect(repo.getChannelWebUserId(id)).toBe('424242');
  });

  it('records session polls without rewriting the Meta connection status', () => {
    const { id } = repo.findChannelByHandle('design_hsbi')!;
    repo.setChannelToken(id, {
      igUserId: 'meta-ig-id', accessTokenEnc: 'v1:meta-token', tokenExpiresAt: '2027-02-01T00:00:00.000Z', tokenRefreshedAt: '2026-12-01T00:00:00.000Z',
    });
    repo.recordSessionSync(id, '2026-12-26T10:00:00.000Z', 'Profil nicht gefunden');
    expect(repo.findChannelById(id)).toMatchObject({
      connectionStatus: 'connected', lastSyncAt: '2026-12-26T10:00:00.000Z', lastSyncError: 'Profil nicht gefunden',
    });
    repo.recordSyncFailure(id, '2026-12-26T10:05:00.000Z', 'Token ungültig');
    repo.recordSessionSync(id, '2026-12-26T10:10:00.000Z', null);
    expect(repo.findChannelById(id)).toMatchObject({ connectionStatus: 'error', lastSyncError: null });
  });
});

describe('schema migration', () => {
  it('adds the session columns to an existing database and keeps its data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'videowand-ig-session-'));
    const path = join(dir, 'wall.sqlite');
    try {
      const old = openDatabase(path, 'secret');
      old.exec("UPDATE instagram_settings SET poll_interval_minutes = 7; UPDATE instagram_channels SET ig_user_id = 'meta-id'");
      for (const column of ['provider_mode', 'dummy_session_enc', 'dummy_session_username', 'dummy_session_status', 'dummy_session_error', 'dummy_session_updated_at']) {
        old.exec(`ALTER TABLE instagram_settings DROP COLUMN ${column}`);
      }
      old.exec('ALTER TABLE instagram_channels DROP COLUMN web_user_id');
      old.close();

      const db = openDatabase(path, 'secret');
      const repo = new InstagramRepo(db);
      expect(repo.getSettings()).toMatchObject({ providerMode: 'meta', pollIntervalMinutes: 7 });
      expect(repo.getDummySessionRecord().info.status).toBe('disconnected');
      expect(repo.getChannelWebUserId(repo.listChannels()[0]!.id)).toBeNull();
      expect(db.prepare('SELECT DISTINCT ig_user_id FROM instagram_channels').all()).toEqual([{ ig_user_id: 'meta-id' }]);
      expect(() => db.exec("UPDATE instagram_settings SET provider_mode = 'other'")).toThrow(/CHECK/);
      expect(() => db.exec("UPDATE instagram_settings SET dummy_session_status = 'other'")).toThrow(/CHECK/);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
