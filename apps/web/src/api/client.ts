import { Upload } from 'tus-js-client';
import type {
  AdminAblehnenRequest,
  AdminArchiveCleanupResult,
  AdminCleanupResult,
  AdminDashboardResponse,
  AdminFreigebenRequest,
  AdminInstagramOverviewResponse,
  AdminPlayerStatusResponse,
  AdminUpdateBeitragRequest,
  Beitrag,
  BeitragDetailResponse,
  CreateBeitragRequest,
  CreateInstagramChannelRequest,
  Einstellungen,
  InstagramChannel,
  InstagramSessionResponse,
  InstagramSettings,
  InstagramStory,
  PublicEinstellungenResponse,
  UpdateBeitragRequest,
  UpdateEinstellungenRequest,
  UpdateInstagramChannelRequest,
  UpdateInstagramSettingsRequest,
  SaveInstagramSessionRequest,
} from '@videowand/shared';
import { TUTORIAL_DEMO_POSTER_URL, TUTORIAL_DEMO_VIDEO_URL, isTutorialDemoAsset } from '../tutorial/demoIds';

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function germanMessage(status: number, serverMessage?: string): string {
  if (serverMessage) return serverMessage;
  switch (status) {
    case 400:
    case 422:
      return 'Die Eingabe ist ungültig.';
    case 401:
      return 'Bitte melde dich an.';
    case 403:
      return 'Dafür fehlt die Berechtigung.';
    case 404:
      return 'Nicht gefunden.';
    case 413:
      return 'Die Datei ist zu groß.';
    case 429:
      return 'Zu viele Anfragen. Bitte kurz warten und erneut versuchen.';
    case 0:
      return 'Der Server ist nicht erreichbar.';
    default:
      return status >= 500 ? 'Serverfehler. Bitte später erneut versuchen.' : 'Unbekannter Fehler.';
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, germanMessage(0));
  }
  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const obj = data as { message?: string; error?: string } | null;
    throw new ApiError(res.status, germanMessage(res.status, obj?.message ?? obj?.error));
  }
  return data as T;
}

const enc = encodeURIComponent;

// Öffentlich
export const getPublicEinstellungen = () =>
  request<PublicEinstellungenResponse>('GET', '/api/einstellungen/public');
export const createBeitrag = (body: CreateBeitragRequest = {}) =>
  request<BeitragDetailResponse>('POST', '/api/beitraege', body);
export const getBeitrag = (id: string) =>
  request<BeitragDetailResponse>('GET', `/api/beitraege/${enc(id)}`);
export const updateBeitrag = (id: string, body: UpdateBeitragRequest) =>
  request<BeitragDetailResponse>('PATCH', `/api/beitraege/${enc(id)}`, body);
export const einreichen = (id: string) =>
  request<BeitragDetailResponse>('POST', `/api/beitraege/${enc(id)}/einreichen`);
/** `expectedStatus`: the server answers 409 instead of deleting if the Beitrag has another status by now. */
export const zurueckziehen = (id: string, expectedStatus?: 'entwurf' | 'eingereicht') =>
  request<{ ok: true }>(
    'POST',
    `/api/beitraege/${enc(id)}/zurueckziehen`,
    expectedStatus === undefined ? undefined : { expectedStatus },
  );
export const deleteAsset = (beitragId: string, assetId: string) =>
  request<{ ok: true }>('DELETE', `/api/beitraege/${enc(beitragId)}/assets/${enc(assetId)}`);

export function assetFileUrl(assetId: string): string {
  if (isTutorialDemoAsset(assetId)) return TUTORIAL_DEMO_VIDEO_URL;
  return `/api/assets/${enc(assetId)}/file`;
}
export function assetVideoPreviewUrl(assetId: string): string {
  if (isTutorialDemoAsset(assetId)) return TUTORIAL_DEMO_VIDEO_URL;
  return `/api/assets/${enc(assetId)}/preview`;
}
export function assetVideoPreviewStatusUrl(assetId: string): string {
  return `/api/assets/${enc(assetId)}/preview/status`;
}
/** Server-side state of the browser preview proxy for an asset. */
export type VideoPreviewStatusValue = 'direct' | 'ready' | 'processing' | 'failed';
export interface VideoPreviewStatusResponse {
  status: VideoPreviewStatusValue;
  /** 0-100 while `processing` and the encode progress is known. */
  progress?: number;
}
export const getAssetPreviewStatus = (assetId: string) =>
  request<VideoPreviewStatusResponse>('GET', assetVideoPreviewStatusUrl(assetId));
export function assetVideoPosterUrl(assetId: string): string {
  if (isTutorialDemoAsset(assetId)) return TUTORIAL_DEMO_POSTER_URL;
  return `/api/assets/${enc(assetId)}/poster`;
}
export function assetFilmstripUrl(assetId: string): string {
  return `/api/assets/${enc(assetId)}/filmstrip`;
}
export function beitragPreviewUrl(id: string): string {
  return `/api/beitraege/${enc(id)}/preview`;
}
export const adminPlayerPreviewUrl = '/api/admin/player/preview';
export const getAdminPlayerStatus = () =>
  request<AdminPlayerStatusResponse>('GET', '/api/admin/player/status');
export function adminLiveVideoUrl(id: string, version: string): string {
  return `/api/admin/live-videos/${enc(id)}?v=${enc(version)}`;
}

// Admin
export const adminLogin = (password: string) =>
  request<{ ok?: boolean }>('POST', '/api/admin/login', { password });
export const adminLogout = () => request<{ ok?: boolean }>('POST', '/api/admin/logout');
export const adminMe = () => request<{ authenticated: boolean }>('GET', '/api/admin/me');
export const getDashboard = () => request<AdminDashboardResponse>('GET', '/api/admin/dashboard');
/**
 * `opts`: `expectedUpdatedAt` (the reviewed version; the server answers 409 if the Beitrag changed since),
 * or a request that also stores the play range together with the approval.
 */
export const freigeben = (id: string, opts?: string | AdminFreigebenRequest) =>
  request<unknown>(
    'POST',
    `/api/admin/beitraege/${enc(id)}/freigeben`,
    typeof opts === 'string' ? ({ expectedUpdatedAt: opts } satisfies AdminFreigebenRequest) : opts,
  );
/** `expectedUpdatedAt`: the reviewed version; 409 if the Beitrag changed or left the inbox since. */
export const ablehnen = (id: string, grund?: string | null, expectedUpdatedAt?: string) =>
  request<unknown>(
    'POST',
    `/api/admin/beitraege/${enc(id)}/ablehnen`,
    grund === undefined && expectedUpdatedAt === undefined
      ? undefined
      : ({ grund, expectedUpdatedAt } satisfies AdminAblehnenRequest),
  );
/** Moves a rejected Beitrag back into the inbox; 409 once its media have been cleaned up. */
export const wiederherstellen = (id: string) =>
  request<{ beitrag: Beitrag }>('POST', `/api/admin/beitraege/${enc(id)}/wiederherstellen`);
export const sofortRendern = (id: string) =>
  request<unknown>('POST', `/api/admin/beitraege/${enc(id)}/sofort-rendern`);
export const archivieren = (id: string, body: { ohneVideo?: boolean } = {}) =>
  request<unknown>('POST', `/api/admin/beitraege/${enc(id)}/archivieren`, body);
export const archivExport = (id: string, body: { ohneVideo?: boolean } = {}) =>
  request<{ beitrag: Beitrag }>('POST', `/api/admin/beitraege/${enc(id)}/archiv-export`, body);
export const setKalibrierung = (active: boolean) =>
  request<{ active: boolean; playlist: unknown }>('POST', '/api/admin/kalibrierung', { active });
export const neuRendernAlle = () =>
  request<{ count: number }>('POST', '/api/admin/beitraege/neu-rendern');
export const runAdminCleanup = () =>
  request<AdminCleanupResult>('POST', '/api/admin/cleanup');
export const adminDeleteBeitrag = (id: string) =>
  request<unknown>('DELETE', `/api/admin/beitraege/${enc(id)}`);
export const adminUpdateBeitrag = (id: string, body: AdminUpdateBeitragRequest) =>
  request<{ beitrag: Beitrag }>('PATCH', `/api/admin/beitraege/${enc(id)}`, body);
export const runAdminArchiveCleanup = () =>
  request<AdminArchiveCleanupResult>('POST', '/api/admin/archiv/cleanup');
/** `knownIds`: the queue the new order is based on; omitted, the order replaces it outright. */
export const putQueue = (beitragIds: string[], knownIds?: string[]) =>
  request<unknown>('PUT', '/api/admin/queue', { beitragIds, ...(knownIds ? { knownIds } : {}) });
export const playNow = (beitragId: string) =>
  request<unknown>('POST', '/api/admin/queue/play-now', { beitragId });
export const removeFromQueue = (beitragId: string) =>
  request<unknown>('DELETE', `/api/admin/queue/${enc(beitragId)}`);
export const getAdminEinstellungen = () =>
  request<Einstellungen>('GET', '/api/admin/einstellungen');
export const updateAdminEinstellungen = (body: UpdateEinstellungenRequest) =>
  request<Einstellungen>('PATCH', '/api/admin/einstellungen', body);

// Admin – Instagram Stories
/** Wire shape of `POST /api/admin/instagram/sync` (server `SyncSummary`). */
export interface InstagramSyncChannelResult {
  channelId: string;
  status: 'synced' | 'failed' | 'skipped';
  skippedReason?: string;
  /** Dummy-Account-Modus: Der Fehler betrifft die gemeinsame Session, nicht nur diesen Kanal. */
  sessionFailure?: string;
  newStories: number;
  expiredStories: number;
  error?: string;
}

export interface InstagramSyncResult {
  channels: InstagramSyncChannelResult[];
  synced: number;
  failed: number;
  skipped: number;
}

export const getInstagramOverview = () =>
  request<AdminInstagramOverviewResponse>('GET', '/api/admin/instagram');
export const createInstagramChannel = (body: CreateInstagramChannelRequest) =>
  request<{ channel: InstagramChannel }>('POST', '/api/admin/instagram/channels', body);
export const updateInstagramChannel = (id: string, body: UpdateInstagramChannelRequest) =>
  request<{ channel: InstagramChannel }>('PATCH', `/api/admin/instagram/channels/${enc(id)}`, body);
export const deleteInstagramChannel = (id: string) =>
  request<{ ok: true }>('DELETE', `/api/admin/instagram/channels/${enc(id)}`);
export const disconnectInstagramChannel = (id: string) =>
  request<{ channel: InstagramChannel }>(
    'POST',
    `/api/admin/instagram/channels/${enc(id)}/disconnect`,
  );
export const syncInstagramNow = () =>
  request<InstagramSyncResult>('POST', '/api/admin/instagram/sync');
export const updateInstagramSettings = (body: UpdateInstagramSettingsRequest) =>
  request<{ settings: InstagramSettings }>('PATCH', '/api/admin/instagram/settings', body);
export const saveInstagramSession = (cookie: string) =>
  request<InstagramSessionResponse>('PUT', '/api/admin/instagram/session', { cookie } satisfies SaveInstagramSessionRequest);
export const testInstagramSession = () =>
  request<InstagramSessionResponse>('POST', '/api/admin/instagram/session/test');
export const deleteInstagramSession = () =>
  request<InstagramSessionResponse>('DELETE', '/api/admin/instagram/session');
export const blockInstagramStory = (id: string) =>
  request<{ story: InstagramStory }>('POST', `/api/admin/instagram/stories/${enc(id)}/block`);
export const unblockInstagramStory = (id: string) =>
  request<{ story: InstagramStory }>('POST', `/api/admin/instagram/stories/${enc(id)}/unblock`);
export function instagramOAuthStartUrl(id: string): string {
  return `/api/admin/instagram/channels/${enc(id)}/oauth/start`;
}
export function instagramStoryPreviewUrl(id: string): string {
  return `/api/admin/instagram/stories/${enc(id)}/preview`;
}

export interface TusUploadArgs {
  beitragId: string;
  file: File;
  onProgress?: (percent: number) => void;
}

export function uploadAssetWithTus({ beitragId, file, onProgress }: TusUploadArgs): {
  promise: Promise<string | null>;
  abort: () => void;
} {
  let upload: Upload | null = null;
  let assetId: string | null = null;
  const promise = new Promise<string | null>((resolve, reject) => {
    upload = new Upload(file, {
      endpoint: '/api/uploads',
      chunkSize: 5 * 1024 * 1024,
      retryDelays: [0, 1000, 3000, 5000, 10000, 15000],
      storeFingerprintForResuming: false,
      metadata: {
        beitragId,
        filename: file.name,
        filetype: file.type || 'application/octet-stream',
      },
      onProgress: (sent, total) => onProgress?.(total > 0 ? (sent / total) * 100 : 0),
      onError: (error) => {
        const res = (
          error as { originalResponse?: { getStatus(): number; getBody(): string } | null }
        ).originalResponse;
        const status = res?.getStatus() ?? 0;
        let msg: string | undefined;
        try {
          const parsed = JSON.parse(res?.getBody() || '');
          msg = parsed.message ?? parsed.error;
        } catch {
          msg = res?.getBody() || undefined;
        }
        reject(
          new ApiError(
            status,
            status === 0
              ? 'Upload fehlgeschlagen. Bitte Verbindung prüfen.'
              : germanMessage(status, msg || undefined),
          ),
        );
      },
      onAfterResponse: (_req, res) => {
        const id = res.getHeader('X-Asset-Id');
        if (id) assetId = id;
      },
      onSuccess: () => resolve(assetId),
    });
    upload.start();
  });
  return { promise, abort: () => void upload?.abort(true) };
}
