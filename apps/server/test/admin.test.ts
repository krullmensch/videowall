import { existsSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_DEVICE_TOKEN } from './helpers.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

describe('admin routes', () => {
  let t: T;
  let cookie: string;
  beforeEach(async () => { t = await createTestApp(); cookie = await t.loginAdmin(); });
  afterEach(async () => { await t.cleanup(); });

  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    t.app.inject({ method, url, payload, headers: { cookie } });
  const dashboard = async () => (await call('GET', '/api/admin/dashboard')).json();

  function submitted(titel = 'T'): string {
    const b = t.app.ctx.beitraege.createDraft({ titel, einreicherName: 'N' });
    t.app.ctx.beitraege.setStatus(b.id, 'eingereicht');
    return b.id;
  }
  function rendered(): string {
    const id = submitted();
    t.app.ctx.beitraege.setStatus(id, 'freigegeben');
    t.app.ctx.beitraege.setRenderState(id, { renderStatus: 'fertig', renderFortschritt: 100 });
    return id;
  }

  it('rejects all admin endpoints without cookie', async () => {
    const routes: Array<['GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', string]> = [
      ['GET', '/api/admin/dashboard'], ['GET', '/api/admin/player/preview'],
      ['POST', '/api/admin/beitraege/x/freigeben'], ['POST', '/api/admin/beitraege/x/ablehnen'],
      ['POST', '/api/admin/beitraege/x/sofort-rendern'], ['POST', '/api/admin/beitraege/x/archivieren'],
      ['DELETE', '/api/admin/beitraege/x'], ['PATCH', '/api/admin/beitraege/x'], ['POST', '/api/admin/archiv/cleanup'],
      ['PUT', '/api/admin/queue'], ['POST', '/api/admin/queue/play-now'],
      ['DELETE', '/api/admin/queue/x'], ['GET', '/api/admin/einstellungen'], ['PATCH', '/api/admin/einstellungen'],
    ];
    for (const [method, url] of routes) {
      const res = await t.app.inject({ method, url, payload: method === 'GET' || method === 'DELETE' ? undefined : {} });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it('approves into render list but not queue', async () => {
    const id = submitted();
    expect((await dashboard()).eingang).toHaveLength(1);
    const res = await call('POST', `/api/admin/beitraege/${id}/freigeben`);
    expect(res.statusCode).toBe(200);
    expect(res.json().beitrag).toMatchObject({ status: 'freigegeben', renderStatus: 'geplant', renderFortschritt: 0 });
    const d = await dashboard();
    expect(d.renderListe.map((b: { id: string }) => b.id)).toEqual([id]);
    expect(d.renderListe[0].renderStatus).toBe('geplant');
    expect(d.queue).toEqual([]);
    expect(d.eingang).toEqual([]);
    expect((await call('POST', `/api/admin/beitraege/${id}/freigeben`)).statusCode).toBe(409);
    expect((await call('POST', '/api/admin/beitraege/nope/freigeben')).statusCode).toBe(404);
  });

  it('rejects queue changes for unrendered contributions without mutation', async () => {
    const id = submitted();
    await call('POST', `/api/admin/beitraege/${id}/freigeben`);
    const before = t.app.ctx.queue.getPlaylistState();
    expect((await call('PUT', '/api/admin/queue', { beitragIds: [id] })).statusCode).toBe(400);
    const notApproved = submitted('x');
    expect((await call('PUT', '/api/admin/queue', { beitragIds: [notApproved] })).statusCode).toBe(400);
    expect((await call('PUT', '/api/admin/queue', { beitragIds: 'x' })).statusCode).toBe(400);
    expect((await call('POST', '/api/admin/queue/play-now', { beitragId: id })).statusCode).toBe(400);
    expect(t.app.ctx.queue.getPlaylistState()).toEqual(before);
  });

  it('reorders, plays now and removes rendered contributions', async () => {
    const a = rendered();
    const b = rendered();
    t.app.ctx.queue.appendIfAbsent(a);
    t.app.ctx.queue.appendIfAbsent(b);
    const rev = t.app.ctx.queue.getPlaylistState().revision;
    expect((await call('PUT', '/api/admin/queue', { beitragIds: [a, a] })).statusCode).toBe(400);
    const put = await call('PUT', '/api/admin/queue', { beitragIds: [b, a] });
    expect(put.statusCode).toBe(200);
    expect(put.json().playlist).toMatchObject({ items: [b, a], revision: rev + 1 });
    const play = await call('POST', '/api/admin/queue/play-now', { beitragId: a });
    expect(play.json().playlist).toMatchObject({ playNow: a, revision: rev + 2 });
    const del = await call('DELETE', `/api/admin/queue/${a}`);
    expect(del.json().playlist.items).toEqual([b]);
    expect(del.json().playlist.playNow).toBeNull();
    expect((await dashboard()).queue.map((q: { beitrag: { id: string } }) => q.beitrag.id)).toEqual([b]);
  });

  it('handles sofort-rendern, ablehnen, archivieren and delete', async () => {
    const e = submitted();
    expect((await call('POST', `/api/admin/beitraege/${e}/sofort-rendern`)).statusCode).toBe(409);
    await call('POST', `/api/admin/beitraege/${e}/freigeben`);
    const so = await call('POST', `/api/admin/beitraege/${e}/sofort-rendern`);
    expect(so.statusCode).toBe(200);
    expect(so.json().beitrag).toMatchObject({ sofortRendern: true, renderStatus: 'geplant' });
    expect((await call('POST', '/api/admin/beitraege/nope/sofort-rendern')).statusCode).toBe(404);

    const rej = await call('POST', `/api/admin/beitraege/${e}/ablehnen`);
    expect(rej.json().beitrag.status).toBe('abgelehnt');
    expect((await dashboard()).abgelehnte).toHaveLength(1);

    const r = rendered();
    t.app.ctx.queue.appendIfAbsent(r);
    t.app.ctx.einstellungen.update({ notfallBeitragId: r });
    const arch = await call('POST', `/api/admin/beitraege/${r}/archivieren`);
    expect(arch.json().beitrag.status).toBe('archiviert');
    expect(t.app.ctx.queue.list()).toEqual([]);
    expect(t.app.ctx.einstellungen.get().notfallBeitragId).toBeNull();
    expect((await dashboard()).archivierte).toHaveLength(1);

    const d = rendered();
    t.app.ctx.queue.appendIfAbsent(d);
    const pfad = t.app.ctx.storage.assetPath('del.png');
    writeFileSync(pfad, 'x');
    t.app.ctx.beitraege.addAsset(d, { originalName: 'a.png', typ: 'bild', mimeType: 'image/png', breite: 1, hoehe: 1, groesseBytes: 1, pfad });
    const prev = t.app.ctx.storage.writePreview(d, Buffer.from('p'), 'image/png');
    expect((await call('DELETE', `/api/admin/beitraege/${d}`)).json()).toEqual({ ok: true });
    expect(existsSync(pfad)).toBe(false);
    expect(existsSync(prev)).toBe(false);
    expect(t.app.ctx.beitraege.findById(d)).toBeNull();
    expect(t.app.ctx.queue.list()).toEqual([]);
    expect((await call('DELETE', `/api/admin/beitraege/${d}`)).statusCode).toBe(404);
  });

  it('updates and clears the play range of any contribution', async () => {
    const id = submitted();
    const res = await call('PATCH', `/api/admin/beitraege/${id}`, { abspielVon: '2027-01-15', abspielBis: '2027-01-31' });
    expect(res.statusCode).toBe(200);
    expect(res.json().beitrag).toMatchObject({ id, abspielVon: '2027-01-15', abspielBis: '2027-01-31' });
    expect(res.json().beitrag).not.toHaveProperty('assets');

    // works for non-editable states too
    t.app.ctx.beitraege.setStatus(id, 'freigegeben');
    const approved = await call('PATCH', `/api/admin/beitraege/${id}`, { abspielBis: '2027-02-28' });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().beitrag).toMatchObject({ status: 'freigegeben', abspielVon: '2027-01-15', abspielBis: '2027-02-28' });

    const cleared = await call('PATCH', `/api/admin/beitraege/${id}`, { abspielVon: null, abspielBis: '' });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().beitrag).not.toHaveProperty('abspielVon');
    expect(cleared.json().beitrag).not.toHaveProperty('abspielBis');

    // empty body is a no-op
    expect((await call('PATCH', `/api/admin/beitraege/${id}`, {})).statusCode).toBe(200);
  });

  it('validates admin play range updates', async () => {
    const id = submitted();
    await call('PATCH', `/api/admin/beitraege/${id}`, { abspielVon: '2027-01-15', abspielBis: '2027-01-31' });
    expect((await call('PATCH', '/api/admin/beitraege/nope', { abspielVon: '2027-01-15' })).statusCode).toBe(404);
    expect((await call('PATCH', `/api/admin/beitraege/${id}`, { abspielVon: '2026-02-30' })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/admin/beitraege/${id}`, { abspielBis: 20270131 })).statusCode).toBe(400);
    const inverted = await call('PATCH', `/api/admin/beitraege/${id}`, { abspielVon: '2027-02-01' });
    expect(inverted.statusCode).toBe(400);
    expect(inverted.json().error).toBe('Das Enddatum muss am oder nach dem Anfangsdatum liegen.');
    expect((await call('PATCH', `/api/admin/beitraege/${id}`, { abspielBis: '2027-01-01' })).statusCode).toBe(400);
    expect(t.app.ctx.beitraege.findById(id)).toMatchObject({ abspielVon: '2027-01-15', abspielBis: '2027-01-31' });
  });

  it('patches and validates einstellungen', async () => {
    const ok = await call('PATCH', '/api/admin/einstellungen', {
      bezelPx: 20, fps: 25, drehungProMonitor: ['ccw', 'cw', 'ccw'], renderFensterStart: '22:30', renderFensterEnde: '06:00', archivZiel: '/tmp/x',
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ bezelPx: 20, fps: 25, drehungProMonitor: ['ccw', 'cw', 'ccw'], renderFensterStart: '22:30', renderFensterEnde: '06:00', archivZiel: '/tmp/x' });
    expect((await call('GET', '/api/admin/einstellungen')).json().bezelPx).toBe(20);

    const before = t.app.ctx.einstellungen.get();
    const unrendered = submitted();
    t.app.ctx.beitraege.setStatus(unrendered, 'freigegeben');
    const bad: object[] = [
      { bezelPx: -5 }, { bezelPx: 1.5 }, { fps: 10 }, { fps: 61 }, { drehungProMonitor: ['cw', 'cw'] },
      { drehungProMonitor: ['cw', 'cw', 'x'] }, { renderFensterStart: '25:00' }, { renderFensterEnde: '7:00' },
      { notfallBeitragId: unrendered }, { notfallBeitragId: 'nope' }, { archivZiel: 5 },
    ];
    for (const payload of bad) expect((await call('PATCH', '/api/admin/einstellungen', payload)).statusCode, JSON.stringify(payload)).toBe(400);
    expect(t.app.ctx.einstellungen.get()).toEqual(before);

    const good = rendered();
    expect((await call('PATCH', '/api/admin/einstellungen', { notfallBeitragId: good })).json().notfallBeitragId).toBe(good);
    expect((await call('PATCH', '/api/admin/einstellungen', { notfallBeitragId: null })).json().notfallBeitragId).toBeNull();
  });

  it('stores laufzeitbalken and forwards it to the device playlist', async () => {
    const playlist = async () => (await t.app.inject({
      method: 'GET', url: '/api/device/playlist', headers: { authorization: `Bearer ${TEST_DEVICE_TOKEN}` },
    })).json();
    expect((await playlist()).laufzeitbalken).toBe(true);

    const off = await call('PATCH', '/api/admin/einstellungen', { laufzeitbalken: false });
    expect(off.json().laufzeitbalken).toBe(false);
    expect((await playlist()).laufzeitbalken).toBe(false);

    expect((await call('PATCH', '/api/admin/einstellungen', { laufzeitbalken: 'nein' })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/admin/einstellungen', { bezelPx: 20 })).json().laufzeitbalken).toBe(false);
  });

  it('returns 404 for player preview before heartbeat', async () => {
    expect((await call('GET', '/api/admin/player/preview')).statusCode).toBe(404);
  });

  it('bumps the playlist revision once when the play range of a queued contribution changes', async () => {
    const playlist = async () => (await t.app.inject({
      method: 'GET', url: '/api/device/playlist', headers: { authorization: `Bearer ${TEST_DEVICE_TOKEN}` },
    })).json();
    const id = rendered();
    t.app.ctx.queue.appendIfAbsent(id);
    const before = await playlist();
    expect(before.items).toEqual([id]);

    expect((await call('PATCH', `/api/admin/beitraege/${id}`, { abspielVon: '9999-01-01' })).statusCode).toBe(200);
    expect(t.app.ctx.queue.getPlaylistState().revision).toBe(before.revision + 1);
    expect(await playlist()).toMatchObject({ items: [], keepMediaIds: [id], revision: before.revision + 1 });

    // Same value, or a contribution that is not queued: nothing to announce.
    await call('PATCH', `/api/admin/beitraege/${id}`, { abspielVon: '9999-01-01' });
    await call('PATCH', `/api/admin/beitraege/${rendered()}`, { abspielVon: '9999-01-01' });
    expect(t.app.ctx.queue.getPlaylistState().revision).toBe(before.revision + 1);
  });

  it('refuses play-now outside the play range', async () => {
    const id = rendered();
    t.app.ctx.queue.appendIfAbsent(id);
    for (const range of [{ abspielVon: '9999-01-01', abspielBis: null }, { abspielVon: null, abspielBis: '2000-01-01' }]) {
      t.app.ctx.beitraege.updateDraft(id, range);
      const before = t.app.ctx.queue.getPlaylistState();
      const res = await call('POST', '/api/admin/queue/play-now', { beitragId: id });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'Beitrag liegt außerhalb seines Abspielzeitraums.' });
      expect(t.app.ctx.queue.getPlaylistState()).toEqual(before);
    }
  });

  it('approves only the version the admin has seen when expectedUpdatedAt is sent', async () => {
    const id = submitted();
    const url = `/api/admin/beitraege/${id}/freigeben`;
    expect((await call('POST', url, { expectedUpdatedAt: 5 })).statusCode).toBe(400);
    expect((await call('POST', url, { expectedUpdatedAt: null })).statusCode).toBe(400);
    const stale = await call('POST', url, { expectedUpdatedAt: '2000-01-01T00:00:00.000Z' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: 'Der Beitrag wurde zwischenzeitlich geändert. Bitte Ansicht aktualisieren und erneut prüfen.' });
    expect(t.app.ctx.beitraege.findById(id)?.status).toBe('eingereicht');

    const { aktualisiertAm } = (await dashboard()).eingang[0].beitrag;
    const ok = await call('POST', url, { expectedUpdatedAt: aktualisiertAm });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().beitrag.status).toBe('freigegeben');
  });
});
