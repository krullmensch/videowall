import { existsSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstagramServerConfig } from '../src/config.js';
import type { MediaProber } from '../src/media/probe.js';
import { DummySessionInstagramProvider } from '../src/instagram/dummySessionProvider.js';
import type { InstagramStoryProvider } from '../src/instagram/provider.js';
import { InstagramSyncService } from '../src/instagram/syncService.js';
import { TokenCrypto } from '../src/instagram/tokenCrypto.js';
import { createTestApp } from './helpers.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = new Date('2026-12-26T12:00:00.000Z');
const ENC_KEY = 'a'.repeat(64);
const SESSION_ONLY: InstagramServerConfig = { encryptionKey: ENC_KEY, meta: null };
const FULL: InstagramServerConfig = {
  encryptionKey: ENC_KEY,
  meta: { appId: 'app', appSecret: 'secret', publicBaseUrl: 'https://wall.example.org' },
};
const COOKIE = '55555%3AtopSECRETvalue%3A27';
const COOKIE_2 = '66666%3AotherSECRETvalue%3A28';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const storiesPage = (reelsMedia: unknown[]) =>
  new Response(
    `<!DOCTYPE html><html><body><script type="application/json">${JSON.stringify({
      xdt_api__v1__feed__reels_media: { reels_media: reelsMedia },
    })}</script></body></html>`,
    { status: 200, headers: { 'content-type': 'text/html' } },
  );
const CHECKPOINT = () => json({ message: 'checkpoint_required', status: 'fail' }, 400);
const LOGGED_OUT = () => json({ message: 'login_required', status: 'fail' }, 401);
const THROTTLED = () => json({ message: 'slow down' }, 429);

/** Instagram's web API & SSR stories pages as seen through `fetch`; counts every request the real provider sends. */
class FakeInstagram {
  requests: string[] = [];
  cookies: string[] = [];
  userIds: Record<string, string> = { design_hsbi: '1001', digital_hsbi: '1002', fashion_hsbi: '1003', photography_hsbi: '1004' };
  stories: Record<string, unknown[]> = {};
  /** Overrides all API answers (not CDN downloads) while set. */
  api: ((url: URL) => Response | Promise<Response> | null) | null = null;

  readonly fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.hostname === 'cdn.example') return new Response('video');
    this.requests.push(`${url.pathname}${url.search}`);
    this.cookies.push(new Headers(init.headers).get('cookie') ?? '');
    const override = await this.api?.(url);
    if (override) return override;
    if (url.pathname.endsWith('/reels_tray/')) {
      return json({ tray: [], user: { username: 'dummy_hsbi', pk: '55555' }, status: 'ok' });
    }
    const storyMatch = /^\/stories\/([^/]+)\/$/.exec(url.pathname);
    if (storyMatch) {
      const handle = decodeURIComponent(storyMatch[1]!);
      const id = this.userIds[handle];
      if (!id) return new Response('<html>Not Found</html>', { status: 404 });
      const items = this.stories[id];
      return storiesPage(items ? [{ id, user: { pk: id, username: handle }, items }] : []);
    }
    return json({ status: 'fail' }, 404);
  }) as typeof fetch;
}

const story = (pk: string, hoursAgo = 1) => ({
  pk,
  media_type: 2,
  taken_at: Math.floor((START.getTime() - hoursAgo * HOUR) / 1000),
  video_versions: [{ width: 1080, height: 1920, url: `https://cdn.example/${pk}.mp4` }],
  image_versions2: { candidates: [] },
});

const prober: MediaProber = {
  probe: async () => ({ typ: 'video', breite: 1080, hoehe: 1920, dauer: 5, mimeType: 'video/mp4' }),
};

describe('Instagram dual-mode sync and session routes', () => {
  let t: T;
  let ig: FakeInstagram;
  let current: Date;
  let metaCalls: string[];
  let refreshCalls: number;
  let metaStories: () => Promise<Awaited<ReturnType<InstagramStoryProvider['fetchActiveStories']>>>;
  const sleeps: number[] = [];

  const meta: InstagramStoryProvider = {
    buildAuthorizeUrl: () => 'https://example.invalid/',
    exchangeCodeForLongLivedToken: async () => { throw new Error('not used'); },
    refreshLongLivedToken: async () => { refreshCalls += 1; return { accessToken: 'new', expiresInSec: 5_000_000 }; },
    fetchActiveStories: async (igUserId) => { metaCalls.push(igUserId); return metaStories(); },
    downloadMedia: async (_url, targetPath) => { writeFileSync(targetPath, 'video'); },
  };

  async function start(instagram: InstagramServerConfig | null) {
    ig = new FakeInstagram();
    metaCalls = [];
    refreshCalls = 0;
    metaStories = async () => [];
    sleeps.length = 0;
    current = new Date(START);
    t = await createTestApp({
      now: () => current,
      instagram,
      instagramProvider: meta,
      instagramDummyProvider: new DummySessionInstagramProvider({ fetchImpl: ig.fetch }),
      instagramSessionDelayMs: () => { sleeps.push(0); return 0; },
      mediaProber: prober,
    });
  }
  afterEach(async () => { await t.cleanup(); });

  const repo = () => t.app.ctx.instagram;
  const sync = () => t.app.ctx.instagramSync;
  const session = () => repo().getDummySessionRecord().info;
  const advance = (ms: number) => { current = new Date(current.getTime() + ms); };
  const channel = (handle: string) => repo().findChannelByHandle(handle)!;
  const enable = (...handles: string[]) => { for (const h of handles) repo().updateChannel(channel(h).id, { enabled: true }); };
  const activeIds = (handle: string) => repo().listActiveStoriesForChannel(channel(handle).id).map((s) => s.igMediaId);
  const useSession = (cookie = COOKIE) => {
    repo().updateSettings({ providerMode: 'session' });
    repo().saveDummySession({
      sessionEnc: new TokenCrypto(ENC_KEY).encrypt(JSON.stringify({ sessionId: cookie })), status: 'connected', username: 'dummy_hsbi',
    });
  };
  const connectMeta = (handle: string) => repo().setChannelToken(channel(handle).id, {
    igUserId: `meta-${handle}`,
    accessTokenEnc: new TokenCrypto(ENC_KEY).encrypt('META-TOKEN'),
    tokenExpiresAt: new Date(current.getTime() + 5 * 24 * HOUR).toISOString(),
    tokenRefreshedAt: new Date(current.getTime() - 48 * HOUR).toISOString(),
  });
  const request = async (method: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object) => {
    const cookie = await t.loginAdmin();
    return t.app.inject({ method, url: `/api/admin/instagram${path}`, payload, headers: { cookie } });
  };

  describe('session mode sync', () => {
    beforeEach(async () => { await start(SESSION_ONLY); });

    it('downloads stories without any Meta connection and caches web_user_id', async () => {
      useSession();
      enable('design_hsbi');
      ig.stories['1001'] = [story('901'), story('902', 2)];

      const summary = await sync().syncAll();
      expect(summary).toMatchObject({ synced: 1, failed: 0, skipped: 0 });
      expect(summary.channels[0]).toMatchObject({ newStories: 2, itemErrors: [] });
      expect(activeIds('design_hsbi').sort()).toEqual(['901', '902']);
      expect(repo().getStoryRecord(repo().findStoryByIgMediaId('901')!.id)).toMatchObject({ mediaType: 'VIDEO', breite: 1080, renderStatus: 'geplant' });
      expect(repo().getChannelWebUserId(channel('design_hsbi').id)).toBe('1001');
      expect(repo().getChannelConnection(channel('design_hsbi').id)).toBeNull();
      expect(channel('design_hsbi')).toMatchObject({ lastSyncAt: START.toISOString(), lastSyncError: null, connectionStatus: 'disconnected' });
      expect(ig.cookies[0]).toContain(`sessionid=${COOKIE}`);
      expect(metaCalls).toEqual([]);

      ig.requests = [];
      ig.stories['1001'] = [story('901')];
      expect((await sync().syncAll()).channels[0]).toMatchObject({ newStories: 0, expiredStories: 1 });
      expect(ig.requests).toEqual(['/stories/design_hsbi/']);
      expect(activeIds('design_hsbi')).toEqual(['901']);
    });

    it('pauses between channels only', async () => {
      useSession();
      enable('design_hsbi', 'digital_hsbi', 'fashion_hsbi');
      expect((await sync().syncAll()).synced).toBe(3);
      expect(sleeps).toHaveLength(2);
    });

    it('defaults to 1.5–3 s jitter between channels', async () => {
      useSession();
      enable('design_hsbi', 'digital_hsbi');
      const { instagram, einstellungen, storage } = t.app.ctx;
      const service = new InstagramSyncService({
        instagram, einstellungen, storage, prober, provider: meta, crypto: new TokenCrypto(ENC_KEY), now: () => current, log: () => undefined,
        dummyProvider: new DummySessionInstagramProvider({ fetchImpl: ig.fetch }),
      });
      const timeout = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { queueMicrotask(fn); return 0; }) as never);
      try {
        await service.syncAll();
        const delays = timeout.mock.calls.map(([, ms]) => ms!).filter((ms) => ms >= 1500 && ms <= 3000);
        expect(delays).toHaveLength(1);
      } finally {
        timeout.mockRestore();
      }
    });

    it.each([['checkpoint', CHECKPOINT], ['expired', LOGGED_OUT]] as const)(
      'halts on %s: aborts the cycle, keeps active stories, sends nothing until the session is renewed',
      async (status, reply) => {
        useSession();
        enable('design_hsbi', 'digital_hsbi');
        ig.stories['1001'] = [story('901')];
        ig.stories['1002'] = [story('801')];
        await sync().syncAll();

        ig.requests = [];
        ig.api = reply;
        const failed = await sync().syncAll();
        expect(ig.requests).toHaveLength(1);
        expect(failed).toMatchObject({ synced: 0, failed: 1, skipped: 1 });
        expect(session()).toMatchObject({ status, configured: true, username: 'dummy_hsbi' });
        expect(session().error).toBeTruthy();
        expect(session().error).not.toContain('topSECRET');
        expect([...activeIds('design_hsbi'), ...activeIds('digital_hsbi')].sort()).toEqual(['801', '901']);

        // Instagram would answer again, but nobody renewed the session: neither the schedule nor "sync now" may ask.
        ig.requests = [];
        ig.api = null;
        advance(3 * HOUR);
        expect(await sync().syncAll()).toMatchObject({ synced: 0, failed: 0, skipped: 2 });
        const forced = await sync().syncAll({ force: true });
        expect(forced.channels.map((c) => c.skippedReason)).toEqual(['session_unavailable', 'session_unavailable']);
        expect(ig.requests).toEqual([]);
        expect(activeIds('design_hsbi')).toEqual(['901']);

        // The halt is persisted, so a restarted server does not start asking either.
        const { instagram, einstellungen, storage } = t.app.ctx;
        await new InstagramSyncService({
          instagram, einstellungen, storage, prober, provider: meta, crypto: new TokenCrypto(ENC_KEY), now: () => current,
          log: () => undefined, dummyProvider: new DummySessionInstagramProvider({ fetchImpl: ig.fetch }), sessionDelayMs: () => 0,
        }).syncAll();
        expect(ig.requests).toEqual([]);

        expect((await request('PUT', '/session', { cookie: COOKIE_2 })).statusCode).toBe(200);
        expect((await sync().syncAll()).synced).toBe(2);
      },
    );

    it('still expires stories by age while halted', async () => {
      useSession();
      enable('design_hsbi');
      ig.stories['1001'] = [story('901')];
      await sync().syncAll();
      repo().updateDummySessionStatus({ status: 'expired', error: 'x' });
      advance(24 * HOUR);
      await sync().syncAll();
      expect(activeIds('design_hsbi')).toEqual([]);
    });

    it.each([
      ['HTTP 429', THROTTLED],
      ['HTTP 503', () => json({}, 503)],
      ['a network failure', () => { throw new TypeError('fetch failed'); }],
    ] as const)('backs off globally 5/15/30/60 min on %s without expiring session or stories', async (_name, reply) => {
      useSession();
      enable('design_hsbi', 'digital_hsbi');
      ig.stories['1001'] = [story('901')];
      await sync().syncAll();
      ig.api = reply;

      for (const minutes of [5, 15, 30, 60, 60]) {
        ig.requests = [];
        const failed = await sync().syncAll();
        expect(ig.requests).toHaveLength(1);
        expect(failed).toMatchObject({ failed: 1, skipped: 1 });
        expect(failed.channels[0]!.retryAt).toBe(new Date(current.getTime() + minutes * MINUTE).toISOString());
        advance(minutes * MINUTE - 1);
        expect((await sync().syncAll()).channels.map((c) => c.skippedReason)).toEqual(['backoff', 'backoff']);
        expect(ig.requests).toHaveLength(1);
        advance(1);
      }
      expect(session().status).toBe('connected');
      expect(activeIds('design_hsbi')).toEqual(['901']);

      ig.api = null;
      expect((await sync().syncAll()).synced).toBe(2);
      expect(session()).toMatchObject({ status: 'connected', error: null });
      // Success starts over at five minutes.
      ig.api = reply;
      expect((await sync().syncAll()).channels[0]!.retryAt).toBe(new Date(current.getTime() + 5 * MINUTE).toISOString());
    });

    it('lets "sync now" try once during a backoff but still stops at the first refusal', async () => {
      useSession();
      enable('design_hsbi', 'digital_hsbi');
      ig.api = THROTTLED;
      await sync().syncAll();
      ig.requests = [];
      expect(await sync().syncAll({ force: true })).toMatchObject({ failed: 1, skipped: 1 });
      expect(ig.requests).toHaveLength(1);
    });

    it('records an unknown handle on that channel only', async () => {
      useSession();
      enable('design_hsbi', 'digital_hsbi');
      delete ig.userIds.digital_hsbi; // sorts first
      ig.stories['1001'] = [story('901')];
      const summary = await sync().syncAll();
      expect(summary).toMatchObject({ synced: 1, failed: 1, skipped: 0 });
      expect(channel('digital_hsbi').lastSyncError).toContain('@digital_hsbi');
      expect(channel('design_hsbi').lastSyncError).toBeNull();
      expect(activeIds('design_hsbi')).toEqual(['901']);
      expect(session()).toMatchObject({ status: 'connected', error: null });
    });

    it.each([
      ['HTTP 400', () => json({ message: `invalid reel ${COOKIE}`, status: 'fail' }, 400)],
      ['a malformed answer', () => new Response('<html>unexpected</html>', { status: 200 })],
      ['unreadable items', () => storiesPage([{ id: '1002', items: [{ pk: '801', media_type: 2 }] }])],
    ] as const)('keeps polling the other channels when one answers with %s', async (_name, reply) => {
      useSession();
      enable('digital_hsbi', 'design_hsbi'); // digital_hsbi (1002) is polled first
      ig.stories['1002'] = [story('801')];
      await sync().syncAll();

      ig.stories['1001'] = [story('901')];
      ig.api = (url) => (url.pathname === '/stories/digital_hsbi/' ? reply() : null);
      const summary = await sync().syncAll();
      expect(summary).toMatchObject({ synced: 1, failed: 1, skipped: 0 });
      expect(summary.channels[0]).not.toHaveProperty('sessionFailure');
      expect(activeIds('design_hsbi')).toEqual(['901']);
      expect(activeIds('digital_hsbi')).toEqual(['801']); // a failed poll never expires stories
      expect(channel('digital_hsbi').lastSyncError).toContain('Story-Abruf');
      expect(channel('digital_hsbi').lastSyncError).not.toContain('topSECRET');
      expect(channel('design_hsbi').lastSyncError).toBeNull();
      expect(session()).toMatchObject({ status: 'connected', error: null });

      // No global pause either: the very next cycle asks both channels again.
      ig.api = null;
      expect((await sync().syncAll()).synced).toBe(2);
      expect(channel('digital_hsbi').lastSyncError).toBeNull();
    });

    it('sends nothing without a stored session', async () => {
      repo().updateSettings({ providerMode: 'session' });
      enable('design_hsbi');
      expect((await sync().syncAll({ force: true })).channels).toEqual([expect.objectContaining({ skippedReason: 'session_unavailable' })]);
      expect(ig.requests).toEqual([]);
    });

    it('reports an undecryptable session instead of asking Instagram', async () => {
      useSession();
      enable('design_hsbi');
      repo().saveDummySession({ sessionEnc: new TokenCrypto('b'.repeat(64)).encrypt('{}'), status: 'connected' });
      expect((await sync().syncAll()).failed).toBe(1);
      expect(session()).toMatchObject({ status: 'error', error: expect.stringContaining('entschlüsselt') });
      expect(ig.requests).toEqual([]);
    });

    it('does not blame a freshly saved cookie for the failure of the old one', async () => {
      useSession();
      enable('design_hsbi', 'digital_hsbi');
      let answer!: (response: Response) => void;
      ig.api = (url) => (url.pathname.startsWith('/stories/') ? new Promise((resolve) => { answer = resolve; }) : null);
      const running = sync().syncAll();
      await vi.waitFor(() => expect(ig.requests).toHaveLength(1));
      expect((await request('PUT', '/session', { cookie: COOKIE_2 })).json().dummySession.status).toBe('connected');
      answer(LOGGED_OUT());
      await running;
      expect(session()).toMatchObject({ status: 'connected', error: null });
      ig.api = null;
      expect((await sync().syncAll()).synced).toBe(2);
    });

    it('shares one run between overlapping syncs', async () => {
      useSession();
      enable('design_hsbi', 'digital_hsbi');
      await Promise.all([sync().syncAll(), sync().syncAll({ force: true })]);
      expect(ig.requests.filter((r) => r.startsWith('/stories/'))).toHaveLength(2);
    });
  });

  describe('switching providers', () => {
    beforeEach(async () => { await start(FULL); });

    it('meta → session → meta keeps ig_user_id, token and connection status intact', async () => {
      connectMeta('design_hsbi');
      enable('design_hsbi');
      const { id } = channel('design_hsbi');
      const before = repo().getChannelConnection(id);

      useSession();
      ig.stories['1001'] = [story('901')];
      await sync().syncAll();
      delete ig.userIds.design_hsbi;
      ig.api = CHECKPOINT;
      await sync().syncAll();
      expect(repo().getChannelConnection(id)).toEqual(before);
      expect(channel('design_hsbi').connectionStatus).toBe('expiring'); // 5 days left, not "error"
      expect(repo().getChannelWebUserId(id)).toBe('1001');

      expect((await request('PATCH', '/settings', { providerMode: 'meta' })).statusCode).toBe(200);
      ig.requests = [];
      expect((await sync().syncAll()).synced).toBe(1);
      expect(metaCalls).toEqual(['meta-design_hsbi']);
      expect(ig.requests).toEqual([]);
      expect(repo().getChannelConnection(id)).toEqual(before);

      repo().disconnectChannel(id);
      expect(repo().getChannelWebUserId(id)).toBe('1001');
    });

    it('meta → session → meta within 24 h brings the live stories back and keeps blocked ones blocked', async () => {
      connectMeta('design_hsbi');
      enable('design_hsbi');
      const posted = new Date(START.getTime() - HOUR).toISOString();
      const remote = (id: string) => ({ id, mediaType: 'VIDEO' as const, mediaUrl: `https://cdn.example/${id}.mp4`, timestamp: posted });
      metaStories = async () => [remote('m1'), remote('m2'), remote('m3')];
      await sync().syncAll();
      const record = (id: string) => repo().findStoryByIgMediaId(id)!;
      const { id: storyId, targetConfigHash, localMediaPath, expiresAt } = record('m1');
      repo().promoteRenderedStory(storyId, { outputId: 'story_x_deadbeef', configHash: targetConfigHash, dauer: 20, vorschauBild: '/p.jpg' });
      repo().setStoryRenderState(record('m2').id, { renderStatus: 'fehler', renderFehler: 'kaputt' });
      repo().blockStory(record('m3').id);

      useSession();
      ig.stories['1001'] = [story('901')];
      await sync().syncAll();
      expect(activeIds('design_hsbi')).toEqual(['901']);
      expect(record('m1').status).toBe('expired');
      expect(existsSync(localMediaPath!)).toBe(false);
      expect(record('m3').status).toBe('blocked');

      advance(HOUR);
      repo().updateSettings({ providerMode: 'meta' });
      const back = (await sync().syncAll()).channels[0]!;
      expect(back).toMatchObject({ newStories: 2, expiredStories: 1, itemErrors: [] });
      expect(activeIds('design_hsbi').sort()).toEqual(['m1', 'm2']);
      expect(record('m1')).toMatchObject({
        id: storyId, expiresAt, renderStatus: 'geplant', activeRenderId: null, renderedConfigHash: null, renderedDauer: null, localMediaPath,
      });
      expect(record('m1').vorschauBild).toBeUndefined();
      expect(existsSync(localMediaPath!)).toBe(true);
      expect(record('m2')).toMatchObject({ status: 'active', renderStatus: 'geplant' });
      expect(record('m2').renderFehler).toBeUndefined();
      expect(repo().listPendingStoryRenderJobs().map((job) => job.igMediaId).sort()).toEqual(['m1', 'm2']);
      expect(record('m3').status).toBe('blocked');

      // Same in the other direction, and nothing is downloaded twice while a story simply stays.
      repo().updateSettings({ providerMode: 'session' });
      expect((await sync().syncAll()).channels[0]).toMatchObject({ newStories: 1, expiredStories: 2 });
      expect((await sync().syncAll()).channels[0]).toMatchObject({ newStories: 0, expiredStories: 0 });
      expect(activeIds('design_hsbi')).toEqual(['901']);
      expect(record('m3').status).toBe('blocked');

      // The 24 h limit still ends blocked stories and is never extended by a reactivation.
      advance(24 * HOUR);
      await sync().syncAll();
      expect(record('m3').status).toBe('expired');
      repo().updateSettings({ providerMode: 'meta' });
      expect((await sync().syncAll()).channels[0]).toMatchObject({ newStories: 0 });
      expect(activeIds('design_hsbi')).toEqual([]);
    });

    it('leaves a story expired when its reactivation download fails, and retries it', async () => {
      useSession();
      enable('design_hsbi');
      ig.stories['1001'] = [story('901')];
      await sync().syncAll();
      ig.stories['1001'] = [];
      await sync().syncAll();
      expect(activeIds('design_hsbi')).toEqual([]);

      ig.stories['1001'] = [{ ...story('901'), video_versions: [{ width: 1, url: 'http://cdn.example/901.mp4' }] }];
      expect((await sync().syncAll()).channels[0]!.itemErrors).toHaveLength(1);
      expect(activeIds('design_hsbi')).toEqual([]);
      ig.stories['1001'] = [story('901')];
      expect((await sync().syncAll()).channels[0]).toMatchObject({ newStories: 1, itemErrors: [] });
      expect(activeIds('design_hsbi')).toEqual(['901']);
    });

    it('discards a poll that was overtaken by a provider switch', async () => {
      connectMeta('design_hsbi');
      enable('design_hsbi');
      useSession();
      ig.stories['1001'] = [story('901')];
      await sync().syncAll();

      repo().updateSettings({ providerMode: 'meta' });
      let finish!: () => void;
      metaStories = () => new Promise((resolve) => { finish = () => resolve([]); });
      const running = sync().syncAll();
      await vi.waitFor(() => expect(metaCalls).toHaveLength(1));
      repo().updateSettings({ providerMode: 'session' });
      finish();
      await running;
      expect(activeIds('design_hsbi')).toEqual(['901']);
    });

    it('TokenRefreshService does nothing in session mode', async () => {
      connectMeta('design_hsbi');
      repo().updateSettings({ providerMode: 'session' });
      expect(await t.app.ctx.instagramTokenRefresh.refreshDueTokens()).toEqual({ refreshed: 0, errors: 0 });
      expect(refreshCalls).toBe(0);
      repo().updateSettings({ providerMode: 'meta' });
      expect(await t.app.ctx.instagramTokenRefresh.refreshDueTokens()).toEqual({ refreshed: 1, errors: 0 });
    });
  });

  it('neither polls nor refreshes left-over Meta tokens when only the session key is configured', async () => {
    await start(SESSION_ONLY);
    connectMeta('design_hsbi');
    enable('design_hsbi');
    expect((await sync().syncAll()).channels).toEqual([]);
    expect(await t.app.ctx.instagramTokenRefresh.refreshDueTokens()).toEqual({ refreshed: 0, errors: 0 });
    expect(metaCalls).toEqual([]);
    expect(refreshCalls).toBe(0);
  });

  describe('admin routes', () => {
    it('reports which providers are configured', async () => {
      await start(SESSION_ONLY);
      expect((await request('GET', '')).json()).toMatchObject({
        configured: true, metaConfigured: false, sessionConfigured: true, settings: { providerMode: 'meta' },
        dummySession: { configured: false, status: 'disconnected', username: null, updatedAt: null, error: null },
      });
      await t.cleanup();
      await start(FULL);
      expect((await request('GET', '')).json()).toMatchObject({ configured: true, metaConfigured: true, sessionConfigured: true });
      await t.cleanup();
      await start(null);
      expect((await request('GET', '')).json()).toMatchObject({ configured: false, metaConfigured: false, sessionConfigured: false });
    });

    it('requires an admin session', async () => {
      await start(SESSION_ONLY);
      for (const [method, url] of [['PUT', '/session'], ['POST', '/session/test'], ['DELETE', '/session']] as const) {
        expect((await t.app.inject({ method, url: `/api/admin/instagram${url}`, payload: {} })).statusCode).toBe(401);
      }
    });

    it('PUT /session rejects input without a valid sessionid and keeps the stored session', async () => {
      await start(SESSION_ONLY);
      useSession();
      const before = repo().getDummySessionRecord();
      for (const payload of [{}, { cookie: '' }, { cookie: 42 }, { cookie: 'garbageSECRET' }, { cookie: 'csrftoken=SECRET; ds_user_id=1' }]) {
        const res = await request('PUT', '/session', payload);
        expect(res.statusCode).toBe(400);
        expect(res.body).not.toContain('SECRET');
      }
      expect(repo().getDummySessionRecord()).toEqual(before);
      expect(ig.requests).toEqual([]);
    });

    it('PUT /session stores a full Cookie header encrypted and returns only the safe status', async () => {
      await start(SESSION_ONLY);
      const res = await request('PUT', '/session', { cookie: `csrftoken=csrfSECRET; sessionid=${COOKIE}; mid=x` });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        dummySession: { configured: true, status: 'connected', username: 'dummy_hsbi', updatedAt: START.toISOString(), error: null },
      });
      const { sessionEnc } = repo().getDummySessionRecord();
      expect(sessionEnc).toMatch(/^v1:/);
      expect(sessionEnc).not.toContain('SECRET');
      expect(JSON.parse(new TokenCrypto(ENC_KEY).decrypt(sessionEnc!))).toEqual({
        sessionId: COOKIE,
        csrfToken: 'csrfSECRET',
        dsUserId: '55555',
        extraCookies: { mid: 'x' },
      });
      const overview = await request('GET', '');
      expect(overview.body).not.toContain('SECRET');
      expect(overview.body).not.toContain(sessionEnc!);
    });

    it.each([
      ['checkpoint', () => json({ message: `checkpoint_required ${COOKIE} ${decodeURIComponent(COOKIE)}`, status: 'fail' }, 400), 'checkpoint'],
      ['HTTP 401', () => json({ message: `denied ${COOKIE}`, status: 'fail' }, 401), 'expired'],
      ['HTTP 429', THROTTLED, 'error'],
    ] as const)('PUT /session keeps the cookie when verification ends in %s', async (_name, reply, status) => {
      await start(SESSION_ONLY);
      enable('design_hsbi');
      repo().updateSettings({ providerMode: 'session' });
      ig.api = reply;
      const res = await request('PUT', '/session', { cookie: COOKIE });
      expect(res.statusCode).toBe(200);
      expect(res.json().dummySession).toMatchObject({ configured: true, status, username: null, error: expect.any(String) });
      expect(res.body).not.toContain('topSECRETvalue');
      const row = JSON.stringify(t.app.ctx.db.prepare('SELECT * FROM instagram_settings').all());
      expect(row).not.toContain('topSECRETvalue');
      expect(repo().getDummySessionRecord().sessionEnc).toMatch(/^v1:/);

      ig.requests = [];
      await sync().syncAll();
      expect(ig.requests).toHaveLength(status === 'error' ? 1 : 0);
    });

    it('PUT /session lifts a running backoff', async () => {
      await start(SESSION_ONLY);
      useSession();
      enable('design_hsbi');
      ig.api = THROTTLED;
      await sync().syncAll();
      ig.api = null;
      await request('PUT', '/session', { cookie: COOKIE_2 });
      expect((await sync().syncAll()).synced).toBe(1);
      expect(ig.cookies.at(-1)).toContain(COOKIE_2);
    });

    it('POST /session/test re-verifies the stored session and resumes polling once it works', async () => {
      await start(SESSION_ONLY);
      expect((await request('POST', '/session/test')).statusCode).toBe(409);
      expect(ig.requests).toEqual([]);

      useSession();
      enable('design_hsbi');
      repo().updateDummySessionStatus({ status: 'checkpoint', error: 'x' });
      ig.api = CHECKPOINT;
      expect((await request('POST', '/session/test')).json().dummySession.status).toBe('checkpoint');

      ig.api = null;
      const res = await request('POST', '/session/test');
      expect(res.statusCode).toBe(200);
      expect(res.json().dummySession).toMatchObject({ status: 'connected', username: 'dummy_hsbi', error: null });
      expect((await sync().syncAll()).synced).toBe(1);
    });

    it('POST /session/test does not lift a halt or a backoff on an inconclusive answer', async () => {
      await start(SESSION_ONLY);
      useSession();
      enable('design_hsbi');
      ig.api = THROTTLED;
      await sync().syncAll(); // backoff
      expect((await request('POST', '/session/test')).json().dummySession).toMatchObject({ status: 'error' });
      ig.requests = [];
      await sync().syncAll();
      expect(ig.requests).toEqual([]);

      repo().updateDummySessionStatus({ status: 'expired', error: 'x' });
      const res = await request('POST', '/session/test');
      expect(res.json().dummySession).toMatchObject({ status: 'expired', error: expect.stringContaining('429') });
      advance(2 * HOUR);
      ig.requests = [];
      await sync().syncAll();
      expect(ig.requests).toEqual([]);
    });

    it('DELETE /session wipes everything, also while a verification is still running', async () => {
      await start(SESSION_ONLY);
      useSession();
      expect((await request('DELETE', '/session')).json().dummySession).toMatchObject({ configured: false, status: 'disconnected', username: null });
      expect(repo().getDummySessionRecord().sessionEnc).toBeNull();

      let answer!: (response: Response) => void;
      ig.api = () => new Promise((resolve) => { answer = resolve; });
      const saving = request('PUT', '/session', { cookie: COOKIE });
      await vi.waitFor(() => expect(ig.requests).toHaveLength(1));
      await request('DELETE', '/session');
      answer(json({ tray: [], user: { username: 'dummy_hsbi', pk: '55555' } }));
      expect((await saving).json().dummySession).toMatchObject({ configured: false, status: 'disconnected' });
    });

    it('answers 503 on session writes and sync without the needed configuration', async () => {
      await start(null);
      expect((await request('PUT', '/session', { cookie: COOKIE })).statusCode).toBe(503);
      expect((await request('POST', '/session/test')).statusCode).toBe(503);
      await t.cleanup();
      await start(SESSION_ONLY);
      expect((await request('POST', '/sync')).statusCode).toBe(503); // mode is still "meta"
      repo().updateSettings({ providerMode: 'session' });
      expect((await request('POST', '/sync')).statusCode).toBe(200);
      const { id } = channel('design_hsbi');
      expect((await request('GET', `/channels/${id}/oauth/start`)).statusCode).toBe(503);
    });

    it('PATCH /settings switches only to a configured provider', async () => {
      await start(SESSION_ONLY);
      const toSession = await request('PATCH', '/settings', { providerMode: 'session' });
      expect(toSession.statusCode).toBe(200);
      expect(toSession.json().settings.providerMode).toBe('session');

      const toMeta = await request('PATCH', '/settings', { providerMode: 'meta', pollIntervalMinutes: 30 });
      expect(toMeta.statusCode).toBe(400);
      expect(toMeta.json().error).toContain('IG_APP_ID');
      expect((await request('PATCH', '/settings', { providerMode: 'other' })).statusCode).toBe(400);
      expect(repo().getSettings()).toMatchObject({ providerMode: 'session', pollIntervalMinutes: 3 });
      expect((await request('PATCH', '/settings', { pollIntervalMinutes: 30 })).statusCode).toBe(200);

      await t.cleanup();
      await start(null);
      expect((await request('PATCH', '/settings', { providerMode: 'session' })).statusCode).toBe(400);
    });
  });
});
