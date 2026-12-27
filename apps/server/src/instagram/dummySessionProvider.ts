import type { InstagramMediaType } from '@videowand/shared';
import {
  API_TIMEOUT_MS,
  DEFAULT_MAX_DOWNLOAD_BYTES,
  InstagramApiError,
  downloadMediaToFile,
  sanitizeSecrets,
  sendRequest,
  type RemoteInstagramStory,
} from './provider.js';

const WEB_BASE = 'https://www.instagram.com';
const API_BASE = `${WEB_BASE}/api/v1`;
const MOBILE_API_BASE = 'https://i.instagram.com/api/v1';
/** Public app id of Instagram's own web client; its private API rejects requests without it. */
const WEB_APP_ID = '936619743392459';
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const DEFAULT_MOBILE_USER_AGENT =
  'Instagram 302.0.0.23.109 Android (33/13; 420dpi; 1080x2400; samsung; SM-G991B; o1s; exynos2100; de_DE; 520105397)';
const COMPANION_COOKIE_NAMES = ['mid', 'ig_did', 'datr', 'rur', 'ig_nrcb', 'wd'] as const;
const MAX_INPUT_LENGTH = 16_384;
const MAX_SESSION_ID_LENGTH = 1024;
const MAX_COMPANION_COOKIE_LENGTH = 512;
const RELOGIN_HINT = 'Bitte einen neuen Session-Cookie speichern.';

/** Decrypted dummy-account session. Never log or return it; pass `sessionSecrets()` to `sanitizeSecrets()`. */
export interface DummySessionCredentials {
  /** `sessionid` in cookie form, i.e. URL-encoded (`<uid>%3A…`). */
  sessionId: string;
  csrfToken?: string;
  dsUserId?: string;
  userAgent?: string;
  /** Safe companion cookies extracted from a full browser `Cookie:` header (mid, ig_did, datr, rur, …). */
  extraCookies?: Record<string, string>;
}

/**
 * `expired`/`checkpoint`: the session is unusable until an admin acts. `rate_limited`/`transient` (outage,
 * network): Instagram as a whole should be left alone for a while. `not_found`/`unexpected` (refused or
 * malformed answer): says something about this one request only, other profiles may still work.
 */
export type DummySessionErrorKind = 'expired' | 'checkpoint' | 'rate_limited' | 'transient' | 'not_found' | 'unexpected';

export class DummySessionError extends InstagramApiError {
  readonly kind: DummySessionErrorKind;

  constructor(kind: DummySessionErrorKind, message: string, status = 0) {
    super(message, { status, retryable: kind === 'rate_limited' || kind === 'transient' });
    this.name = 'DummySessionError';
    this.kind = kind;
  }
}

export interface DummySessionProvider {
  verifySession(creds: DummySessionCredentials): Promise<{ username?: string; userId?: string }>;
  resolveUserId(handle: string, creds: DummySessionCredentials): Promise<string>;
  fetchActiveStoriesByHandle(
    handle: string,
    cachedWebUserId: string | null,
    creds: DummySessionCredentials,
  ): Promise<{ webUserId: string; stories: RemoteInstagramStory[] }>;
  downloadMedia(url: string, targetPath: string): Promise<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Everything that must be masked in text derived from a request made with these credentials. */
export function sessionSecrets(creds: DummySessionCredentials): string[] {
  const extras = creds.extraCookies ? Object.values(creds.extraCookies) : [];
  return [creds.sessionId, safeDecode(creds.sessionId) ?? '', creds.csrfToken ?? '', ...extras].filter(
    (secret) => secret !== '',
  );
}

/** Cookies of a pasted `Cookie:` header (first occurrence wins), without surrounding quotes. */
function parseCookieHeader(header: string): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim().toLowerCase();
    if (!cookies.has(name)) cookies.set(name, part.slice(separator + 1).trim().replace(/^"(.*)"$/, '$1'));
  }
  return cookies;
}

/**
 * Accepts a bare `sessionid` value or a complete browser `Cookie:` header. Errors never echo the input.
 * Only characters valid in a cookie value pass, so the result can be sent as a header unchanged.
 */
export function parseDummySessionInput(
  raw: string,
): { ok: true; credentials: DummySessionCredentials } | { ok: false; error: string } {
  const invalid = {
    ok: false,
    error: 'Kein gültiger sessionid-Cookie gefunden. Bitte den Wert von „sessionid“ oder die ganze Cookie-Zeile einfügen.',
  } as const;
  if (typeof raw !== 'string' || raw.length > MAX_INPUT_LENGTH) return invalid;
  const text = raw.trim().replace(/^cookie:\s*/i, '');
  const cookies = /[=;]/.test(text) ? parseCookieHeader(text) : null;
  const value = cookies ? cookies.get('sessionid') ?? '' : text.replace(/^"(.*)"$/, '$1');

  if (value.length > MAX_SESSION_ID_LENGTH || !/^[A-Za-z0-9%:_.~+/=-]+$/.test(value)) return invalid;
  const decoded = safeDecode(value);
  const match = decoded === null ? null : /^(\d+):[A-Za-z0-9:_.~+/=-]+$/.exec(decoded);
  if (decoded === null || !match) return invalid;

  // DevTools can show the value URL-decoded; Instagram only accepts the encoded form.
  const credentials: DummySessionCredentials = { sessionId: value.includes(':') ? encodeURIComponent(decoded) : value };
  const csrfToken = cookies?.get('csrftoken') ?? '';
  if (/^[A-Za-z0-9_-]{1,256}$/.test(csrfToken)) credentials.csrfToken = csrfToken;
  const dsUserId = cookies?.get('ds_user_id') ?? '';
  credentials.dsUserId = /^\d+$/.test(dsUserId) ? dsUserId : match[1]!;
  if (cookies) {
    const extraCookies: Record<string, string> = {};
    for (const name of COMPANION_COOKIE_NAMES) {
      const val = cookies.get(name) ?? '';
      if (val.length >= 1 && val.length <= MAX_COMPANION_COOKIE_LENGTH && /^[A-Za-z0-9%:_.~+/=\\,-]+$/.test(val)) {
        extraCookies[name] = val;
      }
    }
    if (Object.keys(extraCookies).length > 0) credentials.extraCookies = extraCookies;
  }
  return { ok: true, credentials };
}

/** Highest-resolution https-capable rendition; Instagram does not guarantee an order. */
function bestUrl(candidates: unknown): string | null {
  let best: { url: string; width: number } | null = null;
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (!isRecord(candidate) || typeof candidate.url !== 'string' || !candidate.url) continue;
    const width = Number(candidate.width) || 0;
    if (!best || width > best.width) best = { url: candidate.url, width };
  }
  return best?.url ?? null;
}

/**
 * Numeric media id. Ids exceed 2^53, so a JSON number may already be rounded: only strings and safe integers
 * are trusted. `id` is `<pk>_<owner>`; reducing it to `<pk>` keeps a story's identity stable across both forms.
 */
function mediaId(item: Record<string, unknown>): string | null {
  for (const value of [item.pk, item.id]) {
    if (typeof value !== 'string' && !Number.isSafeInteger(value)) continue;
    const id = String(value).split('_')[0]!;
    if (/^\d+$/.test(id)) return id;
  }
  return null;
}

function userId(value: unknown): string | null {
  const id = typeof value === 'string' || Number.isSafeInteger(value) ? String(value) : '';
  return /^\d+$/.test(id) ? id : null;
}

function toRemoteStory(item: unknown): RemoteInstagramStory | null {
  if (!isRecord(item)) return null;
  const mediaType: InstagramMediaType | null = item.media_type === 2 ? 'VIDEO' : item.media_type === 1 ? 'IMAGE' : null;
  const id = mediaId(item);
  const takenAtMs = Number(item.taken_at) * 1000;
  if (!mediaType || !id || !(takenAtMs > 0) || Number.isNaN(new Date(takenAtMs).getTime())) return null;
  const imageUrl = bestUrl(isRecord(item.image_versions2) ? item.image_versions2.candidates : null);
  return {
    id,
    mediaType,
    mediaUrl: mediaType === 'VIDEO' ? bestUrl(item.video_versions) : imageUrl,
    thumbnailUrl: imageUrl,
    timestamp: new Date(takenAtMs).toISOString(),
  };
}

export interface DummySessionInstagramProviderOptions {
  fetchImpl?: typeof fetch;
  maxDownloadBytes?: number;
}

/** Reads public stories through Instagram's web API with the browser session of a dedicated dummy account. */
export class DummySessionInstagramProvider implements DummySessionProvider {
  private readonly fetchImpl: typeof fetch;
  private readonly maxDownloadBytes: number;

  constructor(options: DummySessionInstagramProviderOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxDownloadBytes = options.maxDownloadBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES;
  }

  async verifySession(creds: DummySessionCredentials): Promise<{ username?: string; userId?: string }> {
    const label = 'Session-Prüfung';
    let body: Record<string, unknown>;
    try {
      body = await this.requestJson(label, `${API_BASE}/accounts/current_user/?edit=true`, creds, 'web');
    } catch (error) {
      // Only a non-auth refusal of this endpoint (e.g. HTTP 302 to homepage or 400 "useragent mismatch") says nothing about the session.
      const endpointRefused = error instanceof DummySessionError
        && (error.kind === 'not_found' || error.kind === 'unexpected');
      if (!endpointRefused || !creds.dsUserId) throw error;
      // Stories require a login, unlike public profiles, so a well-formed answer proves the session.
      await this.fetchReelItems(label, creds.dsUserId, creds);
      return { userId: creds.dsUserId };
    }
    if (!isRecord(body.user)) throw this.unexpected(label);
    const result: { username?: string; userId?: string } = {};
    if (typeof body.user.username === 'string' && body.user.username) result.username = body.user.username;
    const id = userId(body.user.pk) ?? creds.dsUserId;
    if (id) result.userId = id;
    return result;
  }

  async resolveUserId(handle: string, creds: DummySessionCredentials): Promise<string> {
    const label = 'Profil-Abruf';
    const notFound = (status: number) =>
      new DummySessionError('not_found', `Instagram-Profil @${handle} nicht gefunden (umbenannt oder gelöscht?).`, status);
    let body: Record<string, unknown>;
    try {
      body = await this.requestJson(label, `${API_BASE}/users/web_profile_info/?username=${encodeURIComponent(handle)}`, creds, 'web');
    } catch (error) {
      if (error instanceof DummySessionError && error.kind === 'not_found') throw notFound(error.status);
      if (error instanceof DummySessionError && error.kind === 'unexpected') {
        const fallbackId = await this.resolveUserIdFromHtml(label, handle, creds);
        if (fallbackId) return fallbackId;
      }
      throw error;
    }
    if (!isRecord(body.data)) throw this.unexpected(label);
    if (body.data.user === null) throw notFound(200);
    const id = isRecord(body.data.user) ? userId(body.data.user.id) : null;
    if (!id) throw this.unexpected(label);
    return id;
  }

  private async resolveUserIdFromHtml(label: string, handle: string, creds: DummySessionCredentials): Promise<string | null> {
    const secrets = sessionSecrets(creds);
    try {
      const init: RequestInit = {
        headers: {
          ...this.headers(creds, 'web'),
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        redirect: 'manual',
      };
      const response = await sendRequest(
        this.fetchImpl,
        label,
        `${WEB_BASE}/${encodeURIComponent(handle)}/`,
        init,
        API_TIMEOUT_MS,
        secrets,
      );
      if (!response.ok) return null;
      const html = await response.text();
      const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match =
        /"profile_id":"(\d+)"/.exec(html) ??
        /profilePage_(\d+)/.exec(html) ??
        new RegExp(`"id":"(\\d+)"[^}]{0,200}"username":"${escaped}"`, 'i').exec(html);
      return match?.[1] ?? null;
    } catch {
      return null;
    }
  }

  async fetchActiveStoriesByHandle(
    handle: string,
    cachedWebUserId: string | null,
    creds: DummySessionCredentials,
  ): Promise<{ webUserId: string; stories: RemoteInstagramStory[] }> {
    const label = 'Story-Abruf';
    const webUserId = cachedWebUserId ?? (await this.resolveUserId(handle, creds));
    const items = await this.fetchReelItems(label, webUserId, creds);
    const stories = items.map(toRemoteStory).filter((story) => story !== null);
    // Not one readable item means the format changed, not that the stories are gone.
    if (items.length > 0 && stories.length === 0) throw this.unexpected(label);
    return { webUserId, stories };
  }

  /** Raw story items of a user; missing stories are expired by the caller, so malformed answers throw, never yield []. */
  private async fetchReelItems(label: string, webUserId: string, creds: DummySessionCredentials): Promise<unknown[]> {
    const body = await this.requestJson(
      label,
      `${MOBILE_API_BASE}/feed/reels_media/?reel_ids=${encodeURIComponent(webUserId)}`,
      creds,
      'mobile',
    );
    const reels = isRecord(body.reels)
      ? Object.entries(body.reels)
      : Array.isArray(body.reels_media)
        ? body.reels_media.map((reel): [string, unknown] => [isRecord(reel) ? String(reel.id) : '', reel])
        : null;
    if (!reels) throw this.unexpected(label);
    if (reels.length === 0) return [];
    const reel = reels.find(([id]) => id === webUserId)?.[1];
    if (!isRecord(reel) || !Array.isArray(reel.items)) throw this.unexpected(label);
    return reel.items;
  }

  /** Media live on Instagram's CDN with signed URLs; the session cookie is deliberately not sent there. */
  downloadMedia(url: string, targetPath: string): Promise<void> {
    return downloadMediaToFile({ fetchImpl: this.fetchImpl, url, targetPath, maxBytes: this.maxDownloadBytes });
  }

  // ------------------------------------------------------------------ helpers

  private headers(creds: DummySessionCredentials, mode: 'web' | 'mobile'): Record<string, string> {
    const cookies = [`sessionid=${creds.sessionId}`];
    if (creds.dsUserId) cookies.push(`ds_user_id=${creds.dsUserId}`);
    if (creds.csrfToken) cookies.push(`csrftoken=${creds.csrfToken}`);
    if (creds.extraCookies) {
      for (const [name, value] of Object.entries(creds.extraCookies)) {
        cookies.push(`${name}=${value}`);
      }
    }
    return {
      Accept: '*/*',
      'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
      'User-Agent': creds.userAgent ?? (mode === 'mobile' ? DEFAULT_MOBILE_USER_AGENT : DEFAULT_USER_AGENT),
      'x-ig-app-id': WEB_APP_ID,
      'x-requested-with': 'XMLHttpRequest',
      Referer: `${WEB_BASE}/`,
      Cookie: cookies.join('; '),
      ...(creds.csrfToken ? { 'x-csrftoken': creds.csrfToken } : {}),
    };
  }

  private unexpected(label: string, status = 200): DummySessionError {
    return new DummySessionError('unexpected', `${label}: unerwartete Antwort von Instagram.`, status);
  }

  private async requestJson(
    label: string,
    url: string,
    creds: DummySessionCredentials,
    mode: 'web' | 'mobile',
  ): Promise<Record<string, unknown>> {
    const secrets = sessionSecrets(creds);
    let response: Response;
    let text: string;
    try {
      // `manual`: a redirect to the login or challenge page is the answer, not something to follow.
      const init: RequestInit = { headers: this.headers(creds, mode), redirect: 'manual' };
      response = await sendRequest(this.fetchImpl, label, url, init, API_TIMEOUT_MS, secrets);
      text = await response.text();
    } catch (error) {
      const message = error instanceof InstagramApiError ? error.message : `${label}: Verbindung zu Instagram abgebrochen.`;
      throw new DummySessionError('transient', message);
    }
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      // HTML (login page, error page) or an empty redirect body; classified below.
    }
    const fields = isRecord(body) ? body : null;
    const kind = classify(response, fields, text);
    if (kind) {
      const detail = typeof fields?.message === 'string' && fields.message
        ? `: ${sanitizeSecrets(fields.message, secrets).slice(0, 300)}`
        : '';
      throw new DummySessionError(kind, `${label}: ${KIND_MESSAGES[kind]} (HTTP ${response.status})${detail}`, response.status);
    }
    if (!fields) throw this.unexpected(label, response.status);
    return fields;
  }
}

const KIND_MESSAGES: Record<DummySessionErrorKind, string> = {
  expired: `Die Session ist abgelaufen oder wurde abgemeldet. ${RELOGIN_HINT}`,
  checkpoint: `Instagram verlangt eine Bestätigung. Im Browser mit dem Dummy-Account anmelden und bestätigen. ${RELOGIN_HINT}`,
  rate_limited: 'Instagram drosselt die Abfragen',
  not_found: 'Nicht gefunden',
  transient: 'Instagram ist vorübergehend nicht erreichbar',
  unexpected: 'Instagram hat die Anfrage abgelehnt',
};

/** Failure class of a response, `null` when it is usable. Explicit markers beat the bare HTTP status. */
function classify(response: Response, body: Record<string, unknown> | null, text: string): DummySessionErrorKind | null {
  const { status } = response;
  if (status >= 300 && status < 400) {
    const location = response.headers.get('location') ?? '';
    if (/\/(?:challenge|checkpoint|accounts\/suspended)\b/.test(location)) return 'checkpoint';
    return /\/accounts\/login\b/.test(location) ? 'expired' : 'unexpected';
  }
  const failed = !response.ok || body?.status === 'fail';
  if (body && failed) {
    const marker = [body.message, body.error_type].filter((value) => typeof value === 'string').join(' ');
    if (/checkpoint_required|challenge_required/.test(marker) || body.checkpoint_url || isRecord(body.challenge)) return 'checkpoint';
    if (status === 429) return 'rate_limited';
    if (/login_required/.test(marker) || body.require_login === true) return 'expired';
    if (status !== 401 && status !== 403 && /wait a few minutes/i.test(marker)) return 'rate_limited';
  }
  if (status === 429) return 'rate_limited';
  if (status === 401 || status === 403) return 'expired';
  if (status === 404) return 'not_found';
  if (status >= 500 || status === 408) return 'transient';
  if (failed) return 'unexpected';
  return !body && /\/accounts\/login\b/.test(text) ? 'expired' : null;
}
