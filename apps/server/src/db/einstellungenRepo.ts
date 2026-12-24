import type Database from 'better-sqlite3';
import type { Einstellungen, MonitorRotation } from '@videowand/shared';

export type EinstellungenPatch = Partial<Einstellungen>;

type SettingsRow = {
  bezel_px: number; fps: number; notfall_beitrag_id: string | null;
  render_fenster_aktiv: number; render_fenster_start: string; render_fenster_ende: string; archiv_ziel: string;
  drehung_pro_monitor: string; admin_passwort_hash: string; laufzeitbalken: number;
};

function mapSettings(row: SettingsRow): Einstellungen {
  return {
    bezelPx: row.bezel_px,
    fps: row.fps,
    notfallBeitragId: row.notfall_beitrag_id,
    renderFensterAktiv: row.render_fenster_aktiv !== 0,
    renderFensterStart: row.render_fenster_start,
    renderFensterEnde: row.render_fenster_ende,
    archivZiel: row.archiv_ziel,
    drehungProMonitor: JSON.parse(row.drehung_pro_monitor) as [MonitorRotation, MonitorRotation, MonitorRotation],
    laufzeitbalken: row.laufzeitbalken !== 0,
  };
}

export class EinstellungenRepo {
  constructor(private readonly db: Database.Database) {}

  get(): Einstellungen {
    const row = this.db.prepare('SELECT * FROM einstellungen WHERE singleton = 1').get() as SettingsRow;
    return mapSettings(row);
  }

  update(patch: EinstellungenPatch): Einstellungen {
    const columns: Array<[keyof Einstellungen, string]> = [
      ['bezelPx', 'bezel_px'], ['fps', 'fps'], ['notfallBeitragId', 'notfall_beitrag_id'],
      ['renderFensterAktiv', 'render_fenster_aktiv'],
      ['renderFensterStart', 'render_fenster_start'], ['renderFensterEnde', 'render_fenster_ende'],
      ['archivZiel', 'archiv_ziel'], ['drehungProMonitor', 'drehung_pro_monitor'],
      ['laufzeitbalken', 'laufzeitbalken'],
    ];
    const entries = columns.filter(([key]) => patch[key] !== undefined);
    if (entries.length) {
      const assignments = entries.map(([, column]) => `${column} = ?`);
      const values = entries.map(([key]) => {
        if (key === 'drehungProMonitor') return JSON.stringify(patch.drehungProMonitor);
        // SQLite cannot bind booleans.
        if (key === 'laufzeitbalken' || key === 'renderFensterAktiv') return patch[key] ? 1 : 0;
        return patch[key];
      });
      this.db.prepare(`UPDATE einstellungen SET ${assignments.join(', ')} WHERE singleton = 1`).run(...values);
    }
    return this.get();
  }

  getPasswordHash(): string {
    return (this.db.prepare('SELECT admin_passwort_hash FROM einstellungen WHERE singleton = 1').get() as { admin_passwort_hash: string }).admin_passwort_hash;
  }

  setPasswordHash(hash: string): void {
    this.db.prepare('UPDATE einstellungen SET admin_passwort_hash = ? WHERE singleton = 1').run(hash);
  }

  isMigrationDone(key: string): boolean {
    return this.db.prepare('SELECT 1 FROM migrations WHERE key = ?').get(key) !== undefined;
  }

  markMigrationDone(key: string): void {
    this.db.prepare('INSERT OR IGNORE INTO migrations (key, done_at) VALUES (?, ?)').run(key, new Date().toISOString());
  }
}
