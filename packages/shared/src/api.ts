import type {
  Asset,
  Beitrag,
  Einstellungen,
  MonitorRotation,
  PlayerStatus,
  RenderStatus,
  Timeline,
} from './types.js';
import type {
  InstagramChannel,
  InstagramDummySessionInfo,
  InstagramMediaType,
  InstagramSettings,
  InstagramSourceKind,
  InstagramStory,
  StoryPresetConfig,
  StoryPresetDefinition,
  StoryPresetId,
} from './instagram.js';

export interface PublicEinstellungenResponse {
  bezelPx: number;
  fps: number;
}

export interface CreateBeitragRequest {
  titel?: string;
  einreicherName?: string;
  kontakt?: string;
  abspielVon?: string | null;
  abspielBis?: string | null;
}

export interface UpdateBeitragRequest {
  titel?: string;
  einreicherName?: string;
  kontakt?: string;
  timeline?: Timeline;
  abspielVon?: string | null;
  abspielBis?: string | null;
}

export interface AdminUpdateBeitragRequest {
  abspielVon?: string | null;
  abspielBis?: string | null;
  /** ISO weekdays 1 (Mo) to 7 (So); `null`, `[]` or all seven days remove the restriction. */
  abspielWochentage?: number[] | null;
}

export interface AdminFreigebenRequest {
  /** `aktualisiertAm` of the reviewed version; the server answers 409 if the Beitrag changed since. */
  expectedUpdatedAt?: string;
  /** Play range to store together with the approval; an omitted side stays as it is. */
  abspielVon?: string | null;
  abspielBis?: string | null;
  /** Weekdays to store together with the approval; same rules as in `AdminUpdateBeitragRequest`. */
  abspielWochentage?: number[] | null;
}

export interface AdminAblehnenRequest {
  /** At most 500 characters after trimming. */
  grund?: string | null;
  /** `aktualisiertAm` of the reviewed version; the server answers 409 if it changed or left the inbox since. */
  expectedUpdatedAt?: string;
}

export interface BeitragDetailResponse {
  beitrag: Beitrag;
  assets: Asset[];
}

export interface QueueBeitragItem {
  position: number;
  beitrag: Beitrag;
}

export interface AdminDashboardNowPlayingStory {
  storyId: string;
  renderId: string;
  channelHandle: string;
  dauer: number;
}

export interface AdminDashboardResponse {
  jetztLaeuft: {
    playerStatus: PlayerStatus | null;
    aktuellerBeitrag: Beitrag | null;
    aktuelleStory?: AdminDashboardNowPlayingStory | null;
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
  kalibrierungAktiv?: boolean;
  archiveConfigured?: boolean;
}

export interface CalibrationState {
  active: boolean;
  bezelPx: number;
}

export interface DeviceArchiveUploadJobResponse {
  beitragId: string;
}

export interface AdminCleanupResult {
  deletedDrafts: number;
  cleanedRejectedAssets: number;
  deletedStaleUploads: number;
  freedBytes: number;
}

export interface AdminArchiveCleanupResult {
  deletedArchived: number;
  deletedRejected: number;
  deletedFiles: number;
  freedBytes: number;
}

export interface UpdateEinstellungenRequest {
  bezelPx?: number;
  fps?: number;
  notfallBeitragId?: string | null;
  renderFensterAktiv?: boolean;
  renderFensterStart?: string;
  renderFensterEnde?: string;
  archivZiel?: string;
  drehungProMonitor?: [MonitorRotation, MonitorRotation, MonitorRotation];
  laufzeitbalken?: boolean;
}

export interface DevicePlaylistResponse {
  items: string[];
  fallbackId: string | null;
  playNow: string | null;
  /** Revision at which `playNow` was last commanded; later revision bumps do not repeat the command. */
  playNowRevision?: number;
  revision: number;
  rotations: [MonitorRotation, MonitorRotation, MonitorRotation];
  fps: number;
  calibration?: CalibrationState;
  keepArchiveIds?: string[];
  /** Queued contributions outside their play range or weekdays: not in `items`, but their rendered files must be kept. */
  keepMediaIds?: string[];
  /** Missing on older servers; treat as enabled. */
  laufzeitbalken?: boolean;
}

export interface DeviceHeartbeatRequest {
  currentBeitragId: string | null;
  positionSeconds: number;
  ndiActive: boolean;
  diskUsedBytes: number;
  diskFreeBytes: number;
  previewImageBase64?: string;
  /** Age of `positionSeconds` when sent; older workers omit it. */
  positionAgeMs?: number;
  /** Simulated NDI output; missing = false. */
  simulation?: boolean;
}

export interface DeviceLiveVideosResponse {
  items: { id: string; version: string }[];
}

export interface AdminPlayerStatusResponse {
  status: PlayerStatus | null;
  online: boolean;
  laufzeitbalken: boolean;
  /** Missing on older servers. */
  bezelPx?: number;
}

export interface DeviceRenderJobSummaryItem {
  id: string;
  jobType: 'beitrag' | 'instagram_story';
  title: string;
  status: 'geplant' | 'laeuft' | 'fehler';
  sofortRendern?: boolean;
  fortschritt?: number;
  fehler?: string | null;
  erstelltAm?: string;
}

export interface DeviceRenderJobsSummaryResponse {
  /** Missing on older servers, which always apply the window; treat as enabled. */
  renderFensterAktiv?: boolean;
  renderFensterStart: string;
  renderFensterEnde: string;
  queued: DeviceRenderJobSummaryItem[];
  failed: DeviceRenderJobSummaryItem[];
}

export interface DeviceBeitragRenderJob {
  jobType?: 'beitrag';
  beitragId: string;
  titel: string;
  einreicherName: string;
  timeline: Timeline;
  assets: Asset[];
  bezelPx: number;
  fps: number;
}

export interface DeviceInstagramStoryRenderJob {
  jobType: 'instagram_story';
  storyId: string;
  /** Render id the worker must write (`story_<id>_<hash8>`), i.e. `<outputId>.mp4`. */
  outputId: string;
  channelHandle: string;
  profileUrl: string;
  mediaType: InstagramMediaType;
  sourceKind: InstagramSourceKind;
  presetId: StoryPresetId;
  presetConfig: StoryPresetConfig;
  targetConfigHash: string;
  minVideoDurationSec: number;
  imageDurationSec: number;
  bezelPx: number;
  fps: number;
  /** ISO-8601; the worker skips/aborts renders after this point. */
  expiresAt: string;
}

export interface DeviceRenderJobResponse {
  job: DeviceBeitragRenderJob | DeviceInstagramStoryRenderJob;
}

export interface DeviceRenderStatusRequest {
  status: Extract<RenderStatus, 'laeuft' | 'fertig' | 'fehler'>;
  fortschritt?: number;
  fehler?: string;
  dauer?: number;
  vorschauBildBase64?: string;
}

export interface AdminInstagramOverviewResponse {
  /** At least one provider is configured on the server (`metaConfigured || sessionConfigured`). */
  configured: boolean;
  metaConfigured: boolean;
  sessionConfigured: boolean;
  dummySession: InstagramDummySessionInfo;
  presets: StoryPresetDefinition[];
  channels: InstagramChannel[];
  settings: InstagramSettings;
  stories: InstagramStory[];
}

/** `cookie` is a bare `sessionid` value or a complete browser `Cookie:` header. */
export interface SaveInstagramSessionRequest {
  cookie: string;
}

/** Answer of all `/api/admin/instagram/session` routes; never contains the cookie. */
export interface InstagramSessionResponse {
  dummySession: InstagramDummySessionInfo;
}

export interface CreateInstagramChannelRequest {
  handle: string;
  presetId?: StoryPresetId;
  presetConfig?: StoryPresetConfig;
  enabled?: boolean;
}

export interface UpdateInstagramChannelRequest {
  enabled?: boolean;
  presetId?: StoryPresetId;
  presetConfig?: StoryPresetConfig;
  sortOrder?: number;
}

export type UpdateInstagramSettingsRequest = Partial<InstagramSettings>;

export interface DeviceInstagramRenderStatusRequest {
  status: Extract<RenderStatus, 'laeuft' | 'fertig' | 'fehler'>;
  fortschritt?: number;
  fehler?: string;
  outputId?: string;
  configHash?: string;
  dauer?: number;
  vorschauBildBase64?: string;
}
