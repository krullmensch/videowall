import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_DEVICE_TOKEN } from './helpers.js';
import { requireAdmin, requireDevice } from '../src/auth/guards.js';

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
