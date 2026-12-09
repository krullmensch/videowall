import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { serializeStoryConfigForHash } from '@videowand/shared';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = 'v1';
const HEX_KEY = /^[0-9a-fA-F]{64}$/;
const BASE64_KEY = /^[A-Za-z0-9+/_-]+={0,2}$/;

/** Accepts a 64-char hex key or a base64/base64url encoded 32-byte key. */
export function parseEncryptionKey(raw: string): Buffer {
  const text = typeof raw === 'string' ? raw.trim() : '';
  const invalid = () =>
    new Error('IG_TOKEN_ENCRYPTION_KEY must be 32 bytes, given as 64 hex characters or base64.');
  if (HEX_KEY.test(text)) return Buffer.from(text, 'hex');
  if (!BASE64_KEY.test(text)) throw invalid();
  const key = Buffer.from(text, 'base64');
  if (key.length !== KEY_BYTES) throw invalid();
  return key;
}

/** AES-256-GCM token encryption. Payload format: `v1:<iv>:<tag>:<ciphertext>` (base64url). */
export class TokenCrypto {
  private readonly key: Buffer;

  constructor(key: Buffer | string) {
    this.key = typeof key === 'string' ? parseEncryptionKey(key) : Buffer.from(key);
    if (this.key.length !== KEY_BYTES) throw new Error('Token encryption key must be 32 bytes.');
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv, { authTagLength: TAG_BYTES });
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv, tag, ciphertext].map((part) => (typeof part === 'string' ? part : part.toString('base64url'))).join(':');
  }

  decrypt(payload: string): string {
    const parts = typeof payload === 'string' ? payload.split(':') : [];
    if (parts.length !== 4 || parts[0] !== VERSION) throw new Error('Unsupported token payload.');
    const iv = Buffer.from(parts[1]!, 'base64url');
    const tag = Buffer.from(parts[2]!, 'base64url');
    const ciphertext = Buffer.from(parts[3]!, 'base64url');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error('Malformed token payload.');
    const decipher = createDecipheriv(ALGORITHM, this.key, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
      throw new Error('Token decryption failed.');
    }
  }
}

/** SHA-256 hex of the deterministic story render configuration. */
export function computeStoryConfigHash(input: Parameters<typeof serializeStoryConfigForHash>[0]): string {
  return createHash('sha256').update(serializeStoryConfigForHash(input)).digest('hex');
}
