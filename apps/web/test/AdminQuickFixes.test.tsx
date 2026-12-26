import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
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
});
