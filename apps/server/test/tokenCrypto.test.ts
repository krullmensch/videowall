import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { TokenCrypto, computeStoryConfigHash, parseEncryptionKey } from '../src/instagram/tokenCrypto.js';

const hexKey = 'a'.repeat(64);
const base64Key = Buffer.alloc(32, 7).toString('base64');
const TOKEN = 'IGAAxyz.secret-long-lived-token_123';

function tamper(payload: string, part: 2 | 3): string {
  const pieces = payload.split(':');
  const bytes = Buffer.from(pieces[part]!, 'base64url');
  bytes[0] = bytes[0]! ^ 0x01;
  pieces[part] = bytes.toString('base64url');
  return pieces.join(':');
}

describe('parseEncryptionKey', () => {
  it('accepts a 64-char hex key and a 32-byte base64 key', () => {
    expect(parseEncryptionKey(hexKey)).toHaveLength(32);
    expect(parseEncryptionKey(base64Key)).toEqual(Buffer.alloc(32, 7));
    expect(parseEncryptionKey(`  ${hexKey}\n`)).toHaveLength(32);
  });

  it('rejects too short, too long and malformed keys', () => {
    expect(() => parseEncryptionKey('')).toThrow(/IG_TOKEN_ENCRYPTION_KEY/);
    expect(() => parseEncryptionKey('abcd')).toThrow(/IG_TOKEN_ENCRYPTION_KEY/);
    expect(() => parseEncryptionKey('a'.repeat(63))).toThrow(/IG_TOKEN_ENCRYPTION_KEY/);
    expect(() => parseEncryptionKey('a'.repeat(66))).toThrow(/IG_TOKEN_ENCRYPTION_KEY/);
    expect(() => parseEncryptionKey(Buffer.alloc(16, 1).toString('base64'))).toThrow(/IG_TOKEN_ENCRYPTION_KEY/);
    expect(() => parseEncryptionKey(`${'!'.repeat(43)}=`)).toThrow(/IG_TOKEN_ENCRYPTION_KEY/);
  });
});

describe('TokenCrypto', () => {
  it.each([
    ['hex', hexKey],
    ['base64', base64Key],
  ])('round-trips a token with a %s key', (_label, key) => {
    const crypto = new TokenCrypto(parseEncryptionKey(key));
    const payload = crypto.encrypt(TOKEN);
    expect(payload.startsWith('v1:')).toBe(true);
    expect(payload.split(':')).toHaveLength(4);
    expect(payload).not.toContain(TOKEN);
    expect(crypto.decrypt(payload)).toBe(TOKEN);
  });

  it('also accepts the raw key string in the constructor', () => {
    expect(new TokenCrypto(hexKey).decrypt(new TokenCrypto(parseEncryptionKey(hexKey)).encrypt(TOKEN))).toBe(TOKEN);
  });

  it('uses a random 12-byte IV so equal tokens encrypt differently', () => {
    const crypto = new TokenCrypto(hexKey);
    const first = crypto.encrypt(TOKEN);
    const second = crypto.encrypt(TOKEN);
    expect(first).not.toBe(second);
    expect(Buffer.from(first.split(':')[1]!, 'base64url')).toHaveLength(12);
    expect(Buffer.from(first.split(':')[2]!, 'base64url')).toHaveLength(16);
  });

  it('throws when the auth tag or ciphertext was modified', () => {
    const crypto = new TokenCrypto(hexKey);
    const payload = crypto.encrypt(TOKEN);
    expect(() => crypto.decrypt(tamper(payload, 2))).toThrow();
    expect(() => crypto.decrypt(tamper(payload, 3))).toThrow();
  });

  it('throws with a wrong key and for malformed payloads without leaking the token', () => {
    const payload = new TokenCrypto(hexKey).encrypt(TOKEN);
    const other = new TokenCrypto(randomBytes(32));
    expect(() => other.decrypt(payload)).toThrow();
    for (const bad of ['', 'garbage', 'v2:a:b:c', 'v1:a:b', `v1:${'A'.repeat(4)}:${'A'.repeat(22)}:AAAA`]) {
      expect(() => new TokenCrypto(hexKey).decrypt(bad)).toThrow();
    }
    try {
      other.decrypt(payload);
    } catch (error) {
      expect(String(error)).not.toContain(TOKEN);
    }
  });
});

describe('computeStoryConfigHash', () => {
  const base = {
    presetId: 'center_blur_qr' as const,
    presetConfig: { showQr: true, qrPlacement: 'both' as const, showHandleLabel: true, blurStrength: 'strong' as const, zoomFactor: 2.2 },
    minVideoDurationSec: 20,
    imageDurationSec: 12,
    bezelPx: 99,
    fps: 30,
  };

  it('returns a stable SHA-256 hex that changes with the render inputs', () => {
    const hash = computeStoryConfigHash(base);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(computeStoryConfigHash({ ...base, presetConfig: { ...base.presetConfig } })).toBe(hash);
    expect(computeStoryConfigHash({ ...base, imageDurationSec: 15 })).not.toBe(hash);
    expect(computeStoryConfigHash({ ...base, presetConfig: { ...base.presetConfig, zoomFactor: 3 } })).not.toBe(hash);
  });
});
