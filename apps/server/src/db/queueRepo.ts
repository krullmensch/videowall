import type Database from 'better-sqlite3';

export interface PlaylistState {
  items: string[];
  playNow: string | null;
  revision: number;
}

export class QueueRepo {
  constructor(private readonly db: Database.Database) {}

  list(): string[] {
    return (this.db.prepare('SELECT beitrag_id FROM queue_eintraege ORDER BY position').all() as Array<{ beitrag_id: string }>)
      .map((row) => row.beitrag_id);
  }

  replaceOrder(beitragIds: string[]): PlaylistState {
    const unique = new Set(beitragIds);
    if (unique.size !== beitragIds.length) throw new Error('Queue entries must be unique');
    const replace = this.db.transaction(() => {
      this.db.prepare('DELETE FROM queue_eintraege').run();
      const insert = this.db.prepare('INSERT INTO queue_eintraege (beitrag_id, position) VALUES (?, ?)');
      beitragIds.forEach((id, position) => insert.run(id, position));
      const playNow = this.readMeta().play_now_beitrag_id;
      if (playNow !== null && !unique.has(playNow)) {
        this.db.prepare('UPDATE playlist_meta SET play_now_beitrag_id = NULL WHERE singleton = 1').run();
      }
      this.incrementRevision();
    });
    replace();
    return this.getPlaylistState();
  }

  appendIfAbsent(beitragId: string): PlaylistState {
    const exists = this.db.prepare('SELECT 1 FROM queue_eintraege WHERE beitrag_id = ?').get(beitragId);
    if (!exists) {
      this.db.prepare('INSERT INTO queue_eintraege (beitrag_id, position) VALUES (?, ?)').run(beitragId, this.list().length);
      this.incrementRevision();
    }
    return this.getPlaylistState();
  }

  remove(beitragId: string): PlaylistState {
    const result = this.db.prepare('DELETE FROM queue_eintraege WHERE beitrag_id = ?').run(beitragId);
    const meta = this.readMeta();
    const clearPlayNow = meta.play_now_beitrag_id === beitragId;
    if (clearPlayNow) this.db.prepare('UPDATE playlist_meta SET play_now_beitrag_id = NULL WHERE singleton = 1').run();
    if (result.changes > 0 || clearPlayNow) this.incrementRevision();
    if (result.changes > 0) {
      const rows = this.db.prepare('SELECT beitrag_id FROM queue_eintraege ORDER BY position').all() as Array<{ beitrag_id: string }>;
      const reorder = this.db.prepare('UPDATE queue_eintraege SET position = ? WHERE beitrag_id = ?');
      rows.forEach((row, position) => reorder.run(position, row.beitrag_id));
    }
    return this.getPlaylistState();
  }

  setPlayNow(beitragId: string | null): PlaylistState {
    const current = this.readMeta().play_now_beitrag_id;
    if (beitragId !== null || current !== null) {
      // `play_now_revision` identifies this command; later unrelated revision bumps must not replay it.
      this.db.prepare('UPDATE playlist_meta SET play_now_beitrag_id = ?, play_now_revision = revision + 1 WHERE singleton = 1').run(beitragId);
      this.incrementRevision();
    }
    return this.getPlaylistState();
  }

  getCalibrationActive(): boolean {
    return this.readMeta().calibration_active === 1;
  }

  setCalibrationActive(active: boolean): PlaylistState {
    const next = active ? 1 : 0;
    this.db.transaction(() => {
      if (this.readMeta().calibration_active !== next) {
        this.db.prepare('UPDATE playlist_meta SET calibration_active = ?, revision = revision + 1 WHERE singleton = 1').run(next);
      }
    })();
    return this.getPlaylistState();
  }

  getPlayNowRevision(): number {
    return (this.db.prepare('SELECT play_now_revision FROM playlist_meta WHERE singleton = 1').get() as { play_now_revision: number })
      .play_now_revision;
  }

  bumpRevision(): void {
    this.incrementRevision();
  }

  getPlaylistState(): PlaylistState {
    const meta = this.readMeta();
    return { items: this.list(), playNow: meta.play_now_beitrag_id, revision: meta.revision };
  }

  private readMeta(): { revision: number; play_now_beitrag_id: string | null; calibration_active: number } {
    return this.db.prepare('SELECT revision, play_now_beitrag_id, calibration_active FROM playlist_meta WHERE singleton = 1').get() as {
      revision: number; play_now_beitrag_id: string | null; calibration_active: number;
    };
  }

  private incrementRevision(): void {
    this.db.prepare('UPDATE playlist_meta SET revision = revision + 1 WHERE singleton = 1').run();
  }
}
