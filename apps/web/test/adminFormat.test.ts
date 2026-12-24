import type { AdminDashboardResponse, Asset, Beitrag, Clip } from '@videowand/shared';
import { describe, expect, it } from 'vitest';
import { abspielStatus, deriveDashboardView, firstPreviewAsset, kontaktHref } from '../src/lib/adminFormat';

const NOW = new Date(2026, 11, 23, 0, 30).getTime();

describe('firstPreviewAsset', () => {
  const assets = [{ id: 'a' }, { id: 'b' }] as Asset[];
  const clip = (assetId: string, start: number) => ({ assetId, start }) as Clip;

  it('nimmt das Medium des zeitlich ersten Clips, sonst das erste Medium', () => {
    expect(firstPreviewAsset(assets, { version: 1, clips: [clip('a', 5), clip('b', 0)] })?.id).toBe('b');
    expect(firstPreviewAsset(assets, { version: 1, clips: [clip('weg', 0)] })?.id).toBe('a');
    expect(firstPreviewAsset(assets, { version: 1, clips: [] })?.id).toBe('a');
    expect(firstPreviewAsset([], { version: 1, clips: [] })).toBeNull();
  });
});

describe('kontaktHref', () => {
  it.each([
    ['ada@example.test', 'mailto:ada@example.test'],
    ['Ada <ada+wand@example.test>, 0521 123456', 'mailto:ada%2Bwand@example.test'],
    ['a@b.de?bcc=x', 'mailto:a@b.de%3Fbcc%3Dx'],
    ['+49 (0)521 / 123-45', 'tel:+4952112345'],
    ['Tel: 0521 123456', 'tel:0521123456'],
    ['@ada_123456', null],
    ['ada1234567', null],
    ['Raum 123', null],
  ])('%s', (kontakt, href) => {
    expect(kontaktHref(kontakt)).toBe(href);
  });

  it('prüft überlange Angaben gar nicht erst', () => {
    const start = performance.now();
    expect(kontaktHref('a'.repeat(100_000))).toBeNull();
    expect(performance.now() - start).toBeLessThan(100);
    expect(kontaktHref(`${'a'.repeat(248)}@bc.de`)).toBeTruthy();
    expect(kontaktHref(`${'a'.repeat(249)}@bc.de`)).toBeNull();
  });
});

describe('abspielStatus', () => {
  it('vergleicht das lokale Datum, beide Grenzen inklusive', () => {
    expect(abspielStatus({}, NOW)).toBe('aktiv');
    expect(abspielStatus({ abspielVon: '2026-12-23', abspielBis: '2026-12-23' }, NOW)).toBe('aktiv');
    expect(abspielStatus({ abspielVon: '2026-12-24' }, NOW)).toBe('geplant');
    expect(abspielStatus({ abspielBis: '2026-12-22' }, NOW)).toBe('abgelaufen');
  });
});

describe('deriveDashboardView: ETA und Abspielzeitraum', () => {
  const entry = (id: string, extra: Partial<Beitrag> = {}) => ({
    position: 0,
    beitrag: { id, dauer: 30, renderStatus: 'fertig', ...extra } as Beitrag,
  });
  const view = (currentId: string, queue: ReturnType<typeof entry>[]) =>
    deriveDashboardView(
      {
        eingang: [],
        queue,
        renderListe: [],
        archivierte: [],
        abgelehnte: [],
        einstellungen: {},
        jetztLaeuft: {
          online: true,
          playerStatus: { currentBeitragId: currentId, positionSeconds: 0, updatedAt: new Date(NOW).toISOString() },
        },
      } as unknown as AdminDashboardResponse,
      NOW,
    );

  it('überspringt inaktive Beiträge bei ETA und „Als Nächstes“', () => {
    const v = view('a', [entry('a'), entry('b', { abspielVon: '2027-01-01' }), entry('c')]);
    expect(v.etaById.has('b')).toBe(false);
    expect(v.etaById.get('c')).toBe(NOW + 30_000);
    expect(v.alsNaechstes?.beitrag.id).toBe('c');
  });

  it('behält den laufenden, gerade abgelaufenen Beitrag als Anker', () => {
    const v = view('a', [entry('a', { abspielBis: '2026-12-22' }), entry('b')]);
    expect(v.etaById.get('b')).toBe(NOW + 30_000);
    expect(v.abspielStatusById.get('a')).toBe('abgelaufen');
  });
});
