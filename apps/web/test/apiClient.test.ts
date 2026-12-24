import { afterEach, describe, expect, it, vi } from 'vitest';
import { ablehnen, freigeben, wiederherstellen, zurueckziehen } from '../src/api/client';

describe('zurueckziehen', () => {
  afterEach(() => vi.restoreAllMocks());

  it('schickt expectedStatus nur, wenn gesetzt', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{"ok":true}'));
    await zurueckziehen('b-1', 'entwurf');
    await zurueckziehen('b-1');
    expect(fetchSpy.mock.calls[0]![1]!.body).toBe('{"expectedStatus":"entwurf"}');
    expect(fetchSpy.mock.calls[1]![1]!.body).toBeUndefined();
  });
});

describe('Moderation', () => {
  afterEach(() => vi.restoreAllMocks());

  it('schickt nur die angegebenen Felder', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'));
    await freigeben('b/1');
    await freigeben('b-1', 'T');
    await freigeben('b-1', { expectedUpdatedAt: 'T', abspielVon: '2027-01-15', abspielBis: null });
    await ablehnen('b-1');
    await ablehnen('b-1', null);
    await ablehnen('b-1', 'Zu lang');
    await ablehnen('b-1', undefined, 'T');
    await ablehnen('b-1', null, 'T');
    await wiederherstellen('b/1');
    expect(fetchSpy.mock.calls.map(([url, init]) => [init!.method, url, init!.body])).toEqual([
      ['POST', '/api/admin/beitraege/b%2F1/freigeben', undefined],
      ['POST', '/api/admin/beitraege/b-1/freigeben', '{"expectedUpdatedAt":"T"}'],
      ['POST', '/api/admin/beitraege/b-1/freigeben', '{"expectedUpdatedAt":"T","abspielVon":"2027-01-15","abspielBis":null}'],
      ['POST', '/api/admin/beitraege/b-1/ablehnen', undefined],
      ['POST', '/api/admin/beitraege/b-1/ablehnen', '{"grund":null}'],
      ['POST', '/api/admin/beitraege/b-1/ablehnen', '{"grund":"Zu lang"}'],
      ['POST', '/api/admin/beitraege/b-1/ablehnen', '{"expectedUpdatedAt":"T"}'],
      ['POST', '/api/admin/beitraege/b-1/ablehnen', '{"grund":null,"expectedUpdatedAt":"T"}'],
      ['POST', '/api/admin/beitraege/b%2F1/wiederherstellen', undefined],
    ]);
  });
});
