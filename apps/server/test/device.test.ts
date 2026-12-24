import { writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_DEVICE_TOKEN } from './helpers.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake')]);
const auth = { authorization: `Bearer ${TEST_DEVICE_TOKEN}` };

describe('device routes', () => {
  let t: T;
  let current: Date;
  beforeEach(async () => {
    current = new Date(2026, 0, 1, 12, 0, 0);
    t = await createTestApp({ now: () => current });
  });
  afterEach(async () => { await t.cleanup(); });

  const dev = (method: 'GET' | 'POST', url: string, payload?: object) => t.app.inject({ method, url, payload, headers: auth });

  function planned(sofort = false): string {
    const b = t.app.ctx.beitraege.createDraft({ titel: 'T', einreicherName: 'N' });
    t.app.ctx.beitraege.setStatus(b.id, 'freigegeben');
    t.app.ctx.beitraege.setRenderState(b.id, { renderStatus: 'geplant' });
    if (sofort) t.app.ctx.beitraege.markSofortRendern(b.id, true);
    return b.id;
  }

  it('rejects missing or wrong token everywhere', async () => {
    const routes: Array<['GET' | 'POST', string]> = [
      ['GET', '/api/device/playlist'], ['POST', '/api/device/heartbeat'], ['GET', '/api/device/render-jobs/next'],
      ['POST', '/api/device/render-jobs/x/status'], ['GET', '/api/device/assets/x'],
    ];
    for (const [method, url] of routes) {
      expect((await t.app.inject({ method, url, payload: method === 'POST' ? {} : undefined })).statusCode, url).toBe(401);
      const wrong = await t.app.inject({ method, url, payload: method === 'POST' ? {} : undefined, headers: { authorization: 'Bearer nope' } });
      expect(wrong.statusCode, url).toBe(401);
    }
  });

  it('lets the device switch laufzeitbalken with a token and only that field', async () => {
    const put = (payload: object, headers: Record<string, string> = auth) =>
      t.app.inject({ method: 'PUT', url: '/api/device/laufzeitbalken', payload, headers });

    expect((await put({ aktiv: false }, {})).statusCode).toBe(401);
    expect((await put({ aktiv: false }, { authorization: 'Bearer nope' })).statusCode).toBe(401);
    for (const payload of [{}, { aktiv: 1 }, { aktiv: 'false' }, { aktiv: false, fps: 25 }, [false]]) {
      expect((await put(payload)).statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(t.app.ctx.einstellungen.get()).toMatchObject({ laufzeitbalken: true, fps: 30 });

    const res = await put({ aktiv: false });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ aktiv: false });
    const cookie = await t.loginAdmin();
    const admin = await t.app.inject({ method: 'GET', url: '/api/admin/einstellungen', headers: { cookie } });
    expect(admin.json().laufzeitbalken).toBe(false);
  });

  it('serves the playlist', async () => {
    const res = await dev('GET', '/api/device/playlist');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ items: [], fallbackId: null, playNow: null, revision: expect.any(Number), fps: expect.any(Number) });
    expect(res.json().rotations).toHaveLength(3);
  });

  it('only hands out jobs inside the render window, or immediately for sofortRendern', async () => {
    t.app.ctx.einstellungen.update({ renderFensterAktiv: true, renderFensterStart: '02:00', renderFensterEnde: '05:00' });
    const normal = planned();
    expect((await dev('GET', '/api/device/render-jobs/next')).statusCode).toBe(204);
    const urgent = planned(true);
    const res = await dev('GET', '/api/device/render-jobs/next');
    expect(res.statusCode).toBe(200);
    expect(res.json().job).toMatchObject({ beitragId: urgent, bezelPx: expect.any(Number), fps: expect.any(Number) });
    t.app.ctx.beitraege.markSofortRendern(urgent, false);
    t.app.ctx.beitraege.setRenderState(urgent, { renderStatus: 'fertig' });
    current = new Date(2026, 0, 1, 3, 0);
    expect((await dev('GET', '/api/device/render-jobs/next')).json().job.beitragId).toBe(normal);
  });

  it('handles an overnight render window', async () => {
    t.app.ctx.einstellungen.update({ renderFensterAktiv: true, renderFensterStart: '23:00', renderFensterEnde: '05:00' });
    const id = planned();
    for (const [h, m, code] of [[12, 0, 204], [22, 59, 204], [5, 0, 204], [23, 0, 200], [2, 30, 200], [4, 59, 200]] as const) {
      current = new Date(2026, 0, 1, h, m);
      expect((await dev('GET', '/api/device/render-jobs/next')).statusCode, `${h}:${m}`).toBe(code);
    }
    expect(id).toBeTruthy();
  });

  it('hands out planned jobs at any time while the render window is off (default), urgent ones first', async () => {
    t.app.ctx.einstellungen.update({ renderFensterStart: '02:00', renderFensterEnde: '05:00' });
    const next = async () => (await dev('GET', '/api/device/render-jobs/next')).json().job.beitragId;
    const normal = planned();
    expect(await next()).toBe(normal);
    current = new Date(2026, 0, 1, 12, 1);
    const urgent = planned(true);
    expect(await next()).toBe(urgent);
    // One job at a time: the next one follows once the worker reported the previous one.
    await dev('POST', `/api/device/render-jobs/${urgent}/status`, { status: 'fertig', dauer: 1 });
    expect(await next()).toBe(normal);
  });

  it('releases waiting jobs on the next poll once an admin turns the render window off', async () => {
    t.app.ctx.einstellungen.update({ renderFensterAktiv: true, renderFensterStart: '02:00', renderFensterEnde: '05:00' });
    const id = planned();
    expect((await dev('GET', '/api/device/render-jobs/next')).statusCode).toBe(204);
    const cookie = await t.loginAdmin();
    const scopes: string[] = [];
    t.app.ctx.events.subscribeAdmin((scope) => scopes.push(scope), () => {});
    const off = await t.app.inject({ method: 'PATCH', url: '/api/admin/einstellungen', headers: { cookie }, payload: { renderFensterAktiv: false } });
    expect(off.json()).toMatchObject({ renderFensterAktiv: false, renderFensterStart: '02:00', renderFensterEnde: '05:00' });
    expect(scopes).toEqual(['dashboard']);
    expect((await dev('GET', '/api/device/render-jobs/next')).json().job.beitragId).toBe(id);
  });

  it('updates render status through laeuft, fehler and fertig', async () => {
    const id = planned();
    expect((await dev('POST', '/api/device/render-jobs/nope/status', { status: 'laeuft' })).statusCode).toBe(404);
    expect((await dev('POST', `/api/device/render-jobs/${id}/status`, { status: 'x' })).statusCode).toBe(400);
    const run = await dev('POST', `/api/device/render-jobs/${id}/status`, { status: 'laeuft', fortschritt: 40 });
    expect(run.json().beitrag).toMatchObject({ renderStatus: 'laeuft', renderFortschritt: 40 });
    const err = await dev('POST', `/api/device/render-jobs/${id}/status`, { status: 'fehler', fehler: 'kaputt' });
    expect(err.json().beitrag).toMatchObject({ renderStatus: 'fehler', renderFehler: 'kaputt' });
    expect(t.app.ctx.queue.list()).toEqual([]);

    const before = (await dev('GET', '/api/device/playlist')).json().revision;
    const done = await dev('POST', `/api/device/render-jobs/${id}/status`, {
      status: 'fertig', dauer: 12.5, vorschauBildBase64: `data:image/png;base64,${PNG.toString('base64')}`,
    });
    expect(done.statusCode).toBe(200);
    expect(done.json().beitrag).toMatchObject({
      renderStatus: 'fertig', renderFortschritt: 100, dauer: 12.5, sofortRendern: false, vorschauBild: `/api/beitraege/${id}/preview`,
    });
    expect(done.json().beitrag.renderFehler).toBeUndefined();
    const preview = await t.app.inject({ url: `/api/beitraege/${id}/preview` });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers['content-type']).toContain('image/png');
    const pl = (await dev('GET', '/api/device/playlist')).json();
    expect(pl.items).toEqual([id]);
    expect(pl.revision).toBe(before + 1);
  });

  it('rejects invalid preview images', async () => {
    const id = planned();
    const bad = await dev('POST', `/api/device/render-jobs/${id}/status`, { status: 'fertig', vorschauBildBase64: Buffer.from('nope').toString('base64') });
    expect(bad.statusCode).toBe(400);
    const big = Buffer.concat([JPG, Buffer.alloc(2 * 1024 * 1024)]).toString('base64');
    expect((await dev('POST', '/api/device/heartbeat', {
      currentBeitragId: null, positionSeconds: 0, ndiActive: false, diskUsedBytes: 0, diskFreeBytes: 0, previewImageBase64: big,
    })).statusCode).toBe(400);
  });

  it('stores heartbeats and exposes them to admin', async () => {
    current = new Date();
    const cookie = await t.loginAdmin();
    const base = { currentBeitragId: null as string | null, positionSeconds: 3, ndiActive: true, diskUsedBytes: 100, diskFreeBytes: 900 };
    expect((await dev('POST', '/api/device/heartbeat', { ...base, positionSeconds: -1 })).statusCode).toBe(400);
    expect((await dev('POST', '/api/device/heartbeat', { ...base, ndiActive: 'yes' })).statusCode).toBe(400);
    expect((await dev('POST', '/api/device/heartbeat', { ...base, diskFreeBytes: -1 })).statusCode).toBe(400);

    const b = t.app.ctx.beitraege.createDraft({ titel: 'Live', einreicherName: 'N' });
    const hb = await dev('POST', '/api/device/heartbeat', { ...base, currentBeitragId: b.id, previewImageBase64: JPG.toString('base64') });
    expect(hb.statusCode).toBe(200);
    expect(hb.json().status.hasPreviewImage).toBe(true);
    current = new Date(Date.now());
    const d = (await t.app.inject({ url: '/api/admin/dashboard', headers: { cookie } })).json();
    expect(d.jetztLaeuft.online).toBe(true);
    expect(d.jetztLaeuft.aktuellerBeitrag.id).toBe(b.id);
    expect(d.speicher).toMatchObject({ macUsedBytes: 100, macFreeBytes: 900 });
    const pv = await t.app.inject({ url: '/api/admin/player/preview', headers: { cookie } });
    expect(pv.statusCode).toBe(200);
    expect(pv.headers['content-type']).toContain('image/jpeg');

    const hb2 = await dev('POST', '/api/device/heartbeat', base);
    expect(hb2.json().status.hasPreviewImage).toBe(true);
    current = new Date(Date.now() + 120_000);
    const stale = (await t.app.inject({ url: '/api/admin/dashboard', headers: { cookie } })).json();
    expect(stale.jetztLaeuft.online).toBe(false);
  });

  it('downloads assets with bearer token and range support', async () => {
    const b = t.app.ctx.beitraege.createDraft({ titel: 'A', einreicherName: 'N' });
    const pfad = t.app.ctx.storage.assetPath('dev-asset.png');
    writeFileSync(pfad, 'hello world');
    const asset = t.app.ctx.beitraege.addAsset(b.id, { originalName: 'a.png', typ: 'bild', mimeType: 'image/png', breite: 1, hoehe: 1, groesseBytes: 11, pfad });
    const res = await dev('GET', `/api/device/assets/${asset.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('hello world');
    const part = await t.app.inject({ url: `/api/device/assets/${asset.id}`, headers: { ...auth, range: 'bytes=0-4' } });
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe('hello');
    expect((await dev('GET', '/api/device/assets/nope')).statusCode).toBe(404);
  });

  describe('play range', () => {
    const playlist = async () => (await dev('GET', '/api/device/playlist')).json();
    function queued(range: { abspielVon?: string; abspielBis?: string } = {}): string {
      const id = planned();
      t.app.ctx.beitraege.setRenderState(id, { renderStatus: 'fertig' });
      t.app.ctx.beitraege.updateDraft(id, range);
      t.app.ctx.queue.appendIfAbsent(id);
      return id;
    }

    it('leaves out contributions outside their play range but keeps their files', async () => {
      const always = queued();
      const future = queued({ abspielVon: '2026-01-02' });
      const expired = queued({ abspielBis: '2025-12-31' });
      const today = queued({ abspielVon: '2026-01-01', abspielBis: '2026-01-01' });
      t.app.ctx.queue.setPlayNow(expired);
      const p = await playlist();
      expect(p.items).toEqual([always, today]);
      expect(p.keepMediaIds).toEqual([future, expired]);
      expect(p.playNow).toBeNull();
      expect(t.app.ctx.queue.list()).toEqual([always, future, expired, today]);

      t.app.ctx.queue.setPlayNow(today);
      expect((await playlist()).playNow).toBe(today);
    });

    it('switches at local midnight and bumps the revision exactly once', async () => {
      current = new Date(2026, 0, 1, 23, 59, 59);
      const ending = queued({ abspielBis: '2026-01-01' });
      const starting = queued({ abspielVon: '2026-01-02' });
      const before = await playlist();
      expect(before).toMatchObject({ items: [ending], keepMediaIds: [starting] });
      expect((await playlist()).revision).toBe(before.revision);

      current = new Date(2026, 0, 2, 0, 0, 0);
      const after = await playlist();
      expect(after).toMatchObject({ items: [starting], keepMediaIds: [ending], revision: before.revision + 1 });
      expect((await playlist()).revision).toBe(before.revision + 1);
    });

    it('still bumps at midnight after a mutation that left the active items unchanged', async () => {
      const always = queued();
      const starting = queued({ abspielVon: '2026-01-02' });
      await playlist();
      t.app.ctx.queue.setPlayNow(always);
      const before = await playlist();

      current = new Date(2026, 0, 2, 0, 0, 0);
      expect(await playlist()).toMatchObject({ items: [always, starting], revision: before.revision + 1 });
    });

    it('does not bump twice when a queue mutation changed the active items', async () => {
      queued();
      const before = await playlist();
      const id = queued();
      const after = await playlist();
      expect(after.items).toContain(id);
      expect(after.revision).toBe(before.revision + 1);
      expect((await playlist()).revision).toBe(before.revision + 1);
    });
  });
});
