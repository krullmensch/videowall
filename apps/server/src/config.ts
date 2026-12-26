import { resolve, join } from 'node:path';
import { parseEncryptionKey } from './instagram/tokenCrypto.js';

export interface InstagramMetaConfig {
  appId: string;
  appSecret: string;
  publicBaseUrl: string;
  /** Optional Facebook Login for Business configuration ID (enables Meta Unified Login on graph.facebook.com). */
  configId?: string;
}

export interface InstagramServerConfig {
  /** Encrypts Meta tokens and the dummy-account session; sufficient on its own for the session mode. */
  encryptionKey: string;
  /** null when only the encryption key is set (session mode only). */
  meta: InstagramMetaConfig | null;
}

/** Fastify `trustProxy`: which proxies may set the client IP via `X-Forwarded-For`. */
export type TrustProxy = boolean | string | string[];

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  adminPassword: string;
  deviceToken: string;
  /** null when no Instagram variable is set (feature disabled). */
  instagram: InstagramServerConfig | null;
  archiveRoot: string | null;
  filebrowserIndexUrl: string | null;
  filebrowserIndexToken: string | null;
  trustProxy: TrustProxy;
}

const META_VARIABLES = ['IG_APP_ID', 'IG_APP_SECRET', 'PUBLIC_BASE_URL'] as const;

/** The encryption key alone enables the session mode; the Meta variables are all-or-nothing and need the key too. */
function readInstagramConfig(env: NodeJS.ProcessEnv): InstagramServerConfig | null {
  const encryptionKey = env.IG_TOKEN_ENCRYPTION_KEY?.trim() ?? '';
  const values = META_VARIABLES.map((name) => env[name]?.trim() ?? '');
  const missing: string[] = META_VARIABLES.filter((_, index) => !values[index]);
  const withoutMeta = missing.length === META_VARIABLES.length;
  if (withoutMeta && !encryptionKey) return null;
  if (!withoutMeta) {
    if (!encryptionKey) missing.push('IG_TOKEN_ENCRYPTION_KEY');
    if (missing.length > 0) throw new Error(`Instagram is only partially configured; missing: ${missing.join(', ')}`);
  }
  parseEncryptionKey(encryptionKey);
  if (withoutMeta) return { encryptionKey, meta: null };

  const [appId, appSecret, publicBaseUrl] = values as [string, string, string];
  let protocol: string;
  try {
    protocol = new URL(publicBaseUrl).protocol;
  } catch {
    throw new Error('PUBLIC_BASE_URL must be a valid https URL');
  }
  if (protocol !== 'https:') throw new Error('PUBLIC_BASE_URL must use https');
  const configId = env.IG_CONFIG_ID?.trim() || undefined;
  return { encryptionKey, meta: { appId, appSecret, publicBaseUrl, ...(configId ? { configId } : {}) } };
}

/**
 * `TRUST_PROXY`: empty/`false`/`0` = off, else the proxy's IPs, CIDRs or names like `loopback`
 * (comma-separated). `true` trusts every sender, so clients could then forge their IP.
 * Hop counts are refused: Fastify accepts them but then trusts nobody, which would go unnoticed.
 */
function readTrustProxy(env: NodeJS.ProcessEnv): TrustProxy {
  const value = env.TRUST_PROXY?.trim() ?? '';
  if (value === '' || value === '0' || value.toLowerCase() === 'false') return false;
  if (value.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(value)) {
    throw new Error('TRUST_PROXY does not support hop counts; use the IP or CIDR of the reverse proxy (e.g. 127.0.0.1)');
  }
  const entries = value.split(',').map((entry) => entry.trim()).filter(Boolean);
  return entries.length === 1 ? entries[0]! : entries;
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
    instagram: readInstagramConfig(env),
    archiveRoot: env.ARCHIVE_ROOT?.trim() ? resolve(env.ARCHIVE_ROOT.trim()) : null,
    filebrowserIndexUrl: env.FILEBROWSER_INDEX_URL?.trim() || null,
    filebrowserIndexToken: env.FILEBROWSER_INDEX_TOKEN?.trim() || null,
    trustProxy: readTrustProxy(env),
  };
}
