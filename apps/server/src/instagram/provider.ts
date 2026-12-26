import { createWriteStream } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { normalizeInstagramHandle, type InstagramMediaType } from '@videowand/shared';

const AUTHORIZE_URL = 'https://api.instagram.com/oauth/authorize';
const UNIFIED_AUTHORIZE_URL = 'https://www.facebook.com/dialog/oauth';
const SHORT_LIVED_TOKEN_URL = 'https://api.instagram.com/oauth/access_token';
const GRAPH_HOST = 'graph.instagram.com';
const UNIFIED_GRAPH_HOST = 'graph.facebook.com';
const GRAPH_BASE = `https://${GRAPH_HOST}`;
const GRAPH_VERSION = 'v22.0';
const SCOPE = 'instagram_business_basic';
const SUAT_FALLBACK_EXPIRES_SEC = 10 * 365 * 24 * 60 * 60;
const STORY_FIELDS = 'id,media_type,media_url,thumbnail_url,timestamp';
export const API_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_PAGES = 20;
/** Safety cap for a single downloaded story file (typical stories are 1–15 MB). */
export const DEFAULT_MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
/** Meta error codes for throttling / temporary problems that are worth retrying even on HTTP 4xx. */
const RETRYABLE_META_CODES = new Set([1, 2, 4, 17, 32, 341, 613]);

export interface RemoteInstagramStory {
  id: string;
  mediaType: InstagramMediaType;
  /** Missing for stories with licensed music. */
  mediaUrl?: string | null;
  thumbnailUrl?: string | null;
  /** Raw Graph API timestamp, e.g. `2026-12-09T12:00:00+0000`. */
  timestamp: string;
}

export interface InstagramTokenExchangeResult {
  accessToken: string;
  expiresInSec: number;
  igUserId: string;
  username: string;
  accountType?: string;
}

export interface InstagramStoryProvider {
  buildAuthorizeUrl(args: { clientId: string; redirectUri: string; state: string }): string;
  exchangeCodeForLongLivedToken(args: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
    expectedHandle?: string;
  }): Promise<InstagramTokenExchangeResult>;
  refreshLongLivedToken(accessToken: string): Promise<{ accessToken: string; expiresInSec: number }>;
  fetchActiveStories(igUserId: string, accessToken: string): Promise<RemoteInstagramStory[]>;
  downloadMedia(url: string, targetPath: string): Promise<void>;
}

export class InstagramApiError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  readonly code?: number;

  constructor(message: string, details: { status: number; retryable: boolean; code?: number }) {
    super(message);
    this.name = 'InstagramApiError';
    this.status = details.status;
    this.retryable = details.retryable;
    if (details.code !== undefined) this.code = details.code;
  }
}

/** Mask tokens/secrets in text that may be logged, thrown or stored. */
export function sanitizeSecrets(text: string, secrets: readonly string[] = []): string {
  let out = String(text);
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join('***');
    out = out.split(encodeURIComponent(secret)).join('***');
  }
  return out
    .replace(/((?:access_token|client_secret|refresh_token|fb_exchange_token)(?:=|":\s*"|%3D))[^&\s"'<>]+/gi, '$1***')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
    .replace(/\bIG[A-Za-z0-9_-]{20,}/g, '***');
}

export interface MetaInstagramProviderOptions {
  fetchImpl?: typeof fetch;
  maxDownloadBytes?: number;
  /** Facebook Login for Business configuration ID (enables Meta Unified Login on graph.facebook.com). */
  configId?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const retryableStatus = (status: number) => status === 429 || status >= 500;

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** `fetch` with a timeout; network failures become retryable, sanitized `InstagramApiError`s. */
export async function sendRequest(
  fetchImpl: typeof fetch,
  label: string,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  secrets: readonly string[],
): Promise<Response> {
  try {
    return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const cause = error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : 'unbekannt';
    throw new InstagramApiError(
      `${label}: Netzwerkfehler (${sanitizeSecrets(cause, secrets).slice(0, 200)}).`,
      { status: 0, retryable: true },
    );
  }
}

/** Stream an https medium to disk, capped at `maxBytes`; the target only appears once it is complete. */
export async function downloadMediaToFile(args: {
  fetchImpl: typeof fetch;
  url: string;
  targetPath: string;
  maxBytes: number;
}): Promise<void> {
  const { fetchImpl, url, targetPath, maxBytes } = args;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new InstagramApiError('Download: ungültige Medien-URL.', { status: 0, retryable: false });
  }
  if (parsed.protocol !== 'https:') {
    throw new InstagramApiError('Download: Medien-URL muss https verwenden.', { status: 0, retryable: false });
  }
  const response = await sendRequest(fetchImpl, 'Download', url, {}, DOWNLOAD_TIMEOUT_MS, []);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new InstagramApiError(`Download fehlgeschlagen (HTTP ${response.status}).`, {
      status: response.status,
      retryable: retryableStatus(response.status),
    });
  }
  const tooLarge = () => new InstagramApiError(
    `Download abgebrochen: Datei größer als ${Math.round(maxBytes / 1024 / 1024)} MB.`,
    { status: response.status, retryable: false },
  );
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!response.body) throw new InstagramApiError('Download: leere Antwort.', { status: response.status, retryable: true });

  const tmpPath = `${targetPath}.tmp`;
  let received = 0;
  const limiter = new Transform({
    transform: (chunk: Buffer, _encoding, callback) => {
      received += chunk.length;
      if (received > maxBytes) callback(tooLarge());
      else callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>), limiter, createWriteStream(tmpPath));
    await rename(tmpPath, targetPath);
  } catch (error) {
    await rm(tmpPath, { force: true });
    if (error instanceof InstagramApiError) throw error;
    throw new InstagramApiError('Download unterbrochen (Netzwerkfehler).', { status: 0, retryable: true });
  }
}

export class MetaInstagramProvider implements InstagramStoryProvider {
  private readonly fetchImpl: typeof fetch;
  private readonly maxDownloadBytes: number;
  private readonly configId?: string;
  private readonly graphHost: string;
  private readonly graphBase: string;

  constructor(options: MetaInstagramProviderOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxDownloadBytes = options.maxDownloadBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES;
    this.configId = options.configId?.trim() || undefined;
    this.graphHost = this.configId ? UNIFIED_GRAPH_HOST : GRAPH_HOST;
    this.graphBase = `https://${this.graphHost}`;
  }

  buildAuthorizeUrl(args: { clientId: string; redirectUri: string; state: string }): string {
    if (this.configId) {
      const url = new URL(UNIFIED_AUTHORIZE_URL);
      url.searchParams.set('client_id', args.clientId);
      url.searchParams.set('config_id', this.configId);
      url.searchParams.set('display', 'popup');
      url.searchParams.set('override_default_response_type', 'true');
      url.searchParams.set('redirect_uri', args.redirectUri);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('state', args.state);
      url.searchParams.set('prompt', 'login');
      return url.toString();
    }
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_id', args.clientId);
    url.searchParams.set('redirect_uri', args.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', SCOPE);
    url.searchParams.set('state', args.state);
    return url.toString();
  }

  async exchangeCodeForLongLivedToken(args: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
    expectedHandle?: string;
  }): Promise<InstagramTokenExchangeResult> {
    const secrets = [args.clientSecret, args.code];
    // Instagram appends `#_` to the redirect code; it is not part of the code.
    const code = args.code.replace(/#_$/, '');

    if (this.configId) {
      const tokenUrl = new URL(`${this.graphBase}/${GRAPH_VERSION}/oauth/access_token`);
      tokenUrl.searchParams.set('client_id', args.clientId);
      tokenUrl.searchParams.set('client_secret', args.clientSecret);
      tokenUrl.searchParams.set('redirect_uri', args.redirectUri);
      tokenUrl.searchParams.set('code', code);
      const tokenBody = await this.requestJson('Code-Austausch', tokenUrl.toString(), {}, secrets);
      const accessToken = stringOrNull(tokenBody.access_token);
      if (!accessToken) throw this.invalid('Code-Austausch', secrets);
      secrets.push(accessToken);
      const rawExpires = Number(tokenBody.expires_in);
      const expiresInSec = Number.isFinite(rawExpires) && rawExpires > 0 ? rawExpires : SUAT_FALLBACK_EXPIRES_SEC;

      const assigned = await this.graphGet('/me/assigned_instagram_accounts', { fields: 'id,username' }, accessToken, 'Kontoabfrage');
      const accounts = Array.isArray(assigned.data) ? assigned.data.filter(isRecord) : [];
      const expected = args.expectedHandle ? normalizeInstagramHandle(args.expectedHandle) : null;
      const chosen = (expected
        ? accounts.find((a) => typeof a.username === 'string' && normalizeInstagramHandle(a.username) === expected)
        : undefined) ?? accounts[0];
      const igUserId = chosen && chosen.id != null ? String(chosen.id) : null;
      const username = chosen ? stringOrNull(chosen.username) : null;
      if (!igUserId || !username) throw this.invalid('Kontoabfrage', secrets);
      return { accessToken, expiresInSec, igUserId, username };
    }

    const shortLived = await this.requestJson(
      'Code-Austausch',
      SHORT_LIVED_TOKEN_URL,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: args.clientId,
          client_secret: args.clientSecret,
          grant_type: 'authorization_code',
          redirect_uri: args.redirectUri,
          code,
        }).toString(),
      },
      secrets,
    );
    const shortEntry = Array.isArray(shortLived.data) && isRecord(shortLived.data[0]) ? shortLived.data[0] : shortLived;
    const shortToken = stringOrNull(shortEntry.access_token);
    if (!shortToken) throw this.invalid('Code-Austausch', secrets);
    secrets.push(shortToken);

    const exchangeUrl = new URL(`${GRAPH_BASE}/access_token`);
    exchangeUrl.searchParams.set('grant_type', 'ig_exchange_token');
    exchangeUrl.searchParams.set('client_secret', args.clientSecret);
    exchangeUrl.searchParams.set('access_token', shortToken);
    const longLived = await this.requestJson('Long-Lived-Token-Tausch', exchangeUrl.toString(), {}, secrets);
    const longToken = stringOrNull(longLived.access_token);
    const expiresIn = Number(longLived.expires_in);
    if (!longToken || !Number.isFinite(expiresIn) || expiresIn <= 0) throw this.invalid('Long-Lived-Token-Tausch', secrets);
    secrets.push(longToken);

    const me = await this.graphGet('/me', { fields: 'id,user_id,username,account_type' }, longToken, 'Kontoabfrage');
    // With Instagram Login `user_id` is the Professional-account ID the /stories edge expects.
    const igUserId = me.user_id != null ? String(me.user_id) : me.id != null ? String(me.id) : null;
    const username = stringOrNull(me.username);
    if (!igUserId || !username) throw this.invalid('Kontoabfrage', secrets);
    const result: InstagramTokenExchangeResult = { accessToken: longToken, expiresInSec: expiresIn, igUserId, username };
    const accountType = stringOrNull(me.account_type);
    if (accountType) result.accountType = accountType;
    return result;
  }

  async refreshLongLivedToken(accessToken: string): Promise<{ accessToken: string; expiresInSec: number }> {
    if (this.configId) {
      return { accessToken, expiresInSec: SUAT_FALLBACK_EXPIRES_SEC };
    }
    const url = new URL(`${GRAPH_BASE}/refresh_access_token`);
    url.searchParams.set('grant_type', 'ig_refresh_token');
    url.searchParams.set('access_token', accessToken);
    const body = await this.requestJson('Token-Verlängerung', url.toString(), {}, [accessToken]);
    const refreshed = stringOrNull(body.access_token);
    const expiresIn = Number(body.expires_in);
    if (!refreshed || !Number.isFinite(expiresIn) || expiresIn <= 0) throw this.invalid('Token-Verlängerung', [accessToken]);
    return { accessToken: refreshed, expiresInSec: expiresIn };
  }

  async fetchActiveStories(igUserId: string, accessToken: string): Promise<RemoteInstagramStory[]> {
    const secrets = [accessToken];
    const stories: RemoteInstagramStory[] = [];
    let next: string | null = this.graphUrl(`/${encodeURIComponent(igUserId)}/stories`, { fields: STORY_FIELDS }, accessToken);
    for (let page = 0; next; page += 1) {
      if (page >= MAX_PAGES) throw new InstagramApiError('Story-Abruf: zu viele Seiten.', { status: 200, retryable: true });
      const body: Record<string, unknown> = await this.requestJson('Story-Abruf', next, {}, secrets);
      if (!Array.isArray(body.data)) throw this.invalid('Story-Abruf', secrets);
      for (const item of body.data) {
        if (!isRecord(item)) continue;
        const id = stringOrNull(item.id);
        const mediaType = item.media_type;
        const timestamp = stringOrNull(item.timestamp);
        if (!id || !timestamp || (mediaType !== 'VIDEO' && mediaType !== 'IMAGE')) continue;
        stories.push({
          id,
          mediaType,
          mediaUrl: stringOrNull(item.media_url),
          thumbnailUrl: stringOrNull(item.thumbnail_url),
          timestamp,
        });
      }
      const nextLink: unknown = isRecord(body.paging) ? body.paging.next : undefined;
      next = typeof nextLink === 'string' && nextLink ? this.assertGraphUrl(nextLink, secrets) : null;
    }
    return stories;
  }

  downloadMedia(url: string, targetPath: string): Promise<void> {
    return downloadMediaToFile({ fetchImpl: this.fetchImpl, url, targetPath, maxBytes: this.maxDownloadBytes });
  }

  // ------------------------------------------------------------------ helpers

  private graphUrl(path: string, params: Record<string, string>, accessToken: string): string {
    const url = new URL(`${this.graphBase}/${GRAPH_VERSION}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    url.searchParams.set('access_token', accessToken);
    return url.toString();
  }

  private graphGet(path: string, params: Record<string, string>, accessToken: string, label: string) {
    return this.requestJson(label, this.graphUrl(path, params, accessToken), {}, [accessToken]);
  }

  /** `paging.next` carries the token; only follow it when it stays on the configured Graph host. */
  private assertGraphUrl(link: string, secrets: readonly string[]): string {
    let parsed: URL;
    try {
      parsed = new URL(link);
    } catch {
      throw this.invalid('Story-Abruf', secrets);
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== this.graphHost) {
      throw new InstagramApiError('Story-Abruf: unerwarteter Paging-Link.', { status: 200, retryable: false });
    }
    return parsed.toString();
  }

  private invalid(label: string, _secrets: readonly string[]): InstagramApiError {
    return new InstagramApiError(`${label}: unerwartete Antwort von Instagram.`, { status: 200, retryable: true });
  }

  private async requestJson(
    label: string,
    url: string,
    init: RequestInit,
    secrets: readonly string[],
  ): Promise<Record<string, unknown>> {
    const response = await sendRequest(this.fetchImpl, label, url, init, API_TIMEOUT_MS, secrets);
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // Non-JSON body (proxy, captive portal, HTML error page).
    }
    const meta = isRecord(body) && isRecord(body.error) ? body.error : undefined;
    if (!response.ok || meta) {
      const code = meta && typeof meta.code === 'number' ? meta.code : undefined;
      const detail = meta && typeof meta.message === 'string' ? `: ${sanitizeSecrets(meta.message, secrets).slice(0, 300)}` : '';
      const status = response.ok ? 400 : response.status;
      const retryable = retryableStatus(status) || (code !== undefined && RETRYABLE_META_CODES.has(code));
      throw new InstagramApiError(`${label} fehlgeschlagen (HTTP ${status})${detail}`, {
        status,
        retryable,
        ...(code !== undefined ? { code } : {}),
      });
    }
    if (!isRecord(body)) throw this.invalid(label, secrets);
    return body;
  }
}
