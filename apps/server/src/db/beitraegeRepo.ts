import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { ArchivStatus, Asset, Beitrag, BeitragStatus, RenderStatus, Timeline } from '@videowand/shared';

export type BeitragMitAssets = Beitrag & { assets: Asset[] };
export type CreateDraftInput = Partial<Pick<Beitrag, 'titel' | 'einreicherName' | 'kontakt'>> & {
  abspielVon?: string | null;
  abspielBis?: string | null;
};
export type AddAssetInput = Omit<Asset, 'id' | 'beitragId' | 'erstelltAm'>;
export type DraftPatch = Omit<Partial<Pick<Beitrag, 'titel' | 'einreicherName' | 'kontakt' | 'timeline' | 'dauer'>>, 'kontakt'> & {
  kontakt?: string | null;
  abspielVon?: string | null;
  abspielBis?: string | null;
  /** Already normalized (`normalizeAbspielWochentage`); `null` removes the restriction. */
  abspielWochentage?: number[] | null;
};
export type SetStatusOptions = {
  /** Only used for `abgelehnt`. */
  ablehnungsgrund?: string | null;
  /** Only used for `eingereicht`: keep an existing submission time (and thus the place in the inbox). */
  preserveEingereichtAm?: boolean;
};
export type RenderStatePatch = {
  renderStatus?: RenderStatus;
  renderFortschritt?: number | null;
  renderFehler?: string | null;
  dauer?: number;
  vorschauBild?: string | null;
};
export type ArchiveStatePatch = {
  archivStatus?: ArchivStatus | null;
  archivPfad?: string | null;
  archivFehler?: string | null;
  renderedPfad?: string | null;
};

type BeitragRow = {
  id: string; titel: string; einreicher_name: string; kontakt: string | null; status: BeitragStatus;
  erstellt_am: string; aktualisiert_am: string; timeline_json: string; render_status: RenderStatus;
  render_fortschritt: number | null; render_fehler: string | null; sofort_rendern: number;
  dauer: number; vorschau_bild: string | null;
  archiv_status: ArchivStatus | null; archiv_pfad: string | null; archiv_fehler: string | null;
  archiviert_am: string | null; abgelehnt_am: string | null; rendered_pfad: string | null;
  abspiel_von: string | null; abspiel_bis: string | null; abspiel_wochentage: string | null;
  eingereicht_am: string | null; ablehnungsgrund: string | null;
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
    ...(row.eingereicht_am === null ? {} : { eingereichtAm: row.eingereicht_am }),
    timeline: JSON.parse(row.timeline_json) as Timeline, renderStatus: row.render_status,
    ...(row.render_fortschritt === null ? {} : { renderFortschritt: row.render_fortschritt }),
    ...(row.render_fehler === null ? {} : { renderFehler: row.render_fehler }),
    sofortRendern: row.sofort_rendern === 1, dauer: row.dauer,
    ...(row.vorschau_bild === null ? {} : { vorschauBild: row.vorschau_bild }),
    ...(row.archiv_status === null ? {} : { archivStatus: row.archiv_status }),
    ...(row.archiv_pfad === null ? {} : { archivPfad: row.archiv_pfad }),
    ...(row.archiv_fehler === null ? {} : { archivFehler: row.archiv_fehler }),
    ...(row.archiviert_am === null ? {} : { archiviertAm: row.archiviert_am }),
    ...(row.abgelehnt_am === null ? {} : { abgelehntAm: row.abgelehnt_am }),
    ...(row.ablehnungsgrund === null ? {} : { ablehnungsgrund: row.ablehnungsgrund }),
    ...(row.abspiel_von === null ? {} : { abspielVon: row.abspiel_von }),
    ...(row.abspiel_bis === null ? {} : { abspielBis: row.abspiel_bis }),
    ...(row.abspiel_wochentage === null ? {} : { abspielWochentage: JSON.parse(row.abspiel_wochentage) as number[] }),
    assets,
  };
}

export class BeitraegeRepo {
  constructor(private readonly db: Database.Database, private readonly now: () => Date = () => new Date()) {}

  createDraft(input: CreateDraftInput = {}): BeitragMitAssets {
    const now = this.now().toISOString();
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO beitraege (id, titel, einreicher_name, kontakt, erstellt_am, aktualisiert_am, abspiel_von, abspiel_bis)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, input.titel ?? '', input.einreicherName ?? '', input.kontakt ?? null, now, now,
      input.abspielVon ?? null, input.abspielBis ?? null,
    );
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

  /** The inbox (`eingereicht`) is first come, first served; every other status lists the newest first. */
  listByStatus(status: BeitragStatus): BeitragMitAssets[] {
    const order = status === 'eingereicht' ? 'COALESCE(eingereicht_am, erstellt_am) ASC, id ASC' : 'erstellt_am DESC, id';
    const rows = this.db.prepare(`SELECT * FROM beitraege WHERE status = ? ORDER BY ${order}`).all(status) as BeitragRow[];
    return rows.map((row) => mapBeitrag(row, this.listAssets(row.id)));
  }

  updateDraft(id: string, patch: DraftPatch): BeitragMitAssets | null {
    const columns: Array<[keyof DraftPatch, string]> = [
      ['titel', 'titel'], ['einreicherName', 'einreicher_name'], ['kontakt', 'kontakt'],
      ['timeline', 'timeline_json'], ['dauer', 'dauer'],
      ['abspielVon', 'abspiel_von'], ['abspielBis', 'abspiel_bis'], ['abspielWochentage', 'abspiel_wochentage'],
    ];
    const entries = columns.filter(([key]) => patch[key] !== undefined);
    if (entries.length === 0) return this.findById(id);
    const assignments = entries.map(([, column]) => `${column} = ?`);
    const values = entries.map(([key]) => {
      const value = patch[key];
      return typeof value === 'object' && value !== null ? JSON.stringify(value) : value;
    });
    const result = this.db.prepare(`UPDATE beitraege SET ${assignments.join(', ')}, aktualisiert_am = ? WHERE id = ?`)
      .run(...values, this.now().toISOString(), id);
    return result.changes ? this.findById(id) : null;
  }

  setStatus(id: string, status: BeitragStatus, opts: SetStatusOptions = {}): BeitragMitAssets | null {
    const nowIso = this.now().toISOString();
    const assignments = ['status = ?', 'aktualisiert_am = ?'];
    const values: Array<string | null> = [status, nowIso];
    if (status === 'eingereicht') {
      assignments.push('abgelehnt_am = NULL', 'ablehnungsgrund = NULL');
      if (opts.preserveEingereichtAm) {
        // Same fallback as the inbox order: contributions from before this column keep their place.
        assignments.push('eingereicht_am = COALESCE(eingereicht_am, erstellt_am)');
      } else {
        assignments.push('eingereicht_am = ?');
        values.push(nowIso);
      }
    } else if (status === 'abgelehnt') {
      assignments.push('abgelehnt_am = ?', 'ablehnungsgrund = ?');
      values.push(nowIso, opts.ablehnungsgrund ?? null);
    } else if (status === 'archiviert') {
      assignments.push('archiviert_am = ?');
      values.push(nowIso);
    }
    const result = this.db.prepare(`UPDATE beitraege SET ${assignments.join(', ')} WHERE id = ?`).run(...values, id);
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
    const result = this.db.prepare(`UPDATE beitraege SET ${assignments.join(', ')}, aktualisiert_am = ? WHERE id = ?`)
      .run(...values, this.now().toISOString(), id);
    return result.changes ? this.findById(id) : null;
  }

  markSofortRendern(id: string, value = true): BeitragMitAssets | null {
    const result = this.db.prepare('UPDATE beitraege SET sofort_rendern = ?, aktualisiert_am = ? WHERE id = ?')
      .run(value ? 1 : 0, this.now().toISOString(), id);
    return result.changes ? this.findById(id) : null;
  }

  /** Re-queue approved contributions stuck in `laeuft` after a worker stopped pinging. */
  requeueStaleRunningBeitraege(cutoffIso: string): number {
    return this.db.prepare(`
      UPDATE beitraege
      SET render_status = 'geplant', render_fortschritt = 0, aktualisiert_am = ?
      WHERE status = 'freigegeben' AND render_status = 'laeuft' AND aktualisiert_am < ?
    `).run(this.now().toISOString(), cutoffIso).changes;
  }

  /** Re-plan all approved contributions not currently rendering; keeps existing queue items playing until replaced. */
  replanAllApproved(): number {
    return this.db.prepare(`
      UPDATE beitraege
      SET render_status = 'geplant', render_fortschritt = 0, render_fehler = NULL, aktualisiert_am = ?
      WHERE status = 'freigegeben' AND render_status != 'laeuft'
    `).run(this.now().toISOString()).changes;
  }

  setArchiveState(id: string, patch: ArchiveStatePatch): BeitragMitAssets | null {
    const fields: Array<[keyof ArchiveStatePatch, string]> = [
      ['archivStatus', 'archiv_status'], ['archivPfad', 'archiv_pfad'],
      ['archivFehler', 'archiv_fehler'], ['renderedPfad', 'rendered_pfad'],
    ];
    const entries = fields.filter(([key]) => patch[key] !== undefined);
    if (entries.length === 0) return this.findById(id);
    const assignments = entries.map(([, column]) => `${column} = ?`);
    const values = entries.map(([key]) => patch[key]);
    const result = this.db.prepare(`UPDATE beitraege SET ${assignments.join(', ')}, aktualisiert_am = ? WHERE id = ?`)
      .run(...values, this.now().toISOString(), id);
    return result.changes ? this.findById(id) : null;
  }

  getRenderedPath(id: string): string | null {
    const row = this.db.prepare('SELECT rendered_pfad FROM beitraege WHERE id = ?').get(id) as { rendered_pfad: string | null } | undefined;
    return row?.rendered_pfad ?? null;
  }

  listPendingArchiveUploads(): string[] {
    const rows = this.db.prepare(`
      SELECT id FROM beitraege
      WHERE status = 'archiviert' AND archiv_status = 'warte_auf_video'
      ORDER BY COALESCE(archiviert_am, aktualisiert_am) ASC, id
    `).all() as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  listOldDrafts(cutoffIso: string): BeitragMitAssets[] {
    const rows = this.db.prepare(`
      SELECT * FROM beitraege
      WHERE status = 'entwurf' AND aktualisiert_am < ?
      ORDER BY aktualisiert_am ASC, id
    `).all(cutoffIso) as BeitragRow[];
    return rows.map((row) => mapBeitrag(row, this.listAssets(row.id)));
  }

  listOldRejectedWithAssets(cutoffIso: string): BeitragMitAssets[] {
    const rows = this.db.prepare(`
      SELECT * FROM beitraege
      WHERE status = 'abgelehnt'
        AND COALESCE(abgelehnt_am, aktualisiert_am) < ?
        AND (EXISTS (SELECT 1 FROM assets a WHERE a.beitrag_id = beitraege.id) OR vorschau_bild IS NOT NULL)
      ORDER BY COALESCE(abgelehnt_am, aktualisiert_am) ASC, id
    `).all(cutoffIso) as BeitragRow[];
    return rows.map((row) => mapBeitrag(row, this.listAssets(row.id)));
  }

  deleteAssetsForBeitrag(beitragId: string): number {
    return this.db.prepare('DELETE FROM assets WHERE beitrag_id = ?').run(beitragId).changes;
  }

  deleteById(id: string): boolean {
    return this.db.prepare('DELETE FROM beitraege WHERE id = ?').run(id).changes > 0;
  }

  addAsset(beitragId: string, input: AddAssetInput): Asset {
    const asset: Asset = { ...input, id: randomUUID(), beitragId, erstelltAm: this.now().toISOString() };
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

  listImageAssets(): Asset[] {
    const rows = this.db.prepare("SELECT * FROM assets WHERE typ = 'bild'").all() as AssetRow[];
    return rows.map(mapAsset);
  }

  updateAssetDimensions(id: string, breite: number, hoehe: number): void {
    this.db.prepare('UPDATE assets SET breite = ?, hoehe = ? WHERE id = ?').run(breite, hoehe, id);
  }

  findAssetById(id: string): Asset | null {
    const row = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as AssetRow | undefined;
    return row ? mapAsset(row) : null;
  }

  deleteAsset(id: string): boolean {
    return this.db.prepare('DELETE FROM assets WHERE id = ?').run(id).changes > 0;
  }
}
