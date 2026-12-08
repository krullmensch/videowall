import { createHash, randomBytes } from 'node:crypto';
import type Database from 'better-sqlite3';

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class SessionRepo {
  constructor(private readonly db: Database.Database, private readonly now: () => number = Date.now) {}

  create(ttlMs: number): string {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('Session TTL must be a positive number');
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?').run(this.now());
    this.db.prepare('INSERT INTO admin_sessions (token_hash, expires_at) VALUES (?, ?)')
      .run(tokenHash(token), this.now() + ttlMs);
    return token;
  }

  isValid(token: string): boolean {
    const row = this.db.prepare('SELECT expires_at FROM admin_sessions WHERE token_hash = ?').get(tokenHash(token)) as { expires_at: number } | undefined;
    return row !== undefined && row.expires_at > this.now();
  }

  delete(token: string): void {
    this.db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(tokenHash(token));
  }
}
