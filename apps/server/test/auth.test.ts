import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_ADMIN_PASSWORD, TEST_DEVICE_TOKEN } from './helpers.js';
import { requireAdmin, requireDevice } from '../src/auth/guards.js';
import { LoginLimiter } from '../src/routes/adminAuth.js';

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

async function setup() {
  const context = await createTestApp();
  cleanup = context.cleanup;
  return context;
}

describe('admin sessions', () => {
  it('rejects a wrong password with 401 and a German error', async () => {
    const { app } = await setup();
    const response = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: 'wrong' } });
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toEqual(expect.any(String));
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('sets an HttpOnly SameSite=Lax session cookie with a seven-day lifetime', async () => {
    const { app, loginAdmin } = await setup();
    const cookie = await loginAdmin();
    expect(cookie).toMatch(/^wall_admin_session=/);
    const response = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: 'test-admin-password' } });
    expect(response.json()).toEqual({ ok: true });
    expect(response.headers['set-cookie']).toMatch(/HttpOnly/);
    expect(response.headers['set-cookie']).toMatch(/SameSite=Lax/);
    expect(response.headers['set-cookie']).toMatch(/Path=\//);
    expect(response.headers['set-cookie']).toMatch(/Max-Age=604800/);
  });

  it('reports authentication before login, after login and after logout', async () => {
    const { app, loginAdmin } = await setup();
    expect((await app.inject('/api/admin/me')).json()).toEqual({ authenticated: false });
    const cookie = await loginAdmin();
    expect((await app.inject({ url: '/api/admin/me', headers: { cookie } })).json()).toEqual({ authenticated: true });
    const logout = await app.inject({ method: 'POST', url: '/api/admin/logout', headers: { cookie } });
    expect(logout.statusCode).toBe(200);
    expect(logout.json()).toEqual({ ok: true });
    expect(logout.headers['set-cookie']).toMatch(/Max-Age=0/);
    expect((await app.inject({ url: '/api/admin/me', headers: { cookie } })).json()).toEqual({ authenticated: false });
  });

  it('rejects a missing, forged or expired admin session cookie', async () => {
    const { app, loginAdmin } = await setup();
    app.get('/test/admin-guard', { preHandler: requireAdmin(app.ctx.sessions) }, async () => ({ ok: true }));
    expect((await app.inject('/test/admin-guard')).statusCode).toBe(401);
    expect((await app.inject({ url: '/test/admin-guard', headers: { cookie: 'wall_admin_session=forged' } })).statusCode).toBe(401);
    const cookie = await loginAdmin();
    expect((await app.inject({ url: '/test/admin-guard', headers: { cookie } })).statusCode).toBe(200);
    app.ctx.sessions.delete(cookie.split('=')[1]);
    expect((await app.inject({ url: '/test/admin-guard', headers: { cookie } })).statusCode).toBe(401);
  });
});

describe('admin login rate limit', () => {
  const MINUTE = 60_000;

  async function limited() {
    const start = new Date(2026, 0, 1, 12, 0, 0).getTime();
    let nowMs = start;
    const context = await createTestApp({ now: () => new Date(nowMs) });
    cleanup = context.cleanup;
    const login = (password: unknown, remoteAddress = '10.0.0.1') =>
      context.app.inject({ method: 'POST', url: '/api/admin/login', payload: { password }, remoteAddress });
    const fail = async (times: number, remoteAddress?: string) => {
      for (let i = 0; i < times; i++) expect((await login('wrong', remoteAddress)).statusCode, `attempt ${i + 1}`).toBe(401);
    };
    return { login, fail, at: (ms: number) => { nowMs = start + ms; } };
  }

  it('blocks the 11th attempt with Retry-After, even with the right password or no password', async () => {
    const { login, fail, at } = await limited();
    await fail(10);
    at(30_500);
    const blocked = await login('wrong');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBe('870');
    expect(blocked.json()).toEqual({ error: 'Zu viele fehlgeschlagene Anmeldeversuche. Bitte in 15 Minuten erneut versuchen.' });
    expect((await login(TEST_ADMIN_PASSWORD)).statusCode).toBe(429);
    expect((await login(undefined)).statusCode).toBe(429);

    at(15 * MINUTE - 1);
    const last = await login('wrong');
    expect(last.headers['retry-after']).toBe('1');
    expect(last.json().error).toContain('in 1 Minute erneut');
  });

  it('allows attempts again after 15 minutes; blocked attempts do not extend the wait', async () => {
    const { login, fail, at } = await limited();
    await fail(10);
    at(14 * MINUTE);
    expect((await login('wrong')).statusCode).toBe(429);
    at(15 * MINUTE);
    expect((await login(TEST_ADMIN_PASSWORD)).statusCode).toBe(200);
  });

  it('uses a sliding window', async () => {
    const { login, fail, at } = await limited();
    await fail(5);
    at(10 * MINUTE);
    await fail(5);
    expect((await login('wrong')).statusCode).toBe(429);
    at(15 * MINUTE);
    await fail(5);
    const blocked = await login('wrong');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBe(String(10 * 60));
  });

  it('resets the counter after a successful login', async () => {
    const { login, fail } = await limited();
    await fail(9);
    expect((await login(TEST_ADMIN_PASSWORD)).statusCode).toBe(200);
    await fail(10);
    expect((await login('wrong')).statusCode).toBe(429);
  });

  it('counts every IP separately', async () => {
    const { login, fail } = await limited();
    await fail(10);
    expect((await login('wrong')).statusCode).toBe(429);
    await fail(1, '10.0.0.2');
    expect((await login(TEST_ADMIN_PASSWORD, '10.0.0.2')).statusCode).toBe(200);
    expect((await login('wrong')).statusCode).toBe(429);
  });
});

describe('admin login rate limit behind a reverse proxy', () => {
  // The proxy connects from 127.0.0.1 and appends the address it saw to X-Forwarded-For.
  async function proxied(trustProxy?: boolean | string | string[]) {
    const context = await createTestApp(trustProxy === undefined ? {} : { trustProxy });
    cleanup = context.cleanup;
    return async (forwardedFor: string, remoteAddress = '127.0.0.1') => (await context.app.inject({
      method: 'POST', url: '/api/admin/login', payload: { password: 'wrong' },
      headers: { 'x-forwarded-for': forwardedFor }, remoteAddress,
    })).statusCode;
  }

  it.each([[true], ['127.0.0.1'], [['10.0.0.0/8', 'loopback']]])('separates clients with trustProxy %j', async (trustProxy) => {
    const attempt = await proxied(trustProxy);
    for (let i = 0; i < 10; i++) expect(await attempt('203.0.113.1')).toBe(401);
    expect(await attempt('203.0.113.1')).toBe(429);
    expect(await attempt('203.0.113.2')).toBe(401);
  });

  it('is not bypassed by a client-supplied X-Forwarded-For when only the proxy address is trusted', async () => {
    const attempt = await proxied('127.0.0.1');
    for (let i = 0; i < 10; i++) expect(await attempt(`198.51.100.${i}, 203.0.113.1`)).toBe(401);
    expect(await attempt('198.51.100.99, 203.0.113.1')).toBe(429);
  });

  it('ignores X-Forwarded-For by default and from untrusted senders', async () => {
    const byDefault = await proxied();
    for (let i = 0; i < 10; i++) expect(await byDefault(`203.0.113.${i}`)).toBe(401);
    expect(await byDefault('203.0.113.99')).toBe(429);
    await cleanup?.();

    const untrusted = await proxied('127.0.0.1');
    for (let i = 0; i < 10; i++) expect(await untrusted(`203.0.113.${i}`, '192.0.2.7')).toBe(401);
    expect(await untrusted('203.0.113.99', '192.0.2.7')).toBe(429);
  });
});

describe('LoginLimiter memory bounds', () => {
  it('tracks at most 1000 IPs and drops the ones with the oldest failure first', () => {
    const limiter = new LoginLimiter();
    for (let i = 0; i < 10; i++) limiter.recordFailure('early', i);
    for (let i = 0; i < 999; i++) limiter.recordFailure(`ip-${i}`, 100 + i);
    expect(limiter.trackedIps).toBe(1000);
    expect(limiter.retryAfterMs('early', 2000)).toBeGreaterThan(0);

    limiter.recordFailure('one-more', 2000);
    expect(limiter.trackedIps).toBe(1000);
    expect(limiter.retryAfterMs('early', 2000)).toBe(0);
  });

  it('drops expired IPs on the next failure', () => {
    const limiter = new LoginLimiter();
    for (let i = 0; i < 50; i++) limiter.recordFailure(`ip-${i}`, i);
    limiter.recordFailure('later', 16 * 60_000);
    expect(limiter.trackedIps).toBe(1);
  });
});

describe('device guard', () => {
  it('requires the exact Bearer token and fails closed for differing lengths', async () => {
    const { app } = await setup();
    app.get('/test/device-guard', { preHandler: requireDevice(TEST_DEVICE_TOKEN) }, async () => ({ ok: true }));
    for (const authorization of [undefined, 'Bearer wrong', `Bearer ${TEST_DEVICE_TOKEN}x`, `Basic ${TEST_DEVICE_TOKEN}`]) {
      const response = await app.inject({ url: '/test/device-guard', headers: authorization ? { authorization } : {} });
      expect(response.statusCode).toBe(401);
      expect(response.json().error).toEqual(expect.any(String));
    }
    expect((await app.inject({ url: '/test/device-guard', headers: { authorization: `Bearer ${TEST_DEVICE_TOKEN}` } })).statusCode).toBe(200);
  });
});

describe('app lifecycle', () => {
  it('returns health and closes its SQLite connection when closed', async () => {
    const { app } = await setup();
    expect((await app.inject('/api/health')).json()).toEqual({ ok: true });
    await app.close();
    cleanup = undefined;
    expect(app.ctx.db.open).toBe(false);
  });
});
