import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { ADMIN_COOKIE_NAME } from '../auth/guards.js';
import { verifyPassword } from '../auth/password.js';

const SESSION_SECONDS = 7 * 24 * 60 * 60;
const MAX_LOGIN_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60_000;
const MAX_TRACKED_IPS = 1000;

/** Sliding-window limit on failed logins per IP; in memory only, so a restart clears it. */
export class LoginLimiter {
  /** Failure times (epoch ms, oldest first) per IP; IPs are ordered by their latest failure. */
  private readonly failures = new Map<string, number[]>();

  /** Milliseconds until this IP may try again; 0 when it is not blocked. */
  retryAfterMs(ip: string, nowMs: number): number {
    const recent = (this.failures.get(ip) ?? []).filter((at) => at > nowMs - LOGIN_WINDOW_MS);
    return recent.length < MAX_LOGIN_FAILURES ? 0 : recent[recent.length - MAX_LOGIN_FAILURES]! + LOGIN_WINDOW_MS - nowMs;
  }

  recordFailure(ip: string, nowMs: number): void {
    const cutoff = nowMs - LOGIN_WINDOW_MS;
    const recent = (this.failures.get(ip) ?? []).filter((at) => at > cutoff);
    // Re-insert so the map stays ordered by latest failure and pruning can stop at the first live entry.
    this.failures.delete(ip);
    this.failures.set(ip, [...recent, nowMs]);
    for (const [key, times] of this.failures) {
      if (times[times.length - 1]! > cutoff && this.failures.size <= MAX_TRACKED_IPS) break;
      this.failures.delete(key);
    }
  }

  get trackedIps(): number {
    return this.failures.size;
  }

  reset(ip: string): void {
    this.failures.delete(ip);
  }
}

export function registerAdminAuth(app: FastifyInstance, ctx: AppContext): void {
  const limiter = new LoginLimiter();

  app.post<{ Body: { password?: unknown } }>('/api/admin/login', async (request, reply) => {
    const nowMs = ctx.now().getTime();
    const retryAfterMs = limiter.retryAfterMs(request.ip, nowMs);
    if (retryAfterMs > 0) {
      const minutes = Math.ceil(retryAfterMs / 60_000);
      return reply.code(429).header('Retry-After', String(Math.ceil(retryAfterMs / 1000))).send({
        error: `Zu viele fehlgeschlagene Anmeldeversuche. Bitte in ${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'} erneut versuchen.`,
      });
    }
    const password = request.body?.password;
    if (typeof password !== 'string') return reply.code(400).send({ error: 'Passwort fehlt.' });
    if (!verifyPassword(password, ctx.einstellungen.getPasswordHash())) {
      limiter.recordFailure(request.ip, nowMs);
      return reply.code(401).send({ error: 'Ungültiges Passwort.' });
    }
    limiter.reset(request.ip);
    const token = ctx.sessions.create(SESSION_SECONDS * 1000);
    reply.setCookie(ADMIN_COOKIE_NAME, token, {
      httpOnly: true, sameSite: 'lax', path: '/', maxAge: SESSION_SECONDS,
    });
    return { ok: true };
  });

  app.post('/api/admin/logout', async (request, reply) => {
    const token = request.cookies[ADMIN_COOKIE_NAME];
    if (token) {
      ctx.sessions.delete(token);
      ctx.events.closeAdminSession(token);
    }
    reply.clearCookie(ADMIN_COOKIE_NAME, { path: '/' });
    return { ok: true };
  });

  app.get('/api/admin/me', async (request) => ({
    authenticated: Boolean(request.cookies[ADMIN_COOKIE_NAME] && ctx.sessions.isValid(request.cookies[ADMIN_COOKIE_NAME])),
  }));
}
