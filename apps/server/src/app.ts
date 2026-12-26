import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type Database from 'better-sqlite3';
import { openDatabase } from './db/schema.js';
import { EventBus } from './events/eventBus.js';
import { BeitraegeRepo } from './db/beitraegeRepo.js';
import { QueueRepo } from './db/queueRepo.js';
import { EinstellungenRepo } from './db/einstellungenRepo.js';
import { PlayerStatusRepo } from './db/playerStatusRepo.js';
import { SessionRepo } from './db/sessionRepo.js';
import { InstagramRepo } from './db/instagramRepo.js';
import { MediaStorage } from './media/storage.js';
import { VideoPreviewService } from './media/videoPreview.js';
import { runCleanup } from './media/cleanupService.js';
import type { InstagramServerConfig, TrustProxy } from './config.js';
import { MetaInstagramProvider, type InstagramStoryProvider } from './instagram/provider.js';
import { DummySessionInstagramProvider, type DummySessionProvider } from './instagram/dummySessionProvider.js';
import { InstagramSyncService } from './instagram/syncService.js';
import { TokenCrypto } from './instagram/tokenCrypto.js';
import { TokenRefreshService } from './instagram/tokenRefreshService.js';
import { registerAdminAuth } from './routes/adminAuth.js';
import { registerPublicBeitraege } from './routes/publicBeitraege.js';
import { createFfprobeProber, type MediaProber } from './media/probe.js';
import { registerTusUploads } from './media/tusPlugin.js';
import { registerAdminBeitraege } from './routes/adminBeitraege.js';
import { registerAdminQueue } from './routes/adminQueue.js';
import { registerAdminEinstellungen } from './routes/adminEinstellungen.js';
import { registerAdminInstagram } from './routes/adminInstagram.js';
import { registerDeviceRoutes } from './routes/device.js';

export interface BuildAppOptions {
  dataDir: string;
  dbPath: string;
  adminPassword: string;
  deviceToken: string;
  staticDir?: string;
  now?: () => Date;
  logger?: boolean;
  mediaProber?: MediaProber;
  /** Instagram key and optional Meta app; `null`/absent disables both providers. */
  instagram?: InstagramServerConfig | null;
  instagramProvider?: InstagramStoryProvider;
  /** Dummy-account provider of the session mode (default: Instagram's web API). */
  instagramDummyProvider?: DummySessionProvider;
  /** Pause in ms between two channels in session mode (default: random 1.5–3 s). */
  instagramSessionDelayMs?: () => number;
  /** Start the background story sync and token refresh timers (default `false`, keeps tests deterministic). */
  enableInstagramSchedulers?: boolean;
  /** Root directory for archived contribution exports (`null`/absent disables export). */
  archiveRoot?: string | null;
  /** Optional Filebrowser re-index webhook URL called after archive export. */
  filebrowserIndexUrl?: string | null;
  /** Optional Bearer token for the Filebrowser re-index webhook. */
  filebrowserIndexToken?: string | null;
  /** Start the hourly cleanup maintenance timer (default `false`, keeps tests deterministic). */
  enableMaintenanceSchedulers?: boolean;
  /** Proxies whose `X-Forwarded-*` headers are believed (default `false`: the socket address is the client IP). */
  trustProxy?: TrustProxy;
}

/** Pending OAuth `state` values: state → channel, hashed admin session and expiry (epoch ms). */
export type InstagramOAuthStates = Map<string, { channelId: string; sessionHash: string; expiresAt: number }>;

const SCHEDULER_TICK_MS = 60_000;
const TOKEN_REFRESH_INTERVAL_MS = 6 * 3_600_000;
const MAINTENANCE_INTERVAL_MS = 3_600_000;

export interface AppContext {
  db: Database.Database;
  events: EventBus;
  beitraege: BeitraegeRepo;
  queue: QueueRepo;
  einstellungen: EinstellungenRepo;
  playerStatus: PlayerStatusRepo;
  sessions: SessionRepo;
  storage: MediaStorage;
  videoPreviews: VideoPreviewService;
  now: () => Date;
  mediaProber: MediaProber;
  instagram: InstagramRepo;
  instagramSync: InstagramSyncService;
  instagramTokenRefresh: TokenRefreshService;
  instagramConfig: InstagramServerConfig | null;
  instagramProvider: InstagramStoryProvider;
  instagramDummyProvider: DummySessionProvider;
  instagramTokenCrypto: TokenCrypto | null;
  instagramOAuthStates: InstagramOAuthStates;
  archiveRoot: string | null;
  filebrowserIndexUrl: string | null;
  filebrowserIndexToken: string | null;
  log?: (message: string) => void;
}

export type ServerApp = FastifyInstance & { ctx: AppContext };

export async function buildApp(options: BuildAppOptions): Promise<ServerApp> {
  if (options.dbPath !== ':memory:') mkdirSync(dirname(options.dbPath), { recursive: true });
  const db = openDatabase(options.dbPath, options.adminPassword);
  try {
    const now = options.now ?? (() => new Date());
    const instagramConfig = options.instagram ?? null;
    const instagramTokenCrypto = instagramConfig ? new TokenCrypto(instagramConfig.encryptionKey) : null;
    const instagramProvider = options.instagramProvider ?? new MetaInstagramProvider({ configId: instagramConfig?.meta?.configId });
    const instagramDummyProvider = options.instagramDummyProvider ?? new DummySessionInstagramProvider();
    const metaConfigured = Boolean(instagramConfig?.meta);
    const instagram = new InstagramRepo(db, now);
    const storage = new MediaStorage(options.dataDir);
    const einstellungen = new EinstellungenRepo(db);
    const mediaProber = options.mediaProber ?? createFfprobeProber();
    // Without configuration no channel can be connected, so the services never decrypt anything;
    // a throw-away key keeps their dependency non-null.
    const serviceCrypto = instagramTokenCrypto ?? new TokenCrypto(randomBytes(32));
    const log = (message: string): void => { app.log.warn(message); };
    const videoPreviews = new VideoPreviewService({ storage, log });
    const ctx: AppContext = {
      db,
      events: new EventBus(),
      beitraege: new BeitraegeRepo(db, now),
      queue: new QueueRepo(db),
      einstellungen,
      playerStatus: new PlayerStatusRepo(db, now),
      sessions: new SessionRepo(db, () => now().getTime()),
      storage,
      videoPreviews,
      now,
      mediaProber,
      instagram,
      instagramSync: new InstagramSyncService({
        instagram,
        einstellungen,
        provider: instagramProvider,
        metaConfigured,
        dummyProvider: instagramDummyProvider,
        sessionDelayMs: options.instagramSessionDelayMs,
        crypto: serviceCrypto,
        storage,
        prober: mediaProber,
        now,
        log,
      }),
      instagramTokenRefresh: new TokenRefreshService({ instagram, provider: instagramProvider, metaConfigured, crypto: serviceCrypto, now, log }),
      instagramConfig,
      instagramProvider,
      instagramDummyProvider,
      instagramTokenCrypto,
      instagramOAuthStates: new Map(),
      archiveRoot: options.archiveRoot ?? null,
      filebrowserIndexUrl: options.filebrowserIndexUrl ?? null,
      filebrowserIndexToken: options.filebrowserIndexToken ?? null,
      log,
    };
    const app = Fastify({ logger: options.logger ?? false, trustProxy: options.trustProxy ?? false }) as unknown as ServerApp;
    app.decorate('ctx', ctx);
    app.register(cookie);
    const stopSchedulers: Array<() => void> = [];
    // Fastify closes the HTTP server before user `onClose` hooks run, so open SSE streams must end earlier.
    app.addHook('preClose', async () => { ctx.events.closeAll(); });
    app.addHook('onClose', async () => {
      ctx.events.closeAll();
      for (const stop of stopSchedulers) stop();
      videoPreviews.shutdown();
      db.close();
    });
    app.get('/api/health', async () => ({ ok: true }));
    registerAdminAuth(app, ctx);
    registerPublicBeitraege(app, ctx);
    registerAdminBeitraege(app, ctx);
    registerAdminQueue(app, ctx);
    registerAdminEinstellungen(app, ctx);
    registerAdminInstagram(app, ctx);
    registerDeviceRoutes(app, ctx, options.deviceToken);
    registerTusUploads(app, ctx, ctx.mediaProber);
    if (options.staticDir) registerSpa(app, options.staticDir);
    // Started last so a failing setup step above never leaves a timer behind. Without Instagram configuration
    // (no real token key) a sync would misreport stored tokens as undecryptable, so nothing is scheduled then.
    if (options.enableInstagramSchedulers === true && instagramTokenCrypto) stopSchedulers.push(startInstagramSchedulers(app, ctx));
    if (options.enableMaintenanceSchedulers === true) stopSchedulers.push(startMaintenanceScheduler(app, ctx));
    return app;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * One 60 s tick drives both jobs: story sync whenever `pollIntervalMinutes` (read live, so admin changes
 * apply without restart) have elapsed, and token refresh every 6 h. Failures are logged and never escape.
 */
function startInstagramSchedulers(app: FastifyInstance, ctx: AppContext): () => void {
  let lastSyncMs: number | null = null;
  let lastRefreshMs: number | null = null;
  let running = false;
  let stopped = false;

  const guarded = async (label: string, job: () => Promise<unknown>): Promise<void> => {
    try {
      await job();
    } catch (error) {
      // Details are sanitized by the services; here only the failure class is logged to avoid leaking secrets.
      app.log.warn(`Instagram ${label} fehlgeschlagen (${error instanceof Error ? error.name : 'Fehler'}).`);
    }
  };

  const tick = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      const nowMs = ctx.now().getTime();
      const pollMs = ctx.instagram.getSettings().pollIntervalMinutes * 60_000;
      if (lastSyncMs === null || nowMs - lastSyncMs >= pollMs) {
        lastSyncMs = nowMs;
        await guarded('Sync', async () => {
          const summary = await ctx.instagramSync.syncAll();
          if (summary.failed > 0 || summary.channels.some((c) => c.newStories > 0 || c.expiredStories > 0)) {
            ctx.events.emitAdmin('instagram');
          }
        });
      }
      if (!stopped && (lastRefreshMs === null || nowMs - lastRefreshMs >= TOKEN_REFRESH_INTERVAL_MS)) {
        lastRefreshMs = nowMs;
        await guarded('Token-Erneuerung', async () => {
          // A permanent refresh error is recorded on the channel too, so it counts as an update.
          const { refreshed, errors } = await ctx.instagramTokenRefresh.refreshDueTokens();
          if (refreshed > 0 || errors > 0) ctx.events.emitAdmin('instagram');
        });
      }
    } catch (error) {
      // e.g. database already closed during shutdown
      app.log.warn(`Instagram-Scheduler übersprungen (${error instanceof Error ? error.name : 'Fehler'}).`);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => { void tick(); }, SCHEDULER_TICK_MS);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/** Run storage cleanup once an hour independently of Instagram configuration. */
function startMaintenanceScheduler(app: FastifyInstance, ctx: AppContext): () => void {
  let running = false;
  let stopped = false;

  const tick = (): void => {
    if (running || stopped) return;
    running = true;
    try {
      const result = runCleanup(ctx);
      if (result.deletedDrafts + result.cleanedRejectedAssets + result.deletedStaleUploads > 0) {
        ctx.events.emitAdmin('dashboard');
      }
    } catch (error) {
      app.log.warn(`Wartungs-Cleanup fehlgeschlagen (${error instanceof Error ? error.name : 'Fehler'}).`);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(tick, MAINTENANCE_INTERVAL_MS);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/** Serve the built web app and fall back to index.html for client-side routes. */
function registerSpa(app: FastifyInstance, staticDir: string): void {
  app.register(fastifyStatic, { root: resolve(staticDir) });
  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split('?')[0];
    const isApi = path === '/api' || path.startsWith('/api/');
    if (!isApi && (request.method === 'GET' || request.method === 'HEAD')) {
      return reply.code(200).type('text/html; charset=utf-8').sendFile('index.html');
    }
    return reply.code(404).send({ error: 'Nicht gefunden.' });
  });
}
