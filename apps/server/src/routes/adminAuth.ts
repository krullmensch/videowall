import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { ADMIN_COOKIE_NAME } from '../auth/guards.js';
import { verifyPassword } from '../auth/password.js';

const SESSION_SECONDS = 7 * 24 * 60 * 60;

export function registerAdminAuth(app: FastifyInstance, ctx: AppContext): void {
  app.post<{ Body: { password?: unknown } }>('/api/admin/login', async (request, reply) => {
    const password = request.body?.password;
    if (typeof password !== 'string') return reply.code(400).send({ error: 'Passwort fehlt.' });
    if (!verifyPassword(password, ctx.einstellungen.getPasswordHash())) {
      return reply.code(401).send({ error: 'Ungültiges Passwort.' });
    }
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
