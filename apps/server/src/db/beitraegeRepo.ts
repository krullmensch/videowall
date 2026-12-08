import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Asset, Beitrag, BeitragStatus, RenderStatus, Timeline } from '@videowand/shared';

export type BeitragMitAssets = Beitrag & { assets: Asset[] };
export type CreateDraftInput = Partial<Pick<Beitrag, 'titel' | 'einreicherName' | 'kontakt'>>;
export type AddAssetInput = Omit<Asset, 'id' | 'beitragId' | 'erstelltAm'>;
export type DraftPatch = Omit<Partial<Pick<Beitrag, 'titel' | 'einreicherName' | 'kontakt' | 'timeline' | 'dauer'>>, 'kontakt'> & {
  kontakt?: string | null;
};
export type RenderStatePatch = {
  renderStatus?: RenderStatus;
  renderFortschritt?: number | null;
  renderFehler?: string | null;
  dauer?: number;
  vorschauBild?: string | null;
};

type BeitragRow = {
  id: string; titel: string; einreicher_name: string; kontakt: string | null; status: BeitragStatus;
  erstellt_am: string; aktualisiert_am: string; timeline_json: string; render_status: RenderStatus;
  render_fortschritt: number | null; render_fehler: string | null; sofort_rendern: number;
  dauer: number; vorschau_bild: string | null;
};

type AssetRow = {
  id: string; beitrag_id: string; original_name: string; typ: Asset['typ']; mime_type: string;
  breite: number; hoehe: number; dauer: number | null; groesse_bytes: number; pfad: string; erstellt_am: string;
};

function mapAsset(row: AssetRow): Asset {
  return {
    id: row.id, beitragId: row.beitrag_id, originalName: row.original_name, typ: row.typ,
    mimeType: row.mime_type, breite: row.breite, hoehe: row.hoehe,
    ...(row.dauer === null ? {} : { dauer: row.dauer }), groesseBytes: row.groesse_bytes,
    pfad: row.pfad, erstelltAm: row.erstellt_am,
  };
}

function mapBeitrag(row: BeitragRow, assets: Asset[] = []): BeitragMitAssets {
  return {
    id: row.id, titel: row.titel, einreicherName: row.einreicher_name,
    ...(row.kontakt === null ? {} : { kontakt: row.kontakt }), status: row.status,
    erstelltAm: row.erstellt_am, aktualisiertAm: row.aktualisiert_am,
    timeline: JSON.parse(row.timeline_json) as Timeline, renderStatus: row.render_status,
    ...(row.render_fortschritt === null ? {} : { renderFortschritt: row.render_fortschritt }),
    ...(row.render_fehler === null ? {} : { renderFehler: row.render_fehler }),
    sofortRendern: row.sofort_rendern === 1, dauer: row.dauer,
    ...(row.vorschau_bild === null ? {} : { vorschauBild: row.vorschau_bild }), assets,
  };
}

export class BeitraegeRepo {
  constructor(private readonly db: Database.Database) {}

  createDraft(input: CreateDraftInput = {}): BeitragMitAssets {
    const now = new Date().toISOString();
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO beitraege (id, titel, einreicher_name, kontakt, erstellt_am, aktualisiert_am)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, input.titel ?? '', input.einreicherName ?? '', input.kontakt ?? null, now, now);
    return this.findById(id)!;
  }

  findById(id: string): BeitragMitAssets | null {
    const row = this.db.prepare('SELECT * FROM beitraege WHERE id = ?').get(id) as BeitragRow | undefined;
    return row ? mapBeitrag(row, this.listAssets(id)) : null;
  }

  listAll(): BeitragMitAssets[] {
    const rows = this.db.prepare('SELECT * FROM beitraege ORDER BY erstellt_am DESC, id').all() as BeitragRow[];
    return rows.map((row) => mapBeitrag(row, this.listAssets(row.id)));
  }

  listByStatus(status: BeitragStatus): BeitragMitAssets[] {
    const rows = this.db.prepare('SELECT * FROM beitraege WHERE status = ? ORDER BY erstellt_am DESC, id').all(status) as BeitragRow[];
    return rows.map((row) => mapBeitrag(row, this.listAssets(row.id)));
  }

  updateDraft(id: string, patch: DraftPatch): BeitragMitAssets | null {
    const columns: Array<[keyof DraftPatch, string]> = [
      ['titel', 'titel'], ['einreicherName', 'einreicher_name'], ['kontakt', 'kontakt'],
      ['timeline', 'timeline_json'], ['dauer', 'dauer'],
    ];
    const entries = columns.filter(([key]) => patch[key] !== undefined);
    if (entries.length === 0) return this.findById(id);
    const assignments = entries.map(([, column]) => `${column} = ?`);
    const values = entries.map(([key]) => key === 'timeline' ? JSON.stringify(patch.timeline) : patch[key]);
    const result = this.db.prepare(`UPDATE beitraege SET ${assignments.join(', ')}, aktualisiert_am = ? WHERE id = ?`)
      .run(...values, new Date().toISOString(), id);
    return result.changes ? this.findById(id) : null;
  }

  setStatus(id: string, status: BeitragStatus): BeitragMitAssets | null {
    const result = this.db.prepare('UPDATE beitraege SET status = ?, aktualisiert_am = ? WHERE id = ?')
      .run(status, new Date().toISOString(), id);
    return result.changes ? this.findById(id) : null;
  }

  setRenderState(id: string, patch: RenderStatePatch): BeitragMitAssets | null {
    const fields: Array<[keyof RenderStatePatch, string]> = [
      ['renderStatus', 'render_status'], ['renderFortschritt', 'render_fortschritt'],
      ['renderFehler', 'render_fehler'], ['dauer', 'dauer'], ['vorschauBild', 'vorschau_bild'],
    ];
    const entries = fields.filter(([key]) => patch[key] !== undefined);
    if (entries.length === 0) return this.findById(id);
    const assignments = entries.map(([, column]) => `${column} = ?`);
    const values = entries.map(([key]) => patch[key]);
    const result = this.db.prepare(`UPDATE beitraege SET ${assignments.join(', ')} WHERE id = ?`)
      .run(...values, id);
    return result.changes ? this.findById(id) : null;
  }

  markSofortRendern(id: string, value = true): BeitragMitAssets | null {
    const result = this.db.prepare('UPDATE beitraege SET sofort_rendern = ?, aktualisiert_am = ? WHERE id = ?')
      .run(value ? 1 : 0, new Date().toISOString(), id);
    return result.changes ? this.findById(id) : null;
  }

  deleteById(id: string): boolean {
    return this.db.prepare('DELETE FROM beitraege WHERE id = ?').run(id).changes > 0;
  }

  addAsset(beitragId: string, input: AddAssetInput): Asset {
    const asset: Asset = { ...input, id: randomUUID(), beitragId, erstelltAm: new Date().toISOString() };
    this.db.prepare(`
      INSERT INTO assets (id, beitrag_id, original_name, typ, mime_type, breite, hoehe,
        dauer, groesse_bytes, pfad, erstellt_am)
      VALUES (@id, @beitragId, @originalName, @typ, @mimeType, @breite, @hoehe,
        @dauer, @groesseBytes, @pfad, @erstelltAm)
    `).run({ ...asset, dauer: asset.dauer ?? null });
    return asset;
  }

  listAssets(beitragId: string): Asset[] {
    const rows = this.db.prepare('SELECT * FROM assets WHERE beitrag_id = ? ORDER BY erstellt_am, id').all(beitragId) as AssetRow[];
    return rows.map(mapAsset);
  }

  findAssetById(id: string): Asset | null {
    const row = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as AssetRow | undefined;
    return row ? mapAsset(row) : null;
  }

  deleteAsset(id: string): boolean {
    return this.db.prepare('DELETE FROM assets WHERE id = ?').run(id).changes > 0;
  }
}
