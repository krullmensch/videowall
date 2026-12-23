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
  type InstagramStory,
} from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';
import { FakeEventSource } from './fakeEventSource';
import { keyboardDragDown } from './sortableKeyboard';
import { MOBILE_MEDIA_QUERY } from '../src/hooks/useIsMobile';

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
    blockInstagramStory: vi.fn(),
    unblockInstagramStory: vi.fn(),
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

function restoreMatchMedia() {
  if (originalMatchMedia === undefined) {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia;
  } else {
    window.matchMedia = originalMatchMedia;
  }
}

const NOW = '2026-12-09T10:00:00.000Z';

function makeBeitrag(overrides: Partial<Beitrag>): Beitrag {
  return {
    id: 'id-1',
    titel: 'Beitrag',
    einreicherName: 'Person',
    status: 'eingereicht',
    erstelltAm: NOW,
    aktualisiertAm: NOW,
    timeline: { version: 1, clips: [] },
    renderStatus: 'ausstehend',
    sofortRendern: false,
    dauer: 30,
    ...overrides,
  };
}

function makeStory(overrides: Partial<InstagramStory> = {}): InstagramStory {
  return {
    id: 'st-1',
    channelId: 'ch-digital',
    channelHandle: 'digital_hsbi',
    igMediaId: 'ig-1',
    mediaType: 'VIDEO',
    sourceKind: 'video',
    postedAt: NOW,
    expiresAt: new Date(Date.now() + 5 * 3600 * 1000).toISOString(),
    status: 'active',
    renderStatus: 'fertig',
    sourceDauer: 12,
    renderedDauer: 24,
    activeRenderId: 'story_st-1_abcd1234',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const queueBeitrag1 = makeBeitrag({
  id: 'b-q1',
  titel: 'Queue-Eins',
  einreicherName: 'Clara Queue',
  status: 'freigegeben',
  renderStatus: 'fertig',
});
const queueBeitrag2 = makeBeitrag({
  id: 'b-q2',
  titel: 'Queue-Zwei',
  einreicherName: 'Dora Queue',
  status: 'freigegeben',
  renderStatus: 'fertig',
});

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
      beitrag: makeBeitrag({ id: 'b-in', titel: 'Neuer Entwurf', einreicherName: 'Bernd Eingang' }),
      assets: [],
    },
  ],
  queue: [
    { position: 0, beitrag: queueBeitrag1 },
    { position: 1, beitrag: queueBeitrag2 },
  ],
  renderListe: [queueBeitrag1, queueBeitrag2],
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

const EMPTY_EINGANG: AdminDashboardResponse = { ...SAMPLE_DASHBOARD, eingang: [] };

const SAMPLE_INSTAGRAM: AdminInstagramOverviewResponse = {
  configured: true,
  presets: [...STORY_PRESETS],
  channels: [],
  settings: { ...DEFAULT_INSTAGRAM_SETTINGS },
  stories: [makeStory()],
};

function renderAdmin() {
  return render(
    <MemoryRouter initialEntries={['/admin']}>
      <App />
    </MemoryRouter>,
  );
}

function tabBar() {
  return screen.getByRole('navigation', { name: 'Admin-Bereiche' });
}

function bottomTab(name: string) {
  return within(tabBar()).getByRole('button', { name });
}

describe('AdminDashboardPage (mobile)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installMobileMatchMedia();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue(SAMPLE_DASHBOARD);
    vi.mocked(api.getInstagramOverview).mockResolvedValue(SAMPLE_INSTAGRAM);
    vi.mocked(api.freigeben).mockResolvedValue({});
    vi.mocked(api.ablehnen).mockResolvedValue({});
    vi.mocked(api.playNow).mockResolvedValue({});
    vi.mocked(api.putQueue).mockResolvedValue({});
    vi.mocked(api.setKalibrierung).mockResolvedValue({ active: false, playlist: {} });
    vi.mocked(api.blockInstagramStory).mockResolvedValue({ story: makeStory({ status: 'blocked' }) });
    vi.mocked(api.updateAdminEinstellungen).mockResolvedValue({ ...SAMPLE_DASHBOARD.einstellungen });
  });

  afterEach(() => {
    restoreMatchMedia();
    vi.useRealTimers();
  });

  it('shows 5 labelled bottom tabs, hides the app header and opens Eingang when submissions are pending', async () => {
    const { container } = renderAdmin();

    expect(await screen.findByRole('navigation', { name: 'Admin-Bereiche' })).toBeInTheDocument();
    for (const label of ['Live', 'Eingang', 'Queue', 'Stories', 'Mehr']) {
      expect(bottomTab(label)).toBeInTheDocument();
    }
    await waitFor(() => expect(container.querySelector('header')).toBeNull());
    expect(bottomTab('Eingang')).toHaveTextContent('1');
    expect(bottomTab('Eingang')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { level: 1, name: 'Eingang' })).toBeInTheDocument();
    expect(screen.getByText('Neuer Entwurf')).toBeInTheDocument();
  });

  it('opens Live by default when nothing is pending', async () => {
    vi.mocked(api.getDashboard).mockResolvedValue(EMPTY_EINGANG);
    renderAdmin();

    await screen.findByRole('navigation', { name: 'Admin-Bereiche' });
    expect(bottomTab('Live')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { level: 1, name: 'Live' })).toBeInTheDocument();
  });

  it('labels a simulated output with an amber dot, in the status row and the enlarged preview', async () => {
    const status = SAMPLE_DASHBOARD.jetztLaeuft.playerStatus!;
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...EMPTY_EINGANG,
      jetztLaeuft: { ...SAMPLE_DASHBOARD.jetztLaeuft, playerStatus: { ...status, simulation: true } },
    });
    const user = userEvent.setup();
    renderAdmin();

    await screen.findByText('NDI aktiv (Simulation)');
    await user.click(screen.getByRole('button', { name: 'Live-Vorschau vergrößern' }));
    const labels = screen.getAllByText('NDI aktiv (Simulation)');
    expect(labels).toHaveLength(2);
    for (const label of labels) expect(label.parentElement?.innerHTML).toContain('bg-amber-400');
    expect(screen.queryByText('NDI aktiv')).not.toBeInTheDocument();
  });

  it('Live tab shows Notfall-Beitrag but no Kalibrierung/Testbild quick control', async () => {
    vi.mocked(api.getDashboard).mockResolvedValue(EMPTY_EINGANG);
    renderAdmin();

    expect(await screen.findByRole('heading', { level: 1, name: 'Live' })).toBeInTheDocument();
    const quick = screen.getByRole('region', { name: 'Schnellzugriff' });
    expect(within(quick).getByText('Notfall-Beitrag')).toBeInTheDocument();
    expect(within(quick).getByRole('button', { name: 'Einstellen' })).toBeInTheDocument();
    expect(within(quick).queryByText(/Kalibrierung/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Testbild aktivieren' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Testbild beenden' })).toBeNull();
    expect(screen.queryByRole('status', { name: 'Testbild aktiv' })).toBeNull();
  });

  it('Eingang detail sheet: read-only preview, confirmed reject and approve', async () => {
    const user = userEvent.setup();
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: /Neuer Entwurf/ }));
    const sheet = await screen.findByRole('dialog');
    await user.click(within(sheet).getByRole('button', { name: 'Vorschau laden' }));
    expect(await within(sheet).findByRole('group', { name: 'Ausschnitt wählen' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Vorlagen' })).toBeNull();
    expect(screen.queryByLabelText('Clip-Einstellungen')).toBeNull();

    // Ablehnen fragt zuerst nach.
    await user.click(within(sheet).getByRole('button', { name: 'Ablehnen' }));
    expect(api.ablehnen).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('dialog', { name: 'Einreichung ablehnen' });
    await user.click(within(confirm).getByRole('button', { name: 'Ablehnen' }));
    await waitFor(() => expect(api.ablehnen).toHaveBeenCalledWith('b-in'));
  });

  it('Eingang detail sheet: Freigeben calls api.freigeben', async () => {
    const user = userEvent.setup();
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: /Neuer Entwurf/ }));
    const sheet = await screen.findByRole('dialog');
    await user.click(within(sheet).getByRole('button', { name: 'Freigeben' }));
    await waitFor(() => expect(api.freigeben).toHaveBeenCalledWith('b-in', NOW));
  });

  it('Eingang: nach 409 zeigt das Sheet Meldung und neuen Stand und gibt diesen frei', async () => {
    const user = userEvent.setup();
    vi.mocked(api.freigeben).mockRejectedValueOnce(new api.ApiError(409, 'Beitrag wurde geändert.'));
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: /Neuer Entwurf/ }));
    const sheet = await screen.findByRole('dialog');
    const entry = SAMPLE_DASHBOARD.eingang[0]!;
    const later = '2026-12-09T11:00:00.000Z';
    vi.mocked(api.getDashboard).mockClear();
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      eingang: [{ ...entry, beitrag: { ...entry.beitrag, titel: 'Geänderter Entwurf', aktualisiertAm: later } }],
    });
    await user.click(within(sheet).getByRole('button', { name: 'Freigeben' }));

    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Beitrag wurde geändert.');
    expect(await within(sheet).findByText('Geänderter Entwurf')).toBeInTheDocument();
    expect(api.getDashboard).toHaveBeenCalledTimes(1);
    await user.click(within(sheet).getByRole('button', { name: 'Freigeben' }));
    await waitFor(() => expect(api.freigeben).toHaveBeenLastCalledWith('b-in', later));
  });

  it('Eingang: Freigeben direkt nach dem Speichern des Zeitraums nutzt den neuen Stand', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminUpdateBeitrag).mockResolvedValue({ beitrag: SAMPLE_DASHBOARD.eingang[0]!.beitrag });
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: /Neuer Entwurf/ }));
    const sheet = await screen.findByRole('dialog');
    const entry = SAMPLE_DASHBOARD.eingang[0]!;
    const later = '2026-12-09T11:00:00.000Z';
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      eingang: [{ ...entry, beitrag: { ...entry.beitrag, abspielVon: '2027-01-15', aktualisiertAm: later } }],
    });
    await user.click(within(sheet).getByRole('button', { name: 'Zeitraum ändern' }));
    fireEvent.change(await screen.findByLabelText('Von'), { target: { value: '2027-01-15' } });
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(screen.queryByLabelText('Von')).not.toBeInTheDocument());
    expect(api.adminUpdateBeitrag).toHaveBeenCalledWith('b-in', { abspielVon: '2027-01-15', abspielBis: null });
    await user.click(screen.getByRole('button', { name: 'Freigeben' }));
    await waitFor(() => expect(api.freigeben).toHaveBeenCalledWith('b-in', later));
    expect(api.freigeben).toHaveBeenCalledTimes(1);
  });

  it('Queue: inaktive Beiträge haben Badge, keine ETA und kein „Jetzt abspielen“', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...SAMPLE_DASHBOARD,
      jetztLaeuft: {
        ...SAMPLE_DASHBOARD.jetztLaeuft,
        playerStatus: { ...SAMPLE_DASHBOARD.jetztLaeuft.playerStatus!, currentBeitragId: 'b-q1' },
      },
      queue: [
        { position: 0, beitrag: queueBeitrag1 },
        { position: 1, beitrag: { ...queueBeitrag2, abspielVon: '2099-03-01' } },
      ],
    });
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: 'Queue' }));
    const list = await screen.findByRole('list', { name: 'Wiedergabe-Reihenfolge' });
    const row = within(list).getByText('Queue-Zwei').closest('li')!;
    expect(row).toHaveTextContent('Startet am 01.03.2099');
    expect(row).not.toHaveTextContent('frühestens');
    expect(within(row).getByRole('button', { name: 'Jetzt abspielen' })).toBeDisabled();
  });

  it('Queue: play-now is confirmed and sort mode commits a single putQueue', async () => {
    const user = userEvent.setup();
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: 'Queue' }));
    const playButtons = await screen.findAllByRole('button', { name: 'Jetzt abspielen' });
    await user.click(playButtons[0]);
    expect(api.playNow).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('dialog', { name: 'Jetzt abspielen' });
    await user.click(within(confirm).getByRole('button', { name: 'Jetzt abspielen' }));
    await waitFor(() => expect(api.playNow).toHaveBeenCalledWith('b-q1'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Sortieren' }));
    await user.click(screen.getByRole('button', { name: 'Queue-Zwei nach oben' }));
    expect(api.putQueue).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Fertig' }));
    await waitFor(() => expect(api.putQueue).toHaveBeenCalledTimes(1));
    expect(api.putQueue).toHaveBeenCalledWith(['b-q2', 'b-q1'], ['b-q1', 'b-q2']);
  });

  it('Queue: server events during sort mode are flushed exactly once afterwards', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    const pause = () => act(() => new Promise<void>((r) => setTimeout(r, 200)));
    try {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: 'Queue' }));
      await user.click(await screen.findByRole('button', { name: 'Sortieren' }));
      vi.mocked(api.getDashboard).mockClear();
      act(() => FakeEventSource.for('/api/admin/events').update({ scope: 'dashboard' }));
      await pause();
      expect(api.getDashboard).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Abbrechen' }));
      await pause();
      expect(api.getDashboard).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Queue: dragging the grip reorders the draft, saved on „Fertig“ and rolled back on error', async () => {
    const user = userEvent.setup();
    vi.mocked(api.putQueue).mockRejectedValue(new api.ApiError(500, 'Speichern ging schief.'));
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: 'Queue' }));
    await user.click(await screen.findByRole('button', { name: 'Sortieren' }));
    const grips = screen.getAllByRole('button', { name: / verschieben$/ });
    const before = grips.map((g) => g.getAttribute('aria-label'));
    await keyboardDragDown(grips[0]!);
    expect(api.putQueue).not.toHaveBeenCalled();
    expect(
      screen.getAllByRole('button', { name: / verschieben$/ }).map((g) => g.getAttribute('aria-label')),
    ).toEqual([before[1], before[0]]);

    await user.click(screen.getByRole('button', { name: 'Fertig' }));
    await waitFor(() => expect(api.putQueue).toHaveBeenCalledWith(['b-q2', 'b-q1'], ['b-q1', 'b-q2']));
    // Sortiermodus bleibt offen, die gespeicherte Reihenfolge unverändert.
    await user.click(await screen.findByRole('button', { name: 'Abbrechen' }));
    expect(screen.getByText('#1').closest('li')).not.toHaveTextContent('Queue-Zwei');
  });

  it('keeps the Testbild banner across tabs and ends calibration from it', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getDashboard).mockResolvedValue({ ...EMPTY_EINGANG, kalibrierungAktiv: true });
    renderAdmin();

    const banner = await screen.findByRole('status', { name: 'Testbild aktiv' });
    expect(banner).toHaveTextContent('Testbild aktiv');

    await user.click(bottomTab('Queue'));
    expect(screen.getByRole('status', { name: 'Testbild aktiv' })).toBeInTheDocument();
    await user.click(bottomTab('Mehr'));
    const bannerOnMehr = screen.getByRole('status', { name: 'Testbild aktiv' });

    vi.mocked(api.getDashboard).mockResolvedValue({ ...EMPTY_EINGANG, kalibrierungAktiv: false });
    await user.click(within(bannerOnMehr).getByRole('button', { name: 'Beenden' }));
    await waitFor(() => expect(api.setKalibrierung).toHaveBeenCalledWith(false));
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Testbild aktiv' })).toBeNull());
  });

  it('Stories tab shows the Stories segment with Ausblenden; settings only after tapping Einstellungen', async () => {
    const user = userEvent.setup();
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: 'Stories' }));
    expect(screen.getByRole('tab', { name: 'Stories' })).toHaveAttribute('aria-selected', 'true');
    const hide = await screen.findByRole('button', { name: 'Ausblenden' });
    expect(screen.queryByLabelText(/Abruf-Intervall/)).toBeNull();

    await user.click(hide);
    await waitFor(() => expect(api.blockInstagramStory).toHaveBeenCalledWith('st-1'));

    await user.click(screen.getByRole('tab', { name: 'Einstellungen' }));
    expect(await screen.findByLabelText(/Abruf-Intervall/)).toBeInTheDocument();
  });

  it('Mehr: the Laufzeitbalken switch mirrors the server and saves at once, keeping drafts', async () => {
    const user = userEvent.setup();
    let saved = SAMPLE_DASHBOARD.einstellungen;
    vi.mocked(api.getDashboard).mockImplementation(async () => ({ ...EMPTY_EINGANG, einstellungen: saved }));
    vi.mocked(api.updateAdminEinstellungen).mockImplementation(async (payload) => {
      saved = { ...saved, ...payload };
      return saved;
    });
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: 'Mehr' }));
    await user.click(screen.getByRole('button', { name: /Erweitert/ }));
    const fpsInput = screen.getByLabelText(/Bildrate/);
    await user.clear(fpsInput);
    await user.type(fpsInput, '25');

    const toggle = screen.getByRole('switch', { name: 'Laufzeitbalken' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    expect(api.updateAdminEinstellungen).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.updateAdminEinstellungen).mock.calls[0][0]).toMatchObject({ laufzeitbalken: false, fps: 30 });
    expect(screen.getByLabelText(/Bildrate/)).toHaveValue(25);
  });

  it('Mehr: rotation draft is marked unsaved, saved without leaking FPS, and leaving prompts confirmation', async () => {
    const user = userEvent.setup();
    let saved = SAMPLE_DASHBOARD.einstellungen;
    vi.mocked(api.getDashboard).mockImplementation(async () => ({ ...EMPTY_EINGANG, einstellungen: saved }));
    vi.mocked(api.updateAdminEinstellungen).mockImplementation(async (payload) => {
      saved = { ...saved, ...payload };
      return saved;
    });
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: 'Mehr' }));

    // FPS-Entwurf (ungespeichert)
    await user.click(screen.getByRole('button', { name: /Erweitert/ }));
    const fpsInput = screen.getByLabelText(/Bildrate/);
    await user.clear(fpsInput);
    await user.type(fpsInput, '25');

    // Monitor 1 drehen
    const monitor1 = screen.getByRole('group', { name: 'Drehung Monitor 1' });
    await user.click(within(monitor1).getByRole('button', { name: /ccw/ }));
    expect(screen.getByText('Ungespeichert')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Drehungen speichern' }));
    await waitFor(() => expect(api.updateAdminEinstellungen).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(api.updateAdminEinstellungen).mock.calls[0][0];
    expect(payload.drehungProMonitor).toEqual(['ccw', 'cw', 'cw']);
    expect(payload.fps).toBe(30);
    await waitFor(() => expect(screen.queryByText('Ungespeichert')).toBeNull());

    // FPS bleibt ungespeichert → Wechsel fragt nach.
    await user.click(bottomTab('Live'));
    const confirm = await screen.findByRole('dialog', { name: 'Ungespeicherte Einstellungen' });
    // Seite liegt hinter dem Sheet (aria-hidden) – Tab hat nicht gewechselt.
    expect(screen.getByRole('heading', { level: 1, name: 'Mehr', hidden: true })).toBeInTheDocument();

    await user.click(within(confirm).getByRole('button', { name: 'Hier bleiben' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('heading', { level: 1, name: 'Mehr' })).toBeInTheDocument();

    await user.click(bottomTab('Live'));
    const confirm2 = await screen.findByRole('dialog', { name: 'Ungespeicherte Einstellungen' });
    await user.click(within(confirm2).getByRole('button', { name: 'Verwerfen & wechseln' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Live' })).toBeInTheDocument();

    // Zurück zu Mehr: Entwurf wurde verworfen, kein erneuter Hinweis.
    await user.click(bottomTab('Mehr'));
    await user.click(bottomTab('Queue'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Queue' })).toBeInTheDocument();
  });
});
