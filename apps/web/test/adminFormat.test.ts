import type { AdminDashboardResponse, Beitrag } from '@videowand/shared';
import { describe, expect, it } from 'vitest';
import { abspielStatus, deriveDashboardView } from '../src/lib/adminFormat';

const NOW = new Date(2026, 11, 23, 0, 30).getTime();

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
