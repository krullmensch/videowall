import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminDashboardResponse, Asset, Beitrag } from '@videowand/shared';
import { AdminMobileEingang } from '../src/components/admin/mobile/AdminMobileEingang';
import type { AdminDashboardController } from '../src/hooks/useAdminDashboardController';

const NOW = '2026-12-09T10:00:00.000Z';

function entry(id: string, dauer: number, assetCount: number) {
  const beitrag: Beitrag = {
    id,
    titel: `Titel ${id}`,
    einreicherName: `Name ${id}`,
    status: 'eingereicht',
    erstelltAm: NOW,
    aktualisiertAm: NOW,
    timeline: { version: 1, clips: [] },
    renderStatus: 'ausstehend',
    sofortRendern: false,
    dauer,
  };
  const assets = Array.from({ length: assetCount }, (_, i) => ({ id: `${id}-${i}`, typ: 'image' }) as unknown as Asset);
  return { beitrag, assets };
}

function renderEingang() {
  const controller = {
    dashboard: {
      eingang: [entry('lang', 126, 1), entry('kurz', 30, 2)],
      einstellungen: { bezelPx: 0 },
    } as unknown as AdminDashboardResponse,
    busy: false,
    error: null,
    setMobilePreviewOpen: vi.fn(),
  } as unknown as AdminDashboardController;
  render(<AdminMobileEingang controller={controller} />);
}

describe('AdminMobileEingang', () => {
  it('marks too long submissions in the list and counts media correctly', () => {
    renderEingang();
    const [lang, kurz] = within(screen.getByRole('list', { name: 'Offene Einreichungen' })).getAllByRole('listitem');
    expect(lang).toHaveTextContent('126.0 s · über 60 s · 1 Medium');
    expect(kurz).toHaveTextContent('30.0 s · 2 Medien');
    expect(kurz).not.toHaveTextContent('über');
    // Only the name may be truncated.
    expect(within(lang!).getByText('Name lang')).toHaveClass('truncate');
    expect(within(lang!).getByText(/über 60 s/).closest('.truncate')).toBeNull();
  });

  it('marks the length in the review sheet', async () => {
    renderEingang();
    await userEvent.click(screen.getByRole('button', { name: /Titel lang/ }));
    expect(within(screen.getByRole('dialog')).getByText(/über 60 s/)).toBeInTheDocument();
  });
});
