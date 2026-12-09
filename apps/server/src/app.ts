import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type Database from 'better-sqlite3';
import { openDatabase } from './db/schema.js';
import { BeitraegeRepo } from './db/beitraegeRepo.js';
import { QueueRepo } from './db/queueRepo.js';
import { EinstellungenRepo } from './db/einstellungenRepo.js';
import { PlayerStatusRepo } from './db/playerStatusRepo.js';
import { SessionRepo } from './db/sessionRepo.js';
import { MediaStorage } from './media/storage.js';
import { registerAdminAuth } from './routes/adminAuth.js';
import { registerPublicBeitraege } from './routes/publicBeitraege.js';
import { createFfprobeProber, type MediaProber } from './media/probe.js';
import { registerTusUploads } from './media/tusPlugin.js';
import { registerAdminBeitraege } from './routes/adminBeitraege.js';
import { registerAdminQueue } from './routes/adminQueue.js';
import { registerAdminEinstellungen } from './routes/adminEinstellungen.js';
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
}

export interface AppContext {
  db: Database.Database;
  beitraege: BeitraegeRepo;
  queue: QueueRepo;
  einstellungen: EinstellungenRepo;
  playerStatus: PlayerStatusRepo;
  sessions: SessionRepo;
  storage: MediaStorage;
  now: () => Date;
  mediaProber: MediaProber;
}

export type ServerApp = FastifyInstance & { ctx: AppContext };

export async function buildApp(options: BuildAppOptions): Promise<ServerApp> {
  if (options.dbPath !== ':memory:') mkdirSync(dirname(options.dbPath), { recursive: true });
  const db = openDatabase(options.dbPath, options.adminPassword);
  try {
    const now = options.now ?? (() => new Date());
    const ctx: AppContext = {
      db,
      beitraege: new BeitraegeRepo(db),
      queue: new QueueRepo(db),
      einstellungen: new EinstellungenRepo(db),
      playerStatus: new PlayerStatusRepo(db, now),
      sessions: new SessionRepo(db, () => now().getTime()),
      storage: new MediaStorage(options.dataDir),
      now,
      mediaProber: options.mediaProber ?? createFfprobeProber(),
    };
    const app = Fastify({ logger: options.logger ?? false }) as unknown as ServerApp;
    app.decorate('ctx', ctx);
    app.register(cookie);
    app.addHook('onClose', async () => { db.close(); });
    app.get('/api/health', async () => ({ ok: true }));
    registerAdminAuth(app, ctx);
    registerPublicBeitraege(app, ctx);
    registerAdminBeitraege(app, ctx);
    registerAdminQueue(app, ctx);
    registerAdminEinstellungen(app, ctx);
    registerDeviceRoutes(app, ctx, options.deviceToken);
    registerTusUploads(app, ctx, ctx.mediaProber);
    if (options.staticDir) registerSpa(app, options.staticDir);
    return app;
  } catch (error) {
    db.close();
    throw error;
  }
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
