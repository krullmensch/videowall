import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import {
  DEFAULT_CENTER_BLUR_QR_CONFIG,
  DEFAULT_HSBI_CHANNELS,
  DEFAULT_INSTAGRAM_SETTINGS,
  buildStoryRenderId,
  isStoryRenderId,
} from '@videowand/shared';
import { openDatabase } from '../src/db/schema.js';
import { InstagramRepo, type UpsertDiscoveredStoryInput } from '../src/db/instagramRepo.js';
import { computeStoryConfigHash } from '../src/instagram/tokenCrypto.js';

const NOW = new Date('2026-12-09T12:00:00.000Z');
const nowIso = NOW.toISOString();
const hoursFromNow = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString();

let db: Database.Database | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

function setup(): InstagramRepo {
  db = openDatabase(':memory:', 'secret');
  return new InstagramRepo(db, () => NOW);
}

function revision(): number {
  return (db!.prepare('SELECT revision FROM playlist_meta WHERE singleton = 1').get() as { revision: number }).revision;
}

function story(channelId: string, mediaId: string, overrides: Partial<UpsertDiscoveredStoryInput> = {}): UpsertDiscoveredStoryInput {
  return {
    channelId,
    igMediaId: mediaId,
    mediaType: 'VIDEO',
    sourceKind: 'video',
    postedAt: hoursFromNow(-1),
    expiresAt: hoursFromNow(23),
    seenAt: nowIso,
    localMediaPath: `/data/instagram/${channelId}/${mediaId}.mp4`,
    mimeType: 'video/mp4',
    breite: 1080,
    hoehe: 1920,
    sourceDauer: 8,
    targetConfigHash: 'a'.repeat(64),
    ...overrides,
  };
}

/** Upsert a story and render it so it carries an activeRenderId. */
function renderedStory(repo: InstagramRepo, channelId: string, mediaId: string, overrides: Partial<UpsertDiscoveredStoryInput> = {}) {
  const input = story(channelId, mediaId, overrides);
  const created = repo.upsertDiscoveredStory(input).story;
  const outputId = buildStoryRenderId(created.id, input.targetConfigHash);
  const result = repo.promoteRenderedStory(created.id, {
    outputId,
    configHash: input.targetConfigHash,
    dauer: 24,
    vorschauBild: `${outputId}.jpg`,
  });
  expect(result.promoted).toBe(true);
  return result.story!;
}

describe('Instagram schema seeding', () => {
  it('seeds the four HSBI channels and default settings idempotently', () => {
    const dir = mkdtempSync(join(tmpdir(), 'videowand-ig-seed-'));
    try {
      const path = join(dir, 'wall.sqlite');
      const first = openDatabase(path, 'secret');
      const firstIds = new InstagramRepo(first, () => NOW).listChannels().map((c) => c.id);
      first.close();

      db = openDatabase(path, 'secret');
      const repo = new InstagramRepo(db, () => NOW);
      const channels = repo.listChannels();
      expect(channels.map((c) => c.handle)).toEqual([...DEFAULT_HSBI_CHANNELS]);
      expect(channels.map((c) => c.id)).toEqual(firstIds);
      for (const channel of channels) {
        expect(channel).toMatchObject({
          enabled: false,
          presetId: 'center_blur_qr',
          presetConfig: DEFAULT_CENTER_BLUR_QR_CONFIG,
          connectionStatus: 'disconnected',
          tokenExpiresAt: null,
          tokenDaysRemaining: null,
          lastSyncAt: null,
          lastSyncError: null,
        });
        expect(channel.presetConfig).toMatchObject({ showQr: true });
        expect(channel.profileUrl).toBe(`https://www.instagram.com/${channel.handle}/`);
        expect(channel.id).toMatch(/^[A-Za-z0-9-]+$/);
      }
      expect(channels.map((c) => c.sortOrder)).toEqual([...channels.map((c) => c.sortOrder)].sort((a, b) => a - b));
      expect(repo.getSettings()).toEqual(DEFAULT_INSTAGRAM_SETTINGS);
      expect(db.prepare('SELECT COUNT(*) AS n FROM instagram_settings').get()).toEqual({ n: 1 });
    } finally {
      db?.close();
      db = undefined;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates the Instagram indexes', () => {
    setup();
    const names = (db!.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name);
    expect(names).toContain('instagram_stories_channel_idx');
    expect(names).toContain('instagram_stories_active_render_idx');
  });
});

describe('InstagramRepo channels', () => {
  it('never exposes the encrypted token and reports remaining token days', () => {
    const repo = setup();
    const channel = repo.findChannelByHandle('design_hsbi')!;
    repo.setChannelToken(channel.id, {
      igUserId: '1784',
      accessTokenEnc: 'v1:SECRET:SECRET:SECRET',
      tokenExpiresAt: hoursFromNow(24 * 30),
      tokenRefreshedAt: nowIso,
    });

    const listed = repo.listChannels().find((c) => c.id === channel.id)!;
    expect(listed).not.toHaveProperty('accessTokenEnc');
    expect(listed).not.toHaveProperty('igUserId');
    expect(JSON.stringify(repo.listChannels())).not.toContain('SECRET');
    expect(JSON.stringify(repo.findChannelById(channel.id))).not.toContain('SECRET');
    expect(listed.connectionStatus).toBe('connected');
    expect(listed.tokenDaysRemaining).toBe(30);

    expect(repo.getEncryptedToken(channel.id)).toBe('v1:SECRET:SECRET:SECRET');
    expect(repo.getChannelConnection(channel.id)).toMatchObject({ igUserId: '1784', accessTokenEnc: 'v1:SECRET:SECRET:SECRET' });

    repo.disconnectChannel(channel.id);
    expect(repo.getEncryptedToken(channel.id)).toBeNull();
    expect(repo.findChannelById(channel.id)).toMatchObject({ connectionStatus: 'disconnected', tokenDaysRemaining: null, tokenExpiresAt: null });
  });

  it('creates, updates, finds and deletes channels with cascading stories', () => {
    const repo = setup();
    const created = repo.createChannel({ handle: 'Extra_Account', presetId: 'sync_3x', presetConfig: {} });
    expect(created).toMatchObject({ handle: 'extra_account', enabled: false, presetId: 'sync_3x', presetConfig: {} });
    expect(created.profileUrl).toBe('https://www.instagram.com/extra_account/');
    expect(repo.findChannelByHandle('EXTRA_account')?.id).toBe(created.id);
    expect(repo.findChannelById('nope')).toBeNull();

    const updated = repo.updateChannel(created.id, { enabled: true, sortOrder: 99, presetId: 'center_blur_qr', presetConfig: DEFAULT_CENTER_BLUR_QR_CONFIG })!;
    expect(updated).toMatchObject({ enabled: true, sortOrder: 99, presetId: 'center_blur_qr' });
    expect(repo.updateChannel('nope', { enabled: true })).toBeNull();

    repo.upsertDiscoveredStory(story(created.id, 'm1'));
    expect(repo.deleteChannel(created.id)).toBe(true);
    expect(repo.deleteChannel(created.id)).toBe(false);
    expect(repo.findStoryByIgMediaId('m1')).toBeNull();
  });

  it('records sync success and failure', () => {
    const repo = setup();
    const { id } = repo.findChannelByHandle('digital_hsbi')!;
    repo.setChannelToken(id, { igUserId: '1', accessTokenEnc: 'x', tokenExpiresAt: hoursFromNow(24 * 40), tokenRefreshedAt: nowIso });
    repo.recordSyncFailure(id, nowIso, 'HTTP 500');
    expect(repo.findChannelById(id)).toMatchObject({ lastSyncAt: nowIso, lastSyncError: 'HTTP 500', connectionStatus: 'error' });
    repo.recordSyncSuccess(id, hoursFromNow(1));
    expect(repo.findChannelById(id)).toMatchObject({ lastSyncAt: hoursFromNow(1), lastSyncError: null, connectionStatus: 'connected' });
  });
});

describe('InstagramRepo settings', () => {
  it('updates settings partially', () => {
    const repo = setup();
    expect(repo.updateSettings({ pollIntervalMinutes: 5, musicFallbackAsImage: false })).toEqual({
      ...DEFAULT_INSTAGRAM_SETTINGS,
      pollIntervalMinutes: 5,
      musicFallbackAsImage: false,
    });
    expect(repo.getSettings().pollIntervalMinutes).toBe(5);
  });
});

describe('InstagramRepo stories', () => {
  it('upserts discovered stories by igMediaId with UUID-safe ids', () => {
    const repo = setup();
    const channel = repo.findChannelByHandle('digital_hsbi')!;
    const first = repo.upsertDiscoveredStory(story(channel.id, 'm1'));
    expect(first.created).toBe(true);
    expect(first.story).toMatchObject({
      channelId: channel.id,
      channelHandle: 'digital_hsbi',
      igMediaId: 'm1',
      status: 'active',
      renderStatus: 'geplant',
      activeRenderId: null,
      sourceDauer: 8,
      renderedDauer: null,
    });
    expect(isStoryRenderId(buildStoryRenderId(first.story.id, 'a'.repeat(64)))).toBe(true);

    const again = repo.upsertDiscoveredStory(story(channel.id, 'm1', { seenAt: hoursFromNow(1), localMediaPath: null }));
    expect(again.created).toBe(false);
    expect(again.story.id).toBe(first.story.id);
    const record = repo.getStoryRecord(first.story.id)!;
    expect(record.lastSeenAt).toBe(hoursFromNow(1));
    expect(record.localMediaPath).toBe(`/data/instagram/${channel.id}/m1.mp4`);
    expect(repo.findStoryByIgMediaId('m1')?.id).toBe(first.story.id);
    expect(repo.getStoryById(first.story.id)).not.toHaveProperty('targetConfigHash');
  });

  it('refreshTargetHashesForChannel re-plans active stories but keeps the playing render', () => {
    const repo = setup();
    const channel = repo.updateChannel(repo.findChannelByHandle('design_hsbi')!.id, { enabled: true })!;
    const rendered = renderedStory(repo, channel.id, 'm1');
    const blocked = repo.upsertDiscoveredStory(story(channel.id, 'm2')).story;
    repo.blockStory(blocked.id);
    const settings = { ...repo.getSettings(), imageDurationSec: 15 };

    const changed = repo.refreshTargetHashesForChannel(channel.id, settings, 99, 30);
    expect(changed).toBeGreaterThanOrEqual(1);

    const expected = computeStoryConfigHash({
      presetId: channel.presetId,
      presetConfig: channel.presetConfig,
      minVideoDurationSec: settings.minVideoDurationSec,
      imageDurationSec: 15,
      bezelPx: 99,
      fps: 30,
    });
    const after = repo.getStoryRecord(rendered.id)!;
    expect(after.targetConfigHash).toBe(expected);
    expect(after.renderStatus).toBe('geplant');
    expect(after.activeRenderId).toBe(rendered.activeRenderId);
    expect(after.renderedConfigHash).toBe('a'.repeat(64));
    expect(repo.listPlayableStoryRenderIds(nowIso)).toContain(rendered.activeRenderId); // still playing the old render

    // Idempotent: a second refresh with the same inputs changes nothing.
    expect(repo.refreshTargetHashesForChannel(channel.id, settings, 99, 30)).toBe(0);
  });

  it('refreshTargetHashesForAllActive covers every channel using stored settings', () => {
    const repo = setup();
    const a = repo.findChannelByHandle('design_hsbi')!;
    const b = repo.findChannelByHandle('fashion_hsbi')!;
    const s1 = repo.upsertDiscoveredStory(story(a.id, 'm1')).story;
    const s2 = repo.upsertDiscoveredStory(story(b.id, 'm2')).story;
    expect(repo.refreshTargetHashesForAllActive(120, 25)).toBe(2);
    const h1 = repo.getStoryRecord(s1.id)!.targetConfigHash;
    const h2 = repo.getStoryRecord(s2.id)!.targetConfigHash;
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h2).toBe(h1); // hash covers preset/settings only, not the channel
  });

  it('lists pending render jobs only for active, planned stories with local media', () => {
    const repo = setup();
    const channel = repo.findChannelByHandle('design_hsbi')!;
    const a = repo.upsertDiscoveredStory(story(channel.id, 'm1')).story;
    const noMedia = repo.upsertDiscoveredStory(story(channel.id, 'm2', { localMediaPath: null })).story;
    const blocked = repo.upsertDiscoveredStory(story(channel.id, 'm3')).story;
    repo.blockStory(blocked.id);
    const running = repo.upsertDiscoveredStory(story(channel.id, 'm4')).story;
    repo.setStoryRenderState(running.id, { renderStatus: 'laeuft', renderFortschritt: 40 });

    const jobs = repo.listPendingStoryRenderJobs();
    expect(jobs.map((j) => j.id)).toEqual([a.id]);
    expect(jobs[0]).toMatchObject({ presetId: 'center_blur_qr', channelHandle: 'design_hsbi', mimeType: 'video/mp4' });
    expect(noMedia.id).not.toBe(a.id);
    expect(repo.getStoryById(running.id)).toMatchObject({ renderStatus: 'laeuft', renderFortschritt: 40 });
    repo.setStoryRenderState(running.id, { renderStatus: 'fehler', renderFehler: 'ffmpeg failed', renderFortschritt: null });
    expect(repo.getStoryById(running.id)).toMatchObject({ renderStatus: 'fehler', renderFehler: 'ffmpeg failed' });
  });

  describe('setStoryRenderState stale-job guard', () => {
    const OLD = 'a'.repeat(64);

    function replanned() {
      const repo = setup();
      const channel = repo.updateChannel(repo.findChannelByHandle('design_hsbi')!.id, { enabled: true })!;
      const created = repo.upsertDiscoveredStory(story(channel.id, 'm1')).story;
      // Job starts with OLD hash.
      expect(repo.setStoryRenderState(created.id, { renderStatus: 'laeuft', renderFortschritt: 10, expectedConfigHash: OLD }).updated).toBe(true);
      // Settings change while the job runs: story re-planned with a new target hash.
      repo.refreshTargetHashesForChannel(channel.id, { ...repo.getSettings(), imageDurationSec: 15 }, 99, 30);
      const newHash = repo.getStoryRecord(created.id)!.targetConfigHash;
      expect(newHash).not.toBe(OLD);
      expect(repo.getStoryById(created.id)).toMatchObject({ renderStatus: 'geplant' });
      expect(repo.getStoryRecord(created.id)!.renderFortschritt ?? null).toBeNull();
      return { repo, created, newHash };
    }

    it('ignores stale laeuft progress and keeps the story pending for the new hash', () => {
      const { repo, created, newHash } = replanned();
      const result = repo.setStoryRenderState(created.id, { renderStatus: 'laeuft', renderFortschritt: 80, expectedConfigHash: OLD });
      expect(result.updated).toBe(false);
      expect(result.story).toMatchObject({ id: created.id, renderStatus: 'geplant' });
      expect(repo.getStoryRecord(created.id)!.renderFortschritt ?? null).toBeNull();
      const jobs = repo.listPendingStoryRenderJobs();
      expect(jobs.map((j) => j.id)).toContain(created.id);
      expect(jobs.find((j) => j.id === created.id)!.targetConfigHash).toBe(newHash);
    });

    it('ignores stale fehler and does not overwrite renderFehler', () => {
      const { repo, created } = replanned();
      const result = repo.setStoryRenderState(created.id, { renderStatus: 'fehler', renderFehler: 'ffmpeg failed', renderFortschritt: null, expectedConfigHash: OLD });
      expect(result.updated).toBe(false);
      expect(result.story).toMatchObject({ renderStatus: 'geplant' });
      expect(result.story!.renderFehler ?? null).toBeNull();
      expect(repo.getStoryRecord(created.id)!.renderFehler ?? null).toBeNull();
      expect(repo.getStoryById(created.id)).toMatchObject({ renderStatus: 'geplant' });
      expect(repo.listPendingStoryRenderJobs().map((j) => j.id)).toContain(created.id);
    });

    it('applies updates whose expectedConfigHash matches the current target', () => {
      const { repo, created, newHash } = replanned();
      const ok = repo.setStoryRenderState(created.id, { renderStatus: 'laeuft', renderFortschritt: 5, expectedConfigHash: newHash });
      expect(ok.updated).toBe(true);
      expect(ok.story).toMatchObject({ renderStatus: 'laeuft', renderFortschritt: 5 });
      const failed = repo.setStoryRenderState(created.id, { renderStatus: 'fehler', renderFehler: 'boom', expectedConfigHash: newHash });
      expect(failed.updated).toBe(true);
      expect(failed.story).toMatchObject({ renderStatus: 'fehler', renderFehler: 'boom' });
    });

    it.each(['blocked', 'expired'] as const)('ignores guarded laeuft/fehler updates for %s stories', (status) => {
      const repo = setup();
      const channel = repo.findChannelByHandle('design_hsbi')!;
      const created = repo.upsertDiscoveredStory(story(channel.id, 'm1')).story;
      db!.prepare('UPDATE instagram_stories SET status = ? WHERE id = ?').run(status, created.id);
      const before = repo.getStoryById(created.id)!;

      const progress = repo.setStoryRenderState(created.id, { renderStatus: 'laeuft', renderFortschritt: 50, expectedConfigHash: OLD });
      expect(progress.updated).toBe(false);
      expect(progress.story).toEqual(before);
      const failure = repo.setStoryRenderState(created.id, { renderStatus: 'fehler', renderFehler: 'x', expectedConfigHash: OLD });
      expect(failure.updated).toBe(false);
      expect(repo.getStoryById(created.id)).toEqual(before);
      expect(before.renderStatus).toBe('geplant');
    });

    it('distinguishes a missing story from a guarded no-op and keeps unguarded writes working', () => {
      const repo = setup();
      expect(repo.setStoryRenderState('missing', { renderStatus: 'laeuft', expectedConfigHash: OLD })).toEqual({ updated: false, story: null });
      expect(repo.setStoryRenderState('missing', { renderStatus: 'laeuft' })).toEqual({ updated: false, story: null });
      const channel = repo.findChannelByHandle('design_hsbi')!;
      const created = repo.upsertDiscoveredStory(story(channel.id, 'm1')).story;
      const unguarded = repo.setStoryRenderState(created.id, { renderStatus: 'laeuft', renderFortschritt: 1 });
      expect(unguarded.updated).toBe(true);
      expect(unguarded.story).toMatchObject({ renderStatus: 'laeuft', renderFortschritt: 1 });
      expect(repo.setStoryRenderState(created.id, {}).updated).toBe(false);
    });
  });

  it('listPlayableStoryRenderIds filters and orders by channel then post time', () => {
    const repo = setup();
    const [digital, design, fashion, photo] = ['digital_hsbi', 'design_hsbi', 'fashion_hsbi', 'photography_hsbi']
      .map((h) => repo.findChannelByHandle(h)!);
    // Order channels explicitly: fashion first, then photo, then design; digital last.
    repo.updateChannel(fashion!.id, { enabled: true, sortOrder: 1 });
    repo.updateChannel(photo!.id, { enabled: true, sortOrder: 2 });
    repo.updateChannel(design!.id, { enabled: true, sortOrder: 3 });
    repo.updateChannel(digital!.id, { enabled: false, sortOrder: 4 });

    const late = renderedStory(repo, fashion!.id, 'f-late', { postedAt: hoursFromNow(-1) });
    const early = renderedStory(repo, fashion!.id, 'f-early', { postedAt: hoursFromNow(-5) });
    const p = renderedStory(repo, photo!.id, 'p1');
    const d = renderedStory(repo, design!.id, 'd1');
    const disabledChannel = renderedStory(repo, digital!.id, 'x-disabled');
    const blocked = renderedStory(repo, design!.id, 'd-blocked');
    repo.blockStory(blocked.id);
    const expiredStatus = renderedStory(repo, design!.id, 'd-expired');
    db!.prepare("UPDATE instagram_stories SET status = 'expired' WHERE id = ?").run(expiredStatus.id);
    const elapsed = renderedStory(repo, photo!.id, 'p-elapsed', { expiresAt: nowIso });
    const unrendered = repo.upsertDiscoveredStory(story(photo!.id, 'p-unrendered')).story;

    const ids = repo.listPlayableStoryRenderIds(nowIso);
    expect(ids).toEqual([early.activeRenderId, late.activeRenderId, p.activeRenderId, d.activeRenderId]);
    for (const excluded of [disabledChannel, blocked, expiredStatus, elapsed, unrendered]) {
      expect(ids).not.toContain(excluded.activeRenderId);
    }
  });

  it('promoteRenderedStory promotes a matching active story and bumps the revision', () => {
    const repo = setup();
    const channel = repo.findChannelByHandle('design_hsbi')!;
    const created = repo.upsertDiscoveredStory(story(channel.id, 'm1')).story;
    const before = revision();
    const outputId = buildStoryRenderId(created.id, 'a'.repeat(64));
    const result = repo.promoteRenderedStory(created.id, { outputId, configHash: 'a'.repeat(64), dauer: 24, vorschauBild: 'p.jpg' });
    expect(result.promoted).toBe(true);
    expect(result.story).toMatchObject({
      activeRenderId: outputId,
      renderStatus: 'fertig',
      renderedDauer: 24,
      vorschauBild: 'p.jpg',
    });
    expect(repo.getStoryRecord(created.id)!.renderedConfigHash).toBe('a'.repeat(64));
    expect(repo.findByActiveRenderId(outputId)?.id).toBe(created.id);
    expect(revision()).toBe(before + 1);
  });

  it('promoteRenderedStory refuses stale hashes and non-active stories without side effects', () => {
    const repo = setup();
    const channel = repo.findChannelByHandle('design_hsbi')!;
    const created = repo.upsertDiscoveredStory(story(channel.id, 'm1')).story;
    const before = revision();

    const stale = repo.promoteRenderedStory(created.id, { outputId: 'story_x_deadbeef', configHash: 'b'.repeat(64), dauer: 24, vorschauBild: 'p.jpg' });
    expect(stale.promoted).toBe(false);
    expect(stale.story).toMatchObject({ id: created.id, activeRenderId: null, renderStatus: 'geplant' });

    repo.blockStory(created.id);
    const afterBlock = revision();
    const blocked = repo.promoteRenderedStory(created.id, { outputId: 'story_x_deadbeef', configHash: 'a'.repeat(64), dauer: 24, vorschauBild: 'p.jpg' });
    expect(blocked.promoted).toBe(false);
    expect(blocked.story).toMatchObject({ status: 'blocked', activeRenderId: null, renderStatus: 'geplant' });

    expect(repo.promoteRenderedStory('missing', { outputId: 'o', configHash: 'a', dauer: 1, vorschauBild: 'p' })).toEqual({ promoted: false, story: null });
    expect(revision()).toBe(afterBlock);
    expect(afterBlock).toBe(before); // blocking a story without a render does not touch the playlist
  });

  it('block/unblock toggles status and bumps the revision when a rendered story is affected', () => {
    const repo = setup();
    const channel = repo.findChannelByHandle('design_hsbi')!;
    const rendered = renderedStory(repo, channel.id, 'm1');
    const before = revision();
    expect(repo.blockStory(rendered.id)?.status).toBe('blocked');
    expect(revision()).toBe(before + 1);
    expect(repo.unblockStory(rendered.id)?.status).toBe('active');
    expect(revision()).toBe(before + 2);
    expect(repo.blockStory('missing')).toBeNull();
  });

  it('markMissingStoriesExpired expires unseen stories and returns what must be cleaned up', () => {
    const repo = setup();
    const channel = repo.findChannelByHandle('design_hsbi')!;
    const other = repo.findChannelByHandle('digital_hsbi')!;
    const kept = renderedStory(repo, channel.id, 'keep');
    const gone = renderedStory(repo, channel.id, 'gone');
    const unrendered = repo.upsertDiscoveredStory(story(channel.id, 'gone-unrendered')).story;
    const untouched = renderedStory(repo, other.id, 'other-channel');

    const expired = repo.markMissingStoriesExpired(channel.id, ['keep'], nowIso);
    expect(expired.map((e) => e.id).sort()).toEqual([gone.id, unrendered.id].sort());
    const goneInfo = expired.find((e) => e.id === gone.id)!;
    expect(goneInfo).toMatchObject({
      localMediaPath: `/data/instagram/${channel.id}/gone.mp4`,
      hadActiveRender: true,
      activeRenderId: gone.activeRenderId,
      vorschauBild: gone.vorschauBild,
    });
    expect(expired.find((e) => e.id === unrendered.id)).toMatchObject({ hadActiveRender: false });
    expect(repo.getStoryById(gone.id)?.status).toBe('expired');
    expect(repo.getStoryById(kept.id)?.status).toBe('active');
    expect(repo.getStoryById(untouched.id)?.status).toBe('active');
    // A blocked story keeps its decision while Instagram (or the other provider) does not list it.
    const blocked = repo.upsertDiscoveredStory(story(channel.id, 'blocked')).story;
    repo.blockStory(blocked.id);
    expect(repo.markMissingStoriesExpired(channel.id, ['keep'], nowIso)).toEqual([]);
    expect(repo.getStoryById(blocked.id)?.status).toBe('blocked');
    // Idempotent: already expired stories are not reported again.
    expect(repo.markMissingStoriesExpired(channel.id, ['keep'], nowIso)).toEqual([]);
    // An empty seen list expires everything still active for the channel.
    expect(repo.markMissingStoriesExpired(channel.id, [], nowIso).map((e) => e.id)).toEqual([kept.id]);
  });

  it('expireElapsedStories expires by time and reports hadActiveRender', () => {
    const repo = setup();
    const channel = repo.findChannelByHandle('design_hsbi')!;
    const old = renderedStory(repo, channel.id, 'old', { expiresAt: hoursFromNow(-1) });
    const oldBlocked = repo.upsertDiscoveredStory(story(channel.id, 'old2', { expiresAt: hoursFromNow(-2) })).story;
    repo.blockStory(oldBlocked.id);
    const fresh = renderedStory(repo, channel.id, 'fresh');

    const expired = repo.expireElapsedStories(nowIso);
    expect(expired.map((e) => e.id).sort()).toEqual([old.id, oldBlocked.id].sort());
    expect(expired.find((e) => e.id === old.id)).toMatchObject({ hadActiveRender: true, localMediaPath: expect.any(String) });
    expect(expired.find((e) => e.id === oldBlocked.id)).toMatchObject({ hadActiveRender: false });
    expect(repo.getStoryById(fresh.id)?.status).toBe('active');
    expect(repo.expireElapsedStories(nowIso)).toEqual([]);
  });

  it('listStories hides expired stories unless requested and bumpPlaylistRevision increments', () => {
    const repo = setup();
    const channel = repo.findChannelByHandle('design_hsbi')!;
    const a = repo.upsertDiscoveredStory(story(channel.id, 'm1')).story;
    const b = repo.upsertDiscoveredStory(story(channel.id, 'm2')).story;
    repo.markMissingStoriesExpired(channel.id, ['m1'], nowIso);
    expect(repo.listActiveStoriesForChannel(channel.id).map((s) => s.id)).toEqual([a.id]);
    expect(repo.listStories().map((s) => s.id)).toEqual([a.id]);
    expect(repo.listStories(true).map((s) => s.id).sort()).toEqual([a.id, b.id].sort());
    const before = revision();
    expect(repo.bumpPlaylistRevision()).toBe(before + 1);
    expect(revision()).toBe(before + 1);
  });
});
