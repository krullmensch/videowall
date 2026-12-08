import Database from 'better-sqlite3';
import { DEFAULT_BEZEL_PX, DEFAULT_FPS } from '@videowand/shared';
import { hashPassword } from '../auth/password.js';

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
      vorschau_bild TEXT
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

    CREATE TABLE IF NOT EXISTS playlist_meta (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      revision INTEGER NOT NULL DEFAULT 0,
      play_now_beitrag_id TEXT REFERENCES beitraege(id) ON DELETE SET NULL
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
  `);

  const seed = db.prepare(`
    INSERT OR IGNORE INTO einstellungen
      (singleton, bezel_px, fps, notfall_beitrag_id, render_fenster_start,
       render_fenster_ende, archiv_ziel, drehung_pro_monitor, admin_passwort_hash)
    VALUES (1, ?, ?, NULL, '01:00', '06:00', '', ?, ?)
  `);
  seed.run(DEFAULT_BEZEL_PX, DEFAULT_FPS, JSON.stringify(['cw', 'cw', 'cw']), hashPassword(initialAdminPassword));
  db.prepare('INSERT OR IGNORE INTO playlist_meta (singleton, revision, play_now_beitrag_id) VALUES (1, 0, NULL)').run();

  return db;
}
