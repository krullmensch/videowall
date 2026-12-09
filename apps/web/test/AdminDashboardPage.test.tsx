import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    archivExport: vi.fn(),
    setKalibrierung: vi.fn(),
    neuRendernAlle: vi.fn(),
    runAdminCleanup: vi.fn(),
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
    vi.mocked(api.putQueue).mockResolvedValue({});
    vi.mocked(api.sofortRendern).mockResolvedValue({});
    vi.mocked(api.setKalibrierung).mockResolvedValue({ active: true, playlist: {} });
    vi.mocked(api.neuRendernAlle).mockResolvedValue({ count: 2 });
    vi.mocked(api.archivExport).mockResolvedValue({
      beitrag: makeBeitrag({ id: 'b-arch', status: 'archiviert', archivStatus: 'exportiert' }),
    });
    vi.mocked(api.runAdminCleanup).mockResolvedValue({
      deletedDrafts: 2,
      cleanedRejectedAssets: 1,
      deletedStaleUploads: 3,
      freedBytes: 1_048_576,
    });
    vi.mocked(api.updateAdminEinstellungen).mockResolvedValue({
      ...SAMPLE_DASHBOARD.einstellungen,
      fps: 25,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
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

    // Einstellungen -> Stegbreite entfernt, Bildrate (FPS) aktualisieren
    await user.click(screen.getByRole('button', { name: 'Einstellungen' }));
    expect(screen.queryByLabelText(/Stegbreite/i)).not.toBeInTheDocument();
    const fpsInput = screen.getByLabelText(/Bildrate/i);
    await user.clear(fpsInput);
    await user.type(fpsInput, '25');
    await user.click(screen.getByRole('button', { name: 'Einstellungen speichern' }));

    await waitFor(() =>
      expect(api.updateAdminEinstellungen).toHaveBeenCalledWith(
        expect.objectContaining({ fps: 25 }),
      ),
    );
    expect(vi.mocked(api.updateAdminEinstellungen).mock.calls[0]?.[0]).not.toHaveProperty('bezelPx');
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

  it('steuert Kalibrierungstestbild, Batch-Re-Render und Speicherbereinigung unter Einstellungen sowie Banner auf Jetzt läuft', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard)
      .mockResolvedValueOnce(SAMPLE_DASHBOARD)
      .mockResolvedValueOnce({ ...SAMPLE_DASHBOARD, kalibrierungAktiv: true })
      .mockResolvedValue({ ...SAMPLE_DASHBOARD, kalibrierungAktiv: false });

    renderAdmin();

    // Einstellungen öffnen und Testbild aktivieren
    await user.click(await screen.findByRole('button', { name: 'Einstellungen' }));
    expect(screen.getByLabelText(/Render-Fenster Start/i)).toHaveAttribute('placeholder', '01:00');
    expect(screen.getByLabelText(/Render-Fenster Ende/i)).toHaveAttribute('placeholder', '06:00');
    expect(screen.getByText(/Upload-Limit: 4 GB/)).toBeInTheDocument();
    expect(screen.getByText(/Entwürfe 7 Tage, Abgelehnte 14 Tage/)).toBeInTheDocument();
    expect(screen.getByText(/Kein ARCHIVE_ROOT konfiguriert/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Testbild auf der Wand anzeigen' }));
    await waitFor(() => expect(api.setKalibrierung).toHaveBeenCalledWith(true));
    expect(await screen.findByText('Testbild aktiv')).toBeInTheDocument();

    // Jetzt läuft zeigt Banner mit Testbild beenden
    await user.click(screen.getByRole('button', { name: 'Jetzt läuft' }));
    expect(await screen.findByText(/Kalibrierungs-Testbild ist aktuell auf der Videowand aktiv/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Testbild beenden' }));
    await waitFor(() => expect(api.setKalibrierung).toHaveBeenCalledWith(false));

    // Aufräumen unter Einstellungen (kein Batch-Re-Render-Button dort)
    await user.click(screen.getByRole('button', { name: 'Einstellungen' }));
    expect(screen.queryByRole('button', { name: /neu rendern/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Jetzt aufräumen' }));
    await waitFor(() => expect(api.runAdminCleanup).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Aufgeräumt: 2 Entwürfe, 1 abgelehnte Medien, 3 veraltete Uploads (1.0 MB freigegeben).',
      ),
    );

    // Batch-Re-Render unter Render-Status
    await user.click(screen.getByRole('button', { name: /Render-Status/i }));
    await user.click(screen.getByRole('button', { name: 'Alle neu rendern' }));
    await waitFor(() => expect(api.neuRendernAlle).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('2 Beiträge zum erneuten Rendern eingeplant.'),
    );
  });

  it('überschreibt bearbeitete Einstellungen nicht beim Aktualisieren bis zum Speichern', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });

    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Einstellungen' }));

    const fpsInput = screen.getByLabelText(/Bildrate/i);
    await user.clear(fpsInput);
    await user.type(fpsInput, '25');

    await user.click(screen.getByRole('button', { name: 'Aktualisieren' }));
    await waitFor(() => expect(api.getDashboard).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText(/Bildrate/i)).toHaveValue(25);

    await user.click(screen.getByRole('button', { name: 'Einstellungen speichern' }));
    await waitFor(() =>
      expect(api.updateAdminEinstellungen).toHaveBeenCalledWith(expect.objectContaining({ fps: 25 })),
    );
  });

  it('zeigt Queue-Badges, bereite Beiträge außerhalb der Warteschlange und fügt sie hinzu', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      jetztLaeuft: {
        ...SAMPLE_DASHBOARD.jetztLaeuft,
        playerStatus: { ...SAMPLE_DASHBOARD.jetztLaeuft.playerStatus!, currentBeitragId: 'b-q1' },
      },
      einstellungen: {
        ...SAMPLE_DASHBOARD.einstellungen,
        notfallBeitragId: 'b-q1',
      },
      renderListe: [
        ...SAMPLE_DASHBOARD.renderListe,
        makeBeitrag({
          id: 'b-ready-2',
          titel: 'Bereiter Zusatz',
          einreicherName: 'Dora Bereit',
          status: 'freigegeben',
          renderStatus: 'fertig',
          dauer: 45,
        }),
      ],
    });

    renderAdmin();
    await user.click(await screen.findByRole('button', { name: /Warteschlange/i }));

    expect(screen.getByText('Läuft gerade')).toBeInTheDocument();
    expect(screen.getByText('Notfall')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Bereite Beiträge (nicht in Warteschlange)' })).toBeInTheDocument();
    expect(screen.getByText(/Bereiter Zusatz/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'In Warteschlange' }));
    await waitFor(() => expect(api.putQueue).toHaveBeenCalledWith(['b-q1', 'b-ready-2']));
  });

  it('zeigt deutsche Render-Status, deaktiviert doppeltes Sofort-Rendern und zeigt Archiv-Status/Aktionen', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      archiveConfigured: true,
      renderListe: [
        makeBeitrag({ id: 'r-1', titel: 'Nacht-Job', renderStatus: 'geplant', sofortRendern: false }),
        makeBeitrag({ id: 'r-2', titel: 'Sofort-Job', renderStatus: 'geplant', sofortRendern: true }),
        makeBeitrag({ id: 'r-3', titel: 'Laufend-Job', renderStatus: 'laeuft', renderFortschritt: 42 }),
        makeBeitrag({ id: 'r-4', titel: 'Fehler-Job', renderStatus: 'fehler', renderFehler: 'ffmpeg exit 1' }),
      ],
      archivierte: [
        makeBeitrag({
          id: 'a-1',
          titel: 'Wartet-Archiv',
          status: 'archiviert',
          archivStatus: 'warte_auf_video',
        }),
        makeBeitrag({
          id: 'a-2',
          titel: 'Exportiert-Archiv',
          status: 'archiviert',
          archivStatus: 'exportiert',
          archivPfad: '/archive/2026/a-2',
        }),
        makeBeitrag({
          id: 'a-3',
          titel: 'Fehler-Archiv',
          status: 'archiviert',
          archivStatus: 'fehler',
          archivFehler: 'EACCES',
        }),
      ],
    });

    renderAdmin();
    await user.click(await screen.findByRole('button', { name: /Render-Status/i }));

    expect(screen.getByText('Geplant (Nachtfenster)')).toBeInTheDocument();
    expect(screen.getByText('Sofort geplant')).toBeInTheDocument();
    expect(screen.getByText('Läuft')).toBeInTheDocument();
    expect(screen.getByText('42 %')).toBeInTheDocument();
    expect(screen.getByText('Fehler')).toBeInTheDocument();

    const rowSofort = screen.getByText('Sofort-Job').closest('tr')!;
    expect(within(rowSofort).getByRole('button', { name: 'Sofort rendern' })).toBeDisabled();
    const rowNacht = screen.getByText('Nacht-Job').closest('tr')!;
    expect(within(rowNacht).getByRole('button', { name: 'Sofort rendern' })).toBeEnabled();

    expect(screen.getByText('Wartet auf Video vom Mac')).toBeInTheDocument();
    expect(screen.getByText('Exportiert')).toBeInTheDocument();
    expect(screen.getByText('/archive/2026/a-2')).toBeInTheDocument();
    expect(screen.getByText('Export-Fehler')).toBeInTheDocument();
    expect(screen.getByText('EACCES')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Ohne Video exportieren' }));
    await waitFor(() => expect(api.archivExport).toHaveBeenCalledWith('a-1', { ohneVideo: true }));

    const retryButtons = screen.getAllByRole('button', { name: 'Export erneut versuchen' });
    await user.click(retryButtons[retryButtons.length - 1]!);
    await waitFor(() => expect(api.archivExport).toHaveBeenCalledWith('a-3'));
  });

  it('pollt alle 5 Sekunden auf den Tabs Jetzt läuft und Render-Status', async () => {
    vi.useFakeTimers();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });

    renderAdmin();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.getDashboard).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(api.getDashboard).toHaveBeenCalledTimes(2);

    // Wechsel zu Eingang pausiert das Polling
    fireEvent.click(screen.getByRole('button', { name: /Eingang/i }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(api.getDashboard).toHaveBeenCalledTimes(2);

    // Wechsel zu Render-Status aktiviert Polling wieder
    fireEvent.click(screen.getByRole('button', { name: /Render-Status/i }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(api.getDashboard).toHaveBeenCalledTimes(3);
  });

  it('aktualisiert Instagram Stories bei manuellem Klick auf Aktualisieren und zeichnet Calibration-Canvas mit 2D-Kontext', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });

    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Instagram Stories' }));
    await waitFor(() => expect(api.getInstagramOverview).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: 'Aktualisieren' }));
    await waitFor(() => expect(api.getInstagramOverview).toHaveBeenCalledTimes(2));

    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const fillRect = vi.fn();
    const strokeRect = vi.fn();
    const fillText = vi.fn();
    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect,
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      strokeRect,
      fillText,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
    HTMLCanvasElement.prototype.getContext = vi.fn(() => mockCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    try {
      await user.click(screen.getByRole('button', { name: 'Einstellungen' }));
      expect(screen.getByRole('img', { name: 'Kalibrierungs-Testbild der Videowand' })).toBeInTheDocument();
      expect(strokeRect).toHaveBeenCalledTimes(3);
      expect(fillText).toHaveBeenCalledWith('▲ OBEN', expect.any(Number), expect.any(Number));
      expect(fillText).toHaveBeenCalledWith('90° cw', expect.any(Number), expect.any(Number));
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });
});
