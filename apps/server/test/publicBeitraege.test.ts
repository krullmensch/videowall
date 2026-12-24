import { execFileSync } from 'node:child_process';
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

  it('tells clients when a preview could not be converted and serves the original instead', async () => {
    const id = await draft();
    const pfad = t.app.ctx.storage.assetPath('kaputt.mov');
    writeFileSync(pfad, 'kein Video');
    const asset = t.app.ctx.beitraege.addAsset(id, {
      originalName: 'kaputt.mov', typ: 'video', mimeType: 'video/quicktime',
      breite: 10, hoehe: 10, dauer: 5, groesseBytes: 10, pfad,
    });
    expect((await t.app.inject({ url: `/api/assets/${asset.id}/preview/status` })).json()).toEqual({ status: 'failed' });
    const res = await t.app.inject({ url: `/api/assets/${asset.id}/preview` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-preview-status']).toBe('failed');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toBe('kein Video');
  });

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

  it('creates a draft with a play range and omits unset dates', async () => {
    const plain = await t.app.inject({ method: 'POST', url: '/api/beitraege', payload: {} });
    expect(plain.json().beitrag).not.toHaveProperty('abspielVon');
    expect(plain.json().beitrag).not.toHaveProperty('abspielBis');

    const res = await t.app.inject({
      method: 'POST', url: '/api/beitraege',
      payload: { titel: 'T', einreicherName: 'N', abspielVon: '2027-01-15', abspielBis: ' 2027-01-31 ' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().beitrag).toMatchObject({ abspielVon: '2027-01-15', abspielBis: '2027-01-31' });

    const open = await t.app.inject({ method: 'POST', url: '/api/beitraege', payload: { abspielVon: '2027-01-15', abspielBis: null } });
    expect(open.statusCode).toBe(201);
    expect(open.json().beitrag.abspielVon).toBe('2027-01-15');
    expect(open.json().beitrag).not.toHaveProperty('abspielBis');
  });

  it('rejects invalid or inverted play ranges on create', async () => {
    for (const payload of [
      { abspielVon: '2026-02-30' },
      { abspielBis: '15.01.2027' },
      { abspielVon: 20270115 },
      { abspielVon: '2027-02-01', abspielBis: '2027-01-31' },
    ]) {
      const res = await t.app.inject({ method: 'POST', url: '/api/beitraege', payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(typeof res.json().error).toBe('string');
    }
    expect(t.app.ctx.beitraege.listAll()).toEqual([]);
  });

  it('patches, merges and clears the play range', async () => {
    const id = await draft();
    const patch = (payload: object) => t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload });

    const first = await patch({ abspielVon: '2027-01-15', abspielBis: '2027-01-31' });
    expect(first.statusCode).toBe(200);
    expect(first.json().beitrag).toMatchObject({ abspielVon: '2027-01-15', abspielBis: '2027-01-31' });

    // untouched fields stay as they are
    const titleOnly = await patch({ titel: 'Neu' });
    expect(titleOnly.json().beitrag).toMatchObject({ titel: 'Neu', abspielVon: '2027-01-15', abspielBis: '2027-01-31' });

    // merged against existing values: new start after existing end -> 400, nothing changed
    const inverted = await patch({ abspielVon: '2027-02-01' });
    expect(inverted.statusCode).toBe(400);
    expect(inverted.json().error).toBe('Das Enddatum muss am oder nach dem Anfangsdatum liegen.');
    expect(t.app.ctx.beitraege.findById(id)?.abspielVon).toBe('2027-01-15');

    expect((await patch({ abspielBis: '2027-01-01' })).statusCode).toBe(400);
    expect((await patch({ abspielVon: '2026-02-30' })).statusCode).toBe(400);
    expect((await patch({ abspielBis: 5 })).statusCode).toBe(400);

    // moving both at once is fine
    const moved = await patch({ abspielVon: '2027-03-01', abspielBis: '2027-03-31' });
    expect(moved.json().beitrag).toMatchObject({ abspielVon: '2027-03-01', abspielBis: '2027-03-31' });

    // clear one side with null, the other with empty string
    const clearedVon = await patch({ abspielVon: null });
    expect(clearedVon.json().beitrag).not.toHaveProperty('abspielVon');
    expect(clearedVon.json().beitrag.abspielBis).toBe('2027-03-31');
    const clearedBis = await patch({ abspielBis: '' });
    expect(clearedBis.json().beitrag).not.toHaveProperty('abspielBis');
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
    expect(Date.parse(res.json().beitrag.eingereichtAm)).not.toBeNaN();
  });

  it('limits the contact to 254 characters', async () => {
    const id = await draft();
    const max = 'k'.repeat(254);
    for (const [method, url, ok] of [['POST', '/api/beitraege', 201], ['PATCH', `/api/beitraege/${id}`, 200]] as const) {
      const tooLong = await t.app.inject({ method, url, payload: { kontakt: `${max}k` } });
      expect(tooLong.statusCode, method).toBe(400);
      expect(tooLong.json()).toEqual({ error: 'Kontakt darf höchstens 254 Zeichen lang sein.' });
      const res = await t.app.inject({ method, url, payload: { kontakt: max } });
      expect(res.statusCode, method).toBe(ok);
      expect(res.json().beitrag.kontakt).toBe(max);
    }
  });

  it('shows the rejection reason to the submitter', async () => {
    const id = await draft();
    t.app.ctx.beitraege.setStatus(id, 'abgelehnt', { ablehnungsgrund: 'Kein HSBI-Bezug' });
    const res = await t.app.inject({ url: `/api/beitraege/${id}` });
    expect(res.json().beitrag).toMatchObject({ status: 'abgelehnt', ablehnungsgrund: 'Kein HSBI-Bezug' });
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

  it('freezes the content once eingereicht', async () => {
    const id = await draft();
    const a = addImage(id);
    const unused = addImage(id);
    await t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload: { timeline: timeline(a.id) } });
    expect((await t.app.inject({ method: 'POST', url: `/api/beitraege/${id}/einreichen` })).statusCode).toBe(200);
    const before = t.app.ctx.beitraege.findById(id);

    for (const [method, url, payload] of [
      ['PATCH', `/api/beitraege/${id}`, { titel: 'x' }],
      ['POST', `/api/beitraege/${id}/einreichen`, undefined],
      ['DELETE', `/api/beitraege/${id}/assets/${unused.id}`, undefined],
    ] as const) {
      const res = await t.app.inject({ method, url, payload });
      expect(res.statusCode, `${method} ${url}`).toBe(409);
      expect(res.json()).toEqual({ error: 'Beitrag kann nicht mehr bearbeitet werden.' });
    }
    expect(t.app.ctx.beitraege.findById(id)).toEqual(before);
    expect(existsSync(unused.pfad)).toBe(true);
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

  it('zurueckziehen with expectedStatus never deletes a beitrag whose status changed meanwhile', async () => {
    const id = await draft();
    const a = addImage(id);
    const withdraw = (expectedStatus: unknown) =>
      t.app.inject({ method: 'POST', url: `/api/beitraege/${id}/zurueckziehen`, payload: { expectedStatus } });
    for (const invalid of ['freigegeben', '', null, 5]) {
      const res = await withdraw(invalid);
      expect(res.statusCode, String(invalid)).toBe(400);
      expect(res.json()).toEqual({ error: 'expectedStatus muss "entwurf" oder "eingereicht" sein.' });
    }
    expect((await withdraw('eingereicht')).statusCode).toBe(409);

    await t.app.inject({ method: 'PATCH', url: `/api/beitraege/${id}`, payload: { timeline: timeline(a.id) } });
    expect((await t.app.inject({ method: 'POST', url: `/api/beitraege/${id}/einreichen` })).statusCode).toBe(200);
    const before = t.app.ctx.beitraege.findById(id);
    const stale = await withdraw('entwurf');
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: 'Der Status des Beitrags hat sich inzwischen geändert.' });
    expect(t.app.ctx.beitraege.findById(id)).toEqual(before);
    expect(existsSync(a.pfad)).toBe(true);

    expect((await withdraw('eingereicht')).statusCode).toBe(200);
    expect(t.app.ctx.beitraege.findById(id)).toBeNull();
  });

  it('zurueckziehen with expectedStatus entwurf deletes a draft', async () => {
    const id = await draft();
    const a = addImage(id);
    const res = await t.app.inject({ method: 'POST', url: `/api/beitraege/${id}/zurueckziehen`, payload: { expectedStatus: 'entwurf' } });
    expect(res.statusCode).toBe(200);
    expect(t.app.ctx.beitraege.findById(id)).toBeNull();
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

  describe('filmstrip', () => {
    it('serves a sprite for videos and 404s for images', async () => {
      const id = await draft();
      const pfad = t.app.ctx.storage.assetPath('clip.mp4');
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=2.5:r=10',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', pfad]);
      const video = t.app.ctx.beitraege.addAsset(id, {
        originalName: 'clip.mp4', typ: 'video', mimeType: 'video/mp4',
        breite: 320, hoehe: 180, dauer: 2.5, groesseBytes: 1, pfad,
      });
      let res = await t.app.inject({ url: `/api/assets/${video.id}/filmstrip` });
      for (let i = 0; i < 40 && res.statusCode === 202; i++) {
        await new Promise((r) => setTimeout(r, 100));
        res = await t.app.inject({ url: `/api/assets/${video.id}/filmstrip` });
      }
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('image/jpeg');
      expect(res.headers['cache-control']).toBe('private, max-age=86400');
      // 3 frames of 171x96 -> 513x96 JPEG
      const buf = res.rawPayload;
      expect(buf[0]).toBe(0xff);
      expect(buf[1]).toBe(0xd8);
      expect(existsSync(t.app.ctx.storage.videoFilmstripPath(video.id))).toBe(true);

      const image = addImage(id);
      expect((await t.app.inject({ url: `/api/assets/${image.id}/filmstrip` })).statusCode).toBe(404);
      expect((await t.app.inject({ url: '/api/assets/nope/filmstrip' })).statusCode).toBe(404);
    });
  });
});
