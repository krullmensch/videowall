import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const SALT_BYTES = 16;
const KEY_BYTES = 64;
const FORMAT = 'scrypt';

/** Hash a password using scrypt and a fresh cryptographically secure salt. */
export function hashPassword(password: string): string {
  const salt = randomBytes(SALT_BYTES);
  const derived = scryptSync(password, salt, KEY_BYTES);
  return `${FORMAT}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

/** Compare a password with a scrypt hash. Malformed hashes fail closed. */
export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [format, saltText, keyText, extra] = stored.split('$');
    if (format !== FORMAT || !saltText || !keyText || extra !== undefined) return false;

    const salt = Buffer.from(saltText, 'base64url');
    const expected = Buffer.from(keyText, 'base64url');
    if (salt.length !== SALT_BYTES || expected.length !== KEY_BYTES) return false;

    const actual = scryptSync(password, salt, KEY_BYTES);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
