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
/** Public app id of Instagram's own web client; its private API rejects requests without it. */
const WEB_APP_ID = '936619743392459';
const WEB_ASBD_ID = '129477';
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const COMPANION_COOKIE_NAMES = ['mid', 'ig_did', 'datr', 'rur', 'ig_nrcb', 'wd'] as const;
const MAX_INPUT_LENGTH = 16_384;
const MAX_SESSION_ID_LENGTH = 1024;
const MAX_COMPANION_COOKIE_LENGTH = 512;
const MAX_JSON_WALK_DEPTH = 32;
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
  ): Promise<{ webUserId: string | null; stories: RemoteInstagramStory[] }>;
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

/** Highest-resolution rendition (preferring full-frame portrait over square crops); falls back to first URL when dimensions are omitted. */
function bestUrl(candidates: unknown): string | null {
  let best: { url: string; area: number } | null = null;
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (!isRecord(candidate) || typeof candidate.url !== 'string' || !candidate.url) continue;
    const width = Number(candidate.width) || 0;
    const height = Number(candidate.height) || width;
    const area = width * height;
    if (!best || area > best.area) best = { url: candidate.url, area };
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

function findReelsMediaArray(node: unknown, depth = 0): unknown[] | null {
  if (!node || typeof node !== 'object' || depth > MAX_JSON_WALK_DEPTH) return null;
  if (!Array.isArray(node)) {
    const rec = node as Record<string, unknown>;
    const holder = rec.xdt_api__v1__feed__reels_media;
    if (isRecord(holder) && Array.isArray(holder.reels_media)) return holder.reels_media;
    for (const value of Object.values(rec)) {
      const found = findReelsMediaArray(value, depth + 1);
      if (found) return found;
    }
    return null;
  }
  for (const entry of node) {
    const found = findReelsMediaArray(entry, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Extracts `xdt_api__v1__feed__reels_media.reels_media` embedded in Instagram's SSR stories HTML. */
function extractReelsMediaFromHtml(html: string): unknown[] | null {
  const scriptRegex = /<script\b[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRegex.exec(html)) !== null) {
    const content = match[1];
    if (!content || !content.includes('xdt_api__v1__feed__reels_media')) continue;
    try {
      const parsed: unknown = JSON.parse(content);
      const reels = findReelsMediaArray(parsed);
      if (reels) return reels;
    } catch {
      // Ignore unrelated malformed script blocks.
    }
  }
  return null;
}

export interface DummySessionInstagramProviderOptions {
  fetchImpl?: typeof fetch;
  maxDownloadBytes?: number;
}

/** Reads public stories through Instagram's web pages/API with the browser session of a dedicated dummy account. */
export class DummySessionInstagramProvider implements DummySessionProvider {
  private readonly fetchImpl: typeof fetch;
  private readonly maxDownloadBytes: number;

  constructor(options: DummySessionInstagramProviderOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxDownloadBytes = options.maxDownloadBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES;
  }

  async verifySession(creds: DummySessionCredentials): Promise<{ username?: string; userId?: string }> {
    const label = 'Session-Prüfung';
    // `reels_tray` requires a valid logged-in session and returns 200 JSON (whereas `current_user` redirects on web).
    const body = await this.requestJson(label, `${API_BASE}/feed/reels_tray/`, creds);
    if (!Array.isArray(body.tray)) throw this.unexpected(label);
    const result: { username?: string; userId?: string } = {};
    if (isRecord(body.user) && typeof body.user.username === 'string' && body.user.username) {
      result.username = body.user.username;
    }
    const id = (isRecord(body.user) ? userId(body.user.pk) : null) ?? creds.dsUserId;
    if (id) result.userId = id;
    return result;
  }

  async resolveUserId(handle: string, creds: DummySessionCredentials): Promise<string> {
    const label = 'Profil-Abruf';
    const normalizedHandle = handle.toLowerCase();
    // 1. Check the dummy account's following list (not rate-limited on datacenter IPs).
    if (creds.dsUserId) {
      try {
        const body = await this.requestJson(
          label,
          `${API_BASE}/friendships/${encodeURIComponent(creds.dsUserId)}/following/?count=100`,
          creds,
        );
        if (Array.isArray(body.users)) {
          for (const entry of body.users) {
            if (!isRecord(entry) || typeof entry.username !== 'string') continue;
            if (entry.username.toLowerCase() !== normalizedHandle) continue;
            const id = userId(entry.pk) ?? userId(entry.id);
            if (id) return id;
          }
        }
      } catch (error) {
        if (error instanceof DummySessionError && (error.kind === 'expired' || error.kind === 'checkpoint' || error.kind === 'rate_limited')) {
          throw error;
        }
      }
    }
    // 2. Fallback: web_profile_info.
    const notFound = (status: number) =>
      new DummySessionError('not_found', `Instagram-Profil @${handle} nicht gefunden (umbenannt oder gelöscht?).`, status);
    let body: Record<string, unknown>;
    try {
      body = await this.requestJson(label, `${API_BASE}/users/web_profile_info/?username=${encodeURIComponent(handle)}`, creds);
    } catch (error) {
      if (error instanceof DummySessionError && error.kind === 'not_found') throw notFound(error.status);
      throw error;
    }
    if (!isRecord(body.data)) throw this.unexpected(label);
    if (body.data.user === null) throw notFound(200);
    const id = isRecord(body.data.user) ? userId(body.data.user.id) : null;
    if (!id) throw this.unexpected(label);
    return id;
  }

  /**
   * Fetches active stories directly from the SSR stories page (`www.instagram.com/stories/<handle>/`),
   * which embeds `xdt_api__v1__feed__reels_media` in one request without hitting the 429-throttled profile API.
   */
  async fetchActiveStoriesByHandle(
    handle: string,
    cachedWebUserId: string | null,
    creds: DummySessionCredentials,
  ): Promise<{ webUserId: string | null; stories: RemoteInstagramStory[] }> {
    const label = 'Story-Abruf';
    const secrets = sessionSecrets(creds);
    const url = `${WEB_BASE}/stories/${encodeURIComponent(handle)}/`;
    let response: Response;
    let html: string;
    try {
      const init: RequestInit = { headers: this.docHeaders(creds), redirect: 'manual' };
      response = await sendRequest(this.fetchImpl, label, url, init, API_TIMEOUT_MS, secrets);
      html = await response.text();
    } catch (error) {
      const message = error instanceof InstagramApiError ? error.message : `${label}: Verbindung zu Instagram abgebrochen.`;
      throw new DummySessionError('transient', message);
    }

    const kind = classifyHtml(response, html);
    if (kind === 'not_found') {
      throw new DummySessionError('not_found', `Instagram-Profil @${handle} nicht gefunden (umbenannt oder gelöscht?).`, response.status);
    }
    if (kind) {
      throw new DummySessionError(kind, `${label}: ${KIND_MESSAGES[kind]} (HTTP ${response.status})`, response.status);
    }

    const reels = extractReelsMediaFromHtml(html);
    if (!reels) {
      if (/\/(?:challenge|checkpoint|accounts\/suspended)\b|"checkpoint_required"|"challenge_required"/.test(html)) {
        throw new DummySessionError('checkpoint', `${label}: ${KIND_MESSAGES.checkpoint} (HTTP ${response.status})`, response.status);
      }
      if (/\/accounts\/login\b|\bnot-logged-in\b/.test(html)) {
        throw new DummySessionError('expired', `${label}: ${KIND_MESSAGES.expired} (HTTP ${response.status})`, response.status);
      }
      if (/PolarisErrorRoot|Page Not Found|Sorry, this page isn&#039;t available|Diese Seite ist leider nicht verfügbar/i.test(html)) {
        throw new DummySessionError('not_found', `Instagram-Profil @${handle} nicht gefunden (umbenannt oder gelöscht?).`, response.status);
      }
      throw this.unexpected(label, response.status);
    }

    if (reels.length === 0) {
      return { webUserId: cachedWebUserId, stories: [] };
    }

    const normalizedHandle = handle.toLowerCase();
    const reel =
      reels.find((entry) => {
        if (!isRecord(entry)) return false;
        if (isRecord(entry.user) && typeof entry.user.username === 'string' && entry.user.username.toLowerCase() === normalizedHandle) {
          return true;
        }
        return Boolean(cachedWebUserId && userId(entry.id) === cachedWebUserId);
      }) ?? reels[0];

    if (!isRecord(reel) || !Array.isArray(reel.items)) throw this.unexpected(label);
    const resolvedId =
      userId(reel.id) ?? (isRecord(reel.user) ? userId(reel.user.pk) ?? userId(reel.user.id) : null) ?? cachedWebUserId;
    const stories = reel.items.map(toRemoteStory).filter((story) => story !== null);
    // Not one readable item means the format changed, not that the stories are gone.
    if (reel.items.length > 0 && stories.length === 0) throw this.unexpected(label);
    return { webUserId: resolvedId, stories };
  }

  /** Media live on Instagram's CDN with signed URLs; the session cookie is deliberately not sent there. */
  downloadMedia(url: string, targetPath: string): Promise<void> {
    return downloadMediaToFile({ fetchImpl: this.fetchImpl, url, targetPath, maxBytes: this.maxDownloadBytes });
  }

  // ------------------------------------------------------------------ helpers

  private cookieHeader(creds: DummySessionCredentials): string {
    const cookies = [`sessionid=${creds.sessionId}`];
    if (creds.dsUserId) cookies.push(`ds_user_id=${creds.dsUserId}`);
    if (creds.csrfToken) cookies.push(`csrftoken=${creds.csrfToken}`);
    if (creds.extraCookies) {
      for (const [name, value] of Object.entries(creds.extraCookies)) {
        cookies.push(`${name}=${value}`);
      }
    }
    return cookies.join('; ');
  }

  private apiHeaders(creds: DummySessionCredentials): Record<string, string> {
    return {
      Accept: '*/*',
      'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
      'User-Agent': creds.userAgent ?? DEFAULT_USER_AGENT,
      'x-ig-app-id': WEB_APP_ID,
      'x-asbd-id': WEB_ASBD_ID,
      'x-requested-with': 'XMLHttpRequest',
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-origin',
      Referer: `${WEB_BASE}/`,
      Cookie: this.cookieHeader(creds),
      ...(creds.csrfToken ? { 'x-csrftoken': creds.csrfToken } : {}),
    };
  }

  private docHeaders(creds: DummySessionCredentials): Record<string, string> {
    return {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
      'User-Agent': creds.userAgent ?? DEFAULT_USER_AGENT,
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      Cookie: this.cookieHeader(creds),
    };
  }

  private unexpected(label: string, status = 200): DummySessionError {
    return new DummySessionError('unexpected', `${label}: unerwartete Antwort von Instagram.`, status);
  }

  private async requestJson(label: string, url: string, creds: DummySessionCredentials): Promise<Record<string, unknown>> {
    const secrets = sessionSecrets(creds);
    let response: Response;
    let text: string;
    try {
      // `manual`: a redirect to the login or challenge page is the answer, not something to follow.
      const init: RequestInit = { headers: this.apiHeaders(creds), redirect: 'manual' };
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

/** Instagram redirects logged-out web API and `/stories/` requests either to `/accounts/login/` or the root homepage. */
function isExpiredRedirect(location: string): boolean {
  if (/\/accounts\/login\b/.test(location)) return true;
  if (!location) return false;
  try {
    const parsed = new URL(location, WEB_BASE);
    return parsed.origin === WEB_BASE && (parsed.pathname === '/' || parsed.pathname === '');
  } catch {
    return false;
  }
}

/** Failure class of an SSR HTML response, `null` when HTTP 200 HTML can be parsed. */
function classifyHtml(response: Response, text: string): DummySessionErrorKind | null {
  const { status } = response;
  if (status >= 300 && status < 400) {
    const location = response.headers.get('location') ?? '';
    if (/\/(?:challenge|checkpoint|accounts\/suspended)\b/.test(location)) return 'checkpoint';
    return isExpiredRedirect(location) ? 'expired' : 'unexpected';
  }
  if (!response.ok) {
    let parsed: unknown = null;
    if (text.trimStart().startsWith('{')) {
      try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    }
    return classify(response, isRecord(parsed) ? parsed : null, text);
  }
  return null;
}

/** Failure class of a JSON API response, `null` when it is usable. Explicit markers beat the bare HTTP status. */
function classify(response: Response, body: Record<string, unknown> | null, text: string): DummySessionErrorKind | null {
  const { status } = response;
  if (status >= 300 && status < 400) {
    const location = response.headers.get('location') ?? '';
    if (/\/(?:challenge|checkpoint|accounts\/suspended)\b/.test(location)) return 'checkpoint';
    return isExpiredRedirect(location) ? 'expired' : 'unexpected';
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
