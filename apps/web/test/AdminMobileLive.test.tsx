import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminDashboardResponse, Beitrag } from '@videowand/shared';
import { AdminMobileLive } from '../src/components/admin/mobile/AdminMobileLive';
import type { AdminDashboardController } from '../src/hooks/useAdminDashboardController';

vi.mock('../src/components/admin/LiveWallPreview', () => ({ LiveWallPreview: () => null }));

const beitrag = { id: 'b-live', titel: 'Live-Beitrag', einreicherName: 'Anna', dauer: 10 } as Beitrag;

function controller(online: boolean): AdminDashboardController {
  const dashboard = {
    jetztLaeuft: {
      online,
      aktuellerBeitrag: beitrag,
      playerStatus: {
        currentBeitragId: 'b-live',
        positionSeconds: 2,
        ndiActive: true,
        updatedAt: '2026-12-09T10:00:00.000Z',
      },
    },
    eingang: [],
    queue: [],
    renderListe: [],
    archivierte: [],
    abgelehnte: [],
    einstellungen: { notfallBeitragId: null },
  } as unknown as AdminDashboardResponse;
  return { dashboard, refreshKey: 0, handleRefresh: vi.fn() } as unknown as AdminDashboardController;
}

describe('AdminMobileLive', () => {
  afterEach(() => vi.useRealTimers());

  const renderAt = (online: boolean) => {
    vi.useFakeTimers({ now: Date.parse('2026-12-09T10:03:00.000Z') });
    render(<AdminMobileLive controller={controller(online)} onOpenMehr={() => {}} />);
  };

  it('shows the running contribution while online', () => {
    renderAt(true);
    expect(screen.getByRole('heading', { name: 'Aktuelle Ausspielung' })).toBeInTheDocument();
    expect(screen.getByText('00:02 / 00:10')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Wiedergabefortschritt' })).toBeInTheDocument();
  });

  it('marks the last report while offline, without anything that looks live', () => {
    renderAt(false);
    expect(screen.getByRole('heading', { name: 'Zuletzt gemeldet: vor 3 min' })).toBeInTheDocument();
    expect(screen.getByText('Live-Beitrag')).toBeInTheDocument();
    expect(screen.getByText('Stand: 00:02 von 00:10')).toBeInTheDocument();
    expect(screen.queryByText('Aktuelle Ausspielung')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText('NDI unbekannt')).toBeInTheDocument();
  });
});
