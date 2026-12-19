import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { readConfig } from './config.js';
import { runOrientationBackfill } from './media/orientationBackfill.js';

/** STATIC_DIR, else the built web app next to the server (works in the repo and in the Docker image). */
function resolveStaticDir(): string | undefined {
  const dir = process.env.STATIC_DIR
    ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  return existsSync(resolve(dir, 'index.html')) ? dir : undefined;
}

async function main(): Promise<void> {
  const { host, port, ...options } = readConfig();
  const app = await buildApp({
    ...options,
    staticDir: resolveStaticDir(),
    logger: true,
    enableInstagramSchedulers: true,
    enableMaintenanceSchedulers: true,
  });
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try {
      await app.close();
    } catch (error) {
      app.log.error(error, 'Server konnte nicht sauber beendet werden');
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  try {
    await app.listen({ host, port });
    void runOrientationBackfill(app.ctx)
      .then(({ fixed }) => { app.log.info(`EXIF-Orientierung: ${fixed} Bild-Assets korrigiert.`); })
      .catch((error: unknown) => { app.log.warn(`EXIF-Backfill fehlgeschlagen (${error instanceof Error ? error.name : 'Fehler'}).`); });
  } catch (error) {
    app.log.error(error, 'Server konnte nicht gestartet werden');
    await shutdown();
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
