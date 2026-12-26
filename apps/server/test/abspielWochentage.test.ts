import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_DEVICE_TOKEN } from './helpers.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

// Local noon, because the schedule follows the local calendar day of the server.
const MONDAY = new Date(2026, 11, 28, 12);
const TUESDAY = new Date(2026, 11, 29, 12);
const INVALID = { error: 'Ungültige Wochentage (erwartet 1–7).' };

describe('abspielWochentage', () => {
  let t: T;
  let cookie: string;
  let current: Date;
  beforeEach(async () => {
    current = MONDAY;
    t = await createTestApp({ now: () => current });
    cookie = await t.loginAdmin();
  });
  afterEach(async () => { await t.cleanup(); });

  const admin = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
    t.app.inject({ method, url, payload, headers: { cookie } });
  const pub = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => t.app.inject({ method, url, payload });
  const playlist = async () => (await t.app.inject({
    method: 'GET', url: '/api/device/playlist', headers: { authorization: `Bearer ${TEST_DEVICE_TOKEN}` },
  })).json();
  const stored = (id: string) => t.app.ctx.beitraege.findById(id)?.abspielWochentage;
  const revision = () => t.app.ctx.queue.getPlaylistState().revision;

  function submitted(): string {
    const { id } = t.app.ctx.beitraege.createDraft({ titel: 'T', einreicherName: 'N' });
    t.app.ctx.beitraege.setStatus(id, 'eingereicht');
    return id;
  }
  function queued(abspielWochentage: number[] | null = null): string {
    const id = submitted();
    t.app.ctx.beitraege.setStatus(id, 'freigegeben');
    t.app.ctx.beitraege.setRenderState(id, { renderStatus: 'fertig' });
    t.app.ctx.beitraege.updateDraft(id, { abspielWochentage });
    t.app.ctx.queue.appendIfAbsent(id);
    return id;
  }

  it('stores a sorted JSON array and NULL without a restriction', () => {
    const id = queued([1, 3]);
    const raw = () => t.app.ctx.db.prepare('SELECT abspiel_wochentage AS w FROM beitraege WHERE id = ?').get(id);
    expect(raw()).toEqual({ w: '[1,3]' });
    t.app.ctx.beitraege.updateDraft(id, { titel: 'Neu' });
    expect(stored(id)).toEqual([1, 3]);
    t.app.ctx.beitraege.updateDraft(id, { abspielWochentage: null });
    expect(raw()).toEqual({ w: null });
    expect(t.app.ctx.beitraege.findById(id)).not.toHaveProperty('abspielWochentage');
  });

  describe('PATCH /api/admin/beitraege/:id', () => {
    it('persists normalized weekdays and shows them on the dashboard', async () => {
      const id = queued();
      const res = await admin('PATCH', `/api/admin/beitraege/${id}`, { abspielWochentage: [3, 1, 3] });
      expect(res.statusCode).toBe(200);
      expect(res.json().beitrag.abspielWochentage).toEqual([1, 3]);
      expect(stored(id)).toEqual([1, 3]);
      const dashboard = (await admin('GET', '/api/admin/dashboard')).json();
      expect(dashboard.queue[0].beitrag.abspielWochentage).toEqual([1, 3]);
    });

    it('bumps the playlist revision only when a queued contribution changes', async () => {
      const id = queued();
      const before = revision();
      await admin('PATCH', `/api/admin/beitraege/${id}`, { abspielWochentage: [1, 3] });
      expect(revision()).toBe(before + 1);
      await admin('PATCH', `/api/admin/beitraege/${id}`, { abspielWochentage: [3, 1] });
      expect(revision()).toBe(before + 1);
      await admin('PATCH', `/api/admin/beitraege/${id}`, { abspielWochentage: null });
      expect(revision()).toBe(before + 2);
      await admin('PATCH', `/api/admin/beitraege/${submitted()}`, { abspielWochentage: [1] });
      expect(revision()).toBe(before + 2);
    });

    it('rejects invalid values without changing anything', async () => {
      const id = queued([2]);
      const before = revision();
      for (const abspielWochentage of [[0], [8], ['1'], [1.5], 'Mo', 3]) {
        const res = await admin('PATCH', `/api/admin/beitraege/${id}`, { abspielWochentage, abspielVon: '2027-01-01' });
        expect(res.statusCode, JSON.stringify(abspielWochentage)).toBe(400);
        expect(res.json()).toEqual(INVALID);
      }
      expect(stored(id)).toEqual([2]);
      expect(t.app.ctx.beitraege.findById(id)).not.toHaveProperty('abspielVon');
      expect(revision()).toBe(before);
    });

    it('clears the restriction for all seven days, an empty list and null', async () => {
      const id = queued();
      for (const abspielWochentage of [[1, 2, 3, 4, 5, 6, 7], [], null]) {
        t.app.ctx.beitraege.updateDraft(id, { abspielWochentage: [5] });
        const res = await admin('PATCH', `/api/admin/beitraege/${id}`, { abspielWochentage });
        expect(res.statusCode).toBe(200);
        expect(res.json().beitrag).not.toHaveProperty('abspielWochentage');
        expect(stored(id)).toBeUndefined();
      }
    });

    it('changes dates and weekdays independently of each other', async () => {
      const id = queued([1]);
      await admin('PATCH', `/api/admin/beitraege/${id}`, { abspielVon: '2026-12-01' });
      expect(t.app.ctx.beitraege.findById(id)).toMatchObject({ abspielVon: '2026-12-01', abspielWochentage: [1] });
      await admin('PATCH', `/api/admin/beitraege/${id}`, { abspielWochentage: [2] });
      expect(t.app.ctx.beitraege.findById(id)).toMatchObject({ abspielVon: '2026-12-01', abspielWochentage: [2] });
    });
  });

  describe('POST /api/admin/beitraege/:id/freigeben', () => {
    it('stores weekdays with or without a play range', async () => {
      const both = submitted();
      const range = { abspielVon: '2026-12-01', abspielBis: '2027-01-31' };
      const res = await admin('POST', `/api/admin/beitraege/${both}/freigeben`, { ...range, abspielWochentage: [5, 1] });
      expect(res.statusCode).toBe(200);
      expect(res.json().beitrag).toMatchObject({ status: 'freigegeben', ...range, abspielWochentage: [1, 5] });

      const only = submitted();
      expect((await admin('POST', `/api/admin/beitraege/${only}/freigeben`, { abspielWochentage: [7] })).statusCode).toBe(200);
      expect(stored(only)).toEqual([7]);
    });

    it('rejects invalid weekdays without approving', async () => {
      const id = submitted();
      const res = await admin('POST', `/api/admin/beitraege/${id}/freigeben`, { abspielWochentage: [8] });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual(INVALID);
      expect(t.app.ctx.beitraege.findById(id)?.status).toBe('eingereicht');
    });
  });

  describe('public routes', () => {
    it('ignore weekdays when creating and editing a draft', async () => {
      const created = await pub('POST', '/api/beitraege', { titel: 'T', einreicherName: 'N', abspielWochentage: [1, 3] });
      expect(created.statusCode).toBe(201);
      expect(created.json().beitrag).not.toHaveProperty('abspielWochentage');
      const { id } = created.json().beitrag;
      expect(stored(id)).toBeUndefined();

      const patched = await pub('PATCH', `/api/beitraege/${id}`, { titel: 'Neu', abspielWochentage: [2] });
      expect(patched.statusCode).toBe(200);
      expect(patched.json().beitrag.titel).toBe('Neu');
      expect(patched.json().beitrag).not.toHaveProperty('abspielWochentage');
      expect(stored(id)).toBeUndefined();
    });

    it('neither reveal nor change weekdays set by an admin', async () => {
      const { id } = t.app.ctx.beitraege.createDraft({ titel: 'T', einreicherName: 'N' });
      await admin('PATCH', `/api/admin/beitraege/${id}`, { abspielWochentage: [1, 3] });
      for (const res of [
        await pub('GET', `/api/beitraege/${id}`),
        await pub('PATCH', `/api/beitraege/${id}`, { titel: 'Neu', abspielWochentage: null }),
      ]) {
        expect(res.statusCode).toBe(200);
        expect(res.json().beitrag).not.toHaveProperty('abspielWochentage');
      }
      expect(stored(id)).toEqual([1, 3]);
    });
  });

  describe('GET /api/device/playlist', () => {
    it('plays only on matching weekdays but keeps the files', async () => {
      const always = queued();
      const id = queued([1, 3]);
      const monday = await playlist();
      expect(monday).toMatchObject({ items: [always, id], keepMediaIds: [] });

      current = TUESDAY;
      const tuesday = await playlist();
      expect(tuesday).toMatchObject({ items: [always], keepMediaIds: [id], revision: monday.revision + 1 });
      expect((await playlist()).revision).toBe(tuesday.revision);
      expect(t.app.ctx.queue.list()).toEqual([always, id]);
    });

    it('pauses a Monday contribution on a Wednesday inside its valid play range', async () => {
      const id = queued([1]);
      t.app.ctx.beitraege.updateDraft(id, { abspielVon: '2026-12-01', abspielBis: '2027-01-31' });
      expect(await playlist()).toMatchObject({ items: [id], keepMediaIds: [] });
      current = new Date(2026, 11, 30, 12);
      expect(await playlist()).toMatchObject({ items: [], keepMediaIds: [id] });
      expect((await admin('POST', '/api/admin/queue/play-now', { beitragId: id })).statusCode).toBe(409);
    });

    it('requires the play range as well', async () => {
      const id = queued([1]);
      t.app.ctx.beitraege.updateDraft(id, { abspielVon: '2026-12-29' });
      expect(await playlist()).toMatchObject({ items: [], keepMediaIds: [id] });
    });

    it('treats DST transition days as Sundays from the first to the last minute', async () => {
      const sunday = queued([7]);
      const others = queued([1, 6]);
      for (const [month, day] of [[2, 29], [9, 25]]) {
        for (const [hour, minute] of [[0, 0], [12, 0], [23, 59]]) {
          current = new Date(2026, month, day, hour, minute);
          expect(await playlist(), current.toString()).toMatchObject({ items: [sunday], keepMediaIds: [others] });
        }
      }
    });
  });

  it('allows play-now only on matching weekdays', async () => {
    const id = queued([1, 3]);
    expect((await admin('POST', '/api/admin/queue/play-now', { beitragId: id })).statusCode).toBe(200);
    expect((await playlist()).playNow).toBe(id);

    current = TUESDAY;
    const before = t.app.ctx.queue.getPlaylistState();
    expect((await admin('POST', '/api/admin/queue/play-now', { beitragId: id })).statusCode).toBe(409);
    expect(t.app.ctx.queue.getPlaylistState()).toEqual(before);
    expect((await playlist()).playNow).toBeNull();
  });
});
