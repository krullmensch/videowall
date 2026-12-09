import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import {
  DEFAULT_INSTAGRAM_SETTINGS,
  STORY_PRESETS,
  type AdminDashboardResponse,
  type AdminInstagramOverviewResponse,
  type Beitrag,
} from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    adminMe: vi.fn(),
    adminLogin: vi.fn(),
    adminLogout: vi.fn(),
    getDashboard: vi.fn(),
    freigeben: vi.fn(),
    ablehnen: vi.fn(),
    playNow: vi.fn(),
    putQueue: vi.fn(),
    removeFromQueue: vi.fn(),
    sofortRendern: vi.fn(),
    archivieren: vi.fn(),
    adminDeleteBeitrag: vi.fn(),
    updateAdminEinstellungen: vi.fn(),
    getInstagramOverview: vi.fn(),
  };
});

function makeBeitrag(overrides: Partial<Beitrag>): Beitrag {
  return {
    id: 'id-1',
    titel: 'Beitrag',
    einreicherName: 'Person',
    status: 'eingereicht',
    erstelltAm: '2026-12-09T10:00:00.000Z',
    aktualisiertAm: '2026-12-09T10:00:00.000Z',
    timeline: { version: 1, clips: [] },
    renderStatus: 'ausstehend',
    sofortRendern: false,
    dauer: 30,
    ...overrides,
  };
}

const SAMPLE_DASHBOARD: AdminDashboardResponse = {
  jetztLaeuft: {
    online: true,
    playerStatus: {
      currentBeitragId: 'b-live',
      positionSeconds: 12,
      ndiActive: true,
      diskUsedBytes: 2_000_000_000,
      diskFreeBytes: 50_000_000_000,
      hasPreviewImage: true,
      updatedAt: '2026-12-09T10:05:00.000Z',
    },
    aktuellerBeitrag: makeBeitrag({
      id: 'b-live',
      titel: 'Live-Beitrag',
      einreicherName: 'Anna Live',
      status: 'freigegeben',
      renderStatus: 'fertig',
      dauer: 60,
    }),
  },
  eingang: [
    {
      beitrag: makeBeitrag({
        id: 'b-in',
        titel: 'Neuer Entwurf',
        einreicherName: 'Bernd Eingang',
        status: 'eingereicht',
      }),
      assets: [],
    },
  ],
  queue: [
    {
      position: 0,
      beitrag: makeBeitrag({
        id: 'b-q1',
        titel: 'Queue-Beitrag',
        einreicherName: 'Clara Queue',
        status: 'freigegeben',
        renderStatus: 'fertig',
      }),
    },
  ],
  renderListe: [
    makeBeitrag({
      id: 'b-q1',
      titel: 'Queue-Beitrag',
      einreicherName: 'Clara Queue',
      status: 'freigegeben',
      renderStatus: 'fertig',
    }),
  ],
  archivierte: [],
  abgelehnte: [],
  einstellungen: {
    bezelPx: 99,
    fps: 30,
    notfallBeitragId: null,
    renderFensterStart: '23:00',
    renderFensterEnde: '05:00',
    archivZiel: '/Volumes/Archiv',
    drehungProMonitor: ['cw', 'cw', 'cw'],
  },
  speicher: {
    serverBytes: 5_000_000,
    macUsedBytes: 2_000_000_000,
    macFreeBytes: 50_000_000_000,
  },
};

const SAMPLE_INSTAGRAM: AdminInstagramOverviewResponse = {
  configured: true,
  presets: [...STORY_PRESETS],
  channels: [],
  settings: { ...DEFAULT_INSTAGRAM_SETTINGS },
  stories: [],
};

function renderAdmin(entry = '/admin') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <App />
    </MemoryRouter>,
  );
}

describe('AdminDashboardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getDashboard).mockResolvedValue(SAMPLE_DASHBOARD);
    vi.mocked(api.getInstagramOverview).mockResolvedValue(SAMPLE_INSTAGRAM);
    vi.mocked(api.freigeben).mockResolvedValue({});
    vi.mocked(api.playNow).mockResolvedValue({});
    vi.mocked(api.updateAdminEinstellungen).mockResolvedValue({
      ...SAMPLE_DASHBOARD.einstellungen,
      bezelPx: 112,
    });
  });

  it('shows AdminLoginPage when unauthenticated and loads dashboard after login', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: false });
    vi.mocked(api.adminLogin).mockResolvedValue({ ok: true });

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Admin-Anmeldung' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Passwort'), 'geheim');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));

    await waitFor(() => expect(api.adminLogin).toHaveBeenCalledWith('geheim'));
    expect(await screen.findByRole('heading', { name: 'Videowand-Verwaltung' })).toBeInTheDocument();
  });

  it('displays einreicherName across Jetzt läuft, Eingang, and Warteschlange, and triggers actions', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <App />
      </MemoryRouter>,
    );

    // Jetzt läuft
    expect(await screen.findByText('Anna Live')).toBeInTheDocument();

    // Eingang -> Freigeben
    await user.click(screen.getByRole('button', { name: /Eingang \(1\)/i }));
    expect(screen.getByText('Bernd Eingang')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Freigeben' }));
    await waitFor(() => expect(api.freigeben).toHaveBeenCalledWith('b-in'));

    // Warteschlange -> Jetzt abspielen
    await user.click(screen.getByRole('button', { name: /Warteschlange \(1\)/i }));
    expect(screen.getByText(/Clara Queue/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Jetzt abspielen' }));
    await waitFor(() => expect(api.playNow).toHaveBeenCalledWith('b-q1'));

    // Einstellungen -> bezelPx aktualisieren
    await user.click(screen.getByRole('button', { name: 'Einstellungen' }));
    const bezelInput = screen.getByLabelText(/Stegbreite/i);
    await user.clear(bezelInput);
    await user.type(bezelInput, '112');
    await user.click(screen.getByRole('button', { name: 'Einstellungen speichern' }));

    await waitFor(() =>
      expect(api.updateAdminEinstellungen).toHaveBeenCalledWith(
        expect.objectContaining({ bezelPx: 112 }),
      ),
    );
  });
  it('zeigt die laufende Instagram Story im Tab "Jetzt läuft"', async () => {
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      jetztLaeuft: {
        ...SAMPLE_DASHBOARD.jetztLaeuft,
        playerStatus: { ...SAMPLE_DASHBOARD.jetztLaeuft.playerStatus!, currentBeitragId: 'story_st-1_abcd1234', positionSeconds: 7 },
        aktuellerBeitrag: null,
        aktuelleStory: {
          storyId: 'st-1',
          renderId: 'story_st-1_abcd1234',
          channelHandle: 'design_hsbi',
          dauer: 24,
        },
      },
    });

    renderAdmin();

    expect(await screen.findByText('Instagram Story · @design_hsbi')).toBeInTheDocument();
    expect(screen.getByText(/Position: 00:07 \/ 00:24/)).toBeInTheDocument();
    expect(screen.queryByText('Aktuell kein Beitrag gemeldet.')).not.toBeInTheDocument();
  });

  it('wechselt zum Tab "Instagram Stories" und rendert InstagramStoriesTab', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });

    renderAdmin();

    await user.click(await screen.findByRole('button', { name: 'Instagram Stories' }));
    expect(await screen.findByRole('heading', { name: 'Instagram Stories' })).toBeInTheDocument();
    await waitFor(() => expect(api.getInstagramOverview).toHaveBeenCalled());
    expect(screen.queryByText('Aktuell kein Beitrag gemeldet.')).not.toBeInTheDocument();
  });

  it('öffnet bei ?tab=instagram&oauth=ok direkt den Instagram-Tab und zeigt eine Erfolgsmeldung', async () => {
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });

    renderAdmin('/admin?tab=instagram&oauth=ok');

    expect(await screen.findByRole('heading', { name: 'Instagram Stories' })).toBeInTheDocument();
    expect(await screen.findByRole('status')).toHaveTextContent('Instagram-Kanal erfolgreich verbunden.');
    await waitFor(() => expect(api.getInstagramOverview).toHaveBeenCalled());
  });

  it.each([
    ['invalid_state', 'Die Anmeldung ist abgelaufen oder ungültig. Bitte erneut versuchen.'],
    ['access_denied', 'Der Zugriff wurde bei Instagram abgelehnt.'],
    ['missing_code', 'Instagram hat keinen Autorisierungscode geliefert. Bitte erneut versuchen.'],
    ['not_configured', 'Instagram ist auf dem Server noch nicht konfiguriert.'],
    ['channel_not_found', 'Der Kanal wurde nicht gefunden.'],
    ['handle_mismatch', 'Das angemeldete Instagram-Konto passt nicht zum gewählten Kanal.'],
    ['oauth_failed', 'Die Verbindung mit Instagram ist fehlgeschlagen. Bitte erneut versuchen.'],
  ])('übersetzt ?oauth=error&reason=%s in eine deutsche Fehlermeldung', async (reason, message) => {
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });

    renderAdmin(`/admin?tab=instagram&oauth=error&reason=${reason}`);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('heading', { name: 'Instagram Stories' })).toBeInTheDocument();
  });

  it('zeigt bei unbekanntem OAuth-Fehlergrund eine allgemeine Fehlermeldung', async () => {
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });

    renderAdmin('/admin?tab=instagram&oauth=error&reason=boom');

    expect(await screen.findByRole('alert')).toHaveTextContent('Die Verbindung mit Instagram ist fehlgeschlagen.');
  });
});
