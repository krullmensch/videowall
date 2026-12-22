import { createReadStream, createWriteStream, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type {
  DeviceArchiveUploadJobResponse,
  DeviceHeartbeatRequest,
  DeviceInstagramRenderStatusRequest,
  DeviceLiveVideosResponse,
  DevicePlaylistResponse,
  DeviceRenderJobResponse,
  DeviceRenderJobsSummaryResponse,
  DeviceRenderStatusRequest,
} from '@videowand/shared';

export interface DeviceClientOptions {
  serverUrl: string;
  deviceToken: string;
  fetchImpl?: typeof fetch;
  /** Timeout for JSON requests. Default 30 s. */
  requestTimeoutMs?: number;
  /** Timeout for a whole media download. Default 10 min. */
  downloadTimeoutMs?: number;
}

export class DeviceApiError extends Error {
  constructor(
    readonly status: number,
    readonly method: string,
    readonly path: string,
    detail: string,
  ) {
    super(`${method} ${path} -> HTTP ${status}${detail ? `: ${detail}` : ''}`);
    this.name = 'DeviceApiError';
  }
}

/** The only HTTP client wall-worker uses to talk to wall-server's `/api/device/*` endpoints. */
export class DeviceClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly downloadTimeoutMs: number;

  constructor(options: DeviceClientOptions) {
    this.baseUrl = options.serverUrl.replace(/\/+$/, '');
    this.token = options.deviceToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.downloadTimeoutMs = options.downloadTimeoutMs ?? 600_000;
  }

  async getPlaylist(): Promise<DevicePlaylistResponse> {
    const res = await this.request('GET', '/api/device/playlist');
    return (await res.json()) as DevicePlaylistResponse;
  }

  /** `null` when the server has no job for the worker (HTTP 204). */
  async getNextRenderJob(): Promise<DeviceRenderJobResponse | null> {
    const res = await this.request('GET', '/api/device/render-jobs/next');
    if (res.status === 204) return null;
    return (await res.json()) as DeviceRenderJobResponse;
  }

  async getRenderJobsSummary(): Promise<DeviceRenderJobsSummaryResponse> {
    const res = await this.request('GET', '/api/device/render-jobs/summary');
    return (await res.json()) as DeviceRenderJobsSummaryResponse;
  }

  async sendHeartbeat(body: DeviceHeartbeatRequest): Promise<unknown> {
    const res = await this.request('POST', '/api/device/heartbeat', body);
    return res.json();
  }

  /** `null` when the server has no archive upload job for the worker (HTTP 204). */
  async getNextArchiveUpload(): Promise<DeviceArchiveUploadJobResponse | null> {
    const res = await this.request('GET', '/api/device/archive-uploads/next');
    if (res.status === 204) return null;
    return (await res.json()) as DeviceArchiveUploadJobResponse;
  }

  /** Streams a rendered contribution MP4 to the server using the download/transfer timeout. */
  async uploadRenderedVideo(beitragId: string, filePath: string): Promise<unknown> {
    return this._uploadVideo(`/api/device/beitraege/${encodeURIComponent(beitragId)}/rendered`, filePath);
  }

  async getLiveVideos(): Promise<DeviceLiveVideosResponse> {
    const res = await this.request('GET', '/api/device/live-videos');
    return (await res.json()) as DeviceLiveVideosResponse;
  }

  async uploadLiveVideo(id: string, version: string, filePath: string): Promise<void> {
    await this._uploadVideo(`/api/device/live-videos/${encodeURIComponent(id)}?version=${encodeURIComponent(version)}`, filePath);
  }

  private async _uploadVideo(path: string, filePath: string): Promise<unknown> {
    const size = statSync(filePath).size;
    const stream = createReadStream(filePath);
    try {
      const init: RequestInit & { duplex: 'half' } = {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'video/mp4',
          'Content-Length': String(size),
        },
        body: Readable.toWeb(stream) as unknown as BodyInit,
        duplex: 'half',
        signal: AbortSignal.timeout(this.downloadTimeoutMs),
      };
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, init);
      await this.throwIfNotOk(res, 'PUT', path);
      return await this.parseJsonOrEmpty(res);
    } catch (error) {
      stream.destroy();
      throw error;
    }
  }

  async reportRenderedVideoMissing(beitragId: string): Promise<unknown> {
    const res = await this.request('POST', `/api/device/beitraege/${encodeURIComponent(beitragId)}/rendered-missing`);
    return this.parseJsonOrEmpty(res);
  }

  async reportBeitragStatus(beitragId: string, body: DeviceRenderStatusRequest): Promise<unknown> {
    const res = await this.request('POST', `/api/device/render-jobs/${encodeURIComponent(beitragId)}/status`, body);
    return res.json();
  }

  async reportStoryStatus(storyId: string, body: DeviceInstagramRenderStatusRequest): Promise<unknown> {
    const res = await this.request(
      'POST',
      `/api/device/instagram/render-jobs/${encodeURIComponent(storyId)}/status`,
      body,
    );
    return res.json();
  }

  /** Streams the story's source media to `<targetPath>.tmp.<pid>` and renames it into place. */
  async downloadStoryMedia(storyId: string, targetPath: string): Promise<void> {
    await this._downloadToFile(`/api/device/instagram/stories/${encodeURIComponent(storyId)}/media`, targetPath);
  }

  /** Streams a contribution asset to `<targetPath>.tmp.<pid>` and renames it into place. */
  async downloadAsset(assetId: string, targetPath: string): Promise<void> {
    await this._downloadToFile(`/api/device/assets/${encodeURIComponent(assetId)}`, targetPath);
  }

  private async _downloadToFile(path: string, targetPath: string): Promise<void> {
    const res = await this.request('GET', path, undefined, this.downloadTimeoutMs);
    if (!res.body) throw new DeviceApiError(res.status, 'GET', path, 'empty body');

    mkdirSync(dirname(targetPath), { recursive: true });
    const tmp = `${targetPath}.tmp.${process.pid}`;
    const out = createWriteStream(tmp);
    try {
      await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), out);
      const expected = Number(res.headers.get('content-length'));
      if (Number.isFinite(expected) && expected > 0 && out.bytesWritten !== expected) {
        throw new Error(`GET ${path}: incomplete download (${out.bytesWritten}/${expected} bytes)`);
      }
      renameSync(tmp, targetPath);
    } catch (error) {
      try {
        unlinkSync(tmp);
      } catch {
        // temp file may not exist
      }
      throw error;
    }
  }

  private async request(method: string, path: string, body?: unknown, timeoutMs = this.requestTimeoutMs): Promise<Response> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    await this.throwIfNotOk(res, method, path);
    return res;
  }

  private async throwIfNotOk(res: Response, method: string, path: string): Promise<void> {
    if (res.ok) return;
    let detail = '';
    try {
      detail = (await res.text()).slice(0, 200);
    } catch {
      // ignore unreadable error body
    }
    throw new DeviceApiError(res.status, method, path, detail);
  }

  private async parseJsonOrEmpty(res: Response): Promise<unknown> {
    if (res.status === 204) return undefined;
    const text = await res.text();
    return text ? JSON.parse(text) : undefined;
  }
}
