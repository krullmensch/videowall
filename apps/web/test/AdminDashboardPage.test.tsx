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
import { clearToasts } from '../src/components/ui/Toaster';
import { FakeEventSource } from './fakeEventSource';
import { keyboardDragDown } from './sortableKeyboard';

/** Records the props of the (real) read-only preview, to check reference stability. */
const previewProps = vi.hoisted(() => [] as { timeline: unknown; assets: unknown }[]);

vi.mock('../src/components/TimelineEditor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/components/TimelineEditor')>();
  const { createElement } = await import('react');
  return {
    ...actual,
    TimelineEditor: (props: Parameters<typeof actual.TimelineEditor>[0]) => {
      previewProps.push({ timeline: props.timeline, assets: props.assets });
      return createElement(actual.TimelineEditor, props);
    },
  };
});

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
    wiederherstellen: vi.fn(),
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
    getAssetPreviewStatus: vi.fn(),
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
    renderFensterAktiv: true,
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
  metaConfigured: true,
  sessionConfigured: true,
  dummySession: { configured: false, status: 'disconnected', username: null, updatedAt: null, error: null },
  presets: [...STORY_PRESETS],
  channels: [],
  settings: { ...DEFAULT_INSTAGRAM_SETTINGS },
  stories: [],
};

/** Clicks a button inside the open ConfirmDialog and waits until the dialog is gone. */
async function confirmDialog(user: ReturnType<typeof userEvent.setup>, title: string, button: string) {
  const dialog = await screen.findByRole('alertdialog', { name: title });
  await user.click(within(dialog).getByRole('button', { name: button }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
}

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
    clearToasts();
    // clearAllMocks behält unverbrauchte `…Once`-Antworten: Ein Fehlschlag würde sonst den nächsten Test mitreißen.
    vi.mocked(api.getDashboard).mockReset().mockResolvedValue(SAMPLE_DASHBOARD);
    vi.mocked(api.getInstagramOverview).mockResolvedValue(SAMPLE_INSTAGRAM);
    vi.mocked(api.getAdminPlayerStatus).mockRejectedValue(new Error('kein Player'));
    vi.mocked(api.getAssetPreviewStatus).mockResolvedValue({ status: 'ready' });
    vi.mocked(api.freigeben).mockResolvedValue({});
    vi.mocked(api.playNow).mockResolvedValue({});
    vi.mocked(api.ablehnen).mockResolvedValue({});
    vi.mocked(api.wiederherstellen).mockResolvedValue({ beitrag: makeBeitrag({ id: 'x-1' }) });
    vi.mocked(api.archivieren).mockResolvedValue({} as Awaited<ReturnType<typeof api.archivieren>>);
    vi.mocked(api.adminDeleteBeitrag).mockResolvedValue({} as Awaited<ReturnType<typeof api.adminDeleteBeitrag>>);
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

  it('displays einreicherName across Jetzt läuft, Eingang, and Beiträge, and triggers actions', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <App />
      </MemoryRouter>,
    );

    // Jetzt läuft
    expect(await screen.findByText('Anna Live')).toBeInTheDocument();

    // Übersicht: Eingang oben, darunter Jetzt läuft und Beiträge
    // Nur die Sektionen der Übersicht; die offene Vorschau bringt eigene Regionen mit.
    const regions = screen
      .getAllByRole('region')
      .map((r) => r.getAttribute('aria-labelledby'))
      .filter((id) => id?.startsWith('sec-'));
    expect(regions).toEqual(['sec-eingang', 'sec-jetzt', 'sec-beitraege']);

    // Eingang -> Freigeben
    const eingang = screen.getByRole('region', { name: /Eingang/ });
    expect(within(within(eingang).getByRole('listitem')).getByText('Bernd Eingang')).toBeInTheDocument();
    expect(within(within(eingang).getByRole('article')).getByText('Bernd Eingang')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Freigeben' }));
    await waitFor(() => expect(api.freigeben).toHaveBeenCalledWith('b-in', '2026-12-09T10:00:00.000Z'));

    // Aktiv -> Jetzt abspielen
    const queue = screen.getByRole('region', { name: 'Beiträge' });
    expect(within(queue).getByText(/Clara Queue/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Jetzt abspielen' }));
    expect(api.playNow).not.toHaveBeenCalled();
    await confirmDialog(user, 'Sofort abspielen?', 'Jetzt abspielen');
    await waitFor(() => expect(api.playNow).toHaveBeenCalledWith('b-q1'));

    // Einstellungen -> Bildrate (FPS) aktualisieren; unveränderter Steg-Abstand wird nicht mitgesendet
    await user.click(screen.getByRole('button', { name: 'Einstellungen' }));
    expect(screen.getByLabelText('Steg-Abstand (px)')).toHaveValue(99);
    const fpsInput = screen.getByLabelText(/Bildrate/i);
    await user.clear(fpsInput);
    await user.type(fpsInput, '25');
    await user.click(screen.getByRole('button', { name: 'Einstellungen speichern' }));
    await confirmDialog(user, 'Alles neu rendern?', 'Speichern und neu rendern');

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

  const jetztRegion = () => screen.findByRole('region', { name: 'Jetzt läuft' });
  const liveZeile = () => screen.getByRole('group', { name: 'Live-Status der Videowand' });

  it('kennzeichnet simulierte Ausgabe mit gelbem Punkt und lässt Meldungen ohne das Feld als echtes NDI', async () => {
    const status = SAMPLE_DASHBOARD.jetztLaeuft.playerStatus!;
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      jetztLaeuft: { ...SAMPLE_DASHBOARD.jetztLaeuft, playerStatus: { ...status, simulation: true } },
    });
    const { unmount } = renderPage();
    const label = within(await jetztRegion()).getByText('NDI aktiv (Simulation)');
    expect(label.previousElementSibling?.className).toContain('bg-amber-400');
    expect(within(liveZeile()).getByText('NDI aktiv (Simulation)').previousElementSibling?.className).toContain('bg-amber-400');
    expect(screen.queryByText('NDI aktiv')).not.toBeInTheDocument();
    unmount();

    const { simulation: _missing, ...old } = { ...status, simulation: false };
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      jetztLaeuft: { ...SAMPLE_DASHBOARD.jetztLaeuft, playerStatus: old as typeof status },
    });
    renderPage();
    expect(within(await jetztRegion()).getByText('NDI aktiv').previousElementSibling?.className).toContain('bg-emerald-400');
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

    expect(within(await jetztRegion()).getByText('Instagram Story · @design_hsbi')).toBeInTheDocument();
    expect(liveZeile()).toHaveTextContent('Läuft: Instagram Story · @design_hsbi');
    expect(screen.getByText(/Position: 00:07 \/ 00:24/)).toBeInTheDocument();
    expect(screen.queryByText('Aktuell kein Beitrag gemeldet.')).not.toBeInTheDocument();
  });

  it('zeigt ganz oben eine Live-Zeile ohne eigene Überschrift, Live-Region oder zweite Vorschau', async () => {
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    const q1 = makeBeitrag({ id: 'b-q1', titel: 'Erster', status: 'freigegeben', renderStatus: 'fertig' });
    const q2 = makeBeitrag({ id: 'b-q2', titel: 'Zweiter', status: 'freigegeben', renderStatus: 'fertig' });
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      jetztLaeuft: {
        ...SAMPLE_DASHBOARD.jetztLaeuft,
        playerStatus: { ...SAMPLE_DASHBOARD.jetztLaeuft.playerStatus!, currentBeitragId: 'b-q1' },
        aktuellerBeitrag: q1,
      },
      queue: [
        { position: 0, beitrag: q1 },
        { position: 1, beitrag: q2 },
      ],
    });
    renderAdmin();

    const eingang = await screen.findByRole('region', { name: /Eingang/ });
    const zeile = liveZeile();
    expect(zeile.compareDocumentPosition(eingang) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(zeile).getByText('Online')).toBeInTheDocument();
    expect(within(zeile).getByText('NDI aktiv')).toBeInTheDocument();
    expect(zeile).toHaveTextContent('Läuft: Erster');
    expect(zeile).toHaveTextContent('Als Nächstes: Zweiter');
    expect(within(zeile).queryByRole('heading')).toBeNull();
    expect(within(zeile).queryByRole('status')).toBeNull();
    expect(zeile.closest('[aria-live]')).toBeNull();
    expect(screen.getAllByTestId('live-monitor-1')).toHaveLength(1);
  });

  it('nennt offline nur den letzten gemeldeten Stand und zeigt nichts als laufend', async () => {
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      jetztLaeuft: {
        ...SAMPLE_DASHBOARD.jetztLaeuft,
        online: false,
        playerStatus: {
          ...SAMPLE_DASHBOARD.jetztLaeuft.playerStatus!,
          currentBeitragId: 'b-q1',
          updatedAt: new Date(Date.now() - 190_000).toISOString(),
        },
      },
    });
    renderAdmin();

    const jetzt = await jetztRegion();
    expect(within(jetzt).getByText('Offline')).toBeInTheDocument();
    expect(within(jetzt).getByText('NDI unbekannt')).toBeInTheDocument();
    expect(within(jetzt).getByText('Zuletzt gemeldet: vor 3 min')).toBeInTheDocument();
    expect(within(jetzt).getByText('Live-Beitrag')).toBeInTheDocument();
    expect(within(jetzt).getByText('Stand: 00:12 von 01:00')).toBeInTheDocument();
    expect(within(jetzt).queryByText('Aktuelle Ausspielung')).toBeNull();
    expect(within(jetzt).queryByText(/Position:/)).toBeNull();
    expect(within(jetzt).queryByLabelText('Wiedergabefortschritt')).toBeNull();

    expect(within(liveZeile()).getByText('Offline')).toBeInTheDocument();
    expect(within(liveZeile()).getByText('NDI unbekannt')).toBeInTheDocument();
    expect(liveZeile()).toHaveTextContent('Zuletzt gemeldet: Live-Beitrag (vor 3 min)');
    expect(liveZeile()).not.toHaveTextContent('Läuft');
    expect(screen.queryByText('Läuft gerade')).toBeNull();
  });

  it('markiert Überlänge im Eingang und kürzt in der Liste nur den Namen', async () => {
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    const name = 'Maximiliane Musterfrau-Beispielhausen';
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      eingang: [
        {
          beitrag: makeBeitrag({ id: 'b-in', einreicherName: name, dauer: 126, abspielVon: '2027-01-10', abspielBis: '2027-01-24' }),
          assets: [],
        },
      ],
    });
    renderAdmin();

    const eingang = await screen.findByRole('region', { name: /Eingang/ });
    const row = within(eingang).getByRole('listitem');
    expect(row).toHaveTextContent('126.0 s · über 60 s');
    expect(within(eingang).getByRole('article')).toHaveTextContent('Dauer: 126.0 s · über 60 s');
    expect(within(row).getByText(name)).toHaveClass('truncate');
    expect(within(row).getByText('126.0 s').closest('.truncate')).toBeNull();
    expect(within(row).getByText('Abspielzeitraum: 10.01.2027 – 24.01.2027')).not.toHaveClass('truncate');
  });

  it('meldet ungespeicherte Einstellungen in der Navigation und fragt vor dem Abmelden nach', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.adminLogout).mockResolvedValue({ ok: true });
    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Einstellungen' }));
    expect(screen.queryByText('Ungespeicherte Änderungen')).toBeNull();

    fireEvent.change(screen.getByLabelText('Archiv-Zielordner'), { target: { value: '/Volumes/Neu' } });
    expect(screen.getByRole('button', { name: 'Einstellungen speichern' })).toHaveAccessibleDescription(
      'Ungespeicherte Änderungen',
    );

    // Auch aus einem anderen Bereich sichtbar; der Entwurf bleibt erhalten.
    await user.click(screen.getByRole('button', { name: 'Übersicht' }));
    const nav = screen.getByRole('navigation', { name: 'Verwaltungsbereiche' });
    expect(within(nav).getByText('Ungespeicherte Änderungen')).toBeInTheDocument();
    await user.click(within(nav).getByRole('button', { name: 'Einstellungen: Ungespeicherte Änderungen' }));
    expect(screen.getByLabelText('Archiv-Zielordner')).toHaveValue('/Volumes/Neu');

    await user.click(screen.getByRole('button', { name: 'Abmelden' }));
    expect(await screen.findByText(/Ungespeicherte Einstellungen gehen verloren\./)).toBeInTheDocument();
    await confirmDialog(user, 'Abmelden?', 'Abbrechen');
    expect(api.adminLogout).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Archiv-Zielordner')).toHaveValue('/Volumes/Neu');

    await user.click(screen.getByRole('button', { name: 'Abmelden' }));
    await confirmDialog(user, 'Abmelden?', 'Abmelden');
    expect(await screen.findByRole('heading', { name: 'Admin-Anmeldung' })).toBeInTheDocument();
    expect(api.adminLogout).toHaveBeenCalledTimes(1);
  });

  it('meldet ohne ungespeicherte Einstellungen direkt ab', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.adminLogout).mockResolvedValue({ ok: true });
    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Abmelden' }));
    expect(await screen.findByRole('heading', { name: 'Admin-Anmeldung' })).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.adminLogout).toHaveBeenCalledTimes(1);
  });

  it('trennt sofort wirkende Schalter vom Formular; die Renderzeiten bleiben im Formular', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Einstellungen' }));
    const sofort = screen.getByRole('group', { name: 'Wirkt sofort' });
    for (const name of ['Renderfenster', 'Laufzeitbalken']) {
      expect(within(sofort).getByRole('switch', { name }).closest('form')).toBeNull();
    }
    const form = screen.getByRole('button', { name: 'Einstellungen speichern' }).closest('form')!;
    expect(within(form).getByLabelText(/Renderfenster Start/)).toBeInTheDocument();
    expect(within(form).queryByRole('switch')).toBeNull();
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
    expect(await screen.findByText('Instagram-Kanal erfolgreich verbunden.')).toBeInTheDocument();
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
    expect(screen.getByLabelText(/Renderfenster Start/i)).toHaveAttribute('type', 'time');
    expect(screen.getByLabelText(/Renderfenster Ende/i)).toHaveAttribute('type', 'time');
    expect(screen.getByText('Wird auf der Wand gezeigt, wenn kein Beitrag aktiv ist.')).toBeInTheDocument();
    expect(screen.getByText(/Upload-Limit: 4 GB/)).toBeInTheDocument();
    expect(screen.getByText(/Entwürfe 7 Tage, Abgelehnte 14 Tage/)).toBeInTheDocument();
    expect(screen.getByText(/Kein ARCHIVE_ROOT konfiguriert/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Testbild auf der Wand anzeigen' }));
    expect(api.setKalibrierung).not.toHaveBeenCalled();
    await confirmDialog(user, 'Testbild aktivieren?', 'Testbild aktivieren');
    await waitFor(() => expect(api.setKalibrierung).toHaveBeenCalledWith(true));
    expect(await screen.findByText('Testbild aktiv')).toBeInTheDocument();

    // Übersicht (Jetzt läuft) zeigt Banner mit Testbild beenden
    await user.click(screen.getByRole('button', { name: 'Übersicht' }));
    expect(await screen.findByText(/Kalibrierungs-Testbild ist aktuell auf der Videowand aktiv/)).toBeInTheDocument();
    expect(liveZeile()).toHaveTextContent('Testbild auf der Wand');
    expect(liveZeile()).not.toHaveTextContent('Läuft');
    await user.click(screen.getByRole('button', { name: 'Testbild beenden' }));
    await waitFor(() => expect(api.setKalibrierung).toHaveBeenCalledWith(false));

    // Aufräumen unter Einstellungen (kein Batch-Re-Render-Button dort)
    await user.click(screen.getByRole('button', { name: 'Einstellungen' }));
    expect(screen.queryByRole('button', { name: /neu rendern/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Alte Dateien aufräumen' }));
    await waitFor(() => expect(api.runAdminCleanup).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Aufgeräumt: 2 Entwürfe, 1 abgelehnte Medien, 3 veraltete Uploads (1.0 MB freigegeben).',
      ),
    );

    // Batch-Re-Render unter „Beiträge“ in der Übersicht
    await user.click(screen.getByRole('button', { name: 'Übersicht' }));
    await user.click(screen.getByRole('button', { name: 'Alle neu rendern' }));
    expect(api.neuRendernAlle).not.toHaveBeenCalled();
    await confirmDialog(user, 'Alle Beiträge neu rendern?', 'Alle neu rendern');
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
    await confirmDialog(user, 'Alles neu rendern?', 'Speichern und neu rendern');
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

  it('zeigt Queue-Badges, führt bereite Beiträge unter „Inaktiv“ und aktiviert sie', async () => {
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
    const queue = await screen.findByRole('region', { name: 'Beiträge' });

    expect(within(queue).getByText('Läuft gerade')).toBeInTheDocument();
    expect(within(queue).getByText('Notfall')).toBeInTheDocument();
    expect(within(queue).getByRole('heading', { name: /^Inaktiv\s*1$/ })).toBeInTheDocument();
    const readyRow = within(queue).getByText('Bereiter Zusatz').closest('li')!;
    expect(within(readyRow).getByText('Bereit')).toBeInTheDocument();
    expect(within(readyRow).getByText('Fertig gerendert, läuft aber nicht auf der Wand.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Bereiter Zusatz aktivieren' }));
    await waitFor(() => expect(api.putQueue).toHaveBeenCalledWith(['b-q1', 'b-ready-2']));
  });

  it('trennt „Aktiv“ und „Inaktiv“ und nimmt Beiträge heraus', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.removeFromQueue).mockResolvedValue({});
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      queue: [
        ...SAMPLE_DASHBOARD.queue,
        { position: 1, beitrag: makeBeitrag({ id: 'b-q2', titel: 'Wird neu gerendert', status: 'freigegeben', renderStatus: 'laeuft' }) },
      ],
      renderListe: [
        ...SAMPLE_DASHBOARD.renderListe,
        makeBeitrag({ id: 'r-ok', titel: 'Fertiger', renderStatus: 'fertig' }),
        makeBeitrag({ id: 'r-bad', titel: 'Defekter', renderStatus: 'fehler' }),
      ],
    });

    renderAdmin();
    const aktiv = await screen.findByRole('group', { name: /^Aktiv\s*2$/ });
    const inaktiv = screen.getByRole('group', { name: /^Inaktiv\s*2$/ });
    expect(within(aktiv).getByText('Queue-Beitrag')).toBeInTheDocument();
    expect(within(aktiv).queryByText('Fertiger')).toBeNull();
    expect(within(inaktiv).getByText('Fertiger')).toBeInTheDocument();
    expect(within(inaktiv).getByText('Kann erst nach erfolgreichem Rendern aktiv werden.')).toBeInTheDocument();
    // Nur fertig Gerendertes lässt sich aktivieren.
    expect(within(inaktiv).getAllByRole('button', { name: /aktivieren$/ })).toHaveLength(1);
    expect(screen.queryByText(/Warteschlange/)).toBeNull();

    await user.click(within(aktiv).getByRole('button', { name: 'Weitere Aktionen für Queue-Beitrag' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Deaktivieren' }));
    await waitFor(() => expect(api.removeFromQueue).toHaveBeenCalledWith('b-q1'));
    expect(await screen.findByText('„Queue-Beitrag“ deaktiviert.')).toBeInTheDocument();

    await user.click(within(aktiv).getByRole('button', { name: 'Weitere Aktionen für Wird neu gerendert' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Deaktivieren' }));
    expect(
      await screen.findByText('„Wird neu gerendert“ deaktiviert. Nach dem Rendern wird er automatisch wieder aktiv.'),
    ).toBeInTheDocument();
  });

  it('schaltet das Renderfenster sofort um, blendet die Zeiten aus und verwirft ungespeicherte Zeiten', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    let saved = { ...SAMPLE_DASHBOARD.einstellungen, renderFensterAktiv: false };
    vi.mocked(api.getDashboard).mockImplementation(async () => ({ ...SAMPLE_DASHBOARD, einstellungen: saved }));
    vi.mocked(api.updateAdminEinstellungen).mockImplementation(async (payload) => {
      saved = { ...saved, ...payload };
      return saved;
    });

    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Einstellungen' }));
    const toggle = screen.getByRole('switch', { name: 'Renderfenster' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAccessibleDescription(/Aus: .*sofort gerendert\. An: nur zwischen Start und Ende/);
    expect(screen.queryByLabelText(/Renderfenster Start/)).toBeNull();
    expect(screen.queryByLabelText(/Renderfenster Ende/)).toBeNull();
    const fpsInput = screen.getByLabelText(/Bildrate/i);
    await user.clear(fpsInput);
    await user.type(fpsInput, '25');

    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(vi.mocked(api.updateAdminEinstellungen).mock.calls[0]![0]).toMatchObject({
      renderFensterAktiv: true,
      renderFensterStart: '23:00',
      renderFensterEnde: '05:00',
      fps: 30,
    });
    expect(screen.getByLabelText(/Bildrate/i)).toHaveValue(25);
    expect(screen.getByLabelText(/Renderfenster Start/)).toHaveValue('23:00');

    fireEvent.change(screen.getByLabelText(/Renderfenster Start/), { target: { value: '20:00' } });
    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    expect(vi.mocked(api.updateAdminEinstellungen).mock.calls[1]![0]).toMatchObject({
      renderFensterAktiv: false,
      renderFensterStart: '23:00',
    });
    expect(screen.queryByLabelText(/Renderfenster Start/)).toBeNull();
    await user.click(toggle);
    expect(await screen.findByLabelText(/Renderfenster Start/)).toHaveValue('23:00');
  });

  it('nennt ohne Renderfenster keine Uhrzeiten und bietet „Vorziehen“ nur an, wenn ein Job davor steht', async () => {
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      einstellungen: { ...SAMPLE_DASHBOARD.einstellungen, renderFensterAktiv: false },
      renderListe: [
        makeBeitrag({ id: 'r-1', titel: 'Älterer', renderStatus: 'geplant', erstelltAm: '2026-12-01T10:00:00.000Z' }),
        makeBeitrag({ id: 'r-2', titel: 'Jüngerer', renderStatus: 'geplant', erstelltAm: '2026-12-02T10:00:00.000Z' }),
      ],
    });
    renderAdmin();
    const older = (await screen.findByText('Älterer')).closest('li')!;
    const younger = screen.getByText('Jüngerer').closest('li')!;
    expect(within(older).getByText('Render: Wartet auf Rendern')).toBeInTheDocument();
    expect(screen.queryByText(/23:00/)).toBeNull();
    expect(within(older).queryByRole('button', { name: /Vorziehen|Sofort rendern/ })).toBeNull();
    expect(within(younger).getByRole('button', { name: 'Vorziehen' })).toBeEnabled();
  });

  it('zeigt den Vorschau-Status nur für die geöffnete Einreichung und nur für Medien der Timeline', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    const video = (id: string, beitragId: string) => ({
      id, beitragId, typ: 'video' as const, originalName: `${id}.mov`, mimeType: 'video/quicktime',
      breite: 1920, hoehe: 1080, dauer: 10, groesse: 1000, erstelltAm: '2026-12-09T10:00:00.000Z',
    });
    const entry = (id: string, titel: string) => ({
      beitrag: makeBeitrag({
        id,
        titel,
        timeline: {
          version: 1 as const,
          clips: [{ id: 'c', assetId: `v-${id}`, bereich: 1 as const, start: 0, dauer: 10, einpassung: 'füllen' as const }],
        },
      }),
      assets: [video(`v-${id}`, id), video(`ungenutzt-${id}`, id)] as never[],
    });
    vi.mocked(api.getDashboard).mockResolvedValue({ ...SAMPLE_DASHBOARD, eingang: [entry('e1', 'Eins'), entry('e2', 'Zwei')] });
    vi.mocked(api.getAssetPreviewStatus).mockResolvedValue({ status: 'processing', progress: 40 });

    renderAdmin();
    const box = await screen.findByTestId('preview-processing-status');
    await waitFor(() => expect(box).toHaveAttribute('data-state', 'converting'));
    expect(box).toHaveTextContent('40 %');
    const asked = () => new Set(vi.mocked(api.getAssetPreviewStatus).mock.calls.map(([id]) => id));
    expect(asked()).toEqual(new Set(['v-e1']));

    await user.click(screen.getByRole('button', { name: 'Vorschau schließen' }));
    expect(screen.queryByTestId('preview-processing-status')).toBeNull();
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
    const queue = await screen.findByRole('region', { name: 'Beiträge' });

    const rowNacht = within(queue).getByText('Nacht-Job').closest('li')!;
    expect(within(rowNacht).getByText('Muss gerendert werden')).toBeInTheDocument();
    expect(within(rowNacht).getByText(/Geplant im Renderfenster 23:00–05:00 Uhr/)).toBeInTheDocument();
    expect(within(rowNacht).getByRole('button', { name: 'Sofort rendern' })).toBeEnabled();

    const rowSofort = within(queue).getByText('Sofort-Job').closest('li')!;
    expect(within(rowSofort).getByText('Muss gerendert werden')).toBeInTheDocument();
    expect(within(rowSofort).getByText(/Sofort geplant/)).toBeInTheDocument();
    expect(within(rowSofort).getByRole('button', { name: 'Sofort rendern' })).toBeDisabled();

    const rowLaufend = within(queue).getByText('Laufend-Job').closest('li')!;
    expect(within(rowLaufend).getByText('Wird gerendert')).toBeInTheDocument();
    expect(within(rowLaufend).getByText('42 %')).toBeInTheDocument();
    expect(within(rowLaufend).getByText('Wird nach dem Rendern automatisch aktiv.')).toBeInTheDocument();
    // Der Balken ist eine eigene Zeile der Kachel, nicht Teil der Textspalte.
    const bar = within(rowLaufend).getByRole('progressbar', { name: 'Render-Fortschritt von Laufend-Job' });
    expect(bar).toHaveAttribute('aria-valuenow', '42');
    expect(bar.parentElement!.parentElement).toBe(rowLaufend);
    expect(bar.parentElement).toHaveClass('w-full');
    expect(within(queue).getAllByRole('progressbar')).toHaveLength(1);

    const rowFehler = within(queue).getByText('Fehler-Job').closest('li')!;
    expect(within(rowFehler).getByText('Render-Fehler')).toBeInTheDocument();
    expect(within(rowFehler).getByText('Das Rendern ist fehlgeschlagen. Klicke auf „Erneut versuchen“.')).toBeVisible();
    // Der Text des Players steht nur in den zugeklappten Details.
    expect(within(rowFehler).getByText('ffmpeg exit 1').closest('details')).not.toHaveAttribute('open');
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

    it('lädt bei offener Desktop-Vorschau weiter und behält unveränderte Vorschau-Referenzen', async () => {
      vi.mocked(api.getDashboard).mockImplementation(async () => structuredClone(SAMPLE_DASHBOARD));
      previewProps.length = 0;
      renderAdmin();
      await advance(0);
      expect(screen.getByRole('button', { name: 'Vorschau schließen' })).toBeInTheDocument();
      const first = previewProps.at(-1)!;
      const renders = previewProps.length;
      const source = FakeEventSource.for('/api/admin/events');
      for (const [i, scope] of (['dashboard', 'all'] as const).entries()) {
        act(() => source.update({ scope }));
        await advance(150);
        expect(api.getDashboard).toHaveBeenCalledTimes(i + 2);
      }
      expect(previewProps.length).toBeGreaterThan(renders);
      expect(previewProps.at(-1)!.timeline).toBe(first.timeline);
      expect(previewProps.at(-1)!.assets).toBe(first.assets);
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

  describe('Aktive Beiträge sortieren', () => {
    const entry = (id: string, titel: string, position: number) => ({
      position,
      beitrag: makeBeitrag({ id, titel, status: 'freigegeben', renderStatus: 'fertig' }),
    });
    const two = { ...SAMPLE_DASHBOARD, queue: [entry('q1', 'Erster', 0), entry('q2', 'Zweiter', 1)] };
    const order = () =>
      within(screen.getByRole('list', { name: 'Aktive Beiträge in Wiedergabe-Reihenfolge' }))
        .getAllByRole('button', { name: / verschieben$/ })
        .map((b) => b.getAttribute('aria-label'));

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
        // Der Strom öffnet erst in einem Effekt nach dem Commit, der den Griff zeigt.
        const source = await waitFor(() => FakeEventSource.for('/api/admin/events'));
        let resolve!: (data: AdminDashboardResponse) => void;
        vi.mocked(api.getDashboard).mockReturnValueOnce(new Promise((r) => (resolve = r)));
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

  it('zeigt geschätzte Abspielzeiten und "Als Nächstes" für die aktiven Beiträge', async () => {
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
    const queue = await screen.findByRole('region', { name: 'Beiträge' });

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
        entry('q-ok', 'Heute dran', {}),
      ],
    });
    renderAdmin();

    const queue = await screen.findByRole('region', { name: 'Beiträge' });
    const row = (titel: string) => within(queue).getByText(titel).closest('li')!;
    expect(row('Zukunft')).toHaveTextContent('Startet am 01.03.2099');
    expect(row('Vergangen')).toHaveTextContent('Zeitraum abgelaufen');
    for (const titel of ['Zukunft', 'Vergangen']) {
      expect(row(titel)).not.toHaveTextContent('frühestens');
      const play = within(row(titel)).getByRole('button', { name: 'Jetzt abspielen' });
      expect(play).toBeDisabled();
      expect(play).toHaveAttribute('title', 'Beitrag liegt außerhalb seines Abspielzeitraums.');
    }
    expect(row('Heute dran')).toHaveTextContent('frühestens');
    expect(within(row('Heute dran')).getByRole('button', { name: 'Jetzt abspielen' })).toBeEnabled();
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

    it('zeigt den Abspielzeitraum unter „Aktiv“ und bearbeitet ihn inline', async () => {
      const user = userEvent.setup();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
      vi.mocked(api.getDashboard).mockResolvedValue(withDates());

      renderAdmin();
      const queue = await screen.findByRole('region', { name: 'Beiträge' });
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

      // Auch Beiträge unter „Inaktiv“ lassen sich bearbeiten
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

    it('deaktiviert "Archiv leeren", wenn nichts archiviert oder abgelehnt ist', async () => {
      const user = userEvent.setup();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });

      renderAdmin();
      await user.click(await screen.findByRole('button', { name: /Archiv & Abgelehnt/ }));
      expect(screen.getByRole('button', { name: 'Archiv leeren' })).toBeDisabled();
    });

    it('fragt vor dem Aufräumen nach und bricht ohne API-Aufruf ab', async () => {
      const user = userEvent.setup();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
      vi.mocked(api.getDashboard).mockResolvedValue(withArchive());

      renderAdmin();
      await user.click(await screen.findByRole('button', { name: /Archiv & Abgelehnt/ }));
      const trigger = screen.getByRole('button', { name: 'Archiv leeren' });
      expect(trigger).toBeEnabled();
      await user.click(trigger);

      expect(await screen.findByText('Archiv & Abgelehnt endgültig löschen?')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Abbrechen' }));
      await waitFor(() =>
        expect(screen.queryByText('Archiv & Abgelehnt endgültig löschen?')).not.toBeInTheDocument(),
      );
      expect(api.runAdminArchiveCleanup).not.toHaveBeenCalled();
    });

    it('räumt nach Bestätigung auf und zeigt das Ergebnis', async () => {
      const user = userEvent.setup();
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
      vi.mocked(api.getDashboard).mockResolvedValue(withArchive());

      renderAdmin();
      await user.click(await screen.findByRole('button', { name: /Archiv & Abgelehnt/ }));
      await user.click(screen.getByRole('button', { name: 'Archiv leeren' }));
      await user.click(await screen.findByRole('button', { name: 'Endgültig löschen' }));

      await waitFor(() => expect(api.runAdminArchiveCleanup).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          'Aufgeräumt: 1 archivierte und 1 abgelehnte Beiträge gelöscht (3 Dateien, 1.0 MB freigegeben).',
        ),
      );
    });
  });

  describe('Desktop-Moderation und Kalibrierung', () => {
    const videoAsset = {
      id: 'as-1',
      beitragId: 'b-in',
      originalName: 'clip.mp4',
      typ: 'video' as const,
      mimeType: 'video/mp4',
      breite: 1080,
      hoehe: 1920,
      dauer: 10,
      groesseBytes: 100,
      pfad: 'clip.mp4',
      erstelltAm: '2026-12-09T10:00:00.000Z',
    };
    const eingereichtAm = '2026-12-11T08:30:00.000Z';
    const moderation = (): AdminDashboardResponse => ({
      ...SAMPLE_DASHBOARD,
      eingang: [
        {
          beitrag: makeBeitrag({
            id: 'b-in',
            titel: 'Erste Einreichung',
            kontakt: 'bernd@example.org',
            eingereichtAm,
            abspielVon: '2027-01-15',
            abspielBis: '2027-01-31',
          }),
          assets: [videoAsset],
        },
        { beitrag: makeBeitrag({ id: 'b-in2', titel: 'Zweite Einreichung' }), assets: [] },
      ],
      renderListe: [
        ...SAMPLE_DASHBOARD.renderListe,
        makeBeitrag({ id: 'b-ready', titel: 'Bereiter Zusatz', status: 'freigegeben', renderStatus: 'fertig' }),
      ],
      abgelehnte: [
        makeBeitrag({ id: 'x-1', titel: 'Abgelehnt-Eins', status: 'abgelehnt', ablehnungsgrund: 'Kein HSBI-Bezug' }),
      ],
    });

    beforeEach(() => {
      vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
      vi.mocked(api.getDashboard).mockResolvedValue(moderation());
    });

    const eingangRegion = () => screen.findByRole('region', { name: /Eingang/ });

    it('zeigt Thumbnails, Einreichdatum, mailto-Kontakt und Statusseiten-Link', async () => {
      renderAdmin();
      const eingang = await eingangRegion();
      const row = within(eingang).getByRole('button', { name: /Erste Einreichung/ });
      const img = row.querySelector('img')!;
      expect(img).toHaveAttribute('src', api.assetVideoPosterUrl('as-1'));
      fireEvent.error(img);
      expect(row.querySelector('img')).toBeNull();
      expect(row.querySelector('svg')).not.toBeNull();
      expect(within(eingang).getByRole('button', { name: /Zweite Einreichung/ }).querySelector('img')).toBeNull();

      expect(eingang).toHaveTextContent(new Date(eingereichtAm).toLocaleString('de-DE'));
      expect(within(eingang).getByRole('link', { name: 'bernd@example.org' })).toHaveAttribute(
        'href',
        'mailto:bernd@example.org',
      );
      const status = within(eingang).getByRole('link', { name: 'Statusseite öffnen' });
      expect(status).toHaveAttribute('href', '/beitrag/b-in');
      expect(status).toHaveAttribute('target', '_blank');
      expect(status).toHaveAttribute('rel', 'noopener noreferrer');
    });

    it('lässt die Vorschau beim Wechsel im Eingang offen', async () => {
      const user = userEvent.setup();
      renderAdmin();
      const eingang = await eingangRegion();
      expect(within(eingang).getByRole('button', { name: 'Vorschau schließen' })).toBeInTheDocument();
      await user.click(within(eingang).getByRole('button', { name: /Zweite Einreichung/ }));
      expect(within(eingang).getByRole('button', { name: 'Vorschau schließen' })).toBeInTheDocument();
    });

    it('gibt mit geändertem Zeitraum atomar frei und sperrt bei vertauschtem Zeitraum', async () => {
      const user = userEvent.setup();
      renderAdmin();
      const eingang = await eingangRegion();
      const bis = within(eingang).getByLabelText('Enddatum');

      await user.clear(bis);
      await user.type(bis, '01.01.2027');
      expect(within(eingang).getByRole('button', { name: 'Freigeben' })).toBeDisabled();

      await user.clear(bis);
      await user.type(bis, '28.02.2027');
      await user.click(within(eingang).getByRole('button', { name: 'Freigeben inkl. Zeitraum' }));
      await waitFor(() =>
        expect(api.freigeben).toHaveBeenCalledWith('b-in', {
          expectedUpdatedAt: '2026-12-09T10:00:00.000Z',
          abspielVon: '2027-01-15',
          abspielBis: '2027-02-28',
        }),
      );
      expect(api.adminUpdateBeitrag).not.toHaveBeenCalled();
    });

    it('lehnt mit Preset oder Freitext ab und setzt den Grund beim Schließen zurück', async () => {
      const user = userEvent.setup();
      renderAdmin();
      const eingang = await eingangRegion();
      const open = async () => {
        await user.click(within(eingang).getByRole('button', { name: 'Ablehnen' }));
        return screen.findByRole('alertdialog', { name: 'Einreichung ablehnen?' });
      };

      let dialog = await open();
      await user.click(within(dialog).getByRole('button', { name: 'Kein HSBI-Bezug' }));
      const field = within(dialog).getByLabelText('Ablehnungsgrund (optional)');
      expect(field).toHaveValue('Kein HSBI-Bezug');
      expect(field).toHaveAttribute('maxlength', '500');
      await confirmDialog(user, 'Einreichung ablehnen?', 'Abbrechen');
      expect(api.ablehnen).not.toHaveBeenCalled();

      dialog = await open();
      expect(within(dialog).getByLabelText('Ablehnungsgrund (optional)')).toHaveValue('');
      await user.type(within(dialog).getByLabelText('Ablehnungsgrund (optional)'), '  Ton fehlt ');
      await confirmDialog(user, 'Einreichung ablehnen?', 'Ablehnen');
      await waitFor(() =>
        expect(api.ablehnen).toHaveBeenCalledWith('b-in', 'Ton fehlt', SAMPLE_DASHBOARD.eingang[0]!.beitrag.aktualisiertAm),
      );
    });

    it('behält Dialog und Grund, wenn das Ablehnen fehlschlägt', async () => {
      const user = userEvent.setup();
      vi.mocked(api.ablehnen).mockRejectedValue(new api.ApiError(500, 'Ablehnen ging schief.'));
      renderAdmin();
      await user.click(within(await eingangRegion()).getByRole('button', { name: 'Ablehnen' }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Einreichung ablehnen?' });
      await user.type(within(dialog).getByLabelText('Ablehnungsgrund (optional)'), 'Ton fehlt');
      expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Ablehnen' }));

      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Ablehnen ging schief.');
      expect(screen.getByRole('alertdialog', { name: 'Einreichung ablehnen?' })).toBeInTheDocument();
      expect(within(dialog).getByLabelText('Ablehnungsgrund (optional)')).toHaveValue('Ton fehlt');
    });

    describe('Ablehnen-Dialog bei Änderungen im Hintergrund', () => {
      beforeEach(() => {
        FakeEventSource.instances = [];
        vi.stubGlobal('EventSource', FakeEventSource);
      });

      afterEach(() => {
        vi.unstubAllGlobals();
      });

      const snapshot = '2026-12-09T10:00:00.000Z';
      const withoutFirst = (): AdminDashboardResponse => ({ ...moderation(), eingang: moderation().eingang.slice(1) });
      const openReject = async (user: ReturnType<typeof userEvent.setup>) => {
        renderAdmin();
        await user.click(within(await eingangRegion()).getByRole('button', { name: 'Ablehnen' }));
        return screen.findByRole('alertdialog', { name: 'Einreichung ablehnen?' });
      };
      const push = () => act(() => FakeEventSource.for('/api/admin/events').update({ scope: 'dashboard' }));

      it('sperrt Ablehnen, wenn der Beitrag aus dem Eingang verschwindet', async () => {
        const user = userEvent.setup();
        const dialog = await openReject(user);
        expect(within(dialog).getByRole('button', { name: 'Ablehnen' })).toBeEnabled();

        vi.mocked(api.getDashboard).mockResolvedValue(withoutFirst());
        push();

        expect(await within(dialog).findByText('Dieser Beitrag ist nicht mehr im Eingang.')).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'Ablehnen' })).toBeDisabled();
        expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toBeEnabled();
        await user.click(within(dialog).getByRole('button', { name: 'Ablehnen' }));
        expect(api.ablehnen).not.toHaveBeenCalled();
        await confirmDialog(user, 'Einreichung ablehnen?', 'Abbrechen');
      });

      it('sperrt Ablehnen nach einem 409, weil der Beitrag nicht mehr im Eingang ist', async () => {
        const user = userEvent.setup();
        vi.mocked(api.ablehnen).mockRejectedValue(new api.ApiError(409, 'Beitrag ist nicht mehr im Eingang.'));
        const dialog = await openReject(user);
        vi.mocked(api.getDashboard).mockResolvedValue(withoutFirst());
        const confirm = within(dialog).getByRole('button', { name: 'Ablehnen' });
        await user.click(confirm);

        await waitFor(() => expect(confirm).toBeDisabled());
        expect(within(dialog).getByRole('alert')).toHaveTextContent('Beitrag ist nicht mehr im Eingang.');
        expect(within(dialog).getByRole('status')).toHaveTextContent('Dieser Beitrag ist nicht mehr im Eingang.');
        await user.click(confirm);
        expect(vi.mocked(api.ablehnen).mock.calls).toEqual([['b-in', null, snapshot]]);
      });

      it('zeigt beim erfolgreichen Ablehnen nie den „nicht mehr im Eingang“-Hinweis', async () => {
        const user = userEvent.setup();
        let resolve!: () => void;
        vi.mocked(api.ablehnen).mockReturnValue(new Promise((r) => (resolve = () => r({}))));
        const dialog = await openReject(user);

        // Der Hinweis blitzt nur für einen Render auf, deshalb alles Eingefügte mitschreiben.
        const inserted: string[] = [];
        const collect = (records: MutationRecord[]) => {
          for (const record of records) {
            if (record.type === 'characterData') inserted.push(record.target.textContent ?? '');
            record.addedNodes.forEach((node) => inserted.push(node.textContent ?? ''));
          }
        };
        const observer = new MutationObserver(collect);
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });

        await user.click(within(dialog).getByRole('button', { name: 'Ablehnen' }));
        // Der Beitrag verlässt den Eingang, während die Anfrage noch läuft.
        vi.mocked(api.getDashboard).mockResolvedValue(withoutFirst());
        push();
        await waitFor(() =>
          expect(screen.queryByRole('button', { name: /Erste Einreichung/, hidden: true })).not.toBeInTheDocument(),
        );
        // Der Dialog lässt sich währenddessen nicht schließen.
        expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toBeDisabled();
        await user.keyboard('{Escape}');
        expect(dialog).toBeInTheDocument();

        await act(async () => resolve());
        await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
        collect(observer.takeRecords());
        observer.disconnect();
        expect(inserted.filter((text) => text.includes('Dieser Beitrag ist nicht mehr im Eingang.'))).toEqual([]);
      });

      it('sperrt Ablehnen, wenn der Beitrag zwischenzeitlich geändert wurde', async () => {
        const user = userEvent.setup();
        const dialog = await openReject(user);
        const data = moderation();
        data.eingang[0]!.beitrag.aktualisiertAm = '2026-12-09T11:00:00.000Z';
        vi.mocked(api.getDashboard).mockResolvedValue(data);
        push();

        expect(
          await within(dialog).findByText(
            'Der Beitrag wurde zwischenzeitlich geändert. Bitte Dialog schließen und die neue Fassung prüfen.',
          ),
        ).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'Ablehnen' })).toBeDisabled();
        expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toBeEnabled();
        expect(api.ablehnen).not.toHaveBeenCalled();
      });
    });

    it('zeigt die Begründung im Archiv und holt den Beitrag zurück in den Eingang', async () => {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: /Archiv & Abgelehnt/ }));
      expect(screen.getByText('Begründung: Kein HSBI-Bezug')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Zurück in Eingang' }));
      await waitFor(() => expect(api.wiederherstellen).toHaveBeenCalledWith('x-1'));
    });

    it('archiviert einen aktiven Beitrag erst nach Bestätigung', async () => {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: 'Weitere Aktionen für Queue-Beitrag' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Archivieren' }));
      expect(api.archivieren).not.toHaveBeenCalled();
      await confirmDialog(user, 'Beitrag archivieren?', 'Archivieren');
      await waitFor(() => expect(vi.mocked(api.archivieren).mock.calls[0]?.[0]).toBe('b-q1'));
    });

    it('archiviert und löscht Beiträge, die noch nicht in der Wiedergabe sind', async () => {
      const user = userEvent.setup();
      renderAdmin();
      const openMenu = async (item: string) => {
        await user.click(await screen.findByRole('button', { name: 'Weitere Aktionen für Bereiter Zusatz' }));
        await user.click(await screen.findByRole('menuitem', { name: item }));
      };

      await openMenu('Archivieren');
      expect(api.archivieren).not.toHaveBeenCalled();
      await confirmDialog(user, 'Beitrag archivieren?', 'Archivieren');
      await waitFor(() => expect(vi.mocked(api.archivieren).mock.calls[0]?.[0]).toBe('b-ready'));

      await openMenu('Löschen');
      await confirmDialog(user, '„Bereiter Zusatz“ löschen?', 'Endgültig löschen');
      await waitFor(() => expect(vi.mocked(api.adminDeleteBeitrag).mock.calls[0]?.[0]).toBe('b-ready'));
    });

    it('zeigt den Steg-Abstand live in der Vorschau und fragt vor dem Speichern nach', async () => {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: 'Einstellungen' }));
      const bezel = screen.getByLabelText('Steg-Abstand (px)');
      expect(bezel).toHaveValue(99);
      expect(screen.queryByText('Vorschau (ungespeichert)')).not.toBeInTheDocument();

      fireEvent.change(bezel, { target: { value: '120' } });
      expect(screen.getByText('Vorschau (ungespeichert)')).toBeInTheDocument();
      expect(screen.getByText(/Steg: 120 px/)).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Einstellungen speichern' }));
      await confirmDialog(user, 'Alles neu rendern?', 'Abbrechen');
      expect(api.updateAdminEinstellungen).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Einstellungen speichern' }));
      await confirmDialog(user, 'Alles neu rendern?', 'Speichern und neu rendern');
      await waitFor(() =>
        expect(api.updateAdminEinstellungen).toHaveBeenCalledWith(expect.objectContaining({ bezelPx: 120 })),
      );
    });

    it('nennt vor dem Speichern die alten und neuen Werte', async () => {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: 'Einstellungen' }));
      const save = async () => {
        await user.click(screen.getByRole('button', { name: 'Einstellungen speichern' }));
        return screen.findByRole('alertdialog', { name: 'Alles neu rendern?' });
      };

      fireEvent.change(screen.getByLabelText('Steg-Abstand (px)'), { target: { value: '120' } });
      let dialog = await save();
      expect(dialog).toHaveTextContent('Steg-Abstand: 99 → 120 px');
      expect(dialog).not.toHaveTextContent('Bildrate:');
      await confirmDialog(user, 'Alles neu rendern?', 'Abbrechen');

      fireEvent.change(screen.getByLabelText(/Bildrate/i), { target: { value: '25' } });
      dialog = await save();
      expect(dialog).toHaveTextContent('Steg-Abstand: 99 → 120 px, Bildrate: 30 → 25 FPS');
    });

    it('fragt nicht nach und sendet keinen veralteten Steg-Abstand, wenn ihn der Server inzwischen geändert hat', async () => {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: 'Einstellungen' }));
      fireEvent.change(screen.getByLabelText(/Renderfenster Start/i), { target: { value: '22:00' } });

      const data = moderation();
      vi.mocked(api.getDashboard).mockClear();
      vi.mocked(api.getDashboard).mockResolvedValue({
        ...data,
        einstellungen: { ...data.einstellungen, bezelPx: 40 },
      });
      await user.click(screen.getByRole('button', { name: 'Aktualisieren' }));
      await waitFor(() => expect(api.getDashboard).toHaveBeenCalledTimes(1));

      await user.click(screen.getByRole('button', { name: 'Einstellungen speichern' }));
      await waitFor(() => expect(api.updateAdminEinstellungen).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      const payload = vi.mocked(api.updateAdminEinstellungen).mock.calls[0]![0];
      expect(payload).toMatchObject({ renderFensterStart: '22:00' });
      expect(payload).not.toHaveProperty('bezelPx');
    });

    it('speichert ohne Rückfrage, wenn Bildrate und Steg-Abstand unverändert sind', async () => {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: 'Einstellungen' }));
      await user.click(screen.getByRole('button', { name: 'Einstellungen speichern' }));
      await waitFor(() => expect(api.updateAdminEinstellungen).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('hält Meldungen in einer klebenden Leiste sichtbar', async () => {
      const user = userEvent.setup();
      vi.mocked(api.freigeben).mockRejectedValue(new api.ApiError(500, 'Freigabe ging schief.'));
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: 'Freigeben' }));
      const alert = await screen.findByRole('alert');
      expect(alert.parentElement).toHaveClass('sticky', 'top-0', 'z-20');
    });
  });
});
