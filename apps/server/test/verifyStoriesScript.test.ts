import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../../tools/instagram/verify-stories-endpoint.mjs', import.meta.url));
const SECRET = 'IGAAS3cr3tT0kenDoNotLeak1234567890';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => { s.close(() => resolve()); s.closeAllConnections(); })));
});

async function mock(handler: Handler): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function run(env: Record<string, string | undefined>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, IG_ACCESS_TOKEN: undefined, IG_API_BASE: undefined, IG_API_VERSION: undefined, ...env };
    for (const key of Object.keys(childEnv)) if (childEnv[key] === undefined) delete childEnv[key];
    const child = spawn(process.execPath, [script], { env: childEnv });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('verify-stories-endpoint.mjs (Milestone 0 gate)', () => {
  it('exits 0 (GO) when /me returns CREATOR and /stories succeeds without leaking the token', async () => {
    const seen: string[] = [];
    const base = await mock((req, res) => {
      seen.push(req.url ?? '');
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/v22.0/me') return json(res, 200, { id: '17841400000000001', username: 'design_hsbi', account_type: 'CREATOR' });
      if (url.pathname === '/v22.0/17841400000000001/stories') {
        return json(res, 200, { data: [
          { id: '1', media_type: 'IMAGE', media_url: 'https://cdn.example/1.jpg', timestamp: '2026-12-09T10:00:00+0000' },
          { id: '2', media_type: 'VIDEO', thumbnail_url: 'https://cdn.example/2.jpg', timestamp: '2026-12-09T11:00:00+0000' },
        ] });
      }
      return json(res, 404, { error: { message: 'unknown', code: 100 } });
    });
    const result = await run({ IG_ACCESS_TOKEN: SECRET, IG_API_BASE: base });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('GO');
    expect(result.stdout).toContain('@design_hsbi');
    expect(result.stdout).toContain('CREATOR');
    expect(result.stdout).toMatch(/2/);
    expect(result.stdout).toContain('media_url');
    expect(result.stdout + result.stderr).not.toContain(SECRET);
    expect(seen.some((u) => u.startsWith('/v22.0/17841400000000001/stories'))).toBe(true);
  });

  it('exits 2 (NO-GO) when /{id}/stories returns a Meta permission/capability error', async () => {
    const base = await mock((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/v22.0/me') return json(res, 200, { id: '17841400000000001', username: 'design_hsbi', account_type: 'CREATOR' });
      return json(res, 400, { error: { message: `(#10) Application does not have permission for this action (token ${SECRET})`, type: 'OAuthException', code: 10 } });
    });
    const result = await run({ IG_ACCESS_TOKEN: SECRET, IG_API_BASE: base });
    expect(result.code).toBe(2);
    expect(result.stdout + result.stderr).toContain('NO-GO');
    expect(result.stdout + result.stderr).toContain('10');
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  });

  it('exits 1 (not GO) when /stories answers 200 with a non-JSON body (captive portal / proxy page)', async () => {
    const base = await mock((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/v22.0/me') return json(res, 200, { id: '17841400000000001', username: 'design_hsbi', account_type: 'CREATOR' });
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><body>Please log in to the guest network</body></html>');
    });
    const result = await run({ IG_ACCESS_TOKEN: SECRET, IG_API_BASE: base });
    expect(result.code).toBe(1);
    expect(result.stdout).not.toContain('GO');
    expect(result.stderr).toContain('nerwartete Antwort');
    expect(result.stdout + result.stderr).not.toContain('NO-GO');
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  });

  it('exits 1 (not GO) when /stories answers 200 JSON without a data array', async () => {
    const base = await mock((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/v22.0/me') return json(res, 200, { id: '17841400000000001', username: 'design_hsbi', account_type: 'CREATOR' });
      return json(res, 200, { ok: true });
    });
    const result = await run({ IG_ACCESS_TOKEN: SECRET, IG_API_BASE: base });
    expect(result.code).toBe(1);
    expect(result.stdout).not.toContain('GO');
    expect(result.stderr).toContain('nerwartete Antwort');
  });

  it('requests user_id on /me and prefers it over the app-scoped id for /stories', async () => {
    const seen: string[] = [];
    const base = await mock((req, res) => {
      seen.push(req.url ?? '');
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/v22.0/me') return json(res, 200, { id: '9999app', user_id: '17841400000000001', username: 'design_hsbi', account_type: 'CREATOR' });
      if (url.pathname === '/v22.0/17841400000000001/stories') return json(res, 200, { data: [] });
      return json(res, 400, { error: { message: 'wrong id', code: 100 } });
    });
    const result = await run({ IG_ACCESS_TOKEN: SECRET, IG_API_BASE: base });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('GO');
    expect(seen[0]).toContain('user_id');
    expect(seen.filter((u) => u.includes('/stories'))).toHaveLength(1);
    expect(seen.some((u) => u.startsWith('/v22.0/17841400000000001/stories'))).toBe(true);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  });

  it('retries with the alternate id before NO-GO when the user_id attempt is rejected', async () => {
    const seen: string[] = [];
    const base = await mock((req, res) => {
      seen.push(req.url ?? '');
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/v22.0/me') return json(res, 200, { id: '9999app', user_id: '17841400000000001', username: 'design_hsbi', account_type: 'CREATOR' });
      if (url.pathname === '/v22.0/9999app/stories') return json(res, 200, { data: [{ id: '1', media_type: 'IMAGE', media_url: 'https://cdn.example/1.jpg' }] });
      return json(res, 400, { error: { message: `Unsupported get request (token ${SECRET})`, type: 'GraphMethodException', code: 100 } });
    });
    const result = await run({ IG_ACCESS_TOKEN: SECRET, IG_API_BASE: base });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('GO');
    expect(result.stdout).toContain('/9999app/stories');
    const storyCalls = seen.filter((u) => u.includes('/stories')).map((u) => new URL(u, 'http://localhost').pathname);
    expect(storyCalls).toEqual(['/v22.0/17841400000000001/stories', '/v22.0/9999app/stories']);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  });

  it('falls back to /me/stories and only then exits 2 (NO-GO) without leaking the token', async () => {
    const seen: string[] = [];
    const okOnMe = await mock((req, res) => {
      seen.push(req.url ?? '');
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/v22.0/me') return json(res, 200, { id: '9999app', user_id: '17841400000000001', username: 'design_hsbi', account_type: 'CREATOR' });
      if (url.pathname === '/v22.0/me/stories') return json(res, 200, { data: [] });
      return json(res, 400, { error: { message: 'nope', code: 100 } });
    });
    const goResult = await run({ IG_ACCESS_TOKEN: SECRET, IG_API_BASE: okOnMe });
    expect(goResult.code).toBe(0);
    expect(goResult.stdout).toContain('/me/stories');
    expect(seen.filter((u) => u.includes('/stories'))).toHaveLength(3);

    const allRejected = await mock((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/v22.0/me') return json(res, 200, { id: '9999app', user_id: '17841400000000001', username: 'design_hsbi', account_type: 'CREATOR' });
      return json(res, 400, { error: { message: `(#10) no permission (token ${SECRET})`, type: 'OAuthException', code: 10 } });
    });
    const noGo = await run({ IG_ACCESS_TOKEN: SECRET, IG_API_BASE: allRejected });
    expect(noGo.code).toBe(2);
    expect(noGo.stderr).toContain('NO-GO');
    expect(noGo.stderr).toContain('/17841400000000001/stories');
    expect(noGo.stderr).toContain('/9999app/stories');
    expect(noGo.stderr).toContain('/me/stories');
    expect(noGo.stdout + noGo.stderr).not.toContain(SECRET);
  });

  it('exits 1 when IG_ACCESS_TOKEN is missing', async () => {
    const result = await run({ IG_API_BASE: 'http://127.0.0.1:9' });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('IG_ACCESS_TOKEN');
  });

  it('exits 1 (not NO-GO) when /me is rejected, e.g. invalid token', async () => {
    const base = await mock((_req, res) => json(res, 400, { error: { message: 'Invalid OAuth access token.', type: 'OAuthException', code: 190 } }));
    const result = await run({ IG_ACCESS_TOKEN: SECRET, IG_API_BASE: base });
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain('NO-GO');
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  });

  it('exits 1 on network failure without leaking the token', async () => {
    const result = await run({ IG_ACCESS_TOKEN: SECRET, IG_API_BASE: 'http://127.0.0.1:9' });
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  });
});
