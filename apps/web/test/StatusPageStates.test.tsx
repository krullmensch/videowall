import { render, screen, within } from '@testing-library/react';
import type { Beitrag } from '@videowand/shared';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../src/api/client';
import { App } from '../src/App';

vi.mock('../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/api/client')>()),
  getPublicEinstellungen: vi.fn(),
  getBeitrag: vi.fn(),
}));

const BEITRAG: Beitrag = {
  id: 'b-1',
  titel: 'Werk',
  einreicherName: 'Mara',
  status: 'eingereicht',
  erstelltAm: '2026-12-09T10:00:00.000Z',
  aktualisiertAm: '2026-12-09T10:00:00.000Z',
  timeline: { version: 1, clips: [] },
  renderStatus: 'ausstehend',
  sofortRendern: false,
  dauer: 0,
};

async function show(patch: Partial<Beitrag>) {
  vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: { ...BEITRAG, ...patch }, assets: [] });
  render(
    <MemoryRouter initialEntries={['/beitrag/b-1']}>
      <App />
    </MemoryRouter>,
  );
  return screen.findByTestId('submitted-status-card');
}

const steps = (card: HTMLElement) =>
  within(within(card).getByTestId('submission-steps')).getAllByRole('listitem').map((li) => li.dataset.state);

describe('StatusPage Stand der Einreichung', () => {
  beforeEach(() => {
    vi.mocked(api.getPublicEinstellungen).mockResolvedValue({ bezelPx: 99, fps: 30 });
  });

  it.each([
    [{ status: 'eingereicht' }, ['fertig', 'aktuell', 'offen', 'offen'], 'wartet auf Freigabe'],
    [{ status: 'freigegeben', renderStatus: 'geplant' }, ['fertig', 'fertig', 'aktuell', 'offen'], 'startet automatisch'],
    [{ status: 'freigegeben', renderStatus: 'fertig' }, ['fertig', 'fertig', 'fertig', 'fertig'], 'steht für die Videowand bereit'],
    [
      { status: 'freigegeben', renderStatus: 'fehler', renderFehler: 'Kein Speicher' },
      ['fertig', 'fertig', 'fehler', 'offen'],
      'Das Rendern ist fehlgeschlagen.',
    ],
    [{ status: 'abgelehnt' }, ['fertig', 'fehler', 'offen', 'offen'], 'wurde abgelehnt'],
  ] as Array<[Partial<Beitrag>, string[], string]>)('%o', async (patch, expected, text) => {
    const card = await show(patch);
    expect(steps(card)).toEqual(expected);
    expect(within(card).getByRole('status')).toHaveTextContent(text);
    expect(within(card).queryByRole('progressbar')).toBeNull();
  });

  it('erklärt einen Renderfehler ohne Technik und hält den Rohtext unter „Details“', async () => {
    const card = await show({ status: 'freigegeben', renderStatus: 'fehler', renderFehler: 'ffmpeg exit 1' });
    expect(within(card).getByRole('status')).toHaveTextContent('Das Team kann das Rendern erneut starten.');
    expect(within(card).getByText('ffmpeg exit 1').closest('details')).not.toHaveAttribute('open');
    expect(document.body).not.toHaveTextContent('Renderfehler');
  });

  it('zeigt den Renderfortschritt als Balken, aber nicht in der Live-Region', async () => {
    const card = await show({ status: 'freigegeben', renderStatus: 'laeuft', renderFortschritt: 42 });
    expect(within(card).getByRole('progressbar', { name: 'Fortschritt beim Rendern' })).toHaveAttribute('aria-valuenow', '42');
    expect(card).toHaveTextContent('42 %');
    expect(within(card).getByRole('status')).not.toHaveTextContent('42');
  });

  it('zeigt für archivierte Beiträge keine Schritte', async () => {
    const card = await show({ status: 'archiviert' });
    expect(within(card).queryByTestId('submission-steps')).toBeNull();
  });
});
