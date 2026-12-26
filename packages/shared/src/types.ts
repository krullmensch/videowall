export type AssetTyp = 'video' | 'bild';

export type BeitragStatus =
  | 'entwurf'
  | 'eingereicht'
  | 'freigegeben'
  | 'abgelehnt'
  | 'archiviert';

export type RenderStatus =
  | 'ausstehend'
  | 'geplant'
  | 'laeuft'
  | 'fertig'
  | 'fehler';

export type ArchivStatus = 'warte_auf_video' | 'exportiert' | 'fehler';

export type ClipBereich = 'alle' | 1 | 2 | 3;

export type ClipProjektion = 'wand' | 'monitor';

export type ClipEinpassung = 'füllen' | 'einpassen';

export type MonitorRotation = 'cw' | 'ccw';

export interface Versatz {
  x: number;
  y: number;
}

export interface Asset {
  id: string;
  beitragId: string;
  originalName: string;
  typ: AssetTyp;
  mimeType: string;
  breite: number;
  hoehe: number;
  dauer?: number;
  groesseBytes: number;
  pfad: string;
  erstelltAm: string;
}

export interface Clip {
  id: string;
  assetId: string;
  bereich: ClipBereich;
  projektion?: ClipProjektion;
  start: number;
  dauer: number;
  inPunkt?: number;
  einpassung: ClipEinpassung;
  versatz?: Versatz;
  /** Freie Verschiebung des Mediums in Wand-Pixeln (Leinwand inkl. Stege), relativ zur eingepassten Position. */
  verschiebung?: Versatz;
  /** Drehung in Grad im Uhrzeigersinn um die Mitte des Mediums, normalisiert auf -180..180. */
  drehung?: number;
}

export interface Timeline {
  version: 1;
  clips: Clip[];
}

export interface Beitrag {
  id: string;
  titel: string;
  einreicherName: string;
  kontakt?: string;
  status: BeitragStatus;
  erstelltAm: string;
  aktualisiertAm: string;
  /** Time of the last submission; missing on drafts and on contributions submitted before this field existed. */
  eingereichtAm?: string;
  timeline: Timeline;
  renderStatus: RenderStatus;
  renderFortschritt?: number;
  renderFehler?: string;
  sofortRendern: boolean;
  dauer: number;
  vorschauBild?: string;
  archivStatus?: ArchivStatus;
  archivPfad?: string;
  archivFehler?: string;
  archiviertAm?: string;
  abgelehntAm?: string;
  /** Optional reason given by the admin, shown to the submitter. */
  ablehnungsgrund?: string;
  /** Erster Abspieltag (inklusive), ISO `YYYY-MM-DD`. */
  abspielVon?: string;
  /** Letzter Abspieltag (inklusive), ISO `YYYY-MM-DD`. */
  abspielBis?: string;
  /** Wochentage, an denen gespielt wird (ISO, 1 = Mo .. 7 = So, aufsteigend); fehlt ohne Einschränkung. Nur Admins. */
  abspielWochentage?: number[];
}

export interface QueueEintrag {
  beitragId: string;
  position: number;
}

export interface Einstellungen {
  bezelPx: number;
  fps: number;
  notfallBeitragId: string | null;
  /** Off (default): planned jobs render at once. On: only between `renderFensterStart` and `renderFensterEnde`. */
  renderFensterAktiv: boolean;
  renderFensterStart: string;
  renderFensterEnde: string;
  archivZiel: string;
  drehungProMonitor: [MonitorRotation, MonitorRotation, MonitorRotation];
  /** Runtime progress bar at the bottom of the wall. */
  laufzeitbalken: boolean;
}

export interface PlayerStatus {
  currentBeitragId: string | null;
  positionSeconds: number;
  ndiActive: boolean;
  diskUsedBytes: number;
  diskFreeBytes: number;
  hasPreviewImage: boolean;
  updatedAt: string;
  /** Age of `positionSeconds` at the time of the response: reported age plus server time since receipt. */
  positionAgeMs: number;
  /** Version of the live preview copy of `currentBeitragId`; `null` without a copy. */
  liveVideoVersion: string | null;
  /** The player shows its outputs in a window instead of sending NDI (developer Mac). */
  simulation: boolean;
}
