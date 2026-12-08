import { timingSafeEqual } from 'node:crypto';
import type { preHandlerHookHandler } from 'fastify';
import type { SessionRepo } from '../db/sessionRepo.js';

export const ADMIN_COOKIE_NAME = 'wall_admin_session';

export function requireAdmin(sessions: SessionRepo): preHandlerHookHandler {
  return async (request, reply) => {
    const token = request.cookies[ADMIN_COOKIE_NAME];
    if (!token || !sessions.isValid(token)) {
      return reply.code(401).send({ error: 'Nicht autorisiert.' });
    }
  };
}

export function requireDevice(deviceToken: string): preHandlerHookHandler {
  const expected = Buffer.from(deviceToken, 'utf8');
  return async (request, reply) => {
    const authorization = request.headers.authorization;
    const provided = typeof authorization === 'string' && authorization.startsWith('Bearer ')
      ? Buffer.from(authorization.slice(7), 'utf8') : Buffer.alloc(0);
    const padded = Buffer.alloc(expected.length);
    provided.copy(padded, 0, 0, expected.length);
    const same = timingSafeEqual(padded, expected);
    if (!expected.length || provided.length !== expected.length || !same) {
      return reply.code(401).send({ error: 'Nicht autorisiert.' });
    }
  };
}
