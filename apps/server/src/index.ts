import { buildApp } from './app.js';
import { readConfig } from './config.js';

async function main(): Promise<void> {
  const { host, port, ...options } = readConfig();
  const app = await buildApp({ ...options, logger: true });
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
