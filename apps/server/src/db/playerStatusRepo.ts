import type Database from 'better-sqlite3';
import type { PlayerStatus } from '@videowand/shared';

export type HeartbeatInput = Omit<PlayerStatus, 'updatedAt' | 'liveVideoVersion' | 'positionAgeMs' | 'simulation'> & { positionAgeMs?: number; simulation?: boolean };

type PlayerStatusRow = {
  current_beitrag_id: string | null; position_seconds: number; ndi_active: number;
  disk_used_bytes: number; disk_free_bytes: number; has_preview_image: number; updated_at: string; position_age_ms: number; simulation: number;
};

/** `positionAgeMs` is the reported age plus the server time since receipt, so no client clock is involved. */
function mapStatus(row: PlayerStatusRow, nowMs: number): PlayerStatus {
  return {
    currentBeitragId: row.current_beitrag_id,
    positionSeconds: row.position_seconds,
    ndiActive: row.ndi_active === 1,
    diskUsedBytes: row.disk_used_bytes,
    diskFreeBytes: row.disk_free_bytes,
    hasPreviewImage: row.has_preview_image === 1,
    updatedAt: row.updated_at,
    positionAgeMs: row.position_age_ms + Math.max(0, nowMs - Date.parse(row.updated_at)),
    liveVideoVersion: null,
    simulation: row.simulation === 1,
  };
}

export class PlayerStatusRepo {
  constructor(private readonly db: Database.Database, private readonly now: () => Date = () => new Date()) {}

  saveHeartbeat(input: HeartbeatInput): PlayerStatus {
    const updatedAt = this.now().toISOString();
    this.db.prepare(`
      INSERT INTO player_status
        (singleton, current_beitrag_id, position_seconds, ndi_active, disk_used_bytes,
         disk_free_bytes, has_preview_image, updated_at, position_age_ms, simulation)
      VALUES (1, @currentBeitragId, @positionSeconds, @ndiActive, @diskUsedBytes,
         @diskFreeBytes, @hasPreviewImage, @updatedAt, @positionAgeMs, @simulation)
      ON CONFLICT(singleton) DO UPDATE SET
        current_beitrag_id = excluded.current_beitrag_id,
        position_seconds = excluded.position_seconds,
        ndi_active = excluded.ndi_active,
        disk_used_bytes = excluded.disk_used_bytes,
        disk_free_bytes = excluded.disk_free_bytes,
        has_preview_image = excluded.has_preview_image,
        updated_at = excluded.updated_at,
        position_age_ms = excluded.position_age_ms,
        simulation = excluded.simulation
    `).run({ ...input, ndiActive: input.ndiActive ? 1 : 0, hasPreviewImage: input.hasPreviewImage ? 1 : 0, positionAgeMs: Math.round(input.positionAgeMs ?? 0), simulation: input.simulation ? 1 : 0, updatedAt });
    return this.get()!;
  }

  get(): PlayerStatus | null {
    const row = this.db.prepare('SELECT * FROM player_status WHERE singleton = 1').get() as PlayerStatusRow | undefined;
    return row ? mapStatus(row, this.now().getTime()) : null;
  }
}
