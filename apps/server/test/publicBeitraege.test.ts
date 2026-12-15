import { existsSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Asset } from '@videowand/shared';
import { createTestApp } from './helpers.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

describe('public beitraege routes', () => {
  let t: T;
  beforeEach(async () => { t = await createTestApp(); });
  afterEach(async () => { await t.cleanup(); });

  const timeline = (assetId: string, clips: Array<Record<string, unknown>> = [{}]) => ({
    version: 1,
    clips: clips.map((c, i) => ({ id: `c${i}`, assetId, bereich: 'alle', start: 0, dauer: 5, einpassung: 'füllen', ...c })),
  });

  async function draft(payload: object = { titel: 'T', einreicherName: 'N' }) {
    const res = await t.app.inject({ method: 'POST', url: '/api/beitraege', payload });
    expect(res.statusCode).toBe(201);
    return res.json().beitrag.id as string;
  }

  function addImage(beitragId: string, content = 'hello world'): Asset {
    const pfad = t.app.ctx.storage.assetPath(`asset-${Math.random().toString(36).slice(2)}.png`);
    writeFileSync(pfad, content);
    return t.app.ctx.beitraege.addAsset(beitragId, {
      originalName: 'a.png', typ: 'bild', mimeType: 'image/png',
      breite: 10, hoehe: 10, groesseBytes: content.length, pfad,
    });
  }

  it('returns public settings', async () => {
    t.app.ctx.einstellungen.update({ bezelPx: 99, fps: 30 });
    const res = await t.app.inject({ url: '/api/einstellungen/public' });
    expect(res.json()).toEqual({ bezelPx: 99, fps: 30 });
  });

  it('creates, gets and patches a draft', async () => {
    const id = await draft({});
    const got = await t.app.inject({ url: `/api/beitraege/${id}` });
    expect(got.statusCode).toBe(200);
    expect(got.json().assets).toEqual([]);
    const patched = await t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload: { titel: 'Neu', einreicherName: 'Ich', kontakt: 'x@y.de' } });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().beitrag).toMatchObject({ titel: 'Neu', einreicherName: 'Ich', kontakt: 'x@y.de' });
    expect((await t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload: { titel: 5 } })).statusCode).toBe(400);
    expect((await t.app.inject({ url: '/api/beitraege/nope' })).statusCode).toBe(404);
  });

  it('rejects submit without title, submitter or clips', async () => {
    const noTitle = await draft({ einreicherName: 'N' });
    expect((await t.app.inject({ method: 'POST', url: `/api/beitraege/${noTitle}/einreichen` })).statusCode).toBe(400);
    const noName = await draft({ titel: 'T' });
    expect((await t.app.inject({ method: 'POST', url: `/api/beitraege/${noName}/einreichen` })).statusCode).toBe(400);
    const noClips = await draft();
    expect((await t.app.inject({ method: 'POST', url: `/api/beitraege/${noClips}/einreichen` })).statusCode).toBe(400);
  });

  it('rejects overlapping timeline', async () => {
    const id = await draft();
    const a = addImage(id);
    const res = await t.app.inject({
      method: 'PATCH', url: `/api/beitraege/${id}`,
      payload: { timeline: timeline(a.id, [{ bereich: 'alle' }, { bereich: 1 }]) },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Ungültige Timeline.');
  });

  it('submits a valid timeline and computes dauer', async () => {
    const id = await draft();
    const a = addImage(id);
    const p = await t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload: { timeline: timeline(a.id) } });
    expect(p.statusCode).toBe(200);
    const res = await t.app.inject({ method: 'POST', url: `/api/beitraege/${id}/einreichen` });
    expect(res.statusCode).toBe(200);
    expect(res.json().beitrag.status).toBe('eingereicht');
    expect(res.json().beitrag.dauer).toBe(5);
  });

  it('returns 409 once freigegeben', async () => {
    const id = await draft();
    const a = addImage(id);
    t.app.ctx.beitraege.setStatus(id, 'freigegeben');
    expect((await t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload: { titel: 'x' } })).statusCode).toBe(409);
    expect((await t.app.inject({ method: 'POST', url: `/api/beitraege/${id}/einreichen` })).statusCode).toBe(409);
    expect((await t.app.inject({ method: 'POST', url: `/api/beitraege/${id}/zurueckziehen` })).statusCode).toBe(409);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/beitraege/${id}/assets/${a.id}` })).statusCode).toBe(409);
  });

  it('zurueckziehen deletes row and files', async () => {
    const id = await draft();
    const a = addImage(id);
    await t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload: { timeline: timeline(a.id) } });
    await t.app.inject({ method: 'POST', url: `/api/beitraege/${id}/einreichen` });
    expect(existsSync(a.pfad)).toBe(true);
    const res = await t.app.inject({ method: 'POST', url: `/api/beitraege/${id}/zurueckziehen` });
    expect(res.statusCode).toBe(200);
    expect((await t.app.inject({ url: `/api/beitraege/${id}` })).statusCode).toBe(404);
    expect(existsSync(a.pfad)).toBe(false);
  });

  it('deletes assets only when unreferenced', async () => {
    const id = await draft();
    const a = addImage(id);
    await t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload: { timeline: timeline(a.id) } });
    const blocked = await t.app.inject({ method: 'DELETE', url: `/api/beitraege/${id}/assets/${a.id}` });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toBe('Datei wird noch in der Timeline verwendet.');
    await t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload: { timeline: { version: 1, clips: [] } } });
    const ok = await t.app.inject({ method: 'DELETE', url: `/api/beitraege/${id}/assets/${a.id}` });
    expect(ok.statusCode).toBe(200);
    expect(existsSync(a.pfad)).toBe(false);
    expect(t.app.ctx.beitraege.findAssetById(a.id)).toBeNull();
  });

  it('serves asset files with range support', async () => {
    const id = await draft();
    const a = addImage(id, 'hello world');
    const full = await t.app.inject({ url: `/api/assets/${a.id}/file` });
    expect(full.statusCode).toBe(200);
    expect(full.body).toBe('hello world');
    expect(full.headers['accept-ranges']).toBe('bytes');
    const head = await t.app.inject({ method: 'HEAD', url: `/api/assets/${a.id}/file` });
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-length']).toBe('11');
    expect(head.body).toBe('');
    const part = await t.app.inject({ url: `/api/assets/${a.id}/file`, headers: { range: 'bytes=0-4' } });
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe('hello');
    expect(part.headers['content-range']).toBe('bytes 0-4/11');
    const bad = await t.app.inject({ url: `/api/assets/${a.id}/file`, headers: { range: 'bytes=50-60' } });
    expect(bad.statusCode).toBe(416);
    expect(bad.headers['content-range']).toBe('bytes */11');
    expect((await t.app.inject({ url: '/api/assets/nope/file' })).statusCode).toBe(404);
  });
});
