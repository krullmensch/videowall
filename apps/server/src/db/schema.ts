import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_BEZEL_PX,
  DEFAULT_CENTER_BLUR_QR_CONFIG,
  DEFAULT_FPS,
  DEFAULT_HSBI_CHANNELS,
  DEFAULT_INSTAGRAM_SETTINGS,
} from '@videowand/shared';
import { hashPassword } from '../auth/password.js';

/** Idempotently add a column to an existing SQLite table when upgrading older schemas. */
function ensureColumn(db: Database.Database, table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((col) => col.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/** Open the SQLite database, apply idempotent schema creation, and seed defaults. */
export function openDatabase(dbPath: string, initialAdminPassword: string): Database.Database {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS beitraege (
      id TEXT PRIMARY KEY,
      titel TEXT NOT NULL DEFAULT '',
      einreicher_name TEXT NOT NULL DEFAULT '',
      kontakt TEXT,
      status TEXT NOT NULL DEFAULT 'entwurf'
        CHECK (status IN ('entwurf', 'eingereicht', 'freigegeben', 'abgelehnt', 'archiviert')),
      erstellt_am TEXT NOT NULL,
      aktualisiert_am TEXT NOT NULL,
      timeline_json TEXT NOT NULL DEFAULT '{"version":1,"clips":[]}',
      render_status TEXT NOT NULL DEFAULT 'ausstehend'
        CHECK (render_status IN ('ausstehend', 'geplant', 'laeuft', 'fertig', 'fehler')),
      render_fortschritt REAL,
      render_fehler TEXT,
      sofort_rendern INTEGER NOT NULL DEFAULT 0 CHECK (sofort_rendern IN (0, 1)),
      dauer REAL NOT NULL DEFAULT 0,
      vorschau_bild TEXT,
      archiv_status TEXT CHECK (archiv_status IS NULL OR archiv_status IN ('warte_auf_video', 'exportiert', 'fehler')),
      archiv_pfad TEXT,
      archiv_fehler TEXT,
      archiviert_am TEXT,
      abgelehnt_am TEXT,
      rendered_pfad TEXT,
      abspiel_von TEXT,
      abspiel_bis TEXT,
      abspiel_wochentage TEXT,
      eingereicht_am TEXT,
      ablehnungsgrund TEXT
    );

    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      beitrag_id TEXT NOT NULL REFERENCES beitraege(id) ON DELETE CASCADE,
      original_name TEXT NOT NULL,
      typ TEXT NOT NULL CHECK (typ IN ('video', 'bild')),
      mime_type TEXT NOT NULL,
      breite INTEGER NOT NULL,
      hoehe INTEGER NOT NULL,
      dauer REAL,
      groesse_bytes INTEGER NOT NULL,
      pfad TEXT NOT NULL,
      erstellt_am TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS assets_beitrag_id_idx ON assets(beitrag_id);

    CREATE TABLE IF NOT EXISTS queue_eintraege (
      beitrag_id TEXT PRIMARY KEY REFERENCES beitraege(id) ON DELETE CASCADE,
      position INTEGER NOT NULL UNIQUE
    );

    CREATE TABLE IF NOT EXISTS einstellungen (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      bezel_px INTEGER NOT NULL,
      fps INTEGER NOT NULL,
      notfall_beitrag_id TEXT,
      render_fenster_start TEXT NOT NULL,
      render_fenster_ende TEXT NOT NULL,
      archiv_ziel TEXT NOT NULL,
      drehung_pro_monitor TEXT NOT NULL,
      admin_passwort_hash TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS migrations (
      key TEXT PRIMARY KEY,
      done_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS playlist_meta (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      revision INTEGER NOT NULL DEFAULT 0,
      play_now_beitrag_id TEXT REFERENCES beitraege(id) ON DELETE SET NULL,
      calibration_active INTEGER NOT NULL DEFAULT 0 CHECK (calibration_active IN (0, 1)),
      play_now_revision INTEGER NOT NULL DEFAULT 0,
      last_active_items_json TEXT,
      last_active_revision INTEGER
    );

    CREATE TABLE IF NOT EXISTS player_status (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      current_beitrag_id TEXT,
      position_seconds REAL NOT NULL,
      ndi_active INTEGER NOT NULL CHECK (ndi_active IN (0, 1)),
      disk_used_bytes INTEGER NOT NULL,
      disk_free_bytes INTEGER NOT NULL,
      has_preview_image INTEGER NOT NULL CHECK (has_preview_image IN (0, 1)),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_sessions (
      token_hash TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS admin_sessions_expiry_idx ON admin_sessions(expires_at);

    CREATE TABLE IF NOT EXISTS instagram_channels (
      id TEXT PRIMARY KEY,
      handle TEXT NOT NULL UNIQUE,
      profile_url TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
      preset_id TEXT NOT NULL,
      preset_config_json TEXT NOT NULL,
      ig_user_id TEXT,
      access_token_enc TEXT,
      token_expires_at TEXT,
      token_refreshed_at TEXT,
      connection_status TEXT NOT NULL DEFAULT 'disconnected'
        CHECK (connection_status IN ('disconnected', 'connected', 'expiring', 'error')),
      last_sync_at TEXT,
      last_sync_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS instagram_stories (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL REFERENCES instagram_channels(id) ON DELETE CASCADE,
      ig_media_id TEXT NOT NULL UNIQUE,
      media_type TEXT NOT NULL CHECK (media_type IN ('VIDEO', 'IMAGE')),
      source_kind TEXT NOT NULL CHECK (source_kind IN ('video', 'image', 'music_thumbnail_fallback')),
      posted_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      local_media_path TEXT,
      mime_type TEXT,
      breite INTEGER,
      hoehe INTEGER,
      source_dauer REAL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked', 'expired')),
      render_status TEXT NOT NULL DEFAULT 'geplant'
        CHECK (render_status IN ('ausstehend', 'geplant', 'laeuft', 'fertig', 'fehler')),
      render_fortschritt REAL,
      render_fehler TEXT,
      target_config_hash TEXT NOT NULL,
      rendered_config_hash TEXT,
      active_render_id TEXT,
      rendered_dauer REAL,
      vorschau_bild TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS instagram_stories_channel_idx ON instagram_stories(channel_id);
    CREATE INDEX IF NOT EXISTS instagram_stories_active_render_idx ON instagram_stories(active_render_id);

    CREATE TABLE IF NOT EXISTS instagram_settings (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      poll_interval_minutes INTEGER NOT NULL DEFAULT 3,
      min_video_duration_sec INTEGER NOT NULL DEFAULT 20,
      image_duration_sec INTEGER NOT NULL DEFAULT 12,
      insert_every_n_beitraege INTEGER NOT NULL DEFAULT 1,
      stories_per_slot INTEGER NOT NULL DEFAULT 1,
      music_fallback_as_image INTEGER NOT NULL DEFAULT 1 CHECK (music_fallback_as_image IN (0, 1))
    );
  `);

  ensureColumn(db, 'beitraege', 'archiv_status', "TEXT CHECK (archiv_status IS NULL OR archiv_status IN ('warte_auf_video', 'exportiert', 'fehler'))");
  ensureColumn(db, 'beitraege', 'archiv_pfad', 'TEXT');
  ensureColumn(db, 'beitraege', 'archiv_fehler', 'TEXT');
  ensureColumn(db, 'beitraege', 'archiviert_am', 'TEXT');
  ensureColumn(db, 'beitraege', 'abgelehnt_am', 'TEXT');
  ensureColumn(db, 'beitraege', 'rendered_pfad', 'TEXT');
  ensureColumn(db, 'beitraege', 'abspiel_von', 'TEXT');
  ensureColumn(db, 'beitraege', 'abspiel_bis', 'TEXT');
  ensureColumn(db, 'beitraege', 'abspiel_wochentage', 'TEXT');
  ensureColumn(db, 'beitraege', 'eingereicht_am', 'TEXT');
  ensureColumn(db, 'beitraege', 'ablehnungsgrund', 'TEXT');
  ensureColumn(db, 'playlist_meta', 'calibration_active', 'INTEGER NOT NULL DEFAULT 0 CHECK (calibration_active IN (0, 1))');
  ensureColumn(db, 'playlist_meta', 'play_now_revision', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'playlist_meta', 'last_active_items_json', 'TEXT');
  ensureColumn(db, 'playlist_meta', 'last_active_revision', 'INTEGER');

  ensureColumn(db, 'einstellungen', 'laufzeitbalken', 'INTEGER NOT NULL DEFAULT 1');
  // Off by default, also on existing installations: jobs render at once unless an admin turns the window on.
  ensureColumn(db, 'einstellungen', 'render_fenster_aktiv', 'INTEGER NOT NULL DEFAULT 0 CHECK (render_fenster_aktiv IN (0, 1))');

  ensureColumn(db, 'instagram_settings', 'provider_mode', "TEXT NOT NULL DEFAULT 'meta' CHECK (provider_mode IN ('meta', 'session'))");
  ensureColumn(db, 'instagram_settings', 'dummy_session_enc', 'TEXT');
  ensureColumn(db, 'instagram_settings', 'dummy_session_username', 'TEXT');
  ensureColumn(db, 'instagram_settings', 'dummy_session_status', "TEXT NOT NULL DEFAULT 'disconnected' CHECK (dummy_session_status IN ('disconnected', 'connected', 'checkpoint', 'expired', 'error'))");
  ensureColumn(db, 'instagram_settings', 'dummy_session_error', 'TEXT');
  ensureColumn(db, 'instagram_settings', 'dummy_session_updated_at', 'TEXT');
  // Instagram's web user id (session mode); never mixed with Meta's `ig_user_id`, whose id space differs.
  ensureColumn(db, 'instagram_channels', 'web_user_id', 'TEXT');

  ensureColumn(db, 'player_status', 'position_age_ms', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'player_status', 'simulation', 'INTEGER NOT NULL DEFAULT 0');

  const seed = db.prepare(`
    INSERT OR IGNORE INTO einstellungen
      (singleton, bezel_px, fps, notfall_beitrag_id, render_fenster_start,
       render_fenster_ende, archiv_ziel, drehung_pro_monitor, admin_passwort_hash)
    VALUES (1, ?, ?, NULL, '01:00', '06:00', '', ?, ?)
  `);
  seed.run(DEFAULT_BEZEL_PX, DEFAULT_FPS, JSON.stringify(['cw', 'cw', 'cw']), hashPassword(initialAdminPassword));
  db.prepare('INSERT OR IGNORE INTO playlist_meta (singleton, revision, play_now_beitrag_id) VALUES (1, 0, NULL)').run();

  seedInstagram(db);

  return db;
}

/**
 * Seed the Instagram settings singleton and, on the very first start only, the default HSBI
 * channels. Gating on the settings row keeps channels an admin deleted from reappearing.
 */
function seedInstagram(db: Database.Database): void {
  const d = DEFAULT_INSTAGRAM_SETTINGS;
  const firstStart = db.prepare(`
    INSERT OR IGNORE INTO instagram_settings
      (singleton, poll_interval_minutes, min_video_duration_sec, image_duration_sec,
       insert_every_n_beitraege, stories_per_slot, music_fallback_as_image)
    VALUES (1, ?, ?, ?, ?, ?, ?)
  `).run(
    d.pollIntervalMinutes,
    d.minVideoDurationSec,
    d.imageDurationSec,
    d.insertEveryNBeitraege,
    d.storiesPerSlot,
    d.musicFallbackAsImage ? 1 : 0,
  ).changes === 1;
  if (!firstStart) return;

  const now = new Date().toISOString();
  const insertChannel = db.prepare(`
    INSERT OR IGNORE INTO instagram_channels
      (id, handle, profile_url, sort_order, enabled, preset_id, preset_config_json,
       connection_status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 0, 'center_blur_qr', ?, 'disconnected', ?, ?)
  `);
  const presetConfig = JSON.stringify(DEFAULT_CENTER_BLUR_QR_CONFIG);
  DEFAULT_HSBI_CHANNELS.forEach((handle, index) => {
    insertChannel.run(randomUUID(), handle, `https://www.instagram.com/${handle}/`, index, presetConfig, now, now);
  });
}
