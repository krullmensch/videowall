import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  DEFAULT_CENTER_BLUR_QR_CONFIG,
  DEFAULT_INSTAGRAM_SETTINGS,
  STORY_PRESETS,
  type AdminInstagramOverviewResponse,
  type InstagramChannel,
  type InstagramStory,
} from '@videowand/shared';
import * as api from '../src/api/client';
import { InstagramStoriesTab } from '../src/components/InstagramStoriesTab';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    getInstagramOverview: vi.fn(),
    createInstagramChannel: vi.fn(),
    updateInstagramChannel: vi.fn(),
    deleteInstagramChannel: vi.fn(),
    disconnectInstagramChannel: vi.fn(),
    syncInstagramNow: vi.fn(),
    updateInstagramSettings: vi.fn(),
    blockInstagramStory: vi.fn(),
    unblockInstagramStory: vi.fn(),
  };
});

const NOW = '2026-12-09T10:00:00.000Z';

function makeChannel(overrides: Partial<InstagramChannel>): InstagramChannel {
  return {
    id: 'ch-digital',
    handle: 'digital_hsbi',
    profileUrl: 'https://www.instagram.com/digital_hsbi/',
    sortOrder: 0,
    enabled: true,
    presetId: 'center_blur_qr',
    presetConfig: { ...DEFAULT_CENTER_BLUR_QR_CONFIG },
    connectionStatus: 'connected',
    tokenExpiresAt: '2027-02-01T10:00:00.000Z',
    tokenDaysRemaining: 54,
    lastSyncAt: '2026-12-09T09:55:00.000Z',
    lastSyncError: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeStory(overrides: Partial<InstagramStory>): InstagramStory {
  return {
    id: 'st-1',
    channelId: 'ch-digital',
    channelHandle: 'digital_hsbi',
    igMediaId: 'ig-1',
    mediaType: 'VIDEO',
    sourceKind: 'video',
    postedAt: NOW,
    expiresAt: new Date(Date.now() + (5 * 3600 + 30 * 60 + 30) * 1000).toISOString(),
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

function makeOverview(overrides: Partial<AdminInstagramOverviewResponse> = {}): AdminInstagramOverviewResponse {
  return {
    configured: true,
    metaConfigured: true,
    sessionConfigured: true,
    dummySession: { configured: false, status: 'disconnected', username: null, updatedAt: null, error: null },
    presets: [...STORY_PRESETS],
    channels: [
      makeChannel({}),
      makeChannel({
        id: 'ch-design',
        handle: 'design_hsbi',
        sortOrder: 1,
        enabled: false,
        presetId: 'sync_3x',
        presetConfig: {},
        connectionStatus: 'disconnected',
        tokenExpiresAt: null,
        tokenDaysRemaining: null,
        lastSyncAt: null,
      }),
      makeChannel({
        id: 'ch-fashion',
        handle: 'fashion_hsbi',
        sortOrder: 2,
        connectionStatus: 'expiring',
        tokenDaysRemaining: 6,
        lastSyncError: 'Token abgelaufen',
      }),
    ],
    settings: { ...DEFAULT_INSTAGRAM_SETTINGS },
    stories: [
      makeStory({}),
      makeStory({
        id: 'st-2',
        channelId: 'ch-fashion',
        channelHandle: 'fashion_hsbi',
        mediaType: 'IMAGE',
        sourceKind: 'music_thumbnail_fallback',
        renderStatus: 'laeuft',
      }),
      makeStory({
        id: 'st-3',
        channelId: 'ch-digital',
        channelHandle: 'digital_hsbi',
        status: 'blocked',
        renderStatus: 'geplant',
      }),
    ],
    ...overrides,
  };
}

function setup(overview: AdminInstagramOverviewResponse = makeOverview(), busy = false) {
  vi.mocked(api.getInstagramOverview).mockResolvedValue(overview);
  const props = { busy, onBusy: vi.fn(), onError: vi.fn(), onNotice: vi.fn() };
  const view = render(<InstagramStoriesTab {...props} />);
  return { props, ...view };
}

async function channelCard(handle: string) {
  return within(await screen.findByRole('article', { name: `Kanal @${handle}` }));
}

describe('InstagramStoriesTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('erklärt einen Renderfehler mit nächstem Schritt, der Rohtext steht unter Details', async () => {
    setup(makeOverview({ stories: [makeStory({ renderStatus: 'fehler', renderFehler: 'ERR_DECODER_INIT' })] }));
    expect(await screen.findByText(/Das Rendern ist fehlgeschlagen/)).toHaveTextContent(
      'Ändere unter „Kanäle“ die Darstellung von @digital_hsbi',
    );
    expect(screen.getByText('ERR_DECODER_INIT').closest('details')).not.toHaveAttribute('open');
  });

  it('zeigt die Einrichtungs-Checkliste, wenn Instagram nicht konfiguriert ist', async () => {
    setup(makeOverview({ configured: false, metaConfigured: false, sessionConfigured: false }));
    expect(await screen.findByText(/Meta App/)).toBeInTheDocument();
    expect(screen.getByText(/Creator/)).toBeInTheDocument();
    expect(screen.getByText(/Tester/)).toBeInTheDocument();
  });

  it('blendet die Checkliste aus, wenn Instagram konfiguriert ist', async () => {
    setup();
    await screen.findByRole('article', { name: 'Kanal @digital_hsbi' });
    expect(screen.queryByText(/Einrichtung erforderlich/)).not.toBeInTheDocument();
  });

  it('rendert Kanal-Karten mit Verbindungsstatus und OAuth-Aktionen', async () => {
    const user = userEvent.setup();
    setup();
    const digital = await channelCard('digital_hsbi');
    expect(digital.getByText('Verbunden (54 Tage)')).toBeInTheDocument();
    expect(digital.getByText(/Letzter Abruf/)).toBeInTheDocument();
    await user.click(digital.getByRole('button', { name: 'Aktionen für @digital_hsbi' }));
    expect(await screen.findByRole('menuitem', { name: 'Verbindung trennen' })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    const design = await channelCard('design_hsbi');
    expect(design.getByText('Nicht verbunden')).toBeInTheDocument();
    expect(design.getByRole('link', { name: 'Mit Instagram verbinden' })).toHaveAttribute(
      'href',
      '/api/admin/instagram/channels/ch-design/oauth/start',
    );
    await user.click(design.getByRole('button', { name: 'Aktionen für @design_hsbi' }));
    await screen.findByRole('menuitem', { name: 'Kanal entfernen' });
    expect(screen.queryByRole('menuitem', { name: 'Verbindung trennen' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    const fashion = await channelCard('fashion_hsbi');
    expect(fashion.getByText('Läuft bald ab (6 Tage)')).toBeInTheDocument();
    expect(fashion.getByText(/Token abgelaufen/)).toBeInTheDocument();
  });

  it('zeigt den Status "Fehler" für Kanäle mit Verbindungsfehler', async () => {
    setup(makeOverview({ channels: [makeChannel({ connectionStatus: 'error' })] }));
    const card = await channelCard('digital_hsbi');
    expect(card.getByText('Fehler')).toBeInTheDocument();
  });

  it('schaltet einen Kanal ein und aus', async () => {
    const user = userEvent.setup();
    const { props } = setup();
    vi.mocked(api.updateInstagramChannel).mockResolvedValue({
      channel: makeChannel({ id: 'ch-design', handle: 'design_hsbi', enabled: true, presetId: 'sync_3x', presetConfig: {} }),
    });

    const design = await channelCard('design_hsbi');
    const toggle = design.getByRole('checkbox', { name: 'Kanal @design_hsbi aktiv' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);

    await waitFor(() => expect(api.updateInstagramChannel).toHaveBeenCalledWith('ch-design', { enabled: true }));
    expect(props.onBusy).toHaveBeenCalledWith(true);
    expect(props.onBusy).toHaveBeenLastCalledWith(false);
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Kanal @design_hsbi aktiv' })).toBeChecked(),
    );
  });

  it('wechselt das Preset von center_blur_qr auf sync_3x und versteckt QR-/Blur-Steuerung', async () => {
    const user = userEvent.setup();
    setup();
    vi.mocked(api.updateInstagramChannel).mockResolvedValue({
      channel: makeChannel({ presetId: 'sync_3x', presetConfig: {} }),
    });

    const card = await channelCard('digital_hsbi');
    expect(card.getByLabelText('QR-Code anzeigen')).toBeInTheDocument();
    expect(card.getByLabelText('Blur-Stärke')).toBeInTheDocument();
    expect(card.getByLabelText('Zoom-Faktor')).toBeInTheDocument();
    expect(card.getByLabelText('QR-Position')).toBeInTheDocument();
    expect(card.getByLabelText('@Handle-Text anzeigen')).toBeInTheDocument();

    await user.selectOptions(card.getByLabelText('Darstellungsvariante'), 'sync_3x');

    await waitFor(() =>
      expect(api.updateInstagramChannel).toHaveBeenCalledWith('ch-digital', {
        presetId: 'sync_3x',
        presetConfig: {},
      }),
    );
    await waitFor(() => expect(card.queryByLabelText('QR-Code anzeigen')).not.toBeInTheDocument());
    expect(card.queryByLabelText('Blur-Stärke')).not.toBeInTheDocument();
    expect(card.queryByLabelText('Zoom-Faktor')).not.toBeInTheDocument();
    expect(card.queryByLabelText('QR-Position')).not.toBeInTheDocument();
    expect(card.queryByLabelText('@Handle-Text anzeigen')).not.toBeInTheDocument();
  });

  it('wechselt auf center_blur_qr mit Standard-Konfiguration und zeigt die Steuerung', async () => {
    const user = userEvent.setup();
    setup();
    vi.mocked(api.updateInstagramChannel).mockResolvedValue({
      channel: makeChannel({
        id: 'ch-design',
        handle: 'design_hsbi',
        presetId: 'center_blur_qr',
        presetConfig: { ...DEFAULT_CENTER_BLUR_QR_CONFIG },
      }),
    });

    const card = await channelCard('design_hsbi');
    expect(card.queryByLabelText('QR-Code anzeigen')).not.toBeInTheDocument();
    await user.selectOptions(card.getByLabelText('Darstellungsvariante'), 'center_blur_qr');

    await waitFor(() =>
      expect(api.updateInstagramChannel).toHaveBeenCalledWith('ch-design', {
        presetId: 'center_blur_qr',
        presetConfig: { ...DEFAULT_CENTER_BLUR_QR_CONFIG },
      }),
    );
    expect(await card.findByLabelText('QR-Code anzeigen')).toBeInTheDocument();
  });

  it('speichert Änderungen der center_blur_qr-Optionen', async () => {
    const user = userEvent.setup();
    setup();
    vi.mocked(api.updateInstagramChannel).mockImplementation(async (id, body) => ({
      channel: makeChannel({ id, presetConfig: { ...DEFAULT_CENTER_BLUR_QR_CONFIG, ...(body.presetConfig ?? {}) } }),
    }));

    const card = await channelCard('digital_hsbi');
    await user.selectOptions(card.getByLabelText('QR-Position'), 'left');
    await waitFor(() =>
      expect(api.updateInstagramChannel).toHaveBeenLastCalledWith('ch-digital', {
        presetConfig: { ...DEFAULT_CENTER_BLUR_QR_CONFIG, qrPlacement: 'left' },
      }),
    );

    await user.selectOptions(card.getByLabelText('Blur-Stärke'), 'medium');
    await waitFor(() =>
      expect(api.updateInstagramChannel).toHaveBeenLastCalledWith('ch-digital', {
        presetConfig: expect.objectContaining({ blurStrength: 'medium' }),
      }),
    );

    const zoom = card.getByLabelText('Zoom-Faktor');
    await user.clear(zoom);
    await user.type(zoom, '2.8');
    await user.tab();
    await waitFor(() =>
      expect(api.updateInstagramChannel).toHaveBeenLastCalledWith('ch-digital', {
        presetConfig: expect.objectContaining({ zoomFactor: 2.8 }),
      }),
    );
  });

  it('lehnt einen Zoom-Faktor außerhalb 1,5–3,5 ab', async () => {
    const user = userEvent.setup();
    const { props } = setup();
    const card = await channelCard('digital_hsbi');
    const zoom = card.getByLabelText('Zoom-Faktor');
    await user.clear(zoom);
    await user.type(zoom, '4.2');
    await user.tab();

    await waitFor(() =>
      expect(props.onError).toHaveBeenCalledWith('Zoom-Faktor muss zwischen 1,5 und 3,5 liegen.'),
    );
    expect(api.updateInstagramChannel).not.toHaveBeenCalled();
  });

  it('behält eine Zoom-Eingabe, die direkt nach dem ersten Rendern kommt', async () => {
    // Im selben Moment tippen, in dem das Feld im DOM erscheint: vor den passiven Effekten von React.
    const typed = new Promise<HTMLInputElement>((resolve) => {
      const observer = new MutationObserver(() => {
        const input = document.querySelector<HTMLInputElement>('input[type="number"][max="3.5"]');
        if (!input) return;
        observer.disconnect();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '3.1');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        resolve(input);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    setup();
    const input = await typed;
    await channelCard('digital_hsbi');
    expect(input).toHaveValue(3.1);
  });

  it('zeigt die 3-Monitor-Mini-Vorschau passend zu den Optionen', async () => {
    const user = userEvent.setup();
    setup();
    vi.mocked(api.updateInstagramChannel).mockImplementation(async (id, body) => ({
      channel: makeChannel({ id, presetConfig: { ...DEFAULT_CENTER_BLUR_QR_CONFIG, ...(body.presetConfig ?? {}) } }),
    }));

    const digital = await channelCard('digital_hsbi');
    const preview = digital.getByTestId('monitor-preview-ch-digital');
    expect(within(preview).getAllByTestId('mini-monitor')).toHaveLength(3);
    expect(within(preview).getAllByTestId('mini-qr')).toHaveLength(2);
    expect(preview).toHaveAttribute('data-preset', 'center_blur_qr');
    expect(within(preview).getAllByTestId('mini-monitor')[0]).toHaveClass('blurred');
    expect(within(preview).getAllByTestId('mini-monitor')[1]).not.toHaveClass('blurred');

    await user.selectOptions(digital.getByLabelText('QR-Position'), 'right');
    await waitFor(() => expect(within(digital.getByTestId('monitor-preview-ch-digital')).getAllByTestId('mini-qr')).toHaveLength(1));
    expect(within(digital.getByTestId('monitor-preview-ch-digital')).getByTestId('mini-qr').closest('[data-testid="mini-monitor"]')).toHaveAttribute('data-position', 'right');

    await user.click(digital.getByLabelText('QR-Code anzeigen'));
    await waitFor(() => expect(within(digital.getByTestId('monitor-preview-ch-digital')).queryAllByTestId('mini-qr')).toHaveLength(0));

    const design = await channelCard('design_hsbi');
    const syncPreview = design.getByTestId('monitor-preview-ch-design');
    expect(syncPreview).toHaveAttribute('data-preset', 'sync_3x');
    expect(within(syncPreview).getAllByTestId('mini-monitor')).toHaveLength(3);
    expect(within(syncPreview).queryAllByTestId('mini-qr')).toHaveLength(0);
    for (const monitor of within(syncPreview).getAllByTestId('mini-monitor')) {
      expect(monitor).not.toHaveClass('blurred');
    }
  });

  it('fügt einen Kanal hinzu', async () => {
    const user = userEvent.setup();
    setup();
    vi.mocked(api.createInstagramChannel).mockResolvedValue({
      channel: makeChannel({ id: 'ch-new', handle: 'photography_hsbi', enabled: false, connectionStatus: 'disconnected' }),
    });

    await screen.findByRole('article', { name: 'Kanal @digital_hsbi' });
    await user.type(screen.getByLabelText('Instagram-Handle'), '@photography_hsbi');
    await user.click(screen.getByRole('button', { name: 'Kanal hinzufügen' }));

    await waitFor(() =>
      expect(api.createInstagramChannel).toHaveBeenCalledWith({ handle: '@photography_hsbi' }),
    );
    expect(await screen.findByRole('article', { name: 'Kanal @photography_hsbi' })).toBeInTheDocument();
  });

  it('trennt die Verbindung und entfernt einen Kanal', async () => {
    const user = userEvent.setup();
    setup();
    vi.mocked(api.disconnectInstagramChannel).mockResolvedValue({
      channel: makeChannel({ enabled: false, connectionStatus: 'disconnected', tokenDaysRemaining: null }),
    });
    vi.mocked(api.deleteInstagramChannel).mockResolvedValue({ ok: true });

    const digital = await channelCard('digital_hsbi');
    await user.click(digital.getByRole('button', { name: 'Aktionen für @digital_hsbi' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Verbindung trennen' }));
    const disconnectDialog = await screen.findByRole('alertdialog');
    await user.click(within(disconnectDialog).getByRole('button', { name: 'Verbindung trennen' }));
    await waitFor(() => expect(api.disconnectInstagramChannel).toHaveBeenCalledWith('ch-digital'));
    expect(await digital.findByText('Nicht verbunden')).toBeInTheDocument();

    await user.click(digital.getByRole('button', { name: 'Aktionen für @digital_hsbi' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Kanal entfernen' }));
    const deleteDialog = await screen.findByRole('alertdialog');
    await user.click(within(deleteDialog).getByRole('button', { name: 'Kanal entfernen' }));
    await waitFor(() => expect(api.deleteInstagramChannel).toHaveBeenCalledWith('ch-digital'));
    await waitFor(() =>
      expect(screen.queryByRole('article', { name: 'Kanal @digital_hsbi' })).not.toBeInTheDocument(),
    );
  });

  it('zeigt aktive und blockierte Stories mit Badges, Musik-Standbild-Hinweis und Restlaufzeit', async () => {
    setup();
    const list = within(await screen.findByRole('list', { name: 'Stories' }));
    const items = list.getAllByRole('listitem');
    expect(items).toHaveLength(3);

    const first = within(items[0]!);
    expect(first.getByText('@digital_hsbi')).toBeInTheDocument();
    expect(first.getByText('Video')).toBeInTheDocument();
    expect(first.getByText(/noch 5 Std\. 30 Min\./)).toBeInTheDocument();
    expect(first.getByText('fertig')).toBeInTheDocument();
    expect(first.getByRole('img', { name: 'Vorschau Story @digital_hsbi' })).toHaveAttribute(
      'src',
      '/api/admin/instagram/stories/st-1/preview',
    );
    expect(first.getByRole('button', { name: 'Ausblenden' })).toBeInTheDocument();

    const second = within(items[1]!);
    expect(second.getByText('@fashion_hsbi')).toBeInTheDocument();
    expect(second.getByText(/Musik-Standbild-Fallback/)).toBeInTheDocument();
    expect(second.getByText('laeuft')).toBeInTheDocument();

    const third = within(items[2]!);
    expect(third.getByText('geplant')).toBeInTheDocument();
    expect(third.getByText('Ausgeblendet')).toBeInTheDocument();
    expect(third.getByRole('button', { name: 'Wieder einblenden' })).toBeInTheDocument();
  });

  it('blendet Stories aus und wieder ein', async () => {
    const user = userEvent.setup();
    setup();
    vi.mocked(api.blockInstagramStory).mockResolvedValue({ story: makeStory({ status: 'blocked' }) });
    vi.mocked(api.unblockInstagramStory).mockResolvedValue({ story: makeStory({ id: 'st-3', status: 'active' }) });

    const list = within(await screen.findByRole('list', { name: 'Stories' }));
    const items = list.getAllByRole('listitem');
    await user.click(within(items[0]!).getByRole('button', { name: 'Ausblenden' }));
    await waitFor(() => expect(api.blockInstagramStory).toHaveBeenCalledWith('st-1'));
    expect(await within(list.getAllByRole('listitem')[0]!).findByRole('button', { name: 'Wieder einblenden' })).toBeInTheDocument();

    await user.click(within(list.getAllByRole('listitem')[2]!).getByRole('button', { name: 'Wieder einblenden' }));
    await waitFor(() => expect(api.unblockInstagramStory).toHaveBeenCalledWith('st-3'));
    expect(await within(list.getAllByRole('listitem')[2]!).findByRole('button', { name: 'Ausblenden' })).toBeInTheDocument();
  });

  it('löst "Jetzt synchronisieren" aus und meldet das Ergebnis', async () => {
    const user = userEvent.setup();
    const { props } = setup();
    vi.mocked(api.syncInstagramNow).mockResolvedValue({
      channels: [
        { channelId: 'ch-1', status: 'synced', newStories: 1, expiredStories: 1 },
        { channelId: 'ch-2', status: 'synced', newStories: 1, expiredStories: 0 },
        { channelId: 'ch-3', status: 'skipped', skippedReason: 'disabled', newStories: 0, expiredStories: 0 },
      ],
      synced: 2,
      failed: 0,
      skipped: 1,
    });

    await screen.findByRole('article', { name: 'Kanal @digital_hsbi' });
    await user.click(screen.getByRole('button', { name: 'Jetzt synchronisieren' }));

    await waitFor(() => expect(api.syncInstagramNow).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(props.onNotice).toHaveBeenCalledWith('Abruf abgeschlossen: 2 neue Stories, 1 abgelaufen.'));
    expect(api.getInstagramOverview).toHaveBeenCalledTimes(2);
  });

  it('meldet Fehler beim Synchronisieren über onError', async () => {
    const user = userEvent.setup();
    const { props } = setup();
    vi.mocked(api.syncInstagramNow).mockRejectedValue(new api.ApiError(503, 'Instagram ist nicht konfiguriert.'));

    await screen.findByRole('article', { name: 'Kanal @digital_hsbi' });
    await user.click(screen.getByRole('button', { name: 'Jetzt synchronisieren' }));
    await waitFor(() => expect(props.onError).toHaveBeenCalledWith('Instagram ist nicht konfiguriert.'));
  });

  it('speichert globale Story-Einstellungen', async () => {
    const user = userEvent.setup();
    setup();
    vi.mocked(api.updateInstagramSettings).mockResolvedValue({
      settings: { ...DEFAULT_INSTAGRAM_SETTINGS, minVideoDurationSec: 30, musicFallbackAsImage: false },
    });

    await screen.findByRole('article', { name: 'Kanal @digital_hsbi' });
    const minVideo = screen.getByLabelText(/Mindestdauer Video-Stories/);
    expect(minVideo).toHaveValue(DEFAULT_INSTAGRAM_SETTINGS.minVideoDurationSec);
    await user.clear(minVideo);
    await user.type(minVideo, '30');
    await user.click(screen.getByLabelText('Musik-Stories als Standbild anzeigen'));
    await user.click(screen.getByRole('button', { name: 'Story-Einstellungen speichern' }));

    const { providerMode: _notPartOfTheForm, ...formDefaults } = DEFAULT_INSTAGRAM_SETTINGS;
    await waitFor(() =>
      expect(api.updateInstagramSettings).toHaveBeenCalledWith({
        ...formDefaults,
        minVideoDurationSec: 30,
        musicFallbackAsImage: false,
      }),
    );
  });

  it('verwendet die exakten Grenzen der Einstellungsfelder', async () => {
    setup();
    await screen.findByRole('article', { name: 'Kanal @digital_hsbi' });
    const bounds: Array<[RegExp, string, string]> = [
      [/Abruf-Intervall/, '1', '60'],
      [/Mindestdauer Video-Stories/, '5', '120'],
      [/Dauer Foto-Stories/, '5', '60'],
      [/nach jedem/, '1', '20'],
      [/Stories pro Einschub/, '0', '10'],
    ];
    for (const [label, min, max] of bounds) {
      const input = screen.getByLabelText(label);
      expect(input).toHaveAttribute('min', min);
      expect(input).toHaveAttribute('max', max);
    }
  });

  it('validiert Einstellungen vor dem Senden', async () => {
    const user = userEvent.setup();
    const { props } = setup();
    await screen.findByRole('article', { name: 'Kanal @digital_hsbi' });
    const poll = screen.getByLabelText(/Abruf-Intervall/);
    await user.clear(poll);
    await user.type(poll, '99');
    await user.click(screen.getByRole('button', { name: 'Story-Einstellungen speichern' }));

    expect(api.updateInstagramSettings).not.toHaveBeenCalled();
    expect(props.onError).toHaveBeenCalledWith('Abruf-Intervall muss eine ganze Zahl von 1–60 Minuten sein.');
  });

  it('deaktiviert Aktionen, solange busy gesetzt ist', async () => {
    setup(makeOverview(), true);
    await screen.findByRole('article', { name: 'Kanal @digital_hsbi' });
    expect(screen.getByRole('button', { name: 'Jetzt synchronisieren' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Story-Einstellungen speichern' })).toBeDisabled();
  });

  it('zeigt verbleibende Token-Tage für verbundene Kanäle (Singular, Plural und ohne Tage)', async () => {
    setup(
      makeOverview({
        channels: [
          makeChannel({ id: 'ch-1', handle: 'one_day', connectionStatus: 'connected', tokenDaysRemaining: 1 }),
          makeChannel({ id: 'ch-2', handle: 'no_days', connectionStatus: 'connected', tokenDaysRemaining: null }),
        ],
      }),
    );

    const oneDay = await channelCard('one_day');
    expect(oneDay.getByText('Verbunden (1 Tag)')).toBeInTheDocument();

    const noDays = await channelCard('no_days');
    expect(noDays.getByText('Verbunden')).toBeInTheDocument();
  });

  it('lädt Stories nach Preset-Wechsel, Einstellungs-Speicherung und refreshToken neu', async () => {
    const user = userEvent.setup();
    const initial = makeOverview();
    const replanned = makeOverview({
      stories: [makeStory({ renderStatus: 'geplant' })],
    });
    vi.mocked(api.getInstagramOverview)
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(replanned)
      .mockResolvedValueOnce(replanned)
      .mockResolvedValueOnce(replanned);
    vi.mocked(api.updateInstagramChannel).mockResolvedValue({
      channel: makeChannel({ presetId: 'sync_3x', presetConfig: {} }),
    });
    vi.mocked(api.updateInstagramSettings).mockResolvedValue({
      settings: { ...DEFAULT_INSTAGRAM_SETTINGS, imageDurationSec: 20 },
    });

    const props = { busy: false, onBusy: vi.fn(), onError: vi.fn(), onNotice: vi.fn(), refreshToken: 0 };
    const { rerender } = render(<InstagramStoriesTab {...props} />);

    const card = await channelCard('digital_hsbi');
    await user.selectOptions(card.getByLabelText('Darstellungsvariante'), 'sync_3x');
    await waitFor(() => expect(api.getInstagramOverview).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('geplant')).toBeInTheDocument();

    const imgDur = screen.getByLabelText(/Dauer Foto-Stories/);
    await user.clear(imgDur);
    await user.type(imgDur, '20');
    await user.click(screen.getByRole('button', { name: 'Story-Einstellungen speichern' }));
    await waitFor(() => expect(api.getInstagramOverview).toHaveBeenCalledTimes(3));

    rerender(<InstagramStoriesTab {...props} refreshToken={1} />);
    await waitFor(() => expect(api.getInstagramOverview).toHaveBeenCalledTimes(4));
  });

  it('meldet Ladefehler über onError', async () => {
    vi.mocked(api.getInstagramOverview).mockRejectedValue(new api.ApiError(500, 'Serverfehler.'));
    const props = { busy: false, onBusy: vi.fn(), onError: vi.fn(), onNotice: vi.fn() };
    render(<InstagramStoriesTab {...props} />);
    await waitFor(() => expect(props.onError).toHaveBeenCalledWith('Serverfehler.'));
  });
});

describe('InstagramStoriesTab stille Aktualisierung', () => {
  const props = { busy: false, onBusy: vi.fn(), onError: vi.fn(), onNotice: vi.fn() };
  const rendered = makeOverview({ stories: [makeStory({})] });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('überschreibt ungespeicherte Einstellungen nicht', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getInstagramOverview).mockResolvedValue(rendered);
    const view = render(<InstagramStoriesTab {...props} refreshToken={0} />);
    const field = await screen.findByLabelText('Abruf-Intervall (Minuten)');
    await user.clear(field);
    await user.type(field, '42');

    view.rerender(<InstagramStoriesTab {...props} refreshToken={1} />);
    await waitFor(() => expect(api.getInstagramOverview).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(field).toHaveValue(42);
  });

  it.each([
    ['pollt alle 5 s, solange eine Story gerendert wird', 'laeuft' as const, 2],
    ['pollt nicht, wenn alle Stories fertig sind', 'fertig' as const, 1],
  ])('%s', async (_, renderStatus, calls) => {
    vi.useFakeTimers();
    vi.mocked(api.getInstagramOverview).mockResolvedValue(
      makeOverview({ stories: [makeStory({ renderStatus })] }),
    );
    render(<InstagramStoriesTab {...props} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(api.getInstagramOverview).toHaveBeenCalledTimes(calls);
  });

  it('pollt ohne Ereignisstrom auch ohne laufendes Rendern', async () => {
    vi.useFakeTimers();
    vi.mocked(api.getInstagramOverview).mockResolvedValue(rendered);
    render(<InstagramStoriesTab {...props} sseConnected={false} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(api.getInstagramOverview).toHaveBeenCalledTimes(2);
  });
});
