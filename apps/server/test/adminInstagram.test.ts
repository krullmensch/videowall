import { existsSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstagramStory } from '@videowand/shared';
import type { InstagramServerConfig } from '../src/config.js';
import {
  InstagramApiError,
  MetaInstagramProvider,
  type InstagramStoryProvider,
  type InstagramTokenExchangeResult,
} from '../src/instagram/provider.js';
import { TokenCrypto } from '../src/instagram/tokenCrypto.js';
import { createTestApp } from './helpers.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

const HOUR = 3_600_000;
const ENC_KEY = 'a'.repeat(64);
const PLAIN_TOKEN = 'IGAAplainTOKEN1234567890abcdefXYZ';
const CONFIG: InstagramServerConfig = {
  encryptionKey: ENC_KEY,
  meta: { appId: 'test-app-id', appSecret: 'test-app-secret', publicBaseUrl: 'https://wall.example.org' },
};
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake')]);

describe('admin instagram routes', () => {
  let t: T;
  let current: Date;
  let exchange: (args: { code: string }) => Promise<InstagramTokenExchangeResult>;
  let exchangeCalls: Array<{ code: string; redirectUri: string; clientId: string }>;
  let syncedChannels: string[];

  const real = new MetaInstagramProvider();
  const provider: InstagramStoryProvider = {
    buildAuthorizeUrl: (args) => real.buildAuthorizeUrl(args),
    exchangeCodeForLongLivedToken: async (args) => {
      exchangeCalls.push({ code: args.code, redirectUri: args.redirectUri, clientId: args.clientId });
      return exchange(args);
    },
    refreshLongLivedToken: async () => { throw new Error('not used'); },
    fetchActiveStories: async (igUserId) => { syncedChannels.push(igUserId); return []; },
    downloadMedia: async () => { throw new Error('not used'); },
  };

  beforeEach(async () => {
    current = new Date(2026, 11, 9, 12, 0, 0);
    syncedChannels = [];
    exchangeCalls = [];
    exchange = async () => ({ accessToken: PLAIN_TOKEN, expiresInSec: 60 * 86_400, igUserId: 'ig-user-1', username: 'design_hsbi' });
    t = await createTestApp({ now: () => current, instagram: CONFIG, instagramProvider: provider });
  });
  afterEach(async () => { await t.cleanup(); });

  const ig = () => t.app.ctx.instagram;
  const revision = () => (t.app.ctx.db.prepare('SELECT revision FROM playlist_meta WHERE singleton = 1').get() as { revision: number }).revision;
  const req = (cookie: string | undefined, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    t.app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
  const channelByHandle = (handle: string) => ig().findChannelByHandle(handle)!;

  /** Active story with a promoted render (visible on the wall once its channel is enabled). */
  function seedRenderedStory(channelId: string, igMediaId: string, withFiles = true): InstagramStory {
    const mediaPath = withFiles ? t.app.ctx.storage.instagramMediaPath(channelId, `${igMediaId}.mp4`) : null;
    if (mediaPath) writeFileSync(mediaPath, Buffer.alloc(10, 1));
    const { story } = ig().upsertDiscoveredStory({
      channelId,
      igMediaId,
      mediaType: 'VIDEO',
      sourceKind: 'video',
      postedAt: new Date(current.getTime() - HOUR).toISOString(),
      expiresAt: new Date(current.getTime() + 20 * HOUR).toISOString(),
      seenAt: current.toISOString(),
      localMediaPath: mediaPath,
      mimeType: 'video/mp4',
      breite: 1080,
      hoehe: 1920,
      sourceDauer: 8,
      targetConfigHash: 'f'.repeat(64),
    });
    const outputId = `story_${story.id}_ffffffff`;
    ig().promoteRenderedStory(story.id, { outputId, configHash: 'f'.repeat(64), dauer: 24, vorschauBild: `/api/admin/instagram/stories/${story.id}/preview` });
    if (withFiles) t.app.ctx.storage.writePreview(`story_${story.id}`, PNG, 'image/png');
    return ig().getStoryById(story.id)!;
  }

  it('requires admin cookie on all admin instagram routes (401 without session)', async () => {
    const id = channelByHandle('design_hsbi').id;
    const routes: Array<['GET' | 'POST' | 'PATCH' | 'DELETE', string]> = [
      ['GET', '/api/admin/instagram'],
      ['POST', '/api/admin/instagram/channels'],
      ['PATCH', `/api/admin/instagram/channels/${id}`],
      ['DELETE', `/api/admin/instagram/channels/${id}`],
      ['GET', `/api/admin/instagram/channels/${id}/oauth/start`],
      ['GET', '/api/admin/instagram/oauth/callback?state=x&code=y'],
      ['POST', `/api/admin/instagram/channels/${id}/disconnect`],
      ['POST', '/api/admin/instagram/sync'],
      ['PATCH', '/api/admin/instagram/settings'],
      ['POST', '/api/admin/instagram/stories/s1/block'],
      ['POST', '/api/admin/instagram/stories/s1/unblock'],
      ['GET', '/api/admin/instagram/stories/s1/preview'],
    ];
    for (const [method, url] of routes) {
      const withoutCookie = await req(undefined, method, url, method === 'GET' ? undefined : {});
      expect(withoutCookie.statusCode, `${method} ${url}`).toBe(401);
      const badCookie = await req('wall_admin_session=nope', method, url, method === 'GET' ? undefined : {});
      expect(badCookie.statusCode, `${method} ${url} (bad cookie)`).toBe(401);
    }
  });

  describe('overview and channels', () => {
    it('lists seeded 4 HSBI channels without tokens and reports configuration', async () => {
      const cookie = await t.loginAdmin();
      const res = await req(cookie, 'GET', '/api/admin/instagram');
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.configured).toBe(true);
      expect(body.channels.map((c: { handle: string }) => c.handle)).toEqual(['digital_hsbi', 'design_hsbi', 'fashion_hsbi', 'photography_hsbi']);
      expect(body.presets.map((p: { id: string }) => p.id)).toEqual(['sync_3x', 'center_blur_qr']);
      expect(body.settings.pollIntervalMinutes).toBe(3);
      expect(body.stories).toEqual([]);
      expect(res.body).not.toMatch(/accessToken|access_token/i);
    });

    it('reports configured=false when Instagram is not configured', async () => {
      const bare = await createTestApp({ now: () => current });
      try {
        const cookie = await bare.loginAdmin();
        const res = await bare.app.inject({ method: 'GET', url: '/api/admin/instagram', headers: { cookie } });
        expect(res.json().configured).toBe(false);
      } finally {
        await bare.cleanup();
      }
    });

    it('creates channels with normalized handle, validates input and rejects duplicates', async () => {
      const cookie = await t.loginAdmin();
      const created = await req(cookie, 'POST', '/api/admin/instagram/channels', { handle: '@New_Account' });
      expect(created.statusCode).toBe(201);
      expect(created.json().channel).toMatchObject({ handle: 'new_account', enabled: false, presetId: 'center_blur_qr', connectionStatus: 'disconnected' });

      const fromUrl = await req(cookie, 'POST', '/api/admin/instagram/channels', { handle: 'https://www.instagram.com/another.one/', presetId: 'sync_3x' });
      expect(fromUrl.statusCode).toBe(201);
      expect(fromUrl.json().channel).toMatchObject({ handle: 'another.one', presetId: 'sync_3x', presetConfig: {} });

      expect((await req(cookie, 'POST', '/api/admin/instagram/channels', { handle: '@new_account' })).statusCode).toBe(409);
      expect((await req(cookie, 'POST', '/api/admin/instagram/channels', { handle: 'not a handle!' })).statusCode).toBe(400);
      expect((await req(cookie, 'POST', '/api/admin/instagram/channels', {})).statusCode).toBe(400);
      expect((await req(cookie, 'POST', '/api/admin/instagram/channels', { handle: 'x1', presetId: 'nope' })).statusCode).toBe(400);
      const badConfig = await req(cookie, 'POST', '/api/admin/instagram/channels', { handle: 'x2', presetId: 'center_blur_qr', presetConfig: { zoomFactor: 9 } });
      expect(badConfig.statusCode).toBe(400);
      expect(badConfig.json().error).toMatch(/zoomFactor/);
      expect(ig().findChannelByHandle('x1')).toBeNull();
      expect(ig().findChannelByHandle('x2')).toBeNull();
    });

    it('updates channels, validates presetConfig and re-plans active stories when preset/QR changes', async () => {
      const cookie = await t.loginAdmin();
      const channel = channelByHandle('design_hsbi');
      const story = seedRenderedStory(channel.id, 'ig-1');
      const hashBefore = ig().getStoryRecord(story.id)!.targetConfigHash;

      const invalid = await req(cookie, 'PATCH', `/api/admin/instagram/channels/${channel.id}`, { presetConfig: { qrPlacement: 'top' } });
      expect(invalid.statusCode).toBe(400);
      expect(ig().getStoryRecord(story.id)!.targetConfigHash).toBe(hashBefore);
      expect((await req(cookie, 'PATCH', `/api/admin/instagram/channels/${channel.id}`, { enabled: 'yes' })).statusCode).toBe(400);
      expect((await req(cookie, 'PATCH', `/api/admin/instagram/channels/${channel.id}`, { sortOrder: -1 })).statusCode).toBe(400);
      expect((await req(cookie, 'PATCH', '/api/admin/instagram/channels/missing', { enabled: true })).statusCode).toBe(404);

      const res = await req(cookie, 'PATCH', `/api/admin/instagram/channels/${channel.id}`, { presetConfig: { showQr: false } });
      expect(res.statusCode).toBe(200);
      expect(res.json().channel.presetConfig).toMatchObject({ showQr: false, qrPlacement: 'both' });
      const after = ig().getStoryRecord(story.id)!;
      expect(after.targetConfigHash).not.toBe(hashBefore);
      expect(after.renderStatus).toBe('geplant');
      expect(after.activeRenderId).toBe(story.activeRenderId); // old render keeps playing until replaced

      // Partial presetConfig is merged over the stored one, not over the defaults.
      await req(cookie, 'PATCH', `/api/admin/instagram/channels/${channel.id}`, { presetConfig: { qrPlacement: 'left' } });
      const merged = await req(cookie, 'PATCH', `/api/admin/instagram/channels/${channel.id}`, { presetConfig: { blurStrength: 'medium' } });
      expect(merged.json().channel.presetConfig).toMatchObject({ showQr: false, qrPlacement: 'left', blurStrength: 'medium' });

      const hashAfterQr = ig().getStoryRecord(story.id)!.targetConfigHash;
      const switched = await req(cookie, 'PATCH', `/api/admin/instagram/channels/${channel.id}`, { presetId: 'sync_3x' });
      expect(switched.json().channel).toMatchObject({ presetId: 'sync_3x', presetConfig: {} });
      expect(ig().getStoryRecord(story.id)!.targetConfigHash).not.toBe(hashAfterQr);
    });

    it('bumps the playlist revision when enabling/disabling a channel with rendered stories, not otherwise', async () => {
      const cookie = await t.loginAdmin();
      const withStories = channelByHandle('design_hsbi');
      const empty = channelByHandle('digital_hsbi');
      seedRenderedStory(withStories.id, 'ig-1');
      const r0 = revision();

      await req(cookie, 'PATCH', `/api/admin/instagram/channels/${empty.id}`, { enabled: true });
      expect(revision()).toBe(r0);
      await req(cookie, 'PATCH', `/api/admin/instagram/channels/${withStories.id}`, { sortOrder: 7 });
      expect(revision()).toBe(r0);

      await req(cookie, 'PATCH', `/api/admin/instagram/channels/${withStories.id}`, { enabled: true });
      expect(revision()).toBe(r0 + 1);
      expect(ig().listPlayableStoryRenderIds(current.toISOString())).toHaveLength(1);
      await req(cookie, 'PATCH', `/api/admin/instagram/channels/${withStories.id}`, { enabled: true });
      expect(revision()).toBe(r0 + 1); // unchanged value
      // Re-ordering an enabled channel with visible stories changes the playlist order.
      await req(cookie, 'PATCH', `/api/admin/instagram/channels/${withStories.id}`, { sortOrder: 9 });
      expect(revision()).toBe(r0 + 2);
      await req(cookie, 'PATCH', `/api/admin/instagram/channels/${withStories.id}`, { sortOrder: 9 });
      expect(revision()).toBe(r0 + 2);
      await req(cookie, 'PATCH', `/api/admin/instagram/channels/${withStories.id}`, { enabled: false });
      expect(revision()).toBe(r0 + 3);
      expect(ig().listPlayableStoryRenderIds(current.toISOString())).toHaveLength(0);
      // Disabled channels are not on the wall, so re-ordering them is invisible.
      await req(cookie, 'PATCH', `/api/admin/instagram/channels/${withStories.id}`, { sortOrder: 2 });
      expect(revision()).toBe(r0 + 3);
    });

    it('deletes a channel with its stories, files and previews and bumps the playlist revision', async () => {
      const cookie = await t.loginAdmin();
      const channel = channelByHandle('design_hsbi');
      ig().updateChannel(channel.id, { enabled: true });
      const story = seedRenderedStory(channel.id, 'ig-1');
      const mediaPath = ig().getStoryRecord(story.id)!.localMediaPath!;
      expect(existsSync(mediaPath)).toBe(true);
      expect(t.app.ctx.storage.findPreview(`story_${story.id}`)).not.toBeNull();
      const r0 = revision();

      expect((await req(cookie, 'DELETE', '/api/admin/instagram/channels/missing')).statusCode).toBe(404);
      const res = await req(cookie, 'DELETE', `/api/admin/instagram/channels/${channel.id}`);
      expect(res.statusCode).toBe(200);
      expect(ig().findChannelById(channel.id)).toBeNull();
      expect(ig().getStoryById(story.id)).toBeNull();
      expect(existsSync(mediaPath)).toBe(false);
      expect(t.app.ctx.storage.findPreview(`story_${story.id}`)).toBeNull();
      expect(revision()).toBe(r0 + 1);

      // A channel without visible stories does not touch the revision.
      const quiet = channelByHandle('digital_hsbi');
      await req(cookie, 'DELETE', `/api/admin/instagram/channels/${quiet.id}`);
      expect(revision()).toBe(r0 + 1);
    });

    it('disconnect clears the token, disables the channel and bumps the revision if stories were visible', async () => {
      const cookie = await t.loginAdmin();
      const channel = channelByHandle('design_hsbi');
      const crypto = new TokenCrypto(ENC_KEY);
      ig().setChannelToken(channel.id, { igUserId: 'u1', accessTokenEnc: crypto.encrypt(PLAIN_TOKEN), tokenExpiresAt: new Date(current.getTime() + 60 * 86_400_000).toISOString(), tokenRefreshedAt: current.toISOString() });
      ig().updateChannel(channel.id, { enabled: true });
      seedRenderedStory(channel.id, 'ig-1');
      const r0 = revision();

      expect((await req(cookie, 'POST', '/api/admin/instagram/channels/missing/disconnect')).statusCode).toBe(404);
      const res = await req(cookie, 'POST', `/api/admin/instagram/channels/${channel.id}/disconnect`);
      expect(res.statusCode).toBe(200);
      expect(res.json().channel).toMatchObject({ connectionStatus: 'disconnected', enabled: false });
      expect(ig().getEncryptedToken(channel.id)).toBeNull();
      expect(revision()).toBe(r0 + 1);
      expect(ig().listPlayableStoryRenderIds(current.toISOString())).toHaveLength(0);
    });
  });

  describe('stories and settings', () => {
    it('blocks/unblocks stories and bumps the playlist revision immediately', async () => {
      const cookie = await t.loginAdmin();
      const channel = channelByHandle('design_hsbi');
      ig().updateChannel(channel.id, { enabled: true });
      const story = seedRenderedStory(channel.id, 'ig-1');
      const r0 = revision();

      const blocked = await req(cookie, 'POST', `/api/admin/instagram/stories/${story.id}/block`);
      expect(blocked.statusCode).toBe(200);
      expect(blocked.json().story.status).toBe('blocked');
      expect(revision()).toBe(r0 + 1);
      expect(ig().listPlayableStoryRenderIds(current.toISOString())).toHaveLength(0);
      expect((await req(cookie, 'POST', `/api/admin/instagram/stories/${story.id}/block`)).statusCode).toBe(200); // idempotent
      expect(revision()).toBe(r0 + 1);

      const unblocked = await req(cookie, 'POST', `/api/admin/instagram/stories/${story.id}/unblock`);
      expect(unblocked.statusCode).toBe(200);
      expect(unblocked.json().story.status).toBe('active');
      expect(revision()).toBe(r0 + 2);
      expect(ig().listPlayableStoryRenderIds(current.toISOString())).toHaveLength(1);

      expect((await req(cookie, 'POST', '/api/admin/instagram/stories/missing/block')).statusCode).toBe(404);
      expect((await req(cookie, 'POST', '/api/admin/instagram/stories/missing/unblock')).statusCode).toBe(404);
    });

    it('refuses to unblock (409) or block expired stories', async () => {
      const cookie = await t.loginAdmin();
      const channel = channelByHandle('design_hsbi');
      const story = seedRenderedStory(channel.id, 'ig-1');
      await req(cookie, 'POST', `/api/admin/instagram/stories/${story.id}/block`);
      const r0 = revision();

      // Past its 24 h lifetime but not yet marked expired by a sweep.
      current = new Date(current.getTime() + 21 * HOUR);
      const late = await req(cookie, 'POST', `/api/admin/instagram/stories/${story.id}/unblock`);
      expect(late.statusCode).toBe(409);
      expect(ig().getStoryById(story.id)!.status).toBe('blocked');

      ig().expireElapsedStories(current.toISOString());
      expect(ig().getStoryById(story.id)!.status).toBe('expired');
      expect((await req(cookie, 'POST', `/api/admin/instagram/stories/${story.id}/unblock`)).statusCode).toBe(409);
      expect((await req(cookie, 'POST', `/api/admin/instagram/stories/${story.id}/block`)).statusCode).toBe(409);
      expect(ig().getStoryById(story.id)!.status).toBe('expired');
      expect(revision()).toBe(r0);
    });

    it('serves the story preview with no-store caching and 404 when missing', async () => {
      const cookie = await t.loginAdmin();
      const channel = channelByHandle('design_hsbi');
      const story = seedRenderedStory(channel.id, 'ig-1');
      const res = await req(cookie, 'GET', `/api/admin/instagram/stories/${story.id}/preview`);
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.rawPayload.equals(PNG)).toBe(true);

      // Fallback to the active render id's preview.
      t.app.ctx.storage.deleteFile(t.app.ctx.storage.findPreview(`story_${story.id}`)!.path);
      expect((await req(cookie, 'GET', `/api/admin/instagram/stories/${story.id}/preview`)).statusCode).toBe(404);
      t.app.ctx.storage.writePreview(story.activeRenderId!, PNG, 'image/png');
      expect((await req(cookie, 'GET', `/api/admin/instagram/stories/${story.id}/preview`)).statusCode).toBe(200);

      expect((await req(cookie, 'GET', '/api/admin/instagram/stories/missing/preview')).statusCode).toBe(404);
    });

    it('updates global settings, refreshes active story hashes on duration changes and bumps revision on frequency changes', async () => {
      const cookie = await t.loginAdmin();
      const channel = channelByHandle('design_hsbi');
      const story = seedRenderedStory(channel.id, 'ig-1');
      const hash0 = ig().getStoryRecord(story.id)!.targetConfigHash;
      const r0 = revision();

      const poll = await req(cookie, 'PATCH', '/api/admin/instagram/settings', { pollIntervalMinutes: 10, musicFallbackAsImage: false });
      expect(poll.statusCode).toBe(200);
      expect(poll.json().settings).toMatchObject({ pollIntervalMinutes: 10, musicFallbackAsImage: false });
      expect(ig().getStoryRecord(story.id)!.targetConfigHash).toBe(hash0);
      expect(revision()).toBe(r0);

      const duration = await req(cookie, 'PATCH', '/api/admin/instagram/settings', { imageDurationSec: 15 });
      expect(duration.json().settings.imageDurationSec).toBe(15);
      const hash1 = ig().getStoryRecord(story.id)!.targetConfigHash;
      expect(hash1).not.toBe(hash0);
      expect(ig().getStoryRecord(story.id)!.renderStatus).toBe('geplant');

      await req(cookie, 'PATCH', '/api/admin/instagram/settings', { minVideoDurationSec: 30 });
      expect(ig().getStoryRecord(story.id)!.targetConfigHash).not.toBe(hash1);

      const freq = await req(cookie, 'PATCH', '/api/admin/instagram/settings', { insertEveryNBeitraege: 3, storiesPerSlot: 0 });
      expect(freq.json().settings).toMatchObject({ insertEveryNBeitraege: 3, storiesPerSlot: 0 });
      expect(revision()).toBe(r0 + 1);
      await req(cookie, 'PATCH', '/api/admin/instagram/settings', { insertEveryNBeitraege: 3 });
      expect(revision()).toBe(r0 + 1);
    });

    it('rejects invalid settings with 400 and changes nothing', async () => {
      const cookie = await t.loginAdmin();
      const before = ig().getSettings();
      for (const payload of [
        { pollIntervalMinutes: 0 },
        { pollIntervalMinutes: 61 },
        { pollIntervalMinutes: 1.5 },
        { minVideoDurationSec: 'x' },
        { minVideoDurationSec: 4 },
        { minVideoDurationSec: 121 },
        { imageDurationSec: 0 },
        { imageDurationSec: 4 },
        { imageDurationSec: 61 },
        { insertEveryNBeitraege: 0 },
        { insertEveryNBeitraege: 21 },
        { storiesPerSlot: -1 },
        { storiesPerSlot: 11 },
        { musicFallbackAsImage: 'true' },
      ]) {
        const res = await req(cookie, 'PATCH', '/api/admin/instagram/settings', payload);
        expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      }
      expect(ig().getSettings()).toEqual(before);
    });

    it('accepts the exact spec boundary values', async () => {
      const cookie = await t.loginAdmin();
      for (const payload of [
        { pollIntervalMinutes: 1 },
        { pollIntervalMinutes: 60 },
        { minVideoDurationSec: 5 },
        { minVideoDurationSec: 120 },
        { imageDurationSec: 5 },
        { imageDurationSec: 60 },
        { insertEveryNBeitraege: 1 },
        { insertEveryNBeitraege: 20 },
        { storiesPerSlot: 0 },
        { storiesPerSlot: 10 },
      ]) {
        const res = await req(cookie, 'PATCH', '/api/admin/instagram/settings', payload);
        expect(res.statusCode, JSON.stringify(payload)).toBe(200);
        expect(res.json().settings).toMatchObject(payload);
      }
    });
  });

  describe('sync', () => {
    it('runs an immediate sync of connected, enabled channels', async () => {
      const cookie = await t.loginAdmin();
      const channel = channelByHandle('design_hsbi');
      const crypto = new TokenCrypto(ENC_KEY);
      ig().setChannelToken(channel.id, { igUserId: 'ig-user-77', accessTokenEnc: crypto.encrypt(PLAIN_TOKEN), tokenExpiresAt: new Date(current.getTime() + 60 * 86_400_000).toISOString(), tokenRefreshedAt: current.toISOString() });
      ig().updateChannel(channel.id, { enabled: true });
      const res = await req(cookie, 'POST', '/api/admin/instagram/sync');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ synced: 1, failed: 0 });
      expect(syncedChannels).toEqual(['ig-user-77']);
      expect(res.body).not.toContain(PLAIN_TOKEN);
    });

    it('responds 503 without Instagram configuration for sync and oauth start', async () => {
      const bare = await createTestApp({ now: () => current });
      try {
        const cookie = await bare.loginAdmin();
        const id = bare.app.ctx.instagram.findChannelByHandle('design_hsbi')!.id;
        const sync = await bare.app.inject({ method: 'POST', url: '/api/admin/instagram/sync', headers: { cookie } });
        expect(sync.statusCode).toBe(503);
        const start = await bare.app.inject({ method: 'GET', url: `/api/admin/instagram/channels/${id}/oauth/start`, headers: { cookie } });
        expect(start.statusCode).toBe(503);
      } finally {
        await bare.cleanup();
      }
    });
  });

  describe('Review Focus #3: OAuth CSRF flow', () => {
    const CALLBACK = '/api/admin/instagram/oauth/callback';
    const errorLocation = (reason: string) => `/admin?tab=instagram&oauth=error&reason=${reason}`;

    async function startOAuth(cookie: string, handle = 'design_hsbi'): Promise<{ state: string; location: URL }> {
      const channel = channelByHandle(handle);
      const res = await req(cookie, 'GET', `/api/admin/instagram/channels/${channel.id}/oauth/start`);
      expect(res.statusCode).toBe(302);
      const location = new URL(res.headers.location as string);
      return { state: location.searchParams.get('state')!, location };
    }
    const expectNoToken = (handle = 'design_hsbi') => {
      const channel = channelByHandle(handle);
      expect(ig().getEncryptedToken(channel.id)).toBeNull();
      expect(channel.connectionStatus).toBe('disconnected');
    };

    it('start redirects to Instagram authorize with a random state and the callback redirect URI', async () => {
      const cookie = await t.loginAdmin();
      const first = await startOAuth(cookie);
      const second = await startOAuth(cookie);
      expect(first.location.origin + first.location.pathname).toBe('https://api.instagram.com/oauth/authorize');
      expect(first.location.searchParams.get('client_id')).toBe(CONFIG.meta!.appId);
      expect(first.location.searchParams.get('redirect_uri')).toBe('https://wall.example.org/api/admin/instagram/oauth/callback');
      expect(first.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(first.state).not.toBe(second.state);
      expect(t.app.ctx.instagramOAuthStates.size).toBe(2);
      expect((await req(cookie, 'GET', '/api/admin/instagram/channels/missing/oauth/start')).statusCode).toBe(404);
    });

    it('rejects missing, unknown, expired, foreign-session and replayed state without saving any token', async () => {
      const cookie = await t.loginAdmin();
      const otherCookie = await t.loginAdmin();
      expect(otherCookie).not.toBe(cookie);

      // missing state / unknown state
      const missing = await req(cookie, 'GET', `${CALLBACK}?code=abc`);
      expect(missing.statusCode).toBe(302);
      expect(missing.headers.location).toBe(errorLocation('invalid_state'));
      const unknown = await req(cookie, 'GET', `${CALLBACK}?code=abc&state=${'z'.repeat(43)}`);
      expect(unknown.headers.location).toBe(errorLocation('invalid_state'));

      // expired
      const expired = await startOAuth(cookie);
      current = new Date(current.getTime() + 10 * 60_000 + 1);
      const late = await req(cookie, 'GET', `${CALLBACK}?code=abc&state=${expired.state}`);
      expect(late.headers.location).toBe(errorLocation('invalid_state'));
      expect(t.app.ctx.instagramOAuthStates.has(expired.state)).toBe(false);

      // state of another admin session
      const foreign = await startOAuth(cookie);
      const hijack = await req(otherCookie, 'GET', `${CALLBACK}?code=abc&state=${foreign.state}`);
      expect(hijack.headers.location).toBe(errorLocation('invalid_state'));
      // a mismatched attempt burns the state: the rightful session cannot reuse it either
      const afterHijack = await req(cookie, 'GET', `${CALLBACK}?code=abc&state=${foreign.state}`);
      expect(afterHijack.headers.location).toBe(errorLocation('invalid_state'));

      // replay after a successful exchange
      const good = await startOAuth(cookie);
      const ok = await req(cookie, 'GET', `${CALLBACK}?code=abc&state=${good.state}`);
      expect(ok.headers.location).toBe('/admin?tab=instagram&oauth=ok');
      await req(cookie, 'POST', `/api/admin/instagram/channels/${channelByHandle('design_hsbi').id}/disconnect`);
      expectNoToken();
      const replay = await req(cookie, 'GET', `${CALLBACK}?code=abc&state=${good.state}`);
      expect(replay.headers.location).toBe(errorLocation('invalid_state'));
      expectNoToken();

      // only the single successful exchange ever reached Meta
      expect(exchangeCalls).toHaveLength(1);
    });

    it('requires an admin session on the callback (401, state untouched)', async () => {
      const cookie = await t.loginAdmin();
      const { state } = await startOAuth(cookie);
      const res = await req(undefined, 'GET', `${CALLBACK}?code=abc&state=${state}`);
      expect(res.statusCode).toBe(401);
      expect(exchangeCalls).toHaveLength(0);
      expectNoToken();
      expect(t.app.ctx.instagramOAuthStates.has(state)).toBe(true);
    });

    it('rejects a mismatching Instagram username without saving a token', async () => {
      const cookie = await t.loginAdmin();
      exchange = async () => ({ accessToken: PLAIN_TOKEN, expiresInSec: 60 * 86_400, igUserId: 'ig-other', username: 'anderer_account' });
      const { state } = await startOAuth(cookie, 'design_hsbi');
      const res = await req(cookie, 'GET', `${CALLBACK}?code=abc&state=${state}`);
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe(errorLocation('handle_mismatch'));
      expectNoToken();
      expect(res.body).not.toContain(PLAIN_TOKEN);
    });

    it('redirects to oauth_failed without leaking secrets when the Meta exchange fails', async () => {
      const cookie = await t.loginAdmin();
      exchange = async (args) => { throw new InstagramApiError(`Code-Austausch fehlgeschlagen: ${args.code} ${CONFIG.appSecret}`, { status: 400, retryable: false }); };
      const { state } = await startOAuth(cookie);
      const res = await req(cookie, 'GET', `${CALLBACK}?code=secretcode123&state=${state}`);
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe(errorLocation('oauth_failed'));
      expect(res.body).not.toContain('secretcode123');
      expect(res.body).not.toContain(CONFIG.appSecret);
      expect(String(res.headers.location)).not.toContain('secretcode123');
      expectNoToken();
    });

    it('handles denied authorization and missing code after a valid state', async () => {
      const cookie = await t.loginAdmin();
      const denied = await startOAuth(cookie);
      const deniedRes = await req(cookie, 'GET', `${CALLBACK}?error=access_denied&state=${denied.state}`);
      expect(deniedRes.headers.location).toBe(errorLocation('access_denied'));
      const noCode = await startOAuth(cookie);
      const noCodeRes = await req(cookie, 'GET', `${CALLBACK}?state=${noCode.state}`);
      expect(noCodeRes.headers.location).toBe(errorLocation('missing_code'));
      expect(exchangeCalls).toHaveLength(0);
      expectNoToken();
    });

    it('caps the number of pending states and prunes expired ones', async () => {
      const cookie = await t.loginAdmin();
      const first = await startOAuth(cookie);
      for (let i = 0; i < 120; i += 1) await startOAuth(cookie);
      expect(t.app.ctx.instagramOAuthStates.size).toBeLessThanOrEqual(100);
      expect(t.app.ctx.instagramOAuthStates.has(first.state)).toBe(false); // oldest evicted

      current = new Date(current.getTime() + 11 * 60_000);
      await startOAuth(cookie);
      expect(t.app.ctx.instagramOAuthStates.size).toBe(1);
    });

    it('saves the token encrypted, connects the channel, starts a sync and never exposes tokens via the API', async () => {
      const cookie = await t.loginAdmin();
      const channel = channelByHandle('design_hsbi');
      ig().updateChannel(channel.id, { enabled: true });
      exchange = async () => ({ accessToken: PLAIN_TOKEN, expiresInSec: 60 * 86_400, igUserId: 'ig-user-1', username: 'Design_HSBI' });
      const { state } = await startOAuth(cookie);
      const res = await req(cookie, 'GET', `${CALLBACK}?code=the-code%23_&state=${state}`);
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin?tab=instagram&oauth=ok');
      expect(exchangeCalls[0]).toMatchObject({
        code: 'the-code#_',
        clientId: CONFIG.meta!.appId,
        redirectUri: 'https://wall.example.org/api/admin/instagram/oauth/callback',
      });

      const encrypted = ig().getEncryptedToken(channel.id)!;
      expect(encrypted).toBeTruthy();
      expect(encrypted).not.toContain(PLAIN_TOKEN);
      expect(new TokenCrypto(ENC_KEY).decrypt(encrypted)).toBe(PLAIN_TOKEN);
      const connection = ig().getChannelConnection(channel.id)!;
      expect(connection.igUserId).toBe('ig-user-1');
      expect(connection.tokenExpiresAt).toBe(new Date(current.getTime() + 60 * 86_400_000).toISOString());
      expect(ig().findChannelById(channel.id)!.connectionStatus).toBe('connected');
      expect(t.app.ctx.instagramOAuthStates.has(state)).toBe(false);

      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(syncedChannels).toEqual(['ig-user-1']); // enabled channel syncs right away

      const overview = await req(cookie, 'GET', '/api/admin/instagram');
      expect(overview.body).not.toContain(PLAIN_TOKEN);
      expect(overview.body).not.toContain(encrypted);
      expect(overview.body).not.toMatch(/accessTokenEnc|access_token_enc/);
      const connected = overview.json().channels.find((c: { handle: string }) => c.handle === 'design_hsbi');
      expect(connected).toMatchObject({ connectionStatus: 'connected', tokenDaysRemaining: 60 });
    });

    it('does not start a sync for a disabled channel', async () => {
      const cookie = await t.loginAdmin();
      const { state } = await startOAuth(cookie);
      const res = await req(cookie, 'GET', `${CALLBACK}?code=abc&state=${state}`);
      expect(res.headers.location).toBe('/admin?tab=instagram&oauth=ok');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(syncedChannels).toEqual([]);
      expect(ig().findChannelByHandle('design_hsbi')!.connectionStatus).toBe('connected');
    });

    it('does not start a sync while the dummy-account mode is active', async () => {
      const cookie = await t.loginAdmin();
      const channel = channelByHandle('design_hsbi');
      ig().updateChannel(channel.id, { enabled: true });
      ig().updateSettings({ providerMode: 'session' });
      const syncChannel = vi.spyOn(t.app.ctx.instagramSync, 'syncChannel');
      const started = await req(cookie, 'GET', `/api/admin/instagram/channels/${channel.id}/oauth/start`);
      const state = new URL(started.headers.location as string).searchParams.get('state')!;
      const res = await req(cookie, 'GET', `${CALLBACK}?code=abc&state=${state}`);
      expect(res.headers.location).toBe('/admin?tab=instagram&oauth=ok');
      expect(ig().findChannelByHandle('design_hsbi')!.connectionStatus).toBe('connected');
      expect(syncChannel).not.toHaveBeenCalled();
    });
  });
});
