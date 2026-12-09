import { createWriteStream, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type {
  DeviceInstagramRenderStatusRequest,
  DevicePlaylistResponse,
  DeviceRenderJobResponse,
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
    const path = `/api/device/instagram/stories/${encodeURIComponent(storyId)}/media`;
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
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.text()).slice(0, 200);
      } catch {
        // ignore unreadable error body
      }
      throw new DeviceApiError(res.status, method, path, detail);
    }
    return res;
  }
}
