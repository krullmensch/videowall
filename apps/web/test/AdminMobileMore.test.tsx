import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { AdminDashboardResponse } from '@videowand/shared';
import * as api from '../src/api/client';
import { AdminMobileMore } from '../src/components/admin/mobile/AdminMobileMore';
import { useAdminDashboardController } from '../src/hooks/useAdminDashboardController';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    adminMe: vi.fn(),
    getDashboard: vi.fn(),
    updateAdminEinstellungen: vi.fn(),
  };
});

const DASHBOARD: AdminDashboardResponse = {
  jetztLaeuft: { online: false, playerStatus: null, aktuellerBeitrag: null },
  eingang: [],
  queue: [],
  renderListe: [],
  archivierte: [],
  abgelehnte: [],
  einstellungen: {
    bezelPx: 99,
    fps: 30,
    notfallBeitragId: null,
    renderFensterAktiv: true,
    renderFensterStart: '23:00',
    renderFensterEnde: '05:00',
    archivZiel: '/Volumes/Archiv',
    drehungProMonitor: ['cw', 'cw', 'cw'],
    laufzeitbalken: true,
  },
  speicher: { serverBytes: 0, macUsedBytes: null, macFreeBytes: null },
};

function Harness() {
  return <AdminMobileMore controller={useAdminDashboardController()} />;
}

async function renderMore() {
  render(
    <MemoryRouter>
      <Harness />
    </MemoryRouter>,
  );
  return screen.findByRole('region', { name: 'Einstellungen' });
}

const HINT = 'Ungespeicherte Änderungen';

describe('AdminMobileMore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue(DASHBOARD);
  });

  it('nennt die beiden Aufräum-Aktionen nach ihrem Ziel', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...DASHBOARD,
      abgelehnte: [
        {
          id: 'b-1',
          titel: 'Alt',
          einreicherName: 'Person',
          status: 'abgelehnt',
          erstelltAm: '2026-12-09T10:00:00.000Z',
          aktualisiertAm: '2026-12-09T10:00:00.000Z',
          timeline: { version: 1, clips: [] },
          renderStatus: 'ausstehend',
          sofortRendern: false,
          dauer: 30,
        },
      ],
    });
    await renderMore();

    expect(screen.getByRole('button', { name: 'Alte Dateien aufräumen' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Archiv leeren' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Archiv & Abgelehnt endgültig löschen?')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Endgültig löschen' })).toBeInTheDocument();
  });

  it('gruppiert die sofort wirkenden Schalter getrennt von den Formularfeldern', async () => {
    await renderMore();

    const group = screen.getByRole('group', { name: 'Wirkt sofort' });
    expect(within(group).getByRole('switch', { name: 'Laufzeitbalken' })).toBeInTheDocument();
    expect(within(group).getByRole('switch', { name: 'Renderfenster' })).toBeInTheDocument();
    expect(within(group).queryByLabelText('Renderfenster Start')).toBeNull();
    expect(screen.getByLabelText('Renderfenster Start')).toBeInTheDocument();
  });

  it('zeigt den Hinweis am Speichern-Knopf nur bei geänderten Formularfeldern', async () => {
    const section = await renderMore();
    expect(within(section).queryByText(HINT)).toBeNull();

    const start = screen.getByLabelText('Renderfenster Start');
    fireEvent.change(start, { target: { value: '22:00' } });
    expect(within(section).getByText(HINT)).toBeInTheDocument();
    fireEvent.change(start, { target: { value: '23:00' } });
    await waitFor(() => expect(within(section).queryByText(HINT)).toBeNull());
  });

  it('zeigt den Hinweis nicht für Kalibrierwerte, die ihren eigenen Speichern-Knopf haben', async () => {
    const user = userEvent.setup();
    await renderMore();

    await user.click(within(screen.getByRole('group', { name: 'Drehung Monitor 1' })).getByRole('button', { name: /links/ }));
    fireEvent.change(screen.getByLabelText('Steg-Abstand (px)'), { target: { value: '120' } });

    expect(screen.getByRole('button', { name: 'Kalibrierung speichern' })).toBeInTheDocument();
    expect(screen.queryByText(HINT)).toBeNull();
  });
});
