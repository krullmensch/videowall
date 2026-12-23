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
import { FakeEventSource } from './fakeEventSource';
import { keyboardDragDown } from './sortableKeyboard';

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
    adminUpdateBeitrag: vi.fn(),
    runAdminArchiveCleanup: vi.fn(),
    updateAdminEinstellungen: vi.fn(),
    getInstagramOverview: vi.fn(),
    getAdminPlayerStatus: vi.fn(),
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
      positionAgeMs: 0,
      liveVideoVersion: null,
      simulation: false,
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
    laufzeitbalken: true,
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
    vi.mocked(api.getAdminPlayerStatus).mockRejectedValue(new Error('kein Player'));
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
    vi.mocked(api.adminUpdateBeitrag).mockResolvedValue({ beitrag: makeBeitrag({ id: 'b-in' }) });
    vi.mocked(api.runAdminArchiveCleanup).mockResolvedValue({
      deletedArchived: 1,
      deletedRejected: 1,
      deletedFiles: 3,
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

    // Übersicht: Eingang oben, darunter Jetzt läuft und Warteschlange
    const regions = screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby'));
    expect(regions).toEqual(['sec-eingang', 'sec-jetzt', 'sec-warteschlange']);

    // Eingang -> Freigeben
    const eingang = screen.getByRole('region', { name: /Eingang/ });
    expect(within(eingang).getByText('Bernd Eingang')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Freigeben' }));
    await waitFor(() => expect(api.freigeben).toHaveBeenCalledWith('b-in', '2026-12-09T10:00:00.000Z'));

    // Warteschlange -> Jetzt abspielen
    const queue = screen.getByRole('region', { name: /Warteschlange/ });
    expect(within(queue).getByText(/Clara Queue/)).toBeInTheDocument();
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
  const renderPage = () => render(
    <MemoryRouter initialEntries={['/admin']}>
      <App />
    </MemoryRouter>,
  );

  it('kennzeichnet simulierte Ausgabe mit gelbem Punkt und lässt Meldungen ohne das Feld als echtes NDI', async () => {
    const status = SAMPLE_DASHBOARD.jetztLaeuft.playerStatus!;
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      jetztLaeuft: { ...SAMPLE_DASHBOARD.jetztLaeuft, playerStatus: { ...status, simulation: true } },
    });
    const { unmount } = renderPage();
    const label = await screen.findByText('NDI aktiv (Simulation)');
    expect(label.previousElementSibling?.className).toContain('bg-amber-400');
    expect(screen.queryByText('NDI aktiv')).not.toBeInTheDocument();
    unmount();

    const { simulation: _missing, ...old } = { ...status, simulation: false };
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      jetztLaeuft: { ...SAMPLE_DASHBOARD.jetztLaeuft, playerStatus: old as typeof status },
    });
    renderPage();
    expect((await screen.findByText('NDI aktiv')).previousElementSibling?.className).toContain('bg-emerald-400');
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

    // Der Lade- und der fertige Zustand haben je eine eigene Überschrift: ein früh
    // gefundenes Element kann bis zur Prüfung schon ersetzt sein.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Instagram Stories' })).toBeInTheDocument());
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
    let kalibrierungAktiv = false;
    vi.mocked(api.getDashboard).mockImplementation(async () => ({ ...SAMPLE_DASHBOARD, kalibrierungAktiv }));
    vi.mocked(api.setKalibrierung).mockImplementation(async (active) => {
      kalibrierungAktiv = active;
      return { active, playlist: {} };
    });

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

    // Übersicht (Jetzt läuft) zeigt Banner mit Testbild beenden
    await user.click(screen.getByRole('button', { name: 'Übersicht' }));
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

    // Batch-Re-Render in der Warteschlange der Übersicht
    await user.click(screen.getByRole('button', { name: 'Übersicht' }));
    await user.click(screen.getByRole('button', { name: 'Alle neu rendern' }));
    await waitFor(() => expect(api.neuRendernAlle).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('2 Beiträge zum erneuten Rendern eingeplant.')).toBeInTheDocument();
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

  it('schaltet den Laufzeitbalken sofort um, ohne Entwürfe mitzuspeichern', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    let saved = SAMPLE_DASHBOARD.einstellungen;
    vi.mocked(api.getDashboard).mockImplementation(async () => ({ ...SAMPLE_DASHBOARD, einstellungen: saved }));
    vi.mocked(api.updateAdminEinstellungen).mockImplementation(async (payload) => {
      saved = { ...saved, ...payload };
      return saved;
    });

    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Einstellungen' }));
    const fpsInput = screen.getByLabelText(/Bildrate/i);
    await user.clear(fpsInput);
    await user.type(fpsInput, '25');

    const toggle = screen.getByRole('switch', { name: 'Laufzeitbalken' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(toggle).toHaveAccessibleDescription('Zeigt am unteren Rand der Wand, wie lange ein Beitrag noch läuft.');

    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    expect(api.updateAdminEinstellungen).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.updateAdminEinstellungen).mock.calls[0][0]).toMatchObject({ laufzeitbalken: false, fps: 30 });
    expect(screen.getByLabelText(/Bildrate/i)).toHaveValue(25);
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
    const queue = await screen.findByRole('region', { name: /Warteschlange/ });

    expect(within(queue).getByText('Läuft gerade')).toBeInTheDocument();
    expect(within(queue).getByText('Notfall')).toBeInTheDocument();
    expect(within(queue).getByRole('heading', { name: 'Noch nicht in der Wiedergabe' })).toBeInTheDocument();
    const readyRow = within(queue).getByText('Bereiter Zusatz').closest('li')!;
    expect(within(readyRow).getByText('Bereit')).toBeInTheDocument();
    expect(within(readyRow).getByText('Noch nicht für die Wiedergabe eingeplant')).toBeInTheDocument();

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
    const queue = await screen.findByRole('region', { name: /Warteschlange/ });

    const rowNacht = within(queue).getByText('Nacht-Job').closest('li')!;
    expect(within(rowNacht).getByText('Muss gerendert werden')).toBeInTheDocument();
    expect(within(rowNacht).getByText(/Geplant im Nachtfenster 23:00–05:00 Uhr/)).toBeInTheDocument();
    expect(within(rowNacht).getByRole('button', { name: 'Sofort rendern' })).toBeEnabled();

    const rowSofort = within(queue).getByText('Sofort-Job').closest('li')!;
    expect(within(rowSofort).getByText('Muss gerendert werden')).toBeInTheDocument();
    expect(within(rowSofort).getByText(/Sofort geplant/)).toBeInTheDocument();
    expect(within(rowSofort).getByRole('button', { name: 'Sofort rendern' })).toBeDisabled();

    const rowLaufend = within(queue).getByText('Laufend-Job').closest('li')!;
    expect(within(rowLaufend).getByText('Wird gerendert')).toBeInTheDocument();
    expect(within(rowLaufend).getByText('42 %')).toBeInTheDocument();

    const rowFehler = within(queue).getByText('Fehler-Job').closest('li')!;
    expect(within(rowFehler).getByText('Render-Fehler')).toBeInTheDocument();
    expect(within(rowFehler).getByText('ffmpeg exit 1')).toBeInTheDocument();
    expect(within(rowFehler).getByRole('button', { name: 'Erneut versuchen' })).toBeEnabled();

    // Zusammenfassung der Status
    expect(within(queue).getByText(/Muss gerendert werden:/)).toHaveTextContent('Muss gerendert werden: 2');
    expect(within(queue).getByText(/Wird gerendert:/)).toHaveTextContent('Wird gerendert: 1');

    // Archiv & Abgelehnt im eigenen Bereich
    await user.click(screen.getByRole('button', { name: /Archiv & Abgelehnt/ }));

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

  it('pollt alle 5 Sekunden auf der Übersicht und pausiert in anderen Bereichen', async () => {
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

    // Wechsel zu Einstellungen pausiert das Polling
    fireEvent.click(screen.getByRole('button', { name: 'Einstellungen' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(api.getDashboard).toHaveBeenCalledTimes(2);

    // Zurück zur Übersicht lädt sofort und aktiviert das Polling wieder
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Übersicht' }));
    });
    expect(api.getDashboard).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(api.getDashboard).toHaveBeenCalledTimes(4);
  });

  describe('Ereignisstrom', () => {
    beforeEach(() => {
      FakeEventSource.instances = [];
      vi.stubGlobal('EventSource', FakeEventSource);
      vi.useFakeTimers();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    it('lädt Ereignisse gebündelt neu und pollt verbunden nur alle 15 s', async () => {
      renderAdmin();
      await advance(0);
      const source = FakeEventSource.for('/api/admin/events');
      act(() => source.open());
      act(() => {
        source.update({ scope: 'dashboard' });
        source.update({ scope: 'all' });
      });
      await advance(150);
      expect(api.getDashboard).toHaveBeenCalledTimes(2);

      await advance(14_000);
      expect(api.getDashboard).toHaveBeenCalledTimes(2);
      await advance(1_000);
      expect(api.getDashboard).toHaveBeenCalledTimes(3);

      act(() => source.fail());
      await advance(5_000);
      expect(api.getDashboard).toHaveBeenCalledTimes(4);
    });

    it('lädt die Instagram Stories beim Ereignis still neu', async () => {
      renderAdmin();
      await advance(0);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Instagram Stories' }));
      });
      expect(api.getInstagramOverview).toHaveBeenCalledTimes(1);
      act(() => FakeEventSource.for('/api/admin/events').update({ scope: 'instagram' }));
      await advance(150);
      expect(api.getInstagramOverview).toHaveBeenCalledTimes(2);
      expect(api.getDashboard).toHaveBeenCalledTimes(1);
    });

    it('holt während der Vorschau vorgemerkte Ereignisse genau einmal nach', async () => {
      renderAdmin();
      await advance(0);
      const toggle = () => screen.getByRole('button', { name: /Vorschau (anzeigen|ansehen|ausblenden|schließen)/ });
      fireEvent.click(toggle());
      const source = FakeEventSource.for('/api/admin/events');
      act(() => source.update({ scope: 'dashboard' }));
      await advance(150);
      act(() => source.update({ scope: 'all' }));
      await advance(150);
      expect(api.getDashboard).toHaveBeenCalledTimes(1);
      await act(async () => {
        fireEvent.click(toggle());
      });
      await advance(1_000);
      expect(api.getDashboard).toHaveBeenCalledTimes(2);
    });

    it('verbindet nach einem endgültigen Abbruch neu und holt Dashboard und Instagram nach', async () => {
      renderAdmin();
      await advance(0);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Instagram Stories' }));
      });
      const first = FakeEventSource.for('/api/admin/events');
      act(() => first.failFatally());
      expect(first.closed).toBe(true);
      await advance(1_000);
      const second = FakeEventSource.for('/api/admin/events');
      act(() => second.failFatally());
      await advance(1_999);
      expect(FakeEventSource.instances).toHaveLength(2);
      await advance(1);
      vi.mocked(api.getDashboard).mockClear();
      vi.mocked(api.getInstagramOverview).mockClear();
      act(() => FakeEventSource.for('/api/admin/events').open());
      await advance(150);
      expect(api.getDashboard).toHaveBeenCalledTimes(1);
      expect(api.getInstagramOverview).toHaveBeenCalledTimes(1);
    });

    it('schließt den Strom im versteckten Tab und öffnet ihn beim Zurückkehren', async () => {
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
      renderAdmin();
      await advance(0);
      const first = FakeEventSource.for('/api/admin/events');
      hidden.mockReturnValue(true);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      expect(first.closed).toBe(true);
      hidden.mockReturnValue(false);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      act(() => FakeEventSource.for('/api/admin/events').open());
      await advance(150);
      expect(api.getDashboard).toHaveBeenCalledTimes(2);
      hidden.mockRestore();
    });

    it('wendet bei Ereignissen während eines langsamen Abrufs beide Antworten nacheinander an', async () => {
      renderAdmin();
      await advance(0);
      let resolve!: (data: AdminDashboardResponse) => void;
      vi.mocked(api.getDashboard).mockReturnValueOnce(new Promise((r) => (resolve = r)));
      const source = FakeEventSource.for('/api/admin/events');
      for (let i = 0; i < 3; i += 1) {
        act(() => source.update({ scope: 'dashboard' }));
        await advance(150);
      }
      expect(api.getDashboard).toHaveBeenCalledTimes(2);
      await act(async () => resolve(SAMPLE_DASHBOARD));
      expect(api.getDashboard).toHaveBeenCalledTimes(3);
    });

    it('lädt ein gescheitertes Video nicht durch Hintergrund-Ereignisse neu', async () => {
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
      vi.mocked(api.getAdminPlayerStatus).mockResolvedValue({
        online: true,
        laufzeitbalken: true,
        status: { ...SAMPLE_DASHBOARD.jetztLaeuft.playerStatus!, liveVideoVersion: 'v1' },
      });
      renderAdmin();
      await advance(0);
      fireEvent.error(document.querySelector('video')!);
      act(() => FakeEventSource.for('/api/admin/events').update({ scope: 'dashboard' }));
      await advance(150);
      expect(api.getDashboard).toHaveBeenCalledTimes(2);
      expect(document.querySelector('video')).toBeNull();
    });
  });

  describe('Warteschlange sortieren', () => {
    const entry = (id: string, titel: string, position: number) => ({
      position,
      beitrag: makeBeitrag({ id, titel, status: 'freigegeben', renderStatus: 'fertig' }),
    });
    const two = { ...SAMPLE_DASHBOARD, queue: [entry('q1', 'Erster', 0), entry('q2', 'Zweiter', 1)] };
    const order = () =>
      screen.getAllByRole('button', { name: / verschieben$/ }).map((b) => b.getAttribute('aria-label'));

    beforeEach(() => {
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
      vi.mocked(api.getDashboard).mockResolvedValue(two);
    });

    it('sortiert sofort um und rollt bei einem Fehler zurück', async () => {
      let reject!: (err: Error) => void;
      vi.mocked(api.putQueue).mockReturnValue(new Promise((_, r) => (reject = r)));
      renderAdmin();

      fireEvent.click(await screen.findByRole('button', { name: 'Erster nach unten' }));
      expect(api.putQueue).toHaveBeenCalledWith(['q2', 'q1'], ['q1', 'q2']);
      expect(order()).toEqual(['Zweiter verschieben', 'Erster verschieben']);

      await act(async () => reject(new api.ApiError(500, 'Speichern ging schief.')));
      expect(order()).toEqual(['Erster verschieben', 'Zweiter verschieben']);
      expect(screen.getByRole('alert')).toHaveTextContent('Speichern ging schief.');
    });

    it('sortiert per Ziehgriff (Tastatur)', async () => {
      renderAdmin();
      await keyboardDragDown(await screen.findByRole('button', { name: 'Erster verschieben' }));
      await waitFor(() => expect(api.putQueue).toHaveBeenCalledWith(['q2', 'q1'], ['q1', 'q2']));
    });

    it('verwirft beim Ziehen laufende Antworten und lädt danach genau einmal nach', async () => {
      FakeEventSource.instances = [];
      vi.stubGlobal('EventSource', FakeEventSource);
      const pause = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
      try {
        renderAdmin();
        const handle = await screen.findByRole('button', { name: 'Erster verschieben' });
        let resolve!: (data: AdminDashboardResponse) => void;
        vi.mocked(api.getDashboard).mockReturnValueOnce(new Promise((r) => (resolve = r)));
        const source = FakeEventSource.for('/api/admin/events');
        act(() => source.update({ scope: 'dashboard' }));
        await pause(200);
        expect(api.getDashboard).toHaveBeenCalledTimes(2);

        handle.focus();
        fireEvent.keyDown(handle, { code: 'Space' });
        await pause(20);
        expect(document.body).toHaveTextContent('Erster ist jetzt auf Position 1 von 2.');
        await act(async () => resolve({ ...two, queue: [entry('q2', 'Zweiter', 0), entry('q1', 'Erster', 1)] }));
        expect(order().slice(0, 2)).toEqual(['Erster verschieben', 'Zweiter verschieben']);
        act(() => source.update({ scope: 'dashboard' }));
        await pause(200);
        expect(api.getDashboard).toHaveBeenCalledTimes(2);

        fireEvent.keyDown(document, { code: 'Escape' });
        await pause(200);
        expect(api.getDashboard).toHaveBeenCalledTimes(3);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it('zeigt geschätzte Abspielzeiten und "Als Nächstes" für die Warteschlange', async () => {
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    const q1 = makeBeitrag({ id: 'b-q1', titel: 'Erster', status: 'freigegeben', renderStatus: 'fertig', dauer: 30 });
    const q2 = makeBeitrag({ id: 'b-q2', titel: 'Zweiter', status: 'freigegeben', renderStatus: 'fertig', dauer: 20 });
    const neu = makeBeitrag({ id: 'b-neu', titel: 'Frisch freigegeben', status: 'freigegeben', renderStatus: 'ausstehend' });
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      jetztLaeuft: {
        ...SAMPLE_DASHBOARD.jetztLaeuft,
        playerStatus: { ...SAMPLE_DASHBOARD.jetztLaeuft.playerStatus!, currentBeitragId: 'b-q1', positionSeconds: 10 },
        aktuellerBeitrag: q1,
      },
      queue: [
        { position: 0, beitrag: q1 },
        { position: 1, beitrag: q2 },
      ],
      renderListe: [q1, q2, neu],
    });

    renderAdmin();
    const queue = await screen.findByRole('region', { name: /Warteschlange/ });

    const rowErster = within(queue).getByText('Erster').closest('li')!;
    expect(within(rowErster).getByText('Läuft gerade')).toBeInTheDocument();
    const rowZweiter = within(queue).getByText('Zweiter').closest('li')!;
    expect(within(rowZweiter).getByText('Bereit')).toBeInTheDocument();
    expect(within(rowZweiter).getByText(/frühestens ca\. \d{2}:\d{2} Uhr/)).toBeInTheDocument();

    const rowNeu = within(queue).getByText('Frisch freigegeben').closest('li')!;
    expect(within(rowNeu).getByText('Muss gerendert werden')).toBeInTheDocument();
    expect(within(rowNeu).getByText(/Wartet auf Einplanung/)).toBeInTheDocument();

    const jetzt = screen.getByRole('region', { name: /Jetzt läuft/ });
    expect(within(jetzt).getByText('Als Nächstes')).toBeInTheDocument();
    expect(within(jetzt).getByText('Zweiter')).toBeInTheDocument();
  });

  it('behält Fehlermeldungen von Aktionen beim Hintergrund-Polling', async () => {
    vi.useFakeTimers();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.freigeben).mockRejectedValue(new api.ApiError(409, 'Beitrag ist nicht eingereicht.'));

    renderAdmin();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Freigeben' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Beitrag ist nicht eingereicht.');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    // Erstes Laden, sofortiger Reload nach dem Konflikt, Polling.
    expect(api.getDashboard).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('alert')).toHaveTextContent('Beitrag ist nicht eingereicht.');
  });

  it('lädt nach einem 409 beim Freigeben neu und gibt danach den neuen Stand frei', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.freigeben).mockRejectedValueOnce(new api.ApiError(409, 'Beitrag wurde geändert.'));
    renderAdmin();

    const approve = await screen.findByRole('button', { name: 'Freigeben' });
    vi.mocked(api.getDashboard).mockClear();
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      eingang: [
        {
          beitrag: makeBeitrag({ id: 'b-in', titel: 'Geänderter Entwurf', aktualisiertAm: '2026-12-09T11:00:00.000Z' }),
          assets: [],
        },
      ],
    });
    await user.click(approve);

    expect(await screen.findByRole('alert')).toHaveTextContent('Beitrag wurde geändert.');
    expect((await screen.findAllByText('Geänderter Entwurf')).length).toBeGreaterThan(0);
    expect(api.getDashboard).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Freigeben' }));
    await waitFor(() => expect(api.freigeben).toHaveBeenLastCalledWith('b-in', '2026-12-09T11:00:00.000Z'));
  });

  it('zeigt Abspielzeitraum-Badges und sperrt „Jetzt abspielen“ für inaktive Queue-Beiträge', async () => {
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    const entry = (id: string, titel: string, dates: Partial<Beitrag>) => ({
      position: 0,
      beitrag: makeBeitrag({ id, titel, status: 'freigegeben', renderStatus: 'fertig', ...dates }),
    });
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      jetztLaeuft: {
        ...SAMPLE_DASHBOARD.jetztLaeuft,
        playerStatus: { ...SAMPLE_DASHBOARD.jetztLaeuft.playerStatus!, currentBeitragId: 'q-now' },
      },
      queue: [
        entry('q-now', 'Läuft', {}),
        entry('q-future', 'Zukunft', { abspielVon: '2099-03-01' }),
        entry('q-past', 'Vergangen', { abspielBis: '2000-01-01' }),
        entry('q-ok', 'Aktiv', {}),
      ],
    });
    renderAdmin();

    const queue = await screen.findByRole('region', { name: /Warteschlange/ });
    const row = (titel: string) => within(queue).getByText(titel).closest('li')!;
    expect(row('Zukunft')).toHaveTextContent('Startet am 01.03.2099');
    expect(row('Vergangen')).toHaveTextContent('Zeitraum abgelaufen');
    for (const titel of ['Zukunft', 'Vergangen']) {
      expect(row(titel)).not.toHaveTextContent('frühestens');
      const play = within(row(titel)).getByRole('button', { name: 'Jetzt abspielen' });
      expect(play).toBeDisabled();
      expect(play).toHaveAttribute('title', 'Beitrag liegt außerhalb seines Abspielzeitraums.');
    }
    expect(row('Aktiv')).toHaveTextContent('frühestens');
    expect(within(row('Aktiv')).getByRole('button', { name: 'Jetzt abspielen' })).toBeEnabled();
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

  describe('Abspielzeitraum', () => {
    const withDates = (): AdminDashboardResponse => ({
      ...SAMPLE_DASHBOARD,
      eingang: [
        {
          beitrag: makeBeitrag({
            id: 'b-in',
            titel: 'Neuer Entwurf',
            einreicherName: 'Bernd Eingang',
            abspielVon: '2027-01-15',
            abspielBis: '2027-01-31',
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
            abspielVon: '2027-02-01',
            abspielBis: '2027-02-10',
          }),
        },
      ],
      renderListe: [
        ...SAMPLE_DASHBOARD.renderListe,
        makeBeitrag({
          id: 'b-ready-2',
          titel: 'Bereiter Zusatz',
          einreicherName: 'Dora Bereit',
          status: 'freigegeben',
          renderStatus: 'fertig',
          abspielBis: '2027-03-31',
        }),
      ],
    });

    it('zeigt den Abspielzeitraum im Eingang und speichert Änderungen', async () => {
      const user = userEvent.setup();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
      vi.mocked(api.getDashboard).mockResolvedValue(withDates());

      renderAdmin();
      const eingang = await screen.findByRole('region', { name: /Eingang/ });
      expect(within(eingang).getByText('Abspielzeitraum: 15.01.2027 – 31.01.2027')).toBeInTheDocument();

      const von = within(eingang).getByLabelText('Anfangsdatum');
      const bis = within(eingang).getByLabelText('Enddatum');
      expect(von).toHaveValue('15.01.2027');
      expect(bis).toHaveValue('31.01.2027');
      const save = within(eingang).getByRole('button', { name: 'Zeitraum speichern' });
      expect(save).toBeDisabled();

      await user.clear(bis);
      await user.type(bis, '28.02.2027');
      expect(save).toBeEnabled();
      await user.click(save);

      await waitFor(() =>
        expect(api.adminUpdateBeitrag).toHaveBeenCalledWith('b-in', {
          abspielVon: '2027-01-15',
          abspielBis: '2027-02-28',
        }),
      );
      expect(await screen.findByText('Abspielzeitraum gespeichert.')).toBeInTheDocument();
    });

    it('sendet null beim Leeren des Zeitraums und sperrt Speichern bei vertauschtem Zeitraum', async () => {
      const user = userEvent.setup();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
      vi.mocked(api.getDashboard).mockResolvedValue(withDates());

      renderAdmin();
      const eingang = await screen.findByRole('region', { name: /Eingang/ });
      const bis = within(eingang).getByLabelText('Enddatum');
      const save = within(eingang).getByRole('button', { name: 'Zeitraum speichern' });

      await user.clear(bis);
      await user.type(bis, '01.01.2027');
      expect(save).toBeDisabled();

      await user.clear(within(eingang).getByLabelText('Anfangsdatum'));
      await user.clear(bis);
      expect(save).toBeEnabled();
      await user.click(save);
      await waitFor(() =>
        expect(api.adminUpdateBeitrag).toHaveBeenCalledWith('b-in', { abspielVon: null, abspielBis: null }),
      );
    });

    it('überschreibt ungespeicherte Eingang-Daten nicht beim 5-Sekunden-Polling', async () => {
      vi.useFakeTimers();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
      vi.mocked(api.getDashboard).mockResolvedValue(withDates());

      renderAdmin();
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      fireEvent.change(screen.getByLabelText('Enddatum'), { target: { value: '28.02.2027' } });
      expect(screen.getByLabelText('Enddatum')).toHaveValue('28.02.2027');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(api.getDashboard).toHaveBeenCalledTimes(2);
      expect(screen.getByLabelText('Enddatum')).toHaveValue('28.02.2027');
      expect(screen.getByRole('button', { name: 'Zeitraum speichern' })).toBeEnabled();
    });

    it('zeigt den Abspielzeitraum in der Warteschlange und bearbeitet ihn inline', async () => {
      const user = userEvent.setup();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
      vi.mocked(api.getDashboard).mockResolvedValue(withDates());

      renderAdmin();
      const queue = await screen.findByRole('region', { name: /Warteschlange/ });
      const row = within(queue).getByText('Queue-Beitrag').closest('li')!;
      expect(within(row).getByText('Abspielzeitraum: 01.02.2027 – 10.02.2027')).toBeInTheDocument();

      const readyRow = within(queue).getByText('Bereiter Zusatz').closest('li')!;
      expect(within(readyRow).getByText('Abspielzeitraum: bis 31.03.2027')).toBeInTheDocument();

      // Abbrechen schließt den Editor ohne Speichern
      await user.click(within(row).getByRole('button', { name: 'Abspielzeitraum für Queue-Beitrag bearbeiten' }));
      expect(within(row).getByLabelText('Anfangsdatum')).toHaveValue('01.02.2027');
      await user.click(within(row).getByRole('button', { name: 'Abbrechen' }));
      expect(within(row).queryByLabelText('Anfangsdatum')).not.toBeInTheDocument();
      expect(api.adminUpdateBeitrag).not.toHaveBeenCalled();

      // Speichern
      await user.click(within(row).getByRole('button', { name: 'Abspielzeitraum für Queue-Beitrag bearbeiten' }));
      const bis = within(row).getByLabelText('Enddatum');
      await user.clear(bis);
      await user.type(bis, '20.02.2027');
      await user.click(within(row).getByRole('button', { name: 'Speichern' }));
      await waitFor(() =>
        expect(api.adminUpdateBeitrag).toHaveBeenCalledWith('b-q1', {
          abspielVon: '2027-02-01',
          abspielBis: '2027-02-20',
        }),
      );
      await waitFor(() => expect(within(row).queryByLabelText('Anfangsdatum')).not.toBeInTheDocument());

      // Auch Beiträge unter „Noch nicht in der Wiedergabe“ lassen sich bearbeiten
      await user.click(within(readyRow).getByRole('button', { name: 'Abspielzeitraum für Bereiter Zusatz bearbeiten' }));
      expect(within(readyRow).getByLabelText('Anfangsdatum')).toHaveValue('');
      expect(within(readyRow).getByLabelText('Enddatum')).toHaveValue('31.03.2027');
    });
  });

  describe('Archiv & Abgelehnt aufräumen', () => {
    const withArchive = (): AdminDashboardResponse => ({
      ...SAMPLE_DASHBOARD,
      archivierte: [makeBeitrag({ id: 'a-1', titel: 'Archiv-Eins', status: 'archiviert' })],
      abgelehnte: [makeBeitrag({ id: 'x-1', titel: 'Abgelehnt-Eins', status: 'abgelehnt' })],
    });

    it('deaktiviert "Aufräumen", wenn nichts archiviert oder abgelehnt ist', async () => {
      const user = userEvent.setup();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });

      renderAdmin();
      await user.click(await screen.findByRole('button', { name: /Archiv & Abgelehnt/ }));
      expect(screen.getByRole('button', { name: 'Aufräumen' })).toBeDisabled();
    });

    it('fragt vor dem Aufräumen nach und bricht ohne API-Aufruf ab', async () => {
      const user = userEvent.setup();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
      vi.mocked(api.getDashboard).mockResolvedValue(withArchive());

      renderAdmin();
      await user.click(await screen.findByRole('button', { name: /Archiv & Abgelehnt/ }));
      const trigger = screen.getByRole('button', { name: 'Aufräumen' });
      expect(trigger).toBeEnabled();
      await user.click(trigger);

      expect(await screen.findByText('Archiv & Abgelehnt sofort aufräumen?')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Abbrechen' }));
      await waitFor(() =>
        expect(screen.queryByText('Archiv & Abgelehnt sofort aufräumen?')).not.toBeInTheDocument(),
      );
      expect(api.runAdminArchiveCleanup).not.toHaveBeenCalled();
    });

    it('räumt nach Bestätigung auf und zeigt das Ergebnis', async () => {
      const user = userEvent.setup();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
      vi.mocked(api.getDashboard).mockResolvedValue(withArchive());

      renderAdmin();
      await user.click(await screen.findByRole('button', { name: /Archiv & Abgelehnt/ }));
      await user.click(screen.getByRole('button', { name: 'Aufräumen' }));
      await user.click(await screen.findByRole('button', { name: 'Sofort aufräumen' }));

      await waitFor(() => expect(api.runAdminArchiveCleanup).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          'Aufgeräumt: 1 archivierte und 1 abgelehnte Beiträge gelöscht (3 Dateien, 1.0 MB freigegeben).',
        ),
      );
    });
  });
});
