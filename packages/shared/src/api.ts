import type {
  Asset,
  Beitrag,
  Einstellungen,
  MonitorRotation,
  PlayerStatus,
  RenderStatus,
  Timeline,
} from './types.js';

export interface PublicEinstellungenResponse {
  bezelPx: number;
  fps: number;
}

export interface CreateBeitragRequest {
  titel?: string;
  einreicherName?: string;
  kontakt?: string;
}

export interface UpdateBeitragRequest {
  titel?: string;
  einreicherName?: string;
  kontakt?: string;
  timeline?: Timeline;
}

export interface BeitragDetailResponse {
  beitrag: Beitrag;
  assets: Asset[];
}

export interface QueueBeitragItem {
  position: number;
  beitrag: Beitrag;
}

export interface AdminDashboardResponse {
  jetztLaeuft: {
    playerStatus: PlayerStatus | null;
    aktuellerBeitrag: Beitrag | null;
    online: boolean;
  };
  eingang: BeitragDetailResponse[];
  queue: QueueBeitragItem[];
  renderListe: Beitrag[];
  archivierte: Beitrag[];
  abgelehnte: Beitrag[];
  einstellungen: Einstellungen;
  speicher: {
    serverBytes: number;
    macUsedBytes: number | null;
    macFreeBytes: number | null;
  };
}

export interface UpdateEinstellungenRequest {
  bezelPx?: number;
  fps?: number;
  notfallBeitragId?: string | null;
  renderFensterStart?: string;
  renderFensterEnde?: string;
  archivZiel?: string;
  drehungProMonitor?: [MonitorRotation, MonitorRotation, MonitorRotation];
}

export interface DevicePlaylistResponse {
  items: string[];
  fallbackId: string | null;
  playNow: string | null;
  revision: number;
  rotations: [MonitorRotation, MonitorRotation, MonitorRotation];
  fps: number;
}

export interface DeviceHeartbeatRequest {
  currentBeitragId: string | null;
  positionSeconds: number;
  ndiActive: boolean;
  diskUsedBytes: number;
  diskFreeBytes: number;
  previewImageBase64?: string;
}

export interface DeviceRenderJobResponse {
  job: {
    beitragId: string;
    titel: string;
    einreicherName: string;
    timeline: Timeline;
    assets: Asset[];
    bezelPx: number;
    fps: number;
  };
}

export interface DeviceRenderStatusRequest {
  status: Extract<RenderStatus, 'laeuft' | 'fertig' | 'fehler'>;
  fortschritt?: number;
  fehler?: string;
  dauer?: number;
  vorschauBildBase64?: string;
}
