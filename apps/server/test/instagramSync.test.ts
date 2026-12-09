import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { buildStoryRenderId } from '@videowand/shared';
import { openDatabase } from '../src/db/schema.js';
import { InstagramRepo } from '../src/db/instagramRepo.js';
import { EinstellungenRepo } from '../src/db/einstellungenRepo.js';
import { MediaStorage } from '../src/media/storage.js';
import type { MediaProber, ProbeResult } from '../src/media/probe.js';
import { TokenCrypto, computeStoryConfigHash } from '../src/instagram/tokenCrypto.js';
import {
  InstagramApiError,
  MetaInstagramProvider,
  type InstagramStoryProvider,
  type InstagramTokenExchangeResult,
  type RemoteInstagramStory,
} from '../src/instagram/provider.js';
import { TokenRefreshService } from '../src/instagram/tokenRefreshService.js';
import { InstagramSyncService } from '../src/instagram/syncService.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = new Date('2026-12-09T12:00:00.000Z');
const ENC_KEY = 'a'.repeat(64);
const SECRET_TOKEN = 'IGAAsecretTOKEN1234567890abcdef';

let db: Database.Database;
let dataDir: string;
let current: Date;
let repo: InstagramRepo;
let einstellungen: EinstellungenRepo;
let storage: MediaStorage;
let crypto: TokenCrypto;

beforeEach(() => {
  current = new Date(START);
  db = openDatabase(':memory:', 'secret');
  dataDir = mkdtempSync(join(tmpdir(), 'videowand-ig-sync-'));
  repo = new InstagramRepo(db, () => current);
  einstellungen = new EinstellungenRepo(db);
  storage = new MediaStorage(dataDir);
  crypto = new TokenCrypto(ENC_KEY);
});

afterEach(() => {
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const revision = () => (db.prepare('SELECT revision FROM playlist_meta WHERE singleton = 1').get() as { revision: number }).revision;
const advance = (ms: number) => { current = new Date(current.getTime() + ms); };

function connectedChannel(handle = 'design_hsbi', token = SECRET_TOKEN, expiresInMs = 50 * DAY, refreshedAgoMs = 0) {
  const channel = repo.findChannelByHandle(handle)!;
  repo.updateChannel(channel.id, { enabled: true });
  repo.setChannelToken(channel.id, {
    igUserId: '17841400000',
    accessTokenEnc: crypto.encrypt(token),
    tokenExpiresAt: new Date(current.getTime() + expiresInMs).toISOString(),
    tokenRefreshedAt: new Date(current.getTime() - refreshedAgoMs).toISOString(),
  });
  return repo.findChannelById(channel.id)!;
}

/** Remote story whose timestamp is formatted the way the Graph API does (`+0000`). */
function remote(id: string, overrides: Partial<RemoteInstagramStory> = {}, hoursAgo = 1): RemoteInstagramStory {
  const posted = new Date(current.getTime() - hoursAgo * HOUR);
  return {
    id,
    mediaType: 'VIDEO',
    mediaUrl: `https://cdn.example/${id}.mp4`,
    thumbnailUrl: `https://cdn.example/${id}.jpg`,
    timestamp: posted.toISOString().replace(/\.\d{3}Z$/, '+0000'),
    ...overrides,
  };
}

class FakeProvider implements InstagramStoryProvider {
  stories: RemoteInstagramStory[] = [];
  error: Error | null = null;
  fetchCalls = 0;
  downloads: Array<{ url: string; targetPath: string }> = [];
  failDownloadFor = new Set<string>();
  fetchGate: Promise<void> | null = null;
  refreshResult: { accessToken: string; expiresInSec: number } | Error = { accessToken: 'IGAAnewTOKEN', expiresInSec: 60 * 86400 };
  refreshCalls: string[] = [];

  buildAuthorizeUrl(): string { return 'https://example/authorize'; }
  async exchangeCodeForLongLivedToken(): Promise<InstagramTokenExchangeResult> { throw new Error('not used'); }
  async refreshLongLivedToken(accessToken: string) {
    this.refreshCalls.push(accessToken);
    if (this.refreshResult instanceof Error) throw this.refreshResult;
    return this.refreshResult;
  }
  async fetchActiveStories(_igUserId: string, _accessToken: string): Promise<RemoteInstagramStory[]> {
    this.fetchCalls += 1;
    if (this.fetchGate) await this.fetchGate;
    if (this.error) throw this.error;
    return this.stories.map((story) => ({ ...story }));
  }
  async downloadMedia(url: string, targetPath: string): Promise<void> {
    this.downloads.push({ url, targetPath });
    if (this.failDownloadFor.has(url)) throw new InstagramApiError('Download fehlgeschlagen', { status: 503, retryable: true });
    writeFileSync(targetPath, url.endsWith('.mp4') ? 'video' : url.endsWith('.bin') ? 'garbage' : 'image');
  }
}

/** Decides by the file's content: "video" → 1080x1920 5 s, "image" → 1080x1920 still, anything else is unreadable. */
class FakeProber implements MediaProber {
  probed: string[] = [];
  async probe(filePath: string): Promise<ProbeResult> {
    this.probed.push(filePath);
    const content = readFileSync(filePath, 'utf8');
    if (content === 'video') return { typ: 'video', breite: 1080, hoehe: 1920, dauer: 5.0, mimeType: 'video/mp4' };
    if (content === 'image') return { typ: 'bild', breite: 1080, hoehe: 1920, mimeType: 'image/jpeg' };
    throw new Error('kaputt');
  }
}

function makeSync(provider: FakeProvider, prober: MediaProber = new FakeProber()) {
  return new InstagramSyncService({
    instagram: repo,
    einstellungen,
    provider,
    crypto,
    storage,
    prober,
    now: () => current,
    log: () => undefined,
  });
}

describe('InstagramSyncService', () => {
  it('syncChannel downloads new video & image stories, computes targetConfigHash, and bumps revision when expired stories vanish on successful poll', async () => {
    const channel = connectedChannel();
    const provider = new FakeProvider();
    provider.stories = [
      remote('vid1', { mediaType: 'VIDEO', mediaUrl: 'https://cdn.example/vid1.mp4' }, 2),
      remote('img1', { mediaType: 'IMAGE', mediaUrl: 'https://cdn.example/img1.jpg' }, 1),
    ];
    const sync = makeSync(provider);

    const first = await sync.syncChannel(channel.id);
    expect(first).toMatchObject({ channelId: channel.id, status: 'synced', newStories: 2, expiredStories: 0 });

    const stories = repo.listActiveStoriesForChannel(channel.id);
    expect(stories).toHaveLength(2);
    const video = repo.findStoryByIgMediaId('vid1')!;
    const image = repo.findStoryByIgMediaId('img1')!;

    // Timestamp normalization: Graph "+0000" → ISO, expiresAt = postedAt + 24h (as toISOString).
    const postedVideo = new Date(current.getTime() - 2 * HOUR).toISOString();
    expect(video.postedAt).toBe(postedVideo);
    expect(video.expiresAt).toBe(new Date(new Date(postedVideo).getTime() + DAY).toISOString());
    expect(video).toMatchObject({
      status: 'active',
      renderStatus: 'geplant',
      mediaType: 'VIDEO',
      sourceKind: 'video',
      breite: 1080,
      hoehe: 1920,
      sourceDauer: 5,
    });
    expect(image).toMatchObject({ status: 'active', renderStatus: 'geplant', mediaType: 'IMAGE', sourceKind: 'image' });

    // Files live in DATA_DIR/instagram/<channelId>/.
    const channelDir = join(storage.instagramDir, channel.id);
    for (const record of [video, image]) {
      expect(record.localMediaPath).not.toBeNull();
      expect(record.localMediaPath!.startsWith(channelDir)).toBe(true);
      expect(existsSync(record.localMediaPath!)).toBe(true);
    }

    const settings = repo.getSettings();
    const global = einstellungen.get();
    const expectedHash = computeStoryConfigHash({
      presetId: channel.presetId,
      presetConfig: channel.presetConfig,
      minVideoDurationSec: settings.minVideoDurationSec,
      imageDurationSec: settings.imageDurationSec,
      bezelPx: global.bezelPx,
      fps: global.fps,
    });
    expect(video.targetConfigHash).toBe(expectedHash);
    expect(image.targetConfigHash).toBe(expectedHash);
    expect(repo.findChannelById(channel.id)).toMatchObject({ connectionStatus: 'connected', lastSyncError: null, lastSyncAt: current.toISOString() });

    // The image gets rendered (so it is live on the wall) and has a preview.
    const outputId = buildStoryRenderId(image.id, image.targetConfigHash);
    expect(repo.promoteRenderedStory(image.id, { outputId, configHash: image.targetConfigHash, dauer: 12, vorschauBild: `${outputId}.jpg` }).promoted).toBe(true);
    const previewPath = storage.writePreview(outputId, Buffer.from('jpg'), 'image/jpeg');
    const revisionBefore = revision();

    // Second successful poll only returns the video: known story is not downloaded again.
    provider.stories = [provider.stories[0]!];
    provider.downloads = [];
    const second = await makeSync(provider).syncChannel(channel.id);
    expect(second).toMatchObject({ status: 'synced', newStories: 0, expiredStories: 1 });
    expect(provider.downloads).toEqual([]);
    expect(repo.findStoryByIgMediaId('img1')!.status).toBe('expired');
    expect(repo.findStoryByIgMediaId('vid1')!.status).toBe('active');
    expect(existsSync(image.localMediaPath!)).toBe(false);
    expect(existsSync(previewPath)).toBe(false);
    expect(existsSync(video.localMediaPath!)).toBe(true);
    expect(revision()).toBe(revisionBefore + 1);
  });

  it('does not bump the revision when an expired story never had a rendered output', async () => {
    const channel = connectedChannel();
    const provider = new FakeProvider();
    provider.stories = [remote('vid1')];
    const sync = makeSync(provider);
    await sync.syncChannel(channel.id);
    const before = revision();

    provider.stories = [];
    await sync.syncChannel(channel.id);
    expect(repo.findStoryByIgMediaId('vid1')!.status).toBe('expired');
    expect(revision()).toBe(before);
  });

  it('Review Focus #1: keeps active stories intact on HTTP 429 / 5xx / network failure and applies exponential backoff', async () => {
    const channel = connectedChannel();
    const provider = new FakeProvider();
    provider.stories = [remote('vid1', {}, 14)]; // posted 14 h ago → expires in 10 h
    const sync = makeSync(provider);
    await sync.syncChannel(channel.id);
    const story = repo.findStoryByIgMediaId('vid1')!;
    expect(new Date(story.expiresAt).getTime() - current.getTime()).toBe(10 * HOUR);
    const outputId = buildStoryRenderId(story.id, story.targetConfigHash);
    repo.promoteRenderedStory(story.id, { outputId, configHash: story.targetConfigHash, dauer: 20, vorschauBild: `${outputId}.jpg` });
    const revisionBefore = revision();

    for (const error of [
      new InstagramApiError('Rate limit', { status: 429, retryable: true }),
      new InstagramApiError('Server error', { status: 503, retryable: true }),
      new InstagramApiError('Netzwerkfehler', { status: 0, retryable: true }),
    ]) {
      provider.error = error;
      advance(31 * 60_000); // past any backoff
      const result = await sync.syncChannel(channel.id);
      expect(result.status).toBe('failed');
      expect(repo.findStoryByIgMediaId('vid1')!.status).toBe('active');
      expect(existsSync(story.localMediaPath!)).toBe(true);
      expect(revision()).toBe(revisionBefore);
    }

    // Backoff sequence 1m, 2m, 4m, ... capped at 30m; a fresh failure series starts at 1 minute.
    const fresh = makeSync(provider);
    provider.error = new InstagramApiError('Rate limit', { status: 429, retryable: true });
    const failure1 = await fresh.syncChannel(channel.id, { force: true });
    expect(new Date(failure1.retryAt!).getTime() - current.getTime()).toBe(60_000);
    const failure2 = await fresh.syncChannel(channel.id, { force: true });
    expect(new Date(failure2.retryAt!).getTime() - current.getTime()).toBe(2 * 60_000);
    const failure3 = await fresh.syncChannel(channel.id, { force: true });
    expect(new Date(failure3.retryAt!).getTime() - current.getTime()).toBe(4 * 60_000);
    for (let i = 0; i < 10; i += 1) await fresh.syncChannel(channel.id, { force: true });
    const capped = await fresh.syncChannel(channel.id, { force: true });
    expect(new Date(capped.retryAt!).getTime() - current.getTime()).toBe(30 * 60_000);

    expect(repo.findChannelById(channel.id)).toMatchObject({ connectionStatus: 'error' });
    expect(repo.findChannelById(channel.id)!.lastSyncError).toContain('Rate limit');

    // During backoff syncAll skips the channel; force: true retries anyway.
    const callsBefore = provider.fetchCalls;
    const skipped = await fresh.syncAll();
    expect(skipped.channels).toEqual([expect.objectContaining({ channelId: channel.id, status: 'skipped', skippedReason: 'backoff' })]);
    expect(provider.fetchCalls).toBe(callsBefore);
    const forced = await fresh.syncAll({ force: true });
    expect(forced.channels[0]).toMatchObject({ status: 'failed' });
    expect(provider.fetchCalls).toBe(callsBefore + 1);

    // Recovery clears the error and the backoff.
    provider.error = null;
    const recovered = await fresh.syncAll({ force: true });
    expect(recovered.channels[0]).toMatchObject({ status: 'synced' });
    expect(repo.findChannelById(channel.id)).toMatchObject({ connectionStatus: 'connected', lastSyncError: null });

    // Failure again; only after now > expiresAt the story is cleaned up – even though polling keeps failing.
    provider.error = new InstagramApiError('Rate limit', { status: 429, retryable: true });
    current = new Date(new Date(story.expiresAt).getTime() - 60_000);
    await fresh.syncAll({ force: true });
    expect(repo.findStoryByIgMediaId('vid1')!.status).toBe('active');
    advance(2 * 60_000); // now > expiresAt
    await fresh.syncAll({ force: true });
    expect(repo.findStoryByIgMediaId('vid1')!.status).toBe('expired');
    expect(existsSync(story.localMediaPath!)).toBe(false);
    expect(revision()).toBe(revisionBefore + 1);
  });

  it('never stores an access token in lastSyncError, even if the provider error message contains it', async () => {
    const channel = connectedChannel();
    const provider = new FakeProvider();
    provider.error = new Error(`boom https://graph.instagram.com/x?access_token=${SECRET_TOKEN}&fields=id and ${SECRET_TOKEN}`);
    const result = await makeSync(provider).syncChannel(channel.id);
    expect(result.status).toBe('failed');
    const stored = repo.findChannelById(channel.id)!.lastSyncError!;
    expect(stored).toContain('boom');
    expect(stored).not.toContain(SECRET_TOKEN);
    expect(stored).not.toContain('access_token=IG');
    expect(result.error).not.toContain(SECRET_TOKEN);
  });

  it('handles licensed music video without media_url via thumbnail fallback when enabled, skips when disabled', async () => {
    const channel = connectedChannel();
    const provider = new FakeProvider();
    provider.stories = [remote('music1', { mediaType: 'VIDEO', mediaUrl: null, thumbnailUrl: 'https://cdn.example/music1.jpg' })];

    repo.updateSettings({ musicFallbackAsImage: false });
    const disabled = await makeSync(provider).syncChannel(channel.id);
    expect(disabled).toMatchObject({ status: 'synced', newStories: 0 });
    expect(repo.findStoryByIgMediaId('music1')).toBeNull();
    expect(provider.downloads).toEqual([]);

    repo.updateSettings({ musicFallbackAsImage: true });
    const enabled = await makeSync(provider).syncChannel(channel.id);
    expect(enabled).toMatchObject({ status: 'synced', newStories: 1 });
    const story = repo.findStoryByIgMediaId('music1')!;
    expect(story).toMatchObject({ sourceKind: 'music_thumbnail_fallback', mediaType: 'VIDEO', status: 'active', sourceDauer: null });
    expect(provider.downloads.map((d) => d.url)).toEqual(['https://cdn.example/music1.jpg']);
    expect(existsSync(story.localMediaPath!)).toBe(true);
  });

  it('removes the downloaded file of a failing story but keeps the channel connected (no backoff) when download/probe fails', async () => {
    const channel = connectedChannel();
    const provider = new FakeProvider();
    provider.stories = [
      remote('bad1', { mediaUrl: 'https://cdn.example/bad1.bin' }),
      remote('dl1', { mediaUrl: 'https://cdn.example/dl1.mp4' }),
      remote('ok1', { mediaUrl: 'https://cdn.example/ok1.mp4' }),
    ];
    provider.failDownloadFor.add('https://cdn.example/dl1.mp4');
    const prober = new FakeProber();
    const sync = makeSync(provider, prober);

    const result = await sync.syncChannel(channel.id);
    expect(result).toMatchObject({ status: 'synced', newStories: 1, skippedStories: 0 });
    expect(result.itemErrors).toHaveLength(2);
    expect(result.error).toBeUndefined();
    expect(result.retryAt).toBeUndefined();
    expect(repo.findStoryByIgMediaId('bad1')).toBeNull();
    expect(repo.findStoryByIgMediaId('dl1')).toBeNull();
    expect(repo.findStoryByIgMediaId('ok1')).not.toBeNull();
    const files = readdirSync(join(dataDir, 'instagram', channel.id));
    expect(files).toEqual(['ok1.mp4']);
    expect(repo.findChannelById(channel.id)).toMatchObject({ connectionStatus: 'connected', lastSyncError: null, lastSyncAt: current.toISOString() });

    // Failed items are retried on the next poll (no backoff in between).
    provider.failDownloadFor.clear();
    const retry = await sync.syncChannel(channel.id);
    expect(retry.status).toBe('synced');
    expect(retry.newStories).toBe(1); // dl1; bad1 is unreadable again
    expect(retry.itemErrors).toHaveLength(1);
    expect(repo.findStoryByIgMediaId('dl1')).not.toBeNull();
  });

  it('keeps picking up newly posted stories on unforced polls while another story medium is permanently broken', async () => {
    const channel = connectedChannel();
    const provider = new FakeProvider();
    provider.stories = [remote('bad1', { mediaUrl: 'https://cdn.example/bad1.bin' })];
    const sync = makeSync(provider);

    // Several polls with the broken medium: channel never enters backoff / error.
    for (let i = 0; i < 3; i += 1) {
      const result = await sync.syncAll();
      expect(result.channels[0]).toMatchObject({ status: 'synced', newStories: 0 });
      expect(result.channels[0]!.retryAt).toBeUndefined();
      expect(repo.findChannelById(channel.id)).toMatchObject({ connectionStatus: 'connected', lastSyncError: null });
      advance(3 * 60_000);
    }

    // A new story appears: the very next unforced poll (3 min later) stores it.
    provider.stories = [...provider.stories, remote('fresh1', { mediaUrl: 'https://cdn.example/fresh1.mp4' }, 0.1)];
    const picked = await sync.syncAll();
    expect(picked.channels[0]).toMatchObject({ status: 'synced', newStories: 1 });
    expect(repo.findStoryByIgMediaId('fresh1')).not.toBeNull();
    expect(repo.findChannelById(channel.id)).toMatchObject({ connectionStatus: 'connected', lastSyncError: null });
  });

  it('stops re-downloading a permanently failing igMediaId after 3 attempts until force, or until it leaves the feed', async () => {
    const channel = connectedChannel();
    const provider = new FakeProvider();
    provider.stories = [remote('bad1', { mediaUrl: 'https://cdn.example/bad1.bin' })];
    const sync = makeSync(provider);
    const badDownloads = () => provider.downloads.filter((d) => d.url.endsWith('bad1.bin')).length;

    for (let i = 0; i < 3; i += 1) {
      const result = await sync.syncChannel(channel.id);
      expect(result.itemErrors).toHaveLength(1);
      expect(result.skippedStories).toBe(0);
    }
    expect(badDownloads()).toBe(3);

    for (let i = 0; i < 3; i += 1) {
      const result = await sync.syncChannel(channel.id);
      expect(result).toMatchObject({ status: 'synced', itemErrors: [], skippedStories: 1 });
    }
    expect(badDownloads()).toBe(3);
    expect(repo.findChannelById(channel.id)).toMatchObject({ connectionStatus: 'connected', lastSyncError: null });

    // force bypasses the cap and tries once more.
    const forced = await sync.syncChannel(channel.id, { force: true });
    expect(forced.itemErrors).toHaveLength(1);
    expect(badDownloads()).toBe(4);

    // Once the story leaves the feed the counter is pruned; if it returns, it gets fresh attempts.
    provider.stories = [];
    await sync.syncChannel(channel.id);
    provider.stories = [remote('bad1', { mediaUrl: 'https://cdn.example/bad1.bin' })];
    const again = await sync.syncChannel(channel.id);
    expect(again).toMatchObject({ skippedStories: 0 });
    expect(again.itemErrors).toHaveLength(1);
    expect(badDownloads()).toBe(5);
  });

  it('does not run two syncs of the same channel in parallel', async () => {
    const channel = connectedChannel();
    const provider = new FakeProvider();
    provider.stories = [remote('vid1')];
    let release!: () => void;
    provider.fetchGate = new Promise<void>((resolve) => { release = resolve; });
    const sync = makeSync(provider);

    const first = sync.syncChannel(channel.id);
    const second = sync.syncChannel(channel.id);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(provider.fetchCalls).toBe(1);
    expect(provider.downloads).toHaveLength(1);
    expect(a.status).toBe('synced');
    expect(b.status).toBe('synced');
  });

  it('skips disabled and disconnected channels', async () => {
    const provider = new FakeProvider();
    const sync = makeSync(provider);
    const disconnected = repo.findChannelByHandle('digital_hsbi')!;
    repo.updateChannel(disconnected.id, { enabled: true });
    expect(await sync.syncChannel(disconnected.id)).toMatchObject({ status: 'skipped', skippedReason: 'disconnected' });
    const connected = connectedChannel('design_hsbi');
    repo.updateChannel(connected.id, { enabled: false });
    expect(await sync.syncChannel(connected.id)).toMatchObject({ status: 'skipped', skippedReason: 'disabled' });
    const summary = await sync.syncAll();
    expect(summary.channels).toEqual([]);
    expect(provider.fetchCalls).toBe(0);
  });
});

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

type Handler = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;

function recordingFetch(handler: Handler) {
  const calls: Array<{ url: URL; init: RequestInit | undefined }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe('MetaInstagramProvider', () => {
  it('builds the authorize URL and runs the three-step code exchange against the Instagram endpoints', async () => {
    const { fetchImpl, calls } = recordingFetch((url) => {
      if (url.hostname === 'api.instagram.com') return jsonResponse({ access_token: 'SHORT-TOKEN', user_id: 111 });
      if (url.pathname === '/access_token') return jsonResponse({ access_token: 'LONG-TOKEN', token_type: 'bearer', expires_in: 5_184_000 });
      if (url.pathname === '/v22.0/me') return jsonResponse({ id: '999-app-scoped', user_id: '17841400000', username: 'design_hsbi', account_type: 'BUSINESS' });
      return jsonResponse({ error: { message: 'unexpected' } }, 404);
    });
    const provider = new MetaInstagramProvider({ fetchImpl });

    const authorize = new URL(provider.buildAuthorizeUrl({ clientId: 'APP', redirectUri: 'https://wall.example/cb', state: 'st4te' }));
    expect(authorize.origin + authorize.pathname).toBe('https://api.instagram.com/oauth/authorize');
    expect(Object.fromEntries(authorize.searchParams)).toEqual({
      client_id: 'APP',
      redirect_uri: 'https://wall.example/cb',
      response_type: 'code',
      scope: 'instagram_business_basic',
      state: 'st4te',
    });

    const result = await provider.exchangeCodeForLongLivedToken({
      clientId: 'APP', clientSecret: 'APP-SECRET', redirectUri: 'https://wall.example/cb', code: 'CODE123#_',
    });
    expect(result).toMatchObject({ accessToken: 'LONG-TOKEN', expiresInSec: 5_184_000, igUserId: '17841400000', username: 'design_hsbi' });

    expect(calls).toHaveLength(3);
    expect(calls[0]!.url.href).toBe('https://api.instagram.com/oauth/access_token');
    expect(calls[0]!.init?.method).toBe('POST');
    const form = new URLSearchParams(String(calls[0]!.init?.body));
    expect(Object.fromEntries(form)).toEqual({
      client_id: 'APP', client_secret: 'APP-SECRET', grant_type: 'authorization_code', redirect_uri: 'https://wall.example/cb', code: 'CODE123',
    });
    expect(calls[1]!.url.origin + calls[1]!.url.pathname).toBe('https://graph.instagram.com/access_token');
    expect(Object.fromEntries(calls[1]!.url.searchParams)).toEqual({ grant_type: 'ig_exchange_token', client_secret: 'APP-SECRET', access_token: 'SHORT-TOKEN' });
    expect(calls[2]!.url.origin + calls[2]!.url.pathname).toBe('https://graph.instagram.com/v22.0/me');
    expect(calls[2]!.url.searchParams.get('fields')).toBe('id,user_id,username,account_type');
    expect(calls[2]!.url.searchParams.get('access_token')).toBe('LONG-TOKEN');
  });

  it('refreshes a long-lived token via graph.instagram.com/refresh_access_token', async () => {
    const { fetchImpl, calls } = recordingFetch(() => jsonResponse({ access_token: 'REFRESHED', token_type: 'bearer', expires_in: 5_000_000 }));
    const result = await new MetaInstagramProvider({ fetchImpl }).refreshLongLivedToken('OLD-TOKEN');
    expect(result).toEqual({ accessToken: 'REFRESHED', expiresInSec: 5_000_000 });
    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe('https://graph.instagram.com/refresh_access_token');
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ grant_type: 'ig_refresh_token', access_token: 'OLD-TOKEN' });
  });

  it('fetches stories over all pages and keeps only VIDEO/IMAGE entries', async () => {
    const { fetchImpl, calls } = recordingFetch((url) => {
      if (!url.searchParams.has('after')) {
        return jsonResponse({
          data: [
            { id: '1', media_type: 'VIDEO', media_url: 'https://cdn/1.mp4', thumbnail_url: 'https://cdn/1.jpg', timestamp: '2026-12-09T10:00:00+0000' },
            { id: '2', media_type: 'IMAGE', media_url: 'https://cdn/2.jpg', timestamp: '2026-12-09T11:00:00+0000' },
          ],
          paging: { next: `https://graph.instagram.com/v22.0/1784/stories?fields=x&after=CURSOR&access_token=${SECRET_TOKEN}` },
        });
      }
      return jsonResponse({ data: [
        { id: '3', media_type: 'VIDEO', thumbnail_url: 'https://cdn/3.jpg', timestamp: '2026-12-09T11:30:00+0000' },
        { id: '4', media_type: 'CAROUSEL_ALBUM', media_url: 'https://cdn/4.jpg', timestamp: '2026-12-09T11:31:00+0000' },
      ] });
    });
    const stories = await new MetaInstagramProvider({ fetchImpl }).fetchActiveStories('1784', SECRET_TOKEN);
    expect(stories.map((s) => s.id)).toEqual(['1', '2', '3']);
    expect(stories[0]).toMatchObject({ mediaType: 'VIDEO', mediaUrl: 'https://cdn/1.mp4', thumbnailUrl: 'https://cdn/1.jpg', timestamp: '2026-12-09T10:00:00+0000' });
    expect(stories[2]).toMatchObject({ mediaType: 'VIDEO', mediaUrl: null, thumbnailUrl: 'https://cdn/3.jpg' });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe('https://graph.instagram.com/v22.0/1784/stories');
    expect(calls[0]!.url.searchParams.get('fields')).toBe('id,media_type,media_url,thumbnail_url,timestamp');
    expect(calls[0]!.url.searchParams.get('access_token')).toBe(SECRET_TOKEN);
  });

  it('MetaInstagramProvider rejects non-200 HTTP responses with retryable flag on 429/5xx and never leaks access_token in thrown errors', async () => {
    const cases: Array<{ status: number; body: unknown; retryable: boolean; code?: number }> = [
      { status: 429, body: { error: { message: `Rate limit hit for access_token=${SECRET_TOKEN}`, code: 4 } }, retryable: true, code: 4 },
      { status: 500, body: { error: { message: `Boom ${SECRET_TOKEN}` } }, retryable: true },
      { status: 503, body: 'upstream down', retryable: true },
      { status: 400, body: { error: { message: 'Invalid OAuth access token.', code: 190, type: 'OAuthException' } }, retryable: false, code: 190 },
      { status: 403, body: { error: { message: `forbidden access_token=${SECRET_TOKEN}` } }, retryable: false },
    ];
    for (const entry of cases) {
      const { fetchImpl } = recordingFetch(() =>
        typeof entry.body === 'string'
          ? new Response(entry.body, { status: entry.status })
          : jsonResponse(entry.body, entry.status));
      const provider = new MetaInstagramProvider({ fetchImpl });
      for (const call of [
        () => provider.fetchActiveStories('1784', SECRET_TOKEN),
        () => provider.refreshLongLivedToken(SECRET_TOKEN),
      ]) {
        const error = await call().then(() => null, (e: unknown) => e);
        expect(error).toBeInstanceOf(InstagramApiError);
        const apiError = error as InstagramApiError;
        expect(apiError.status).toBe(entry.status);
        expect(apiError.retryable).toBe(entry.retryable);
        if (entry.code !== undefined) expect(apiError.code).toBe(entry.code);
        expect(apiError.message).not.toContain(SECRET_TOKEN);
        expect(apiError.message).not.toMatch(/access_token=(?!\*\*\*)/);
        expect(JSON.stringify(apiError)).not.toContain(SECRET_TOKEN);
      }
    }
  });

  it('treats a 200 response without a data array and network failures as retryable errors without leaking the token', async () => {
    const html = new MetaInstagramProvider({ fetchImpl: recordingFetch(() => new Response('<html>captive portal</html>', { status: 200 })).fetchImpl });
    await expect(html.fetchActiveStories('1784', SECRET_TOKEN)).rejects.toMatchObject({ name: 'InstagramApiError', retryable: true });

    const network = new MetaInstagramProvider({
      fetchImpl: (async () => { throw new TypeError('fetch failed', { cause: new Error(`connect ECONNREFUSED ?access_token=${SECRET_TOKEN}`) }); }) as typeof fetch,
    });
    const error = await network.fetchActiveStories('1784', SECRET_TOKEN).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(InstagramApiError);
    expect((error as InstagramApiError).status).toBe(0);
    expect((error as InstagramApiError).retryable).toBe(true);
    expect((error as InstagramApiError).message).not.toContain(SECRET_TOKEN);
  });

  it('refuses to follow a paging.next link that leaves graph.instagram.com', async () => {
    const { fetchImpl, calls } = recordingFetch(() => jsonResponse({ data: [], paging: { next: `https://evil.example/steal?access_token=${SECRET_TOKEN}` } }));
    const error = await new MetaInstagramProvider({ fetchImpl }).fetchActiveStories('1784', SECRET_TOKEN).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(InstagramApiError);
    expect(calls).toHaveLength(1);
    expect((error as InstagramApiError).message).not.toContain(SECRET_TOKEN);
  });

  it('downloads media atomically to the target path and enforces the size limit', async () => {
    const payload = Buffer.from('0123456789');
    const { fetchImpl } = recordingFetch((url) => url.pathname === '/big'
      ? new Response(Buffer.alloc(64), { status: 200, headers: { 'content-length': '64' } })
      : url.pathname === '/chunked'
        ? new Response(Buffer.alloc(64), { status: 200 })
        : url.pathname === '/missing'
          ? new Response('nope', { status: 404 })
          : new Response(payload, { status: 200, headers: { 'content-length': String(payload.length) } }));
    const provider = new MetaInstagramProvider({ fetchImpl, maxDownloadBytes: 32 });
    const target = join(dataDir, 'story.mp4');

    await provider.downloadMedia('https://cdn.example/ok.mp4', target);
    expect(readFileSync(target)).toEqual(payload);
    expect(existsSync(`${target}.tmp`)).toBe(false);

    for (const path of ['big', 'chunked']) {
      const other = join(dataDir, `${path}.mp4`);
      await expect(provider.downloadMedia(`https://cdn.example/${path}`, other)).rejects.toBeInstanceOf(InstagramApiError);
      expect(existsSync(other)).toBe(false);
      expect(existsSync(`${other}.tmp`)).toBe(false);
    }
    const notFound = await provider.downloadMedia('https://cdn.example/missing', join(dataDir, 'm.mp4')).then(() => null, (e: unknown) => e);
    expect(notFound).toMatchObject({ name: 'InstagramApiError', status: 404, retryable: false });
    await expect(provider.downloadMedia('http://cdn.example/insecure.mp4', join(dataDir, 'i.mp4'))).rejects.toBeInstanceOf(InstagramApiError);
  });
});

describe('TokenRefreshService', () => {
  const makeService = (provider: FakeProvider) => new TokenRefreshService({ instagram: repo, provider, crypto, now: () => current, log: () => undefined });

  it('refreshes tokens older than 24h with less than 20 days remaining and replaces the stored token', async () => {
    const due = connectedChannel('design_hsbi', 'OLD-DUE', 15 * DAY, 3 * DAY);
    const tooYoung = connectedChannel('digital_hsbi', 'OLD-YOUNG', 15 * DAY, 2 * HOUR);
    const plentyLeft = connectedChannel('fashion_hsbi', 'OLD-PLENTY', 40 * DAY, 3 * DAY);
    const unconnected = repo.findChannelByHandle('photography_hsbi')!;
    const provider = new FakeProvider();

    const summary = await makeService(provider).refreshDueTokens();
    expect(summary).toEqual({ refreshed: 1, errors: 0 });
    expect(provider.refreshCalls).toEqual(['OLD-DUE']);

    const connection = repo.getChannelConnection(due.id)!;
    expect(crypto.decrypt(connection.accessTokenEnc)).toBe('IGAAnewTOKEN');
    expect(connection.tokenRefreshedAt).toBe(current.toISOString());
    expect(connection.tokenExpiresAt).toBe(new Date(current.getTime() + 60 * DAY).toISOString());
    expect(connection.igUserId).toBe('17841400000');
    expect(repo.findChannelById(due.id)).toMatchObject({ connectionStatus: 'connected', tokenDaysRemaining: 60 });
    expect(crypto.decrypt(repo.getEncryptedToken(tooYoung.id)!)).toBe('OLD-YOUNG');
    expect(crypto.decrypt(repo.getEncryptedToken(plentyLeft.id)!)).toBe('OLD-PLENTY');
    expect(repo.getChannelConnection(unconnected.id)).toBeNull();
  });

  it('marks tokens with < 7 days remaining as expiring and keeps a valid token intact on a transient refresh failure', async () => {
    const channel = connectedChannel('design_hsbi', 'OLD-TOKEN', 5 * DAY, 3 * DAY);
    const encryptedBefore = repo.getEncryptedToken(channel.id);
    const provider = new FakeProvider();
    provider.refreshResult = new InstagramApiError(`Service unavailable access_token=OLD-TOKEN`, { status: 503, retryable: true });

    const summary = await makeService(provider).refreshDueTokens();
    expect(summary).toEqual({ refreshed: 0, errors: 1 });
    expect(repo.getEncryptedToken(channel.id)).toBe(encryptedBefore);
    expect(crypto.decrypt(repo.getEncryptedToken(channel.id)!)).toBe('OLD-TOKEN');
    const after = repo.findChannelById(channel.id)!;
    expect(after.connectionStatus).toBe('expiring');
    expect(after.tokenDaysRemaining).toBe(5);
  });

  it('records a sanitized error on a permanent refresh failure but keeps the stored token', async () => {
    const channel = connectedChannel('design_hsbi', 'OLD-TOKEN', 10 * DAY, 3 * DAY);
    const encryptedBefore = repo.getEncryptedToken(channel.id);
    const provider = new FakeProvider();
    provider.refreshResult = new InstagramApiError('Invalid OAuth access token. access_token=OLD-TOKEN', { status: 400, retryable: false, code: 190 });

    expect(await makeService(provider).refreshDueTokens()).toEqual({ refreshed: 0, errors: 1 });
    expect(repo.getEncryptedToken(channel.id)).toBe(encryptedBefore);
    const after = repo.findChannelById(channel.id)!;
    expect(after.connectionStatus).toBe('error');
    expect(after.lastSyncError).toBeTruthy();
    expect(after.lastSyncError).not.toContain('OLD-TOKEN');
  });
});
