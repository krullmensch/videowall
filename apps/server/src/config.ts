import { resolve, join } from 'node:path';

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  adminPassword: string;
  deviceToken: string;
}

/** Read and validate server configuration from environment variables. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const portText = env.PORT ?? '3000';
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  const adminPassword = env.ADMIN_PASSWORD;
  if (!adminPassword) throw new Error('ADMIN_PASSWORD must be configured');
  const deviceToken = env.DEVICE_TOKEN;
  if (!deviceToken) throw new Error('DEVICE_TOKEN must be configured');

  const dataDir = resolve(env.DATA_DIR ?? './data');
  return {
    host: env.HOST ?? '0.0.0.0',
    port,
    dataDir,
    dbPath: resolve(env.DB_PATH ?? join(dataDir, 'wall.sqlite')),
    adminPassword,
    deviceToken,
  };
}
