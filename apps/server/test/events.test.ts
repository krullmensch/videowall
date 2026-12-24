import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_DEVICE_TOKEN } from './helpers.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

const auth = { authorization: `Bearer ${TEST_DEVICE_TOKEN}` };

/** Reads an SSE response; `next()` resolves with the data of the next `update` event, `null` at stream end. */
function sseReader(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    async next(): Promise<unknown> {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const match = /^event: update\ndata: (.*)$/.exec(block);
          if (match) return JSON.parse(match[1]!);
          continue;
        }
        const { value, done } = await reader.read();
        if (done) return null;
        buffer += decoder.decode(value, { stream: true });
      }
    },
  };
}

describe('server events', () => {
  let t: T;
  let cookie: string;
  let base: string;
  let current: Date;
  let closed: boolean;
  beforeEach(async () => {
    closed = false;
    current = new Date(2026, 0, 1, 12, 0, 0);
    t = await createTestApp({ now: () => current });
    cookie = await t.loginAdmin();
    base = await t.app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterEach(async () => { if (!closed) await t.cleanup(); });

  const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
    t.app.inject({ method, url, payload, headers: { cookie } });
  const heartbeat = (patch: object = {}) => t.app.inject({
    method: 'POST', url: '/api/device/heartbeat', headers: auth,
    payload: { currentBeitragId: null, positionSeconds: 1, ndiActive: true, diskUsedBytes: 1, diskFreeBytes: 1, ...patch },
  });
  const submitted = (titel = 'T'): string => {
    const b = t.app.ctx.beitraege.createDraft({ titel, einreicherName: 'N' });
    t.app.ctx.beitraege.setStatus(b.id, 'eingereicht');
    return b.id;
  };

  it('requires auth for admin events and 404s for an unknown contribution', async () => {
    expect((await fetch(`${base}/api/admin/events`)).status).toBe(401);
    expect((await fetch(`${base}/api/beitraege/nope/events`)).status).toBe(404);
  });

  it('emits admin and contribution updates and ends both streams on close', async () => {
    const id = submitted();
    const adminResponse = await fetch(`${base}/api/admin/events`, { headers: { cookie } });
    const publicResponse = await fetch(`${base}/api/beitraege/${id}/events`);
    expect(adminResponse.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    const admin = sseReader(adminResponse);
    const beitrag = sseReader(publicResponse);

    await call('POST', `/api/admin/beitraege/${id}/freigeben`);
    expect(await admin.next()).toEqual({ scope: 'dashboard' });
    expect(await beitrag.next()).toEqual({ beitragId: id });

    await t.app.inject({ method: 'POST', url: `/api/device/render-jobs/${id}/status`, headers: auth, payload: { status: 'laeuft', fortschritt: 10 } });
    expect(await admin.next()).toEqual({ scope: 'dashboard' });
    expect(await beitrag.next()).toEqual({ beitragId: id });

    await call('PATCH', '/api/admin/einstellungen', { bezelPx: 42 });
    expect(await admin.next()).toEqual({ scope: 'all' });
    expect(await beitrag.next()).toEqual({ beitragId: id });

    closed = true;
    await t.cleanup();
    expect(await admin.next()).toBeNull();
    expect(await beitrag.next()).toBeNull();
  }, 5_000);

  it('emits for heartbeats only when item, NDI or simulation change', async () => {
    const scopes: string[] = [];
    t.app.ctx.events.subscribeAdmin((scope) => scopes.push(scope), () => {});
    await heartbeat();
    expect(scopes).toHaveLength(1);
    await heartbeat({ positionSeconds: 2, diskUsedBytes: 5 });
    expect(scopes).toHaveLength(1);
    await heartbeat({ currentBeitragId: 'x' });
    await heartbeat({ currentBeitragId: 'x', ndiActive: false });
    await heartbeat({ currentBeitragId: 'x', ndiActive: false, simulation: true });
    expect(scopes).toHaveLength(4);
  });

  it('returns bezelPx with the player status', async () => {
    t.app.ctx.einstellungen.update({ bezelPx: 77 });
    expect((await call('GET', '/api/admin/player/status')).json().bezelPx).toBe(77);
  });

  it('summarizes queued and failed render jobs', async () => {
    const url = '/api/device/render-jobs/summary';
    expect((await t.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    t.app.ctx.einstellungen.update({ renderFensterAktiv: true, renderFensterStart: '02:00', renderFensterEnde: '05:00' });
    const approved = (titel: string, renderStatus: 'geplant' | 'laeuft' | 'fehler' | 'fertig'): string => {
      current = new Date(current.getTime() + 1000);
      const id = submitted(titel);
      t.app.ctx.beitraege.setStatus(id, 'freigegeben');
      t.app.ctx.beitraege.setRenderState(id, { renderStatus });
      return id;
    };
    const oldest = approved('alt', 'geplant');
    const urgent = approved('eilig', 'geplant');
    t.app.ctx.beitraege.markSofortRendern(urgent, true);
    const running = approved('läuft', 'laeuft');
    const broken = approved('kaputt', 'fehler');
    approved('fertig', 'fertig');
    const channel = t.app.ctx.instagram.createChannel({ handle: 'hsbi', presetId: 'center_blur_qr', presetConfig: {}, enabled: true });
    const story = t.app.ctx.instagram.upsertDiscoveredStory({
      channelId: channel.id, igMediaId: 'm1', mediaType: 'IMAGE', sourceKind: 'image',
      postedAt: current.toISOString(), expiresAt: new Date(current.getTime() + 3_600_000).toISOString(),
      seenAt: current.toISOString(), targetConfigHash: 'hash',
    }).story;

    const body = (await t.app.inject({ method: 'GET', url, headers: auth })).json();
    expect(body).toMatchObject({ renderFensterAktiv: true, renderFensterStart: '02:00', renderFensterEnde: '05:00' });
    expect(body.queued.map((j: { id: string }) => j.id)).toEqual([running, story.id, urgent, oldest]);
    expect(body.queued[1]).toMatchObject({ jobType: 'instagram_story', title: '@hsbi', status: 'geplant' });
    expect(body.failed).toMatchObject([{ id: broken, title: 'kaputt', status: 'fehler' }]);

    t.app.ctx.einstellungen.update({ renderFensterAktiv: false });
    expect((await t.app.inject({ method: 'GET', url, headers: auth })).json())
      .toMatchObject({ renderFensterAktiv: false, renderFensterStart: '02:00', renderFensterEnde: '05:00' });
  });
});

describe('bulk changes, queue reorder and admin session', () => {
  let t: T;
  let cookie: string;
  beforeEach(async () => {
    t = await createTestApp();
    cookie = await t.loginAdmin();
  });
  afterEach(async () => { await t.cleanup(); });

  const post = (url: string) => t.app.inject({ method: 'POST', url, headers: { cookie } });
  const rendered = (titel: string): string => {
    const b = t.app.ctx.beitraege.createDraft({ titel, einreicherName: 'N' });
    t.app.ctx.beitraege.setStatus(b.id, 'freigegeben');
    t.app.ctx.beitraege.setRenderState(b.id, { renderStatus: 'fertig' });
    return b.id;
  };

  it('notifies public subscribers on neu-rendern', async () => {
    const id = rendered('a');
    let calls = 0;
    t.app.ctx.events.subscribeBeitrag(id, () => { calls += 1; }, () => {});
    await post('/api/admin/beitraege/neu-rendern');
    expect(calls).toBe(1);
  });

  it('keeps items appended after the client loaded the queue', async () => {
    const [a, b, c] = [rendered('a'), rendered('b'), rendered('c')];
    t.app.ctx.queue.replaceOrder([a, b, c]);
    const put = (payload: object) => t.app.inject({ method: 'PUT', url: '/api/admin/queue', headers: { cookie }, payload });

    // The client knows a and b, removes b; c arrived in the meantime.
    expect((await put({ beitragIds: [a], knownIds: [a, b] })).statusCode).toBe(200);
    expect(t.app.ctx.queue.list()).toEqual([a, c]);
    expect((await put({ beitragIds: [a], knownIds: [1] })).statusCode).toBe(400);
    await put({ beitragIds: [a] });
    expect(t.app.ctx.queue.list()).toEqual([a]);
  });

  it('closes the admin stream on logout', async () => {
    const base = await t.app.listen({ port: 0, host: '127.0.0.1' });
    const stream = sseReader(await fetch(`${base}/api/admin/events`, { headers: { cookie } }));
    await post('/api/admin/logout');
    expect(await stream.next()).toBeNull();
  }, 5_000);
});
