import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import {
  DEFAULT_INSTAGRAM_SETTINGS,
  STORY_PRESETS,
  type AdminDashboardResponse,
  type AdminInstagramOverviewResponse,
  type Asset,
  type Beitrag,
  type InstagramStory,
} from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';
import { clearToasts } from '../src/components/ui/Toaster';
import { FakeEventSource } from './fakeEventSource';
import { keyboardDragDown } from './sortableKeyboard';
import { useAdminDashboardController } from '../src/hooks/useAdminDashboardController';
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
    blockInstagramStory: vi.fn(),
    unblockInstagramStory: vi.fn(),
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

const EMPTY_EINGANG: AdminDashboardResponse = { ...SAMPLE_DASHBOARD, eingang: [] };

const SAMPLE_INSTAGRAM: AdminInstagramOverviewResponse = {
  configured: true,
  metaConfigured: true,
  sessionConfigured: true,
  dummySession: { configured: false, status: 'disconnected', username: null, updatedAt: null, error: null },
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
    clearToasts();
    installMobileMatchMedia();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue(SAMPLE_DASHBOARD);
    vi.mocked(api.getInstagramOverview).mockResolvedValue(SAMPLE_INSTAGRAM);
    vi.mocked(api.getAssetPreviewStatus).mockResolvedValue({ status: 'ready' });
    vi.mocked(api.freigeben).mockResolvedValue({});
    vi.mocked(api.ablehnen).mockResolvedValue({});
    vi.mocked(api.wiederherstellen).mockResolvedValue({ beitrag: SAMPLE_DASHBOARD.eingang[0]!.beitrag });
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
    for (const label of ['Live', 'Eingang', 'Beiträge', 'Stories', 'Mehr']) {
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
    expect(await within(sheet).findByRole('group', { name: 'Ausschnitt wählen' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Vorlagen' })).toBeNull();
    expect(screen.queryByLabelText('Clip-Einstellungen')).toBeNull();

    // Ablehnen fragt zuerst nach.
    await user.click(within(sheet).getByRole('button', { name: 'Ablehnen' }));
    expect(api.ablehnen).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('dialog', { name: 'Einreichung ablehnen' });
    await user.click(within(confirm).getByRole('button', { name: 'Ablehnen' }));
    await waitFor(() => expect(api.ablehnen).toHaveBeenCalledWith('b-in', null, NOW));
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

  describe('Eingang mit mehreren Einreichungen', () => {
    const asset = (overrides: Partial<Asset>): Asset => ({
      id: 'a-1',
      beitragId: 'b-in',
      originalName: 'x',
      typ: 'video',
      mimeType: 'video/mp4',
      breite: 100,
      hoehe: 100,
      groesseBytes: 1,
      pfad: '/x',
      erstelltAm: NOW,
      ...overrides,
    });
    const first = {
      beitrag: makeBeitrag({ id: 'b-in', titel: 'Erster', eingereichtAm: '2026-12-11T10:00:00.000Z', kontakt: 'ada@example.test' }),
      assets: [asset({})],
    };
    const second = {
      beitrag: makeBeitrag({ id: 'b-in2', titel: 'Zweiter', kontakt: '0521 / 123-456' }),
      assets: [asset({ id: 'a-2', beitragId: 'b-in2', typ: 'bild', mimeType: 'image/png' })],
    };
    let eingang = [first, second];

    beforeEach(() => {
      eingang = [first, second];
      vi.mocked(api.getDashboard).mockImplementation(async () => ({ ...SAMPLE_DASHBOARD, eingang }));
      const remove = async (id: string) => {
        eingang = eingang.filter((e) => e.beitrag.id !== id);
        return {};
      };
      vi.mocked(api.freigeben).mockImplementation(remove);
      vi.mocked(api.ablehnen).mockImplementation(remove);
    });

    it('zeigt Vorschaubild, Einreichdatum und Kontakt-Link', async () => {
      const user = userEvent.setup();
      renderAdmin();

      const list = await screen.findByRole('list', { name: 'Offene Einreichungen' });
      const [img1, img2] = [...list.querySelectorAll('img')];
      expect(img1).toHaveAttribute('src', '/api/assets/a-1/poster');
      expect(img2).toHaveAttribute('src', '/api/assets/a-2/file');
      fireEvent.error(img1!);
      expect(list.querySelectorAll('img')).toHaveLength(1);
      expect(within(list).getByRole('button', { name: /Erster/ })).toHaveTextContent('Eingereicht am 11.12.2026');
      expect(within(list).getByRole('button', { name: /Zweiter/ })).toHaveTextContent('Eingereicht am 9.12.2026');

      await user.click(within(list).getByRole('button', { name: /Erster/ }));
      expect(await screen.findByRole('link', { name: 'ada@example.test' })).toHaveAttribute('href', 'mailto:ada@example.test');
    });

    it('sperrt nach dem Weiterschalten kurz beide Aktionen gegen Doppeltippen', async () => {
      const user = userEvent.setup();
      renderAdmin();

      await user.click(await screen.findByRole('button', { name: /Erster/ }));
      const sheet = await screen.findByRole('dialog', { name: 'Erster' });
      const approve = within(sheet).getByRole('button', { name: 'Freigeben' });
      await user.click(approve);

      await waitFor(() => expect(approve).toHaveTextContent('Lädt nächsten…'));
      expect(sheet).toHaveAccessibleName('Zweiter');
      expect(within(sheet).getByRole('link', { name: '0521 / 123-456' })).toHaveAttribute('href', 'tel:0521123456');
      expect(approve).toBeDisabled();
      expect(within(sheet).getByRole('button', { name: 'Ablehnen' })).toBeDisabled();
      fireEvent.click(approve);
      expect(api.freigeben).toHaveBeenCalledTimes(1);

      await waitFor(() => expect(approve).toBeEnabled(), { timeout: 2000 });
      await user.click(approve);
      await waitFor(() => expect(api.freigeben).toHaveBeenLastCalledWith('b-in2', NOW));
      expect(api.freigeben).toHaveBeenCalledTimes(2);
    });

    it('lehnt mit Vorschlag oder Freitext ab und macht es per Toast rückgängig', async () => {
      const user = userEvent.setup();
      renderAdmin();

      await user.click(await screen.findByRole('button', { name: /Erster/ }));
      const sheet = await screen.findByRole('dialog', { name: 'Erster' });
      await user.click(within(sheet).getByRole('button', { name: 'Ablehnen' }));
      let confirm = await screen.findByRole('dialog', { name: 'Einreichung ablehnen' });
      await user.click(within(confirm).getByRole('button', { name: 'Kein HSBI-Bezug' }));
      const reason = () => screen.getByLabelText('Ablehnungsgrund (optional)');
      expect(reason()).toHaveValue('Kein HSBI-Bezug');

      // Abbrechen behält den Grund.
      await user.click(within(confirm).getByRole('button', { name: 'Abbrechen' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Einreichung ablehnen' })).toBeNull());
      await user.click(within(sheet).getByRole('button', { name: 'Ablehnen' }));
      confirm = await screen.findByRole('dialog', { name: 'Einreichung ablehnen' });
      expect(reason()).toHaveValue('Kein HSBI-Bezug');

      await user.type(reason(), ', bitte anpassen ');
      await user.click(within(confirm).getByRole('button', { name: 'Ablehnen' }));
      await waitFor(() => expect(api.ablehnen).toHaveBeenCalledWith('b-in', 'Kein HSBI-Bezug, bitte anpassen', NOW));

      expect(await screen.findByText('„Erster“ abgelehnt.')).toBeInTheDocument();
      eingang = [first, second];
      await user.click(screen.getByRole('button', { name: 'Rückgängig', hidden: true }));
      expect(api.wiederherstellen).toHaveBeenCalledWith('b-in');
      expect(await screen.findByText('„Erster“ wieder in den Eingang verschoben.')).toBeInTheDocument();
      // Die Prüfung des nächsten Beitrags bleibt offen.
      expect(sheet).toHaveAccessibleName('Zweiter');

      // Der Grund gehörte zum vorigen Beitrag.
      const reject = within(sheet).getByRole('button', { name: 'Ablehnen' });
      await waitFor(() => expect(reject).toBeEnabled(), { timeout: 2000 });
      await user.click(reject);
      await screen.findByRole('dialog', { name: 'Einreichung ablehnen' });
      expect(reason()).toHaveValue('');
    });

    it('zeigt nach 409 beim Ablehnen Meldung und neuen Stand und behält den Grund', async () => {
      const user = userEvent.setup();
      const later = '2026-12-09T11:00:00.000Z';
      vi.mocked(api.ablehnen).mockImplementationOnce(async () => {
        eingang = [{ ...first, beitrag: { ...first.beitrag, titel: 'Erster neu', aktualisiertAm: later } }, second];
        throw new api.ApiError(409, 'Beitrag wurde geändert.');
      });
      renderAdmin();

      await user.click(await screen.findByRole('button', { name: /Erster/ }));
      const sheet = await screen.findByRole('dialog', { name: 'Erster' });
      const openConfirm = async () => {
        await user.click(within(sheet).getByRole('button', { name: 'Ablehnen' }));
        return screen.findByRole('dialog', { name: 'Einreichung ablehnen' });
      };
      let confirm = await openConfirm();
      await user.type(screen.getByLabelText('Ablehnungsgrund (optional)'), 'Ton fehlt');
      await user.click(within(confirm).getByRole('button', { name: 'Ablehnen' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Einreichung ablehnen' })).toBeNull());
      expect(within(sheet).getByRole('alert')).toHaveTextContent('Beitrag wurde geändert.');
      await waitFor(() => expect(sheet).toHaveAccessibleName('Erster neu'));

      confirm = await openConfirm();
      expect(screen.getByLabelText('Ablehnungsgrund (optional)')).toHaveValue('Ton fehlt');
      await user.click(within(confirm).getByRole('button', { name: 'Ablehnen' }));
      await waitFor(() => expect(api.ablehnen).toHaveBeenLastCalledWith('b-in', 'Ton fehlt', later));
    });

    it('sperrt beide Aktionen, sobald der offene Beitrag nicht mehr im Eingang ist', async () => {
      const user = userEvent.setup();
      vi.mocked(api.ablehnen).mockImplementation(async () => {
        eingang = [second];
        throw new api.ApiError(409, 'Beitrag ist nicht mehr im Eingang.');
      });
      renderAdmin();

      await user.click(await screen.findByRole('button', { name: /Erster/ }));
      const sheet = await screen.findByRole('dialog', { name: 'Erster' });
      expect(within(sheet).queryByRole('alert')).toBeNull();
      const reject = within(sheet).getByRole('button', { name: 'Ablehnen' });
      await user.click(reject);
      const confirm = await screen.findByRole('dialog', { name: 'Einreichung ablehnen' });
      await user.click(within(confirm).getByRole('button', { name: 'Ablehnen' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Einreichung ablehnen' })).toBeNull());
      expect(await within(sheet).findByText('Dieser Beitrag ist nicht mehr im Eingang.')).toBeInTheDocument();
      expect(sheet).toHaveAccessibleName('Erster');
      expect(reject).toBeDisabled();
      expect(within(sheet).getByRole('button', { name: 'Freigeben' })).toBeDisabled();
      fireEvent.click(reject);
      expect(screen.queryByRole('dialog', { name: 'Einreichung ablehnen' })).toBeNull();
      expect(vi.mocked(api.ablehnen).mock.calls).toEqual([['b-in', null, first.beitrag.aktualisiertAm]]);
    });

    it('lehnt den Stand ab, bei dem die Rückfrage geöffnet wurde, auch wenn dahinter neu geladen wird', async () => {
      const user = userEvent.setup();
      const later = '2026-12-09T11:00:00.000Z';
      renderAdmin();
      const item = await screen.findByRole('button', { name: /Erster/ });

      // Der Abruf läuft schon, bevor das Sheet weiteres Neuladen aufschiebt.
      let finishReload!: (data: AdminDashboardResponse) => void;
      vi.mocked(api.getDashboard).mockImplementationOnce(() => new Promise((resolve) => (finishReload = resolve)));
      await user.click(screen.getByRole('button', { name: 'Aktualisieren' }));
      await user.click(item);
      const sheet = await screen.findByRole('dialog', { name: 'Erster' });
      await user.click(within(sheet).getByRole('button', { name: 'Ablehnen' }));
      const confirm = await screen.findByRole('dialog', { name: 'Einreichung ablehnen' });

      eingang = [{ ...first, beitrag: { ...first.beitrag, titel: 'Erster neu', aktualisiertAm: later } }, second];
      await act(async () => finishReload({ ...SAMPLE_DASHBOARD, eingang }));
      await waitFor(() => expect(sheet).toHaveAccessibleName('Erster neu'));
      expect(within(confirm).getByText('Erster')).toBeInTheDocument();

      await user.click(within(confirm).getByRole('button', { name: 'Ablehnen' }));
      await waitFor(() => expect(api.ablehnen).toHaveBeenCalledTimes(1));
      expect(api.ablehnen).toHaveBeenCalledWith('b-in', null, NOW);
    });

    it.each(['Ablehnen', 'Freigeben'])('%s: beim Weiterschalten blitzt keine Meldung auf', async (action) => {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: /Erster/ }));
      const sheet = await screen.findByRole('dialog', { name: 'Erster' });

      // Jede Änderung am DOM prüfen: `queryByRole` am Ende sähe eine kurz gezeigte Meldung nicht.
      const alerts: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const node of records.flatMap((r) => [...r.addedNodes])) {
          if (!(node instanceof Element)) continue;
          for (const el of [node, ...node.querySelectorAll('[role="alert"]')]) {
            if (el.getAttribute('role') === 'alert') alerts.push(el.textContent ?? '');
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      try {
        await user.click(within(sheet).getByRole('button', { name: action }));
        if (action === 'Ablehnen') {
          const confirm = await screen.findByRole('dialog', { name: 'Einreichung ablehnen' });
          await user.click(within(confirm).getByRole('button', { name: 'Ablehnen' }));
        }
        await waitFor(() => expect(sheet).toHaveAccessibleName('Zweiter'));
      } finally {
        observer.disconnect();
      }
      expect(alerts).toEqual([]);
    });
  });

  it('hält andere Tabs trotz offener Einreichungen aktuell', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    try {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: 'Live' }));
      vi.mocked(api.getDashboard).mockClear();
      act(() => FakeEventSource.for('/api/admin/events').update({ scope: 'dashboard' }));
      await waitFor(() => expect(api.getDashboard).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('status', { name: 'Neue Änderungen verfügbar' })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Eingang: hinter dem offenen Sheet erscheint kein Banner, Schließen lädt nach', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    try {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: /Neuer Entwurf/ }));
      const sheet = await screen.findByRole('dialog');
      vi.mocked(api.getDashboard).mockClear();
      act(() => FakeEventSource.for('/api/admin/events').update({ scope: 'dashboard' }));
      await act(() => new Promise<void>((r) => setTimeout(r, 200)));
      expect(api.getDashboard).not.toHaveBeenCalled();
      expect(screen.queryByText('Neue Änderungen verfügbar')).toBeNull();

      await user.click(within(sheet).getByRole('button', { name: 'Schließen' }));
      await waitFor(() => expect(api.getDashboard).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByText('Neue Änderungen verfügbar')).toBeNull());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Mehr: speichert ein anderes Feld, ohne neuere Serverwerte für Steg und FPS zu überschreiben', async () => {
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
    fireEvent.change(screen.getByLabelText('Renderfenster Start'), { target: { value: '22:00' } });
    saved = { ...saved, bezelPx: 40, fps: 25 };
    // Einmal ohne und einmal mit bereits geladenem neuen Stand.
    for (const start of ['22:00', '21:00']) {
      vi.mocked(api.updateAdminEinstellungen).mockClear();
      fireEvent.change(screen.getByLabelText('Renderfenster Start'), { target: { value: start } });
      if (start === '21:00') {
        saved = { ...saved, bezelPx: 50, fps: 24 };
        await user.click(screen.getByRole('button', { name: 'Aktualisieren' }));
      }
      await user.click(screen.getByRole('button', { name: 'Einstellungen speichern' }));
      await waitFor(() => expect(api.updateAdminEinstellungen).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog')).toBeNull();
      const payload = vi.mocked(api.updateAdminEinstellungen).mock.calls[0]![0];
      expect(payload).toMatchObject({ renderFensterStart: start });
      expect(payload).not.toHaveProperty('bezelPx');
      expect(payload).not.toHaveProperty('fps');
      // Danach zeigt das Formular den Serverstand, ohne ungespeicherte Änderungen zu melden.
      await waitFor(() => expect(screen.getByLabelText('Steg-Abstand (px)')).toHaveValue(saved.bezelPx));
      expect(screen.queryByText('Ungespeichert')).toBeNull();
    }
    await user.click(bottomTab('Live'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Live' })).toBeInTheDocument();
  });

  it('Mehr: schaltet das Renderfenster sofort um und zeigt die Zeiten nur, solange es an ist', async () => {
    const user = userEvent.setup();
    let saved = { ...SAMPLE_DASHBOARD.einstellungen, renderFensterAktiv: false };
    vi.mocked(api.getDashboard).mockImplementation(async () => ({ ...EMPTY_EINGANG, einstellungen: saved }));
    vi.mocked(api.updateAdminEinstellungen).mockImplementation(async (payload) => {
      saved = { ...saved, ...payload };
      return saved;
    });
    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Mehr' }));
    const toggle = screen.getByRole('switch', { name: 'Renderfenster' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByLabelText('Renderfenster Start')).toBeNull();

    await user.click(toggle);
    expect(await screen.findByLabelText('Renderfenster Start')).toHaveValue('23:00');
    expect(vi.mocked(api.updateAdminEinstellungen).mock.calls[0]![0]).toMatchObject({ renderFensterAktiv: true });

    // Eine getippte, nicht gespeicherte Zeit bleibt nach dem Ausschalten nicht als versteckter Entwurf zurück.
    fireEvent.change(screen.getByLabelText('Renderfenster Ende'), { target: { value: '09:00' } });
    await user.click(toggle);
    await waitFor(() => expect(screen.queryByLabelText('Renderfenster Ende')).toBeNull());
    expect(saved).toMatchObject({ renderFensterAktiv: false, renderFensterEnde: '05:00' });
    await user.click(bottomTab('Live'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByRole('heading', { level: 1, name: 'Live' })).toBeInTheDocument();
  });

  it('Beiträge: trennt „Aktiv“ und „Inaktiv“, erklärt jeden Zustand und zeigt den Render-Fortschritt', async () => {
    const user = userEvent.setup();
    vi.mocked(api.removeFromQueue).mockResolvedValue({});
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...EMPTY_EINGANG,
      einstellungen: { ...SAMPLE_DASHBOARD.einstellungen, renderFensterAktiv: false },
      renderListe: [
        queueBeitrag1,
        queueBeitrag2,
        makeBeitrag({ id: 'r-run', titel: 'Laufender', renderStatus: 'laeuft', renderFortschritt: 41.6 }),
        makeBeitrag({ id: 'r-plan', titel: 'Geplanter', renderStatus: 'geplant' }),
        makeBeitrag({ id: 'r-bad', titel: 'Defekter', renderStatus: 'fehler', renderFehler: 'ffmpeg exit 1' }),
        makeBeitrag({ id: 'r-ok', titel: 'Fertiger', renderStatus: 'fertig' }),
      ],
    });
    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Beiträge' }));

    const aktiv = screen.getByRole('region', { name: /^Aktiv\s*2$/ });
    const inaktiv = screen.getByRole('region', { name: /^Inaktiv\s*4$/ });
    expect(within(aktiv).getAllByRole('listitem')).toHaveLength(2);
    const row = (titel: string) => within(within(inaktiv).getByText(titel).closest('li')!);
    const bar = row('Laufender').getByRole('progressbar', { name: 'Render-Fortschritt von Laufender' });
    expect(bar).toHaveAttribute('aria-valuenow', '42');
    expect(bar.parentElement).toHaveClass('w-full');
    expect(row('Laufender').getByText('42 %')).toBeInTheDocument();
    expect(row('Geplanter').getByText('Render: Wartet auf Rendern')).toBeInTheDocument();
    expect(row('Geplanter').getByText('Wird nach dem Rendern automatisch aktiv.')).toBeInTheDocument();
    expect(row('Geplanter').queryByRole('button', { name: /Sofort rendern|Vorziehen|aktivieren/ })).toBeNull();
    expect(row('Defekter').getByText('ffmpeg exit 1')).toBeInTheDocument();
    expect(row('Defekter').getByRole('button', { name: 'Erneut versuchen' })).toBeEnabled();
    expect(screen.queryByText(/Warteschlange/)).toBeNull();

    await user.click(row('Fertiger').getByRole('button', { name: 'Fertiger aktivieren' }));
    await waitFor(() => expect(api.putQueue).toHaveBeenCalledWith(['b-q1', 'b-q2', 'r-ok']));
    await user.click(await screen.findByRole('button', { name: 'Aktionen für Queue-Eins' }));
    await user.click(await screen.findByRole('button', { name: 'Deaktivieren' }));
    await waitFor(() => expect(api.removeFromQueue).toHaveBeenCalledWith('b-q1'));

    await user.click(within(inaktiv).getByRole('button', { name: /^Inaktiv/ }));
    expect(screen.queryByText('Fertiger')).toBeNull();
  });

  it('Beiträge: aufgeschobene Änderungen zeigen ein Banner, das von Hand aktualisiert', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    try {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: 'Beiträge' }));
      await user.click(await screen.findByRole('button', { name: 'Sortieren' }));
      vi.mocked(api.getDashboard).mockClear();
      expect(screen.queryByRole('status', { name: 'Neue Änderungen verfügbar' })).toBeNull();
      act(() => FakeEventSource.for('/api/admin/events').update({ scope: 'dashboard' }));

      const banner = await screen.findByRole('status', { name: 'Neue Änderungen verfügbar' });
      expect(api.getDashboard).not.toHaveBeenCalled();
      await user.click(within(banner).getByRole('button', { name: 'Aktualisieren' }));
      await waitFor(() => expect(screen.queryByRole('status', { name: 'Neue Änderungen verfügbar' })).toBeNull());
      expect(api.getDashboard).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Fertig' })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Mehr: zeigt den Ablehnungsgrund und stellt abgelehnte Beiträge wieder her', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getDashboard).mockResolvedValue({
      ...EMPTY_EINGANG,
      archivierte: [makeBeitrag({ id: 'b-arch', titel: 'Altes', status: 'archiviert' })],
      abgelehnte: [makeBeitrag({ id: 'b-rej', titel: 'Abgelehntes', status: 'abgelehnt', ablehnungsgrund: 'Zu lang' })],
    });
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: 'Mehr' }));
    expect(screen.getByText('Begründung: Zu lang')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Aktionen für Altes' }));
    const archived = await screen.findByRole('dialog', { name: 'Altes' });
    expect(within(archived).queryByRole('button', { name: 'Zurück in Eingang' })).toBeNull();
    await user.click(within(archived).getByRole('button', { name: 'Schließen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Aktionen für Abgelehntes' }));
    await user.click(await screen.findByRole('button', { name: 'Zurück in Eingang' }));
    await waitFor(() => expect(api.wiederherstellen).toHaveBeenCalledWith('b-rej'));
    expect(await screen.findByText('„Abgelehntes“ wieder in den Eingang verschoben.')).toBeInTheDocument();
  });

  it('Mehr: ein geänderter Steg-Abstand wirkt in der Vorschau und wird erst nach Warnung gespeichert', async () => {
    const user = userEvent.setup();
    let saved = SAMPLE_DASHBOARD.einstellungen;
    vi.mocked(api.getDashboard).mockImplementation(async () => ({ ...EMPTY_EINGANG, einstellungen: saved }));
    vi.mocked(api.updateAdminEinstellungen).mockImplementation(async (payload) => {
      saved = { ...saved, ...payload };
      return saved;
    });
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: 'Mehr' }));
    await user.click(screen.getByRole('button', { name: 'Testbild-Vorschau' }));
    const input = screen.getByLabelText('Steg-Abstand (px)');
    expect(input).toHaveValue(99);
    fireEvent.change(input, { target: { value: '501' } });
    expect(screen.getByRole('alert')).toHaveTextContent('0 bis 500');
    expect(screen.getByRole('button', { name: 'Einstellungen speichern' })).toBeDisabled();
    fireEvent.change(input, { target: { value: '120' } });
    expect(screen.getByText(/Steg: 120 px/)).toBeInTheDocument();
    expect(screen.getByText('Ungespeichert')).toBeInTheDocument();

    // Verlassen fragt nach.
    await user.click(bottomTab('Live'));
    const leave = await screen.findByRole('dialog', { name: 'Ungespeicherte Einstellungen' });
    await user.click(within(leave).getByRole('button', { name: 'Hier bleiben' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Einstellungen speichern' }));
    const confirm = await screen.findByRole('dialog', { name: 'Alles neu rendern?' });
    expect(confirm).toHaveTextContent('Steg-Abstand 99 → 120 px');
    expect(confirm).toHaveTextContent('alle freigegebenen Beiträge und Instagram-Stories neu gerendert');
    expect(api.updateAdminEinstellungen).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Speichern & neu rendern' }));
    await waitFor(() => expect(api.updateAdminEinstellungen).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.updateAdminEinstellungen).mock.calls[0][0]).toMatchObject({ bezelPx: 120 });
    expect(vi.mocked(api.updateAdminEinstellungen).mock.calls[0][0]).not.toHaveProperty('fps');
    await waitFor(() => expect(screen.queryByText('Ungespeichert')).toBeNull());

    // Direkt in der Kalibrierung speichern warnt ebenso.
    fireEvent.change(input, { target: { value: '80' } });
    await user.click(screen.getByRole('button', { name: 'Kalibrierung speichern' }));
    const confirm2 = await screen.findByRole('dialog', { name: 'Alles neu rendern?' });
    await user.click(within(confirm2).getByRole('button', { name: 'Speichern & neu rendern' }));
    await waitFor(() => expect(saved.bezelPx).toBe(80));
  });

  it('Beiträge: inaktive Beiträge haben Badge, keine ETA und kein „Jetzt abspielen“', async () => {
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

    await user.click(await screen.findByRole('button', { name: 'Beiträge' }));
    const list = await screen.findByRole('list', { name: 'Aktive Beiträge in Wiedergabe-Reihenfolge' });
    const row = within(list).getByText('Queue-Zwei').closest('li')!;
    expect(row).toHaveTextContent('Startet am 01.03.2099');
    expect(row).not.toHaveTextContent('frühestens');
    expect(within(row).getByRole('button', { name: 'Jetzt abspielen' })).toBeDisabled();
  });

  it('Beiträge: play-now is confirmed and sort mode commits a single putQueue', async () => {
    const user = userEvent.setup();
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: 'Beiträge' }));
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

  it('Beiträge: Archivieren fragt nach, Abbrechen ändert nichts', async () => {
    const user = userEvent.setup();
    vi.mocked(api.archivieren).mockResolvedValue({} as Awaited<ReturnType<typeof api.archivieren>>);
    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Beiträge' }));

    const openConfirm = async () => {
      await user.click(await screen.findByRole('button', { name: 'Aktionen für Queue-Eins' }));
      const actions = await screen.findByRole('dialog', { name: 'Queue-Eins' });
      await user.click(within(actions).getByRole('button', { name: 'Archivieren' }));
      return screen.findByRole('dialog', { name: 'Beitrag archivieren?' });
    };

    let confirm = await openConfirm();
    expect(within(confirm).getByText('Queue-Eins')).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.archivieren).not.toHaveBeenCalled();

    confirm = await openConfirm();
    await user.click(within(confirm).getByRole('button', { name: 'Archivieren' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(vi.mocked(api.archivieren).mock.calls).toEqual([['b-q1']]);
    expect(api.playNow).not.toHaveBeenCalled();
    expect(api.adminDeleteBeitrag).not.toHaveBeenCalled();
  });

  it.each([
    { kind: 'play', title: 'Jetzt abspielen', confirm: 'Jetzt abspielen', call: () => vi.mocked(api.playNow) },
    { kind: 'archive', title: 'Beitrag archivieren?', confirm: 'Archivieren', call: () => vi.mocked(api.archivieren) },
    { kind: 'delete', title: 'Beitrag löschen', confirm: 'Löschen', call: () => vi.mocked(api.adminDeleteBeitrag) },
  ])('Beiträge: Fehler bei $confirm steht im Bestätigungs-Sheet und ist beim nächsten Öffnen weg', async (action) => {
    const user = userEvent.setup();
    action.call().mockReset().mockRejectedValueOnce(new api.ApiError(500, 'Aktion ging schief.'));
    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Beiträge' }));

    const openConfirm = async () => {
      if (action.kind === 'play') {
        await user.click((await screen.findAllByRole('button', { name: 'Jetzt abspielen' }))[0]!);
      } else {
        await user.click(await screen.findByRole('button', { name: 'Aktionen für Queue-Eins' }));
        const actions = await screen.findByRole('dialog', { name: 'Queue-Eins' });
        await user.click(within(actions).getByRole('button', { name: action.confirm }));
      }
      return screen.findByRole('dialog', { name: action.title });
    };

    let sheet = await openConfirm();
    expect(within(sheet).queryByRole('alert')).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: action.confirm }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Aktion ging schief.');
    expect(action.call()).toHaveBeenCalledTimes(1);

    await user.click(within(sheet).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    sheet = await openConfirm();
    expect(within(sheet).queryByRole('alert')).toBeNull();
  });

  it('Beiträge: server events during sort mode are flushed exactly once afterwards', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    const pause = () => act(() => new Promise<void>((r) => setTimeout(r, 200)));
    try {
      const user = userEvent.setup();
      renderAdmin();
      await user.click(await screen.findByRole('button', { name: 'Beiträge' }));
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

  it('Beiträge: dragging the grip reorders the draft, saved on „Fertig“ and rolled back on error', async () => {
    const user = userEvent.setup();
    vi.mocked(api.putQueue).mockRejectedValue(new api.ApiError(500, 'Speichern ging schief.'));
    renderAdmin();

    await user.click(await screen.findByRole('button', { name: 'Beiträge' }));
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

    await user.click(bottomTab('Beiträge'));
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
    await user.click(bottomTab('Beiträge'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Beiträge' })).toBeInTheDocument();
  });
});

describe('useAdminDashboardController (Desktop)', () => {
  let current: AdminDashboardResponse;

  beforeEach(() => {
    vi.clearAllMocks();
    clearToasts();
    restoreMatchMedia();
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    current = SAMPLE_DASHBOARD;
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockImplementation(async () => current);
    vi.mocked(api.freigeben).mockResolvedValue({});
    vi.mocked(api.updateAdminEinstellungen).mockResolvedValue({ ...SAMPLE_DASHBOARD.einstellungen });
  });
  afterEach(() => vi.unstubAllGlobals());

  const setup = async () => {
    const { result } = renderHook(() => useAdminDashboardController(), { wrapper: MemoryRouter });
    await waitFor(() => expect(result.current.dashboard).not.toBeNull());
    return result;
  };

  const update = () => act(() => FakeEventSource.for('/api/admin/events').update({ scope: 'dashboard' }));

  it('lädt bei offener Vorschau weiter und behält unveränderte Einträge als dasselbe Objekt', async () => {
    const other = { beitrag: makeBeitrag({ id: 'b-in2', titel: 'Zweiter' }), assets: [] };
    current = { ...SAMPLE_DASHBOARD, eingang: [...SAMPLE_DASHBOARD.eingang, other] };
    // Wie vom Server: jede Antwort besteht aus neuen Objekten.
    vi.mocked(api.getDashboard).mockImplementation(async () => structuredClone(current));
    const result = await setup();
    expect(result.current.eingangPreviewOpen).toBe(true);
    const before = result.current.dashboard!;

    current = {
      ...current,
      eingang: [current.eingang[0]!, { ...other, beitrag: { ...other.beitrag, titel: 'Geändert' } }],
    };
    update();
    await waitFor(() => expect(result.current.dashboard).not.toBe(before));
    const after = result.current.dashboard!;
    expect(after.eingang[0]).toBe(before.eingang[0]);
    expect(after.eingang[1]).not.toBe(before.eingang[1]);
    expect(after.eingang[1]!.beitrag.titel).toBe('Geändert');
    expect(result.current.pendingDashboardUpdate).toBe(false);
  });

  it('schließt die Vorschau bei leerem Eingang und öffnet sie bei neuen Einreichungen', async () => {
    const result = await setup();
    expect(result.current.eingangPreviewOpen).toBe(true);

    current = EMPTY_EINGANG;
    await act(() => result.current.loadDashboard());
    expect(result.current.eingangPreviewOpen).toBe(false);

    current = SAMPLE_DASHBOARD;
    await act(() => result.current.loadDashboard());
    expect(result.current.eingangPreviewOpen).toBe(true);

    // Von Hand geschlossen bleibt sie zu.
    act(() => result.current.setEingangPreviewOpen(false));
    await act(() => result.current.loadDashboard());
    expect(result.current.eingangPreviewOpen).toBe(false);
  });

  it.each(['setMobilePreviewOpen', 'setMobileSorting'] as const)('%s verschiebt das Neuladen', async (block) => {
    const result = await setup();
    act(() => result.current[block](true));
    vi.mocked(api.getDashboard).mockClear();
    update();
    await waitFor(() => expect(result.current.pendingDashboardUpdate).toBe(true));
    expect(api.getDashboard).not.toHaveBeenCalled();

    act(() => result.current[block](false));
    await waitFor(() => expect(result.current.pendingDashboardUpdate).toBe(false));
    expect(api.getDashboard).toHaveBeenCalledTimes(1);
  });

  it('gibt mit ungespeichertem Zeitraum in einem Aufruf frei', async () => {
    const result = await setup();
    act(() => result.current.setEingangDatesDraft({ id: 'b-in', von: '2027-02-01', bis: '2027-01-01' }));
    let ok = true;
    await act(async () => {
      ok = await result.current.handleApprove('b-in');
    });
    expect(ok).toBe(false);
    expect(result.current.error).toBe('Das Enddatum muss am oder nach dem Anfangsdatum liegen.');
    expect(api.freigeben).not.toHaveBeenCalled();

    act(() => result.current.setEingangDatesDraft({ id: 'b-in', von: '2027-02-01', bis: '' }));
    await act(async () => {
      ok = await result.current.handleApprove('b-in');
    });
    expect(ok).toBe(true);
    expect(api.freigeben).toHaveBeenCalledWith('b-in', {
      expectedUpdatedAt: NOW,
      abspielVon: '2027-02-01',
      abspielBis: null,
    });
    expect(api.adminUpdateBeitrag).not.toHaveBeenCalled();
    expect(result.current.eingangDatesDraft).toBeNull();
  });

  it('lädt nach einem Konflikt beim Ablehnen den neuen Stand und meldet ihn', async () => {
    const result = await setup();
    vi.mocked(api.ablehnen).mockRejectedValueOnce(new api.ApiError(409, 'Beitrag ist nicht mehr im Eingang.'));
    current = EMPTY_EINGANG;
    let ok = true;
    await act(async () => {
      ok = await result.current.handleReject('b-in', 'Zu lang', NOW);
    });
    expect(ok).toBe(false);
    expect(api.ablehnen).toHaveBeenCalledWith('b-in', 'Zu lang', NOW);
    await waitFor(() => expect(result.current.dashboard?.eingang).toEqual([]));
    expect(result.current.error).toBe('Beitrag ist nicht mehr im Eingang.');

    // Auch ohne den Beitrag im Dashboard geht der geprüfte Stand mit.
    await act(async () => {
      await result.current.handleReject('b-in', null, NOW);
      await result.current.handleApprove('b-in', NOW);
    });
    expect(api.ablehnen).toHaveBeenLastCalledWith('b-in', null, NOW);
    expect(api.freigeben).toHaveBeenLastCalledWith('b-in', NOW);
  });

  it('überschreibt mit einem Entwurf keine neueren Serverwerte für Steg und FPS', async () => {
    const result = await setup();
    act(() => {
      result.current.markSettingsDirty();
      result.current.setRenderStart('22:00');
    });
    current = { ...current, einstellungen: { ...current.einstellungen, bezelPx: 40, fps: 25 } };
    await act(() => result.current.loadDashboard());
    expect(result.current).toMatchObject({ baseBezelPx: 99, baseFps: 30, bezelChanged: false, fpsChanged: false });

    await act(() => result.current.handleSaveSettings({ preventDefault: () => {} } as React.FormEvent));
    const payload = vi.mocked(api.updateAdminEinstellungen).mock.lastCall![0];
    expect(payload).toMatchObject({ renderFensterStart: '22:00' });
    expect(payload).not.toHaveProperty('bezelPx');
    expect(payload).not.toHaveProperty('fps');
    expect(result.current).toMatchObject({ bezelPx: 40, baseBezelPx: 40, fps: 25, baseFps: 25 });

    act(() => result.current.setFps(24));
    expect(result.current.fpsChanged).toBe(true);
    act(() => result.current.handleDiscardSettings());
    expect(result.current).toMatchObject({ fps: 25, fpsChanged: false });
  });

  it('sendet den Steg-Abstand nur, wenn er geändert wurde', async () => {
    const result = await setup();
    expect(result.current.bezelPx).toBe(99);
    const save = () =>
      act(() => result.current.handleSaveSettings({ preventDefault: () => {} } as React.FormEvent));
    await save();
    expect(vi.mocked(api.updateAdminEinstellungen).mock.lastCall![0]).not.toHaveProperty('bezelPx');
    act(() => {
      result.current.markSettingsDirty();
      result.current.setBezelPx(120);
    });
    await save();
    expect(vi.mocked(api.updateAdminEinstellungen).mock.lastCall![0]).toMatchObject({ bezelPx: 120 });
  });
});
