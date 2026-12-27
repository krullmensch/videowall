import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InstagramApiError } from '../src/instagram/provider.js';
import {
  DummySessionError,
  DummySessionInstagramProvider,
  parseDummySessionInput,
  type DummySessionCredentials,
} from '../src/instagram/dummySessionProvider.js';

const SESSION_ID = '12345678%3AsecretPART%3A27';
const DECODED = '12345678:secretPART:27';
const CREDS: DummySessionCredentials = { sessionId: SESSION_ID, csrfToken: 'csrfSECRET', dsUserId: '12345678' };

type Call = { url: URL; init: RequestInit; headers: Headers };
type Reply = Response | Error | (() => Response);

function setup(...replies: Reply[]) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
    calls.push({ url: new URL(String(input)), init, headers: new Headers(init.headers) });
    const reply = replies.shift();
    if (!reply) throw new Error('unexpected request');
    if (reply instanceof Error) throw reply;
    return typeof reply === 'function' ? reply() : reply;
  }) as typeof fetch;
  return { provider: new DummySessionInstagramProvider({ fetchImpl }), calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html' } });
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

async function failure(run: Promise<unknown>): Promise<DummySessionError> {
  const error = await run.then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e);
  expect(error).toBeInstanceOf(DummySessionError);
  expect(error).toBeInstanceOf(InstagramApiError);
  const message = (error as Error).message;
  for (const secret of [SESSION_ID, DECODED, 'secretPART', 'csrfSECRET']) expect(message).not.toContain(secret);
  return error as DummySessionError;
}

describe('parseDummySessionInput', () => {
  it('accepts a bare sessionid and derives the user id from its prefix', () => {
    expect(parseDummySessionInput('  12345678%3Aabc%3A27\n')).toEqual({
      ok: true, credentials: { sessionId: '12345678%3Aabc%3A27', dsUserId: '12345678' },
    });
  });

  it('normalizes a URL-decoded sessionid (DevTools "show decoded") to the cookie form', () => {
    expect(parseDummySessionInput('12345678:abc:27')).toEqual({
      ok: true, credentials: { sessionId: '12345678%3Aabc%3A27', dsUserId: '12345678' },
    });
  });

  it('extracts sessionid, csrftoken, ds_user_id and safe companion cookies from a full Cookie header', () => {
    expect(parseDummySessionInput('csrftoken=xyz; sessionid=12345%3Afoo; ds_user_id=999')).toEqual({
      ok: true, credentials: { sessionId: '12345%3Afoo', csrfToken: 'xyz', dsUserId: '999' },
    });
    expect(
      parseDummySessionInput('Cookie: mid=a=b; ig_did=DID-123; datr=DATR_1; csrftoken=xyz; ds_user_id=999; sessionid="12345%3Afoo"; rur="RUR_054"; unknown_x=skip'),
    ).toEqual({
      ok: true,
      credentials: {
        sessionId: '12345%3Afoo',
        csrfToken: 'xyz',
        dsUserId: '999',
        extraCookies: { mid: 'a=b', ig_did: 'DID-123', datr: 'DATR_1', rur: 'RUR_054' },
      },
    });
  });

  it('derives ds_user_id when the header lacks it and drops an unusable csrftoken', () => {
    expect(parseDummySessionInput('sessionid=12345%3Afoo; csrftoken=a b')).toEqual({
      ok: true, credentials: { sessionId: '12345%3Afoo', dsUserId: '12345' },
    });
  });

  it.each([
    ['empty', ''],
    ['whitespace', '  \n '],
    ['garbage', 'hello world'],
    ['word without uid prefix', 'justsomeword'],
    ['uid without token', '12345%3A'],
    ['cookie header without sessionid', 'csrftoken=xyz; ds_user_id=999'],
    ['cleared sessionid', 'sessionid=""; ds_user_id=999'],
    ['similarly named cookie', 'xsessionid=12345%3Afoo'],
    ['header injection', '12345%3Afoo\r\nX-Evil: 1'],
    ['non-ASCII', '12345%3Aföö'],
    ['broken percent-encoding', '12345%3Afoo%'],
    ['encoded separator', '12345%3Afoo%3B%0D%0Aevil'],
    ['absurd length', `12345%3A${'a'.repeat(5000)}`],
  ])('rejects %s without echoing it', (_name, raw) => {
    const result = parseDummySessionInput(raw);
    expect(result.ok).toBe(false);
    if (!result.ok && raw.trim()) expect(result.error).not.toContain(raw.trim());
  });
});

describe('DummySessionInstagramProvider.verifySession', () => {
  it('returns the account and sends browser-like headers with the session cookie', async () => {
    const { provider, calls } = setup(json({ user: { username: 'dummy_hsbi', pk: '12345' }, status: 'ok' }));
    expect(await provider.verifySession(CREDS)).toEqual({ username: 'dummy_hsbi', userId: '12345' });
    expect(calls).toHaveLength(1);
    const { url, init, headers } = calls[0]!;
    expect(url.origin + url.pathname).toBe('https://www.instagram.com/api/v1/accounts/current_user/');
    expect(init.redirect).toBe('manual');
    expect(headers.get('cookie')).toBe(`sessionid=${SESSION_ID}; ds_user_id=12345678; csrftoken=csrfSECRET`);
    expect(headers.get('x-ig-app-id')).toBe('936619743392459');
    expect(headers.get('x-requested-with')).toBe('XMLHttpRequest');
    expect(headers.get('x-csrftoken')).toBe('csrfSECRET');
    expect(headers.get('referer')).toBe('https://www.instagram.com/');
    expect(headers.get('user-agent')).toMatch(/Chrome\//);
    expect(url.toString()).not.toContain('secretPART');
  });

  it('honours a stored user agent and omits x-csrftoken without a token', async () => {
    const { provider, calls } = setup(json({ user: { username: 'x', pk: 5 } }));
    expect(await provider.verifySession({ sessionId: SESSION_ID, userAgent: 'My UA' })).toEqual({ username: 'x', userId: '5' });
    expect(calls[0]!.headers.get('user-agent')).toBe('My UA');
    expect(calls[0]!.headers.has('x-csrftoken')).toBe(false);
    expect(calls[0]!.headers.get('cookie')).toBe(`sessionid=${SESSION_ID}`);
  });

  const REFUSED = () => json({ message: 'useragent mismatch', status: 'fail' }, 400);

  it('falls back to i.instagram.com reels_media when current_user is refused with HTTP 400 or HTTP 302 to homepage', async () => {
    for (const firstReply of [REFUSED(), redirect('https://www.instagram.com/')]) {
      const { provider, calls } = setup(firstReply, json({ reels: {}, reels_media: [], status: 'ok' }));
      expect(await provider.verifySession(CREDS)).toEqual({ userId: '12345678' });
      expect(calls[1]!.url.origin + calls[1]!.url.pathname + calls[1]!.url.search).toBe(
        'https://i.instagram.com/api/v1/feed/reels_media/?reel_ids=12345678',
      );
      expect(calls[1]!.headers.get('user-agent')).toMatch(/^Instagram /);
    }
  });

  it('sends companion cookies and scrubs them from error messages', async () => {
    const credsWithExtras: DummySessionCredentials = {
      ...CREDS,
      extraCookies: { mid: 'MID_SECRET_1', datr: 'DATR_SECRET_2' },
    };
    const { provider, calls } = setup(json({ message: 'bad MID_SECRET_1 DATR_SECRET_2', status: 'fail' }, 401));
    const err = await failure(provider.verifySession(credsWithExtras));
    expect(calls[0]!.headers.get('cookie')).toContain('mid=MID_SECRET_1; datr=DATR_SECRET_2');
    expect(err.message).not.toContain('MID_SECRET_1');
    expect(err.message).not.toContain('DATR_SECRET_2');
  });

  it.each<[string, Reply, string]>([
    ['a logged-out session', json({ message: 'login_required', status: 'fail' }, 401), 'expired'],
    ['a malformed answer', json({ status: 'ok' }), 'unexpected'],
  ])('does not confirm %s through the fallback', async (_name, reply, kind) => {
    const { provider } = setup(REFUSED(), reply);
    expect((await failure(provider.verifySession(CREDS))).kind).toBe(kind);
  });

  it('reports the refusal when no user id is known for the fallback', async () => {
    const { provider, calls } = setup(REFUSED());
    expect((await failure(provider.verifySession({ sessionId: SESSION_ID, csrfToken: 'csrfSECRET' }))).kind).toBe('unexpected');
    expect(calls).toHaveLength(1);
  });

  it.each<[string, Reply, string]>([
    ['HTTP 401', json({ message: 'x', status: 'fail' }, 401), 'expired'],
    ['HTTP 403', json({ status: 'fail' }, 403), 'expired'],
    ['login_required with HTTP 400', json({ message: 'login_required', status: 'fail' }, 400), 'expired'],
    ['login_required with HTTP 200', json({ message: 'login_required', status: 'fail' }), 'expired'],
    ['require_login flag', json({ require_login: true, status: 'fail' }, 400), 'expired'],
    ['redirect to the login page', redirect('https://www.instagram.com/accounts/login/?next=/'), 'expired'],
    ['relative login redirect', redirect('/accounts/login/'), 'expired'],
    ['login page as HTTP 200 HTML', html('<html><a href="/accounts/login/">Log in</a></html>'), 'expired'],
    ['checkpoint_required', json({ message: 'checkpoint_required', status: 'fail' }, 400), 'checkpoint'],
    ['checkpoint_required with HTTP 403', json({ message: 'checkpoint_required', checkpoint_url: '/challenge/1' }, 403), 'checkpoint'],
    ['challenge_required', json({ message: 'challenge_required', challenge: { url: 'x' }, status: 'fail' }, 400), 'checkpoint'],
    ['redirect to a challenge', redirect('https://www.instagram.com/challenge/?next=/accounts/login/'), 'checkpoint'],
    ['HTTP 429', json({ message: 'slow down' }, 429), 'rate_limited'],
    ['"please wait" with HTTP 400', json({ message: 'Please wait a few minutes before you try again.', status: 'fail' }, 400), 'rate_limited'],
    ['HTTP 502', html('<html>Bad gateway</html>', 502), 'transient'],
    ['network failure', new TypeError(`fetch failed ${SESSION_ID} ${DECODED}`), 'transient'],
  ])('classifies %s', async (_name, reply, kind) => {
    const { provider, calls } = setup(reply);
    const error = await failure(provider.verifySession(CREDS));
    expect(error.kind).toBe(kind);
    expect(error.retryable).toBe(kind === 'rate_limited' || kind === 'transient');
    expect(calls).toHaveLength(1);
  });

  it('never leaks the cookie when Instagram echoes it, encoded or decoded', async () => {
    const { provider } = setup(json({ message: `bad ${SESSION_ID} / ${DECODED} / csrfSECRET`, status: 'fail' }, 401));
    expect((await failure(provider.verifySession(CREDS))).message).toContain('***');
  });
});

const video = {
  pk: '3400000000000000001',
  id: '3400000000000000001_777',
  media_type: 2,
  taken_at: 1_766_750_400,
  video_versions: [
    { width: 480, height: 854, url: 'https://cdn.example/v480.mp4' },
    { width: 1080, height: 1920, url: 'https://cdn.example/v1080.mp4' },
    { width: 720, height: 1280, url: 'https://cdn.example/v720.mp4' },
  ],
  image_versions2: { candidates: [{ width: 320, height: 568, url: 'https://cdn.example/t320.jpg' }, { width: 1080, height: 1920, url: 'https://cdn.example/t1080.jpg' }] },
};
const image = {
  pk: '3400000000000000002',
  id: '3400000000000000002_777',
  media_type: 1,
  taken_at: 1_766_754_000,
  image_versions2: { candidates: [{ width: 640, height: 1136, url: 'https://cdn.example/i640.jpg' }, { width: 1440, height: 2560, url: 'https://cdn.example/i1440.jpg' }] },
};
const reels = (items: unknown[]) => json({ reels: { 777: { id: 777, items } }, reels_media: [{ id: 777, items }], status: 'ok' });

describe('DummySessionInstagramProvider.fetchActiveStoriesByHandle', () => {
  it('resolves the user id first when none is cached and maps videos and images', async () => {
    const { provider, calls } = setup(json({ data: { user: { id: '777' } }, status: 'ok' }), reels([video, image]));
    const result = await provider.fetchActiveStoriesByHandle('design_hsbi', null, CREDS);
    expect(calls.map((c) => c.url.pathname)).toEqual(['/api/v1/users/web_profile_info/', '/api/v1/feed/reels_media/']);
    expect(calls[0]!.url.searchParams.get('username')).toBe('design_hsbi');
    expect(calls[1]!.url.searchParams.get('reel_ids')).toBe('777');
    expect(result).toEqual({
      webUserId: '777',
      stories: [
        { id: '3400000000000000001', mediaType: 'VIDEO', mediaUrl: 'https://cdn.example/v1080.mp4', thumbnailUrl: 'https://cdn.example/t1080.jpg', timestamp: new Date(1_766_750_400_000).toISOString() },
        { id: '3400000000000000002', mediaType: 'IMAGE', mediaUrl: 'https://cdn.example/i1440.jpg', thumbnailUrl: 'https://cdn.example/i1440.jpg', timestamp: new Date(1_766_754_000_000).toISOString() },
      ],
    });
  });

  it('skips the profile lookup with a cached id', async () => {
    const { provider, calls } = setup(reels([video]));
    const result = await provider.fetchActiveStoriesByHandle('design_hsbi', '777', CREDS);
    expect(calls.map((c) => c.url.pathname)).toEqual(['/api/v1/feed/reels_media/']);
    expect(result.webUserId).toBe('777');
    expect(result.stories).toHaveLength(1);
  });

  it('uses the string id when a numeric pk already lost precision in JSON.parse', async () => {
    const { provider } = setup(reels([{ ...video, pk: 3400000000000000001 }]));
    const { stories } = await provider.fetchActiveStoriesByHandle('design_hsbi', '777', CREDS);
    expect(stories[0]!.id).toBe('3400000000000000001');
  });

  it('keeps a video without playable versions (music) with its thumbnail and drops unusable items', async () => {
    const { provider } = setup(reels([{ ...video, video_versions: [] }, { ...image, taken_at: null }, { ...image, id: '../x', pk: '../x' }, { ...image, media_type: 8 }]));
    const { stories } = await provider.fetchActiveStoriesByHandle('design_hsbi', '777', CREDS);
    expect(stories).toEqual([expect.objectContaining({ mediaType: 'VIDEO', mediaUrl: null, thumbnailUrl: 'https://cdn.example/t1080.jpg' })]);
  });

  it('reads the reels_media array when the reels map is missing', async () => {
    const { provider } = setup(json({ reels_media: [{ id: '777', items: [image] }], status: 'ok' }));
    expect((await provider.fetchActiveStoriesByHandle('design_hsbi', '777', CREDS)).stories).toHaveLength(1);
  });

  it('accepts a reel whose item list is empty', async () => {
    const { provider } = setup(reels([]));
    expect((await provider.fetchActiveStoriesByHandle('design_hsbi', '777', CREDS)).stories).toEqual([]);
  });

  it('returns an empty list only for a well-formed answer without a reel', async () => {
    const { provider } = setup(json({ reels: {}, reels_media: [], status: 'ok' }));
    expect(await provider.fetchActiveStoriesByHandle('design_hsbi', '777', CREDS)).toEqual({ webUserId: '777', stories: [] });
  });

  it.each<[string, () => Response]>([
    ['no reels at all', () => json({ status: 'ok' })],
    ['a reel without items', () => json({ reels: { 777: { id: 777 } }, status: 'ok' })],
    ['only a foreign reel', () => json({ reels: { 888: { id: 888, items: [] } }, status: 'ok' })],
    ['status fail', () => json({ reels: {}, status: 'fail' })],
    ['HTML', () => html('<html>Wartung</html>')],
    ['a JSON list', () => json([])],
    ['HTTP 400', () => json({ message: 'invalid reel', status: 'fail' }, 400)],
    ['an unrelated redirect', () => redirect('https://www.instagram.com/')],
    ['items of which none is readable', () => reels([{ ...video, taken_at: undefined }, { ...image, media_type: 'photo' }])],
  ])('throws a channel-level error instead of reporting "no stories" for %s', async (_name, reply) => {
    const { provider } = setup(reply);
    expect(await failure(provider.fetchActiveStoriesByHandle('design_hsbi', '777', CREDS))).toMatchObject({ kind: 'unexpected', retryable: false });
  });

  it.each<[string, () => Response]>([
    ['HTTP 404', () => json({ status: 'fail' }, 404)],
    ['HTTP 404 HTML', () => html('<html>Seite nicht gefunden <a href="/accounts/login/">Log in</a></html>', 404)],
    ['an empty user', () => json({ data: { user: null }, status: 'ok' })],
  ])('reports an unknown handle as not_found (%s)', async (_name, reply) => {
    const { provider, calls } = setup(reply);
    const error = await failure(provider.fetchActiveStoriesByHandle('gone', null, CREDS));
    expect(error.kind).toBe('not_found');
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('@gone');
    expect(calls).toHaveLength(1);
  });

  it('falls back to profile HTML id extraction when web_profile_info returns an unexpected refusal', async () => {
    const { provider, calls } = setup(
      redirect('https://www.instagram.com/'),
      html('<html><script>{"profile_id":"777"}</script></html>'),
      reels([video]),
    );
    const result = await provider.fetchActiveStoriesByHandle('design_hsbi', null, CREDS);
    expect(calls.map((c) => c.url.origin + c.url.pathname)).toEqual([
      'https://www.instagram.com/api/v1/users/web_profile_info/',
      'https://www.instagram.com/design_hsbi/',
      'https://i.instagram.com/api/v1/feed/reels_media/',
    ]);
    expect(result.webUserId).toBe('777');
    expect(result.stories).toHaveLength(1);
  });

  it('reports HTTP 429 immediately as retryable rate limit without issuing a fallback request', async () => {
    const { provider, calls } = setup(json({}, 429));
    expect(await failure(provider.fetchActiveStoriesByHandle('design_hsbi', null, CREDS))).toMatchObject({ kind: 'rate_limited', retryable: true, status: 429 });
    expect(calls).toHaveLength(1);
  });
});

describe('DummySessionInstagramProvider.downloadMedia', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'videowand-dummy-dl-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('stores the file without sending the session cookie to the CDN', async () => {
    const { provider, calls } = setup(new Response('video-bytes'));
    const target = join(dir, 'a.mp4');
    await provider.downloadMedia('https://cdn.example/a.mp4', target);
    expect(readFileSync(target, 'utf8')).toBe('video-bytes');
    expect(calls[0]!.headers.has('cookie')).toBe(false);
  });

  it('refuses http URLs and files above the size limit', async () => {
    const { provider, calls } = setup();
    await expect(provider.downloadMedia('http://cdn.example/a.mp4', join(dir, 'a.mp4'))).rejects.toThrow(/https/);
    expect(calls).toHaveLength(0);
    const small = new DummySessionInstagramProvider({ fetchImpl: (async () => new Response('x'.repeat(50))) as typeof fetch, maxDownloadBytes: 10 });
    await expect(small.downloadMedia('https://cdn.example/a.mp4', join(dir, 'b.mp4'))).rejects.toThrow(/größer/);
    expect(existsSync(join(dir, 'b.mp4'))).toBe(false);
    expect(existsSync(join(dir, 'b.mp4.tmp'))).toBe(false);
  });
});
