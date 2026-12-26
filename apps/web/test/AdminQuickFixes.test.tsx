import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { Menu } from 'iconoir-react';
import { type AdminDashboardResponse, type Beitrag } from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';
import { clearToasts } from '../src/components/ui/Toaster';
import { MOBILE_MEDIA_QUERY } from '../src/hooks/useIsMobile';
import { FakeEventSource } from './fakeEventSource';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    adminMe: vi.fn(),
    getDashboard: vi.fn(),
    freigeben: vi.fn(),
    putQueue: vi.fn(),
    removeFromQueue: vi.fn(),
    getAssetPreviewStatus: vi.fn(),
  };
});

const originalMatchMedia: typeof window.matchMedia | undefined = window.matchMedia;

function installMobileMatchMedia() {
  window.matchMedia = vi.fn((query: string) => ({
    matches: query === MOBILE_MEDIA_QUERY,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

function makeBeitrag(overrides: Partial<Beitrag>): Beitrag {
  return {
    id: 'id-1',
    titel: 'Beitrag',
    einreicherName: 'Person',
    status: 'freigegeben',
    erstelltAm: '2026-12-09T10:00:00.000Z',
    aktualisiertAm: '2026-12-09T10:00:00.000Z',
    timeline: { version: 1, clips: [] },
    renderStatus: 'fertig',
    sofortRendern: false,
    dauer: 30,
    ...overrides,
  };
}

const q1 = makeBeitrag({ id: 'b-q1', titel: 'Erster' });
const q2 = makeBeitrag({ id: 'b-q2', titel: 'Zweiter' });

const DASHBOARD: AdminDashboardResponse = {
  jetztLaeuft: { online: false, playerStatus: null, aktuellerBeitrag: null },
  eingang: [],
  queue: [
    { position: 0, beitrag: q1 },
    { position: 1, beitrag: q2 },
  ],
  renderListe: [q1, q2],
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
  speicher: { serverBytes: 1, macUsedBytes: 1, macFreeBytes: 1 },
};

const renderAdmin = () =>
  render(
    <MemoryRouter initialEntries={['/admin']}>
      <App />
    </MemoryRouter>,
  );

/** The drawn paths of an icon; iconoir components render no name into the DOM. */
const paths = (root: Element) => [...root.querySelectorAll('path')].map((p) => p.getAttribute('d'));

function menuIconPaths() {
  const { container, unmount } = render(<Menu />);
  const result = paths(container);
  unmount();
  return result;
}

describe('Admin quick fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearToasts();
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockReset().mockResolvedValue(DASHBOARD);
    vi.mocked(api.getAssetPreviewStatus).mockResolvedValue({ status: 'ready' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalMatchMedia) window.matchMedia = originalMatchMedia;
    else delete (window as { matchMedia?: typeof window.matchMedia }).matchMedia;
  });

  it('zeigt am Desktop-Sortiergriff drei Balken', async () => {
    renderAdmin();
    const handle = await screen.findByRole('button', { name: 'Erster verschieben' });
    expect(paths(handle)).toEqual(menuIconPaths());
  });

  it('zeigt am mobilen Sortiergriff drei Balken', async () => {
    installMobileMatchMedia();
    const user = userEvent.setup();
    renderAdmin();
    const tabs = await screen.findByRole('navigation', { name: 'Admin-Bereiche' });
    await user.click(within(tabs).getByRole('button', { name: /Beiträge/ }));
    await user.click(screen.getByRole('button', { name: 'Sortieren' }));
    expect(paths(screen.getByRole('button', { name: 'Erster verschieben' }))).toEqual(menuIconPaths());
  });

  it('zeigt die mobile Live-Vorschau ohne „Vergrößern“ direkt im Tab', async () => {
    installMobileMatchMedia();
    renderAdmin();
    expect(await screen.findByRole('heading', { level: 1, name: 'Live' })).toBeInTheDocument();
    const preview = screen.getByText('Noch kein Live-Vorschaubild vom Player.');
    expect(preview.closest('button')).toBeNull();
    expect(screen.queryByRole('button', { name: /vergrößern/i })).toBeNull();
    expect(screen.queryByText('Vergrößern')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  describe('Desktop-Meldungen', () => {
    const eingang = (id: string, titel: string) => ({
      beitrag: makeBeitrag({ id, titel, status: 'eingereicht', renderStatus: 'ausstehend' }),
      assets: [],
    });
    let open = [eingang('b-demo', 'Demo'), eingang('b-zwei', 'Zweite Demo')];

    beforeEach(() => {
      open = [eingang('b-demo', 'Demo'), eingang('b-zwei', 'Zweite Demo')];
      vi.mocked(api.getDashboard).mockImplementation(async () => ({ ...DASHBOARD, eingang: open }));
      vi.mocked(api.freigeben).mockImplementation(async (id) => {
        open = open.filter((e) => e.beitrag.id !== id);
        return {};
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const approve = () => screen.getByRole('button', { name: 'Freigeben' });
    /** The toast portals to `body`; anything inside `main` would be the old banner. */
    const noStickyNotice = () => {
      const main = screen.getByRole('main');
      expect(within(main).queryByText(/freigegeben\.$/)).toBeNull();
    };

    it('meldet die Freigabe als Toast, der sich schließen lässt und von selbst verschwindet', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderAdmin();

      await user.click(await screen.findByRole('button', { name: 'Freigeben' }));

      const toast = (await screen.findByText('„Demo“ freigegeben.')).closest<HTMLElement>('[role="status"]')!;
      expect(within(toast).getByRole('button', { name: 'Hinweis schließen' })).toBeInTheDocument();
      expect(within(toast).getByTestId('toast-progress-bar')).toHaveStyle({ animationDuration: '5000ms' });
      noStickyNotice();

      await act(() => vi.advanceTimersByTimeAsync(5_100));
      expect(screen.queryByText('„Demo“ freigegeben.')).toBeNull();
      // Nach Ablauf kommt sie nicht wieder: `notice` wurde geleert.
      noStickyNotice();
    });

    it('zeigt bei zwei raschen Freigaben nur den neuesten Toast und kein Banner', async () => {
      const user = userEvent.setup();
      renderAdmin();

      // Zweiter Klick im selben Takt, bevor die erste Anfrage zurück ist.
      const first = await screen.findByRole('button', { name: 'Freigeben' });
      fireEvent.click(first);
      fireEvent.click(first);
      expect(await screen.findByText('„Demo“ freigegeben.')).toBeInTheDocument();
      expect(api.freigeben).toHaveBeenCalledTimes(1);
      noStickyNotice();

      await waitFor(() => expect(approve()).toBeEnabled());
      await user.click(approve());
      expect(await screen.findByText('„Zweite Demo“ freigegeben.')).toBeInTheDocument();
      expect(screen.queryByText('„Demo“ freigegeben.')).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Hinweis schließen' })).toHaveLength(1);
      noStickyNotice();
    });

    it('hält die Fehlermeldung sichtbar, bis man sie schließt', async () => {
      vi.mocked(api.freigeben).mockRejectedValue(new api.ApiError(500, 'Freigabe kaputt.'));
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderAdmin();

      await user.click(await screen.findByRole('button', { name: 'Freigeben' }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Freigabe kaputt.');
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(screen.getByRole('alert')).toHaveTextContent('Freigabe kaputt.');

      await user.click(screen.getByRole('button', { name: 'Fehlermeldung schließen' }));
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });
});
