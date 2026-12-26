import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join, parse as parsePath } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  STORY_PRESETS,
  getStoryPreset,
  normalizeInstagramHandle,
  validateStoryPresetConfig,
  type AdminInstagramOverviewResponse,
  type InstagramDummySessionInfo,
  type InstagramSessionResponse,
  type InstagramSettings,
  type InstagramStory,
  type StoryPresetConfig,
  type StoryPresetId,
} from '@videowand/shared';
import type { AppContext } from '../app.js';
import { ADMIN_COOKIE_NAME, requireAdmin } from '../auth/guards.js';
import type { UpdateChannelPatch } from '../db/instagramRepo.js';
import { DummySessionError, parseDummySessionInput, sessionSecrets, type DummySessionCredentials } from '../instagram/dummySessionProvider.js';
import { sanitizeSecrets } from '../instagram/provider.js';
import { pruneLiveVideos } from '../media/liveVideos.js';

const OAUTH_STATE_TTL_MS = 10 * 60_000;
const OAUTH_STATE_MAX_ENTRIES = 100;
const CALLBACK_PATH = '/api/admin/instagram/oauth/callback';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const sha256 = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();
const oauthResult = (outcome: 'ok' | string): string =>
  outcome === 'ok' ? '/admin?tab=instagram&oauth=ok' : `/admin?tab=instagram&oauth=error&reason=${outcome}`;

export function registerAdminInstagram(app: FastifyInstance, ctx: AppContext): void {
  const preHandler = requireAdmin(ctx.sessions);
  const { instagram, storage } = ctx;

  const metaConfigured = Boolean(ctx.instagramConfig?.meta);
  const sessionConfigured = ctx.instagramTokenCrypto !== null;
  const META_MISSING = 'Die Meta API ist auf dem Server nicht konfiguriert (IG_APP_ID, IG_APP_SECRET, IG_TOKEN_ENCRYPTION_KEY, PUBLIC_BASE_URL).';
  const SESSION_MISSING = 'Der Dummy-Account-Modus ist auf dem Server nicht konfiguriert (IG_TOKEN_ENCRYPTION_KEY).';

  const notConfigured = (reply: FastifyReply, error = META_MISSING) => reply.code(503).send({ error });

  const quietly = (action: () => void): void => {
    try { action(); } catch { /* best effort: leftovers are removed by the expiry sweep or are harmless */ }
  };

  /** Playlist-relevant: the channel is enabled and has at least one rendered story that is still on the wall. */
  const hasVisibleStories = (channelId: string): boolean => {
    const nowMs = ctx.now().getTime();
    return instagram.listActiveStoriesForChannel(channelId).some((story) => story.activeRenderId !== null && Date.parse(story.expiresAt) > nowMs);
  };

  const removePreviews = (story: InstagramStory): void => {
    const ids = new Set<string>([`story_${story.id}`]);
    if (story.activeRenderId) ids.add(story.activeRenderId);
    if (story.vorschauBild) ids.add(parsePath(story.vorschauBild).name);
    for (const id of ids) {
      quietly(() => {
        const preview = storage.findPreview(id);
        if (preview) storage.deleteFile(preview.path);
      });
    }
    // Previews of earlier renders (other config hash) of the same story.
    quietly(() => {
      for (const name of readdirSync(storage.previewsDir)) {
        if (name.startsWith(`story_${story.id}_`)) storage.deleteFile(join(storage.previewsDir, name));
      }
    });
  };

  const dropPendingStates = (channelId: string): void => {
    for (const [state, entry] of ctx.instagramOAuthStates) {
      if (entry.channelId === channelId) ctx.instagramOAuthStates.delete(state);
    }
  };

  /** Re-plan the channel's non-expired stories after a preset change; the old render keeps playing until replaced. */
  const replanChannel = (channelId: string): void => {
    const global = ctx.einstellungen.get();
    instagram.refreshTargetHashesForChannel(channelId, instagram.getSettings(), global.bezelPx, global.fps);
  };

  // ------------------------------------------------------------------ overview

  app.get('/api/admin/instagram', { preHandler }, async (): Promise<AdminInstagramOverviewResponse> => ({
    configured: metaConfigured || sessionConfigured,
    metaConfigured,
    sessionConfigured,
    dummySession: instagram.getDummySessionRecord().info,
    presets: [...STORY_PRESETS],
    channels: instagram.listChannels(),
    settings: instagram.getSettings(),
    stories: instagram.listStories(false),
  }));

  // ------------------------------------------------------------------ channels

  app.post('/api/admin/instagram/channels', { preHandler }, async (request, reply) => {
    const body = isRecord(request.body) ? request.body : {};
    const bad = (error: string) => reply.code(400).send({ error });
    const handle = typeof body.handle === 'string' ? normalizeInstagramHandle(body.handle) : null;
    if (!handle) return bad('Ungültiger Instagram-Handle (erlaubt: Buchstaben, Ziffern, Punkt, Unterstrich, max. 30 Zeichen).');
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') return bad('enabled muss true oder false sein.');
    const presetId = body.presetId ?? 'center_blur_qr';
    if (typeof presetId !== 'string' || !getStoryPreset(presetId)) return bad('Unbekannte Darstellungsvariante (presetId).');
    const config = validateStoryPresetConfig(presetId as StoryPresetId, body.presetConfig);
    if (!config.ok) return bad(config.error);
    if (instagram.findChannelByHandle(handle)) return reply.code(409).send({ error: `Der Kanal @${handle} existiert bereits.` });
    const channel = instagram.createChannel({ handle, presetId: presetId as StoryPresetId, presetConfig: config.value, enabled: body.enabled === true });
    ctx.events.emitAdmin('instagram');
    return reply.code(201).send({ channel });
  });

  app.patch('/api/admin/instagram/channels/:id', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const channel = instagram.findChannelById(id);
    if (!channel) return reply.code(404).send({ error: 'Kanal nicht gefunden.' });
    const body = isRecord(request.body) ? request.body : {};
    const bad = (error: string) => reply.code(400).send({ error });
    const patch: UpdateChannelPatch = {};
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return bad('enabled muss true oder false sein.');
      patch.enabled = body.enabled;
    }
    if (body.sortOrder !== undefined) {
      if (!isInt(body.sortOrder, 0, 10_000)) return bad('sortOrder muss eine ganze Zahl von 0 bis 10000 sein.');
      patch.sortOrder = body.sortOrder;
    }
    if (body.presetId !== undefined || body.presetConfig !== undefined) {
      const presetId = body.presetId ?? channel.presetId;
      if (typeof presetId !== 'string' || !getStoryPreset(presetId)) return bad('Unbekannte Darstellungsvariante (presetId).');
      // Switching preset without a config falls back to that preset's defaults, never to the old preset's options.
      // Within the same preset a partial presetConfig is merged over the stored one (PATCH semantics).
      const samePreset = presetId === channel.presetId;
      const raw = body.presetConfig === undefined
        ? (samePreset ? channel.presetConfig : undefined)
        : samePreset && isRecord(body.presetConfig) ? { ...channel.presetConfig, ...body.presetConfig } : body.presetConfig;
      const config = validateStoryPresetConfig(presetId as StoryPresetId, raw);
      if (!config.ok) return bad(config.error);
      patch.presetId = presetId as StoryPresetId;
      patch.presetConfig = config.value as StoryPresetConfig;
    }

    // Enabling/disabling and re-ordering both change which stories the playlist contains or in what order.
    const playlistAffected = (patch.enabled !== undefined && patch.enabled !== channel.enabled)
      || (channel.enabled && patch.sortOrder !== undefined && patch.sortOrder !== channel.sortOrder);
    const visibilityChanged = playlistAffected && hasVisibleStories(id);
    const updated = instagram.updateChannel(id, patch)!;
    if (patch.presetId !== undefined) replanChannel(id);
    if (visibilityChanged) instagram.bumpPlaylistRevision();
    pruneLiveVideos(ctx);
    ctx.events.emitAdmin('instagram');
    return { channel: updated };
  });

  app.delete('/api/admin/instagram/channels/:id', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const channel = instagram.findChannelById(id);
    if (!channel) return reply.code(404).send({ error: 'Kanal nicht gefunden.' });
    const stories = instagram.listStories(true).filter((story) => story.channelId === id);
    const visible = channel.enabled && hasVisibleStories(id);
    instagram.deleteChannel(id); // stories are removed by the foreign-key cascade
    dropPendingStates(id);
    for (const story of stories) removePreviews(story);
    quietly(() => storage.removeChannelInstagramDir(id));
    if (visible) instagram.bumpPlaylistRevision();
    pruneLiveVideos(ctx);
    ctx.events.emitAdmin('instagram');
    return { ok: true };
  });

  app.post('/api/admin/instagram/channels/:id/disconnect', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const channel = instagram.findChannelById(id);
    if (!channel) return reply.code(404).send({ error: 'Kanal nicht gefunden.' });
    const visible = channel.enabled && hasVisibleStories(id);
    instagram.disconnectChannel(id);
    const updated = instagram.updateChannel(id, { enabled: false })!;
    dropPendingStates(id);
    if (visible) instagram.bumpPlaylistRevision();
    pruneLiveVideos(ctx);
    ctx.events.emitAdmin('instagram');
    return { channel: updated };
  });

  // --------------------------------------------------------------------- OAuth

  app.get('/api/admin/instagram/channels/:id/oauth/start', { preHandler }, async (request, reply) => {
    const config = ctx.instagramConfig?.meta;
    if (!config) return notConfigured(reply);
    const { id } = request.params as { id: string };
    const channel = instagram.findChannelById(id);
    if (!channel) return reply.code(404).send({ error: 'Kanal nicht gefunden.' });

    const nowMs = ctx.now().getTime();
    const states = ctx.instagramOAuthStates;
    for (const [pending, entry] of states) if (entry.expiresAt <= nowMs) states.delete(pending);
    // Maps iterate in insertion order, so the oldest pending logins are evicted first.
    while (states.size >= OAUTH_STATE_MAX_ENTRIES) states.delete(states.keys().next().value!);

    const state = randomBytes(32).toString('base64url');
    const sessionHash = sha256(request.cookies[ADMIN_COOKIE_NAME] ?? '').toString('hex');
    states.set(state, { channelId: id, sessionHash, expiresAt: nowMs + OAUTH_STATE_TTL_MS });

    const redirectUri = `${config.publicBaseUrl.replace(/\/+$/, '')}${CALLBACK_PATH}`;
    const url = ctx.instagramProvider.buildAuthorizeUrl({ clientId: config.appId, redirectUri, state });
    return reply.header('Cache-Control', 'no-store').redirect(url);
  });

  app.get(CALLBACK_PATH, { preHandler }, async (request, reply) => {
    const finish = (outcome: string) => reply.header('Cache-Control', 'no-store').redirect(oauthResult(outcome));
    const query = isRecord(request.query) ? request.query : {};

    // The state is single-use: it is removed from the store before anything else is checked.
    const state = typeof query.state === 'string' ? query.state : '';
    const entry = ctx.instagramOAuthStates.get(state);
    ctx.instagramOAuthStates.delete(state);
    if (!entry || entry.expiresAt <= ctx.now().getTime()) return finish('invalid_state');
    const sessionHash = sha256(request.cookies[ADMIN_COOKIE_NAME] ?? '');
    const expectedHash = Buffer.from(entry.sessionHash, 'hex');
    if (expectedHash.length !== sessionHash.length || !timingSafeEqual(expectedHash, sessionHash)) return finish('invalid_state');

    if (typeof query.error === 'string') return finish('access_denied');
    const code = typeof query.code === 'string' ? query.code : '';
    if (!code) return finish('missing_code');
    const config = ctx.instagramConfig?.meta;
    const crypto = ctx.instagramTokenCrypto;
    if (!config || !crypto) return finish('not_configured');
    const channel = instagram.findChannelById(entry.channelId);
    if (!channel) return finish('channel_not_found');

    try {
      const redirectUri = `${config.publicBaseUrl.replace(/\/+$/, '')}${CALLBACK_PATH}`;
      const result = await ctx.instagramProvider.exchangeCodeForLongLivedToken({
        clientId: config.appId,
        clientSecret: config.appSecret,
        redirectUri,
        code,
        expectedHandle: channel.handle,
      });
      // The login must belong to the channel it was started for; otherwise the wrong account would feed the wall.
      if (normalizeInstagramHandle(result.username) !== channel.handle) return finish('handle_mismatch');
      const nowMs = ctx.now().getTime();
      instagram.setChannelToken(channel.id, {
        igUserId: result.igUserId,
        accessTokenEnc: crypto.encrypt(result.accessToken),
        tokenExpiresAt: new Date(nowMs + result.expiresInSec * 1000).toISOString(),
        tokenRefreshedAt: new Date(nowMs).toISOString(),
      });
    } catch (error) {
      // Only the error class is logged: provider messages may echo request parameters.
      app.log.warn(`Instagram-OAuth fehlgeschlagen (${error instanceof Error ? error.name : 'Fehler'}).`);
      return finish('oauth_failed');
    }
    if (channel.enabled && instagram.getSettings().providerMode === 'meta') {
      // The first sync outlives this redirect; notify again once its stories are there.
      void ctx.instagramSync.syncChannel(channel.id, { force: true })
        .then(() => ctx.events.emitAdmin('instagram'))
        .catch(() => undefined);
    }
    ctx.events.emitAdmin('instagram');
    return finish('ok');
  });

  // ------------------------------------------------------------- dummy session

  /**
   * Ask Instagram whether the stored session works and persist the outcome. An inconclusive answer (rate limit,
   * outage) never lifts a halt: `expired`/`checkpoint` stay until Instagram accepts the session or it is replaced.
   */
  const verifyDummySession = async (sessionEnc: string, creds: DummySessionCredentials): Promise<InstagramDummySessionInfo> => {
    let outcome: Parameters<typeof instagram.updateDummySessionStatus>[0];
    try {
      const { username } = await ctx.instagramDummyProvider.verifySession(creds);
      outcome = { status: 'connected', ...(username ? { username } : {}) };
    } catch (error) {
      const message = sanitizeSecrets(error instanceof Error ? error.message : String(error), sessionSecrets(creds)).slice(0, 500);
      const { status } = instagram.getDummySessionRecord().info;
      const kind = error instanceof DummySessionError ? error.kind : 'transient';
      const rejected = kind === 'expired' || kind === 'checkpoint';
      outcome = { status: rejected ? kind : status === 'expired' || status === 'checkpoint' ? status : 'error', error: message };
    }
    const current = instagram.getDummySessionRecord();
    // Replaced or deleted while Instagram was answering: the outcome belongs to the old cookie.
    if (current.sessionEnc !== sessionEnc) return current.info;
    if (outcome.status === 'connected') ctx.instagramSync.resetSessionBackoff();
    return instagram.updateDummySessionStatus(outcome);
  };

  app.put('/api/admin/instagram/session', { preHandler }, async (request, reply): Promise<InstagramSessionResponse> => {
    const crypto = ctx.instagramTokenCrypto;
    if (!crypto) return notConfigured(reply, SESSION_MISSING);
    const body = isRecord(request.body) ? request.body : {};
    const parsed = parseDummySessionInput(typeof body.cookie === 'string' ? body.cookie : '');
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });

    // Saved before it is verified, so a throttled verification can be repeated without pasting the cookie again.
    const sessionEnc = crypto.encrypt(JSON.stringify(parsed.credentials));
    instagram.saveDummySession({ sessionEnc, status: 'error', error: 'Die Session wurde noch nicht geprüft.' });
    ctx.instagramSync.resetSessionBackoff();
    const dummySession = await verifyDummySession(sessionEnc, parsed.credentials);
    ctx.events.emitAdmin('instagram');
    return { dummySession };
  });

  app.post('/api/admin/instagram/session/test', { preHandler }, async (_request, reply): Promise<InstagramSessionResponse> => {
    const crypto = ctx.instagramTokenCrypto;
    if (!crypto) return notConfigured(reply, SESSION_MISSING);
    const { sessionEnc } = instagram.getDummySessionRecord();
    if (!sessionEnc) return reply.code(409).send({ error: 'Es ist keine Session gespeichert.' });
    let creds: DummySessionCredentials;
    try {
      creds = JSON.parse(crypto.decrypt(sessionEnc)) as DummySessionCredentials;
    } catch {
      const error = 'Die gespeicherte Session konnte nicht entschlüsselt werden. Bitte den Session-Cookie neu speichern.';
      return { dummySession: instagram.updateDummySessionStatus({ status: 'error', error }) };
    }
    const dummySession = await verifyDummySession(sessionEnc, creds);
    ctx.events.emitAdmin('instagram');
    return { dummySession };
  });

  app.delete('/api/admin/instagram/session', { preHandler }, async (): Promise<InstagramSessionResponse> => {
    const dummySession = instagram.clearDummySession();
    ctx.instagramSync.resetSessionBackoff();
    ctx.events.emitAdmin('instagram');
    return { dummySession };
  });

  // ---------------------------------------------------------------------- sync

  app.post('/api/admin/instagram/sync', { preHandler }, async (_request, reply) => {
    // Without a real key the sync service only holds a throw-away key and would misreport stored tokens.
    const sessionMode = instagram.getSettings().providerMode === 'session';
    if (sessionMode ? !sessionConfigured : !metaConfigured) return notConfigured(reply, sessionMode ? SESSION_MISSING : META_MISSING);
    const summary = await ctx.instagramSync.syncAll({ force: true });
    ctx.events.emitAdmin('instagram');
    return summary;
  });

  // ------------------------------------------------------------------ settings

  app.patch('/api/admin/instagram/settings', { preHandler }, async (request, reply) => {
    const body = isRecord(request.body) ? request.body : {};
    const bad = (error: string) => reply.code(400).send({ error });
    const patch: Partial<InstagramSettings> = {};
    const ranges: Array<[keyof Omit<InstagramSettings, 'musicFallbackAsImage' | 'providerMode'>, number, number, string]> = [
      ['pollIntervalMinutes', 1, 60, 'Abruf-Intervall muss eine ganze Zahl von 1–60 Minuten sein.'],
      ['minVideoDurationSec', 5, 120, 'Mindestdauer für Video-Stories muss eine ganze Zahl von 5–120 Sekunden sein.'],
      ['imageDurationSec', 5, 60, 'Dauer für Foto-Stories muss eine ganze Zahl von 5–60 Sekunden sein.'],
      ['insertEveryNBeitraege', 1, 20, 'Häufigkeit muss eine ganze Zahl von 1–20 sein.'],
      ['storiesPerSlot', 0, 10, 'Stories pro Einschub muss eine ganze Zahl von 0–10 sein (0 = alle).'],
    ];
    for (const [key, min, max, message] of ranges) {
      if (body[key] === undefined) continue;
      if (!isInt(body[key], min, max)) return bad(message);
      patch[key] = body[key];
    }
    if (body.musicFallbackAsImage !== undefined) {
      if (typeof body.musicFallbackAsImage !== 'boolean') return bad('musicFallbackAsImage muss true oder false sein.');
      patch.musicFallbackAsImage = body.musicFallbackAsImage;
    }
    if (body.providerMode !== undefined) {
      if (body.providerMode !== 'meta' && body.providerMode !== 'session') return bad("providerMode muss 'meta' oder 'session' sein.");
      if (body.providerMode === 'meta' && !metaConfigured) return bad(META_MISSING);
      if (body.providerMode === 'session' && !sessionConfigured) return bad(SESSION_MISSING);
      patch.providerMode = body.providerMode;
    }

    const before = instagram.getSettings();
    const settings = instagram.updateSettings(patch);
    if (settings.minVideoDurationSec !== before.minVideoDurationSec || settings.imageDurationSec !== before.imageDurationSec) {
      const global = ctx.einstellungen.get();
      instagram.refreshTargetHashesForAllActive(global.bezelPx, global.fps);
    }
    if (settings.insertEveryNBeitraege !== before.insertEveryNBeitraege || settings.storiesPerSlot !== before.storiesPerSlot) {
      instagram.bumpPlaylistRevision();
    }
    ctx.events.emitAdmin('instagram');
    return { settings };
  });

  // ------------------------------------------------------------------- stories

  app.post('/api/admin/instagram/stories/:id/block', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const story = instagram.getStoryById(id);
    if (!story) return reply.code(404).send({ error: 'Story nicht gefunden.' });
    if (story.status === 'expired') return reply.code(409).send({ error: 'Die Story ist bereits abgelaufen.' });
    const blocked = instagram.blockStory(id);
    pruneLiveVideos(ctx);
    ctx.events.emitAdmin('instagram');
    return { story: blocked };
  });

  app.post('/api/admin/instagram/stories/:id/unblock', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const story = instagram.getStoryById(id);
    if (!story) return reply.code(404).send({ error: 'Story nicht gefunden.' });
    if (story.status === 'expired' || Date.parse(story.expiresAt) <= ctx.now().getTime()) {
      return reply.code(409).send({ error: 'Die Story ist abgelaufen und kann nicht wieder eingeblendet werden.' });
    }
    const unblocked = instagram.unblockStory(id);
    ctx.events.emitAdmin('instagram');
    return { story: unblocked };
  });

  app.get('/api/admin/instagram/stories/:id/preview', { preHandler }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const notFound = () => reply.code(404).send({ error: 'Kein Vorschaubild vorhanden.' });
    const story = instagram.getStoryById(id);
    if (!story) return notFound();
    let preview: ReturnType<typeof storage.readPreview> = null;
    try {
      preview = storage.readPreview(`story_${story.id}`) ?? (story.activeRenderId ? storage.readPreview(story.activeRenderId) : null);
    } catch {
      return notFound();
    }
    if (!preview) return notFound();
    return reply.header('Cache-Control', 'no-store').type(preview.mimeType).send(preview.data);
  });
}
