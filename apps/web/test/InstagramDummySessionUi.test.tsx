import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  DEFAULT_CENTER_BLUR_QR_CONFIG,
  DEFAULT_INSTAGRAM_SETTINGS,
  STORY_PRESETS,
  type AdminInstagramOverviewResponse,
  type InstagramChannel,
  type InstagramDummySessionInfo,
  type InstagramProviderMode,
} from '@videowand/shared';
import * as api from '../src/api/client';
import { InstagramStoriesTab } from '../src/components/InstagramStoriesTab';
import { AdminMobileStories } from '../src/components/admin/mobile/AdminMobileStories';
import type { AdminDashboardController } from '../src/hooks/useAdminDashboardController';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    getInstagramOverview: vi.fn(),
    updateInstagramSettings: vi.fn(),
    saveInstagramSession: vi.fn(),
    testInstagramSession: vi.fn(),
    deleteInstagramSession: vi.fn(),
    syncInstagramNow: vi.fn(),
  };
});

const NOW = '2026-12-26T10:00:00.000Z';
const COOKIE = '12345%3AtopSECRET%3A27';
const META = 'Meta API (Offiziell)';
const SESSION = 'Dummy-Account (Session-Cookie)';

const channel = (overrides: Partial<InstagramChannel>): InstagramChannel => ({
  id: 'ch-1',
  handle: 'design_hsbi',
  profileUrl: 'https://www.instagram.com/design_hsbi/',
  sortOrder: 0,
  enabled: true,
  presetId: 'center_blur_qr',
  presetConfig: { ...DEFAULT_CENTER_BLUR_QR_CONFIG },
  connectionStatus: 'disconnected',
  tokenExpiresAt: null,
  tokenDaysRemaining: null,
  lastSyncAt: null,
  lastSyncError: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

const session = (overrides: Partial<InstagramDummySessionInfo> = {}): InstagramDummySessionInfo => ({
  configured: true, status: 'connected', username: 'dummy_hsbi', updatedAt: NOW, error: null, ...overrides,
});
const NO_SESSION = session({ configured: false, status: 'disconnected', username: null, updatedAt: null });

function overview(providerMode: InstagramProviderMode, overrides: Partial<AdminInstagramOverviewResponse> = {}): AdminInstagramOverviewResponse {
  return {
    configured: true,
    metaConfigured: true,
    sessionConfigured: true,
    dummySession: session(),
    presets: [...STORY_PRESETS],
    channels: [
      channel({}),
      channel({ id: 'ch-2', handle: 'digital_hsbi', sortOrder: 1, connectionStatus: 'expiring', tokenDaysRemaining: 3, lastSyncError: 'Profil nicht gefunden' }),
    ],
    settings: { ...DEFAULT_INSTAGRAM_SETTINGS, providerMode },
    stories: [],
    ...overrides,
  };
}

const onBusy = vi.fn();
const onError = vi.fn();
const onNotice = vi.fn();

/** Desktop shows everything at once; on mobile the session card and the channels live under "Kanäle". */
const views = {
  Desktop: async (busy: boolean) => {
    render(<InstagramStoriesTab busy={busy} onBusy={onBusy} onError={onError} onNotice={onNotice} />);
    await screen.findByText('@design_hsbi');
  },
  Mobil: async (busy: boolean) => {
    const controller = { busy, setBusy: onBusy, setError: onError, setNotice: onNotice, instagramRefreshToken: 0, sseConnected: true };
    render(<AdminMobileStories controller={controller as unknown as AdminDashboardController} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Kanäle' }));
    await screen.findByText('@design_hsbi');
  },
};

beforeEach(() => { vi.clearAllMocks(); });

describe.each(['Desktop', 'Mobil'] as const)('Dummy-Account-Modus (%s)', (view) => {
  const open = async (data: AdminInstagramOverviewResponse, busy = false) => {
    vi.mocked(api.getInstagramOverview).mockResolvedValue(data);
    await views[view](busy);
  };
  const card = () => screen.getByRole('region', { name: 'Dummy-Account-Session' });

  it('schaltet den Anbieter um und zeigt danach die Session-Karte', async () => {
    const user = userEvent.setup();
    await open(overview('meta', { dummySession: NO_SESSION }));
    expect(screen.getByRole('button', { name: META })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: SESSION })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('region', { name: 'Dummy-Account-Session' })).not.toBeInTheDocument();

    const settings = { ...DEFAULT_INSTAGRAM_SETTINGS, providerMode: 'session' as const };
    vi.mocked(api.updateInstagramSettings).mockResolvedValue({ settings });
    await user.click(screen.getByRole('button', { name: SESSION }));
    await waitFor(() => expect(api.updateInstagramSettings).toHaveBeenCalledWith({ providerMode: 'session' }));
    expect(await screen.findByRole('region', { name: 'Dummy-Account-Session' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: SESSION })).toHaveAttribute('aria-pressed', 'true');
  });

  it('sendet nichts, wenn der aktive Modus noch einmal gewählt wird', async () => {
    await open(overview('session'));
    await userEvent.click(screen.getByRole('button', { name: SESSION }));
    expect(api.updateInstagramSettings).not.toHaveBeenCalled();
  });

  it('sperrt nicht konfigurierte Modi und nennt die fehlenden Variablen', async () => {
    await open(overview('session', { metaConfigured: false }));
    expect(screen.getByRole('button', { name: META })).toBeDisabled();
    expect(screen.getByTitle(/IG_APP_ID.*PUBLIC_BASE_URL/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: SESSION })).toBeEnabled();
  });

  it('sperrt den Dummy-Modus ohne Schlüssel', async () => {
    await open(overview('meta', { configured: false, metaConfigured: false, sessionConfigured: false }));
    expect(screen.getByRole('button', { name: SESSION })).toBeDisabled();
    expect(screen.getAllByTitle(/IG_TOKEN_ENCRYPTION_KEY/).length).toBeGreaterThan(0);
  });

  it('zeigt im Dummy-Modus Karte und Kanäle ohne Meta-Bedienelemente', async () => {
    const user = userEvent.setup();
    await open(overview('session'));
    const panel = within(card());
    expect(panel.getByLabelText(/Session-Cookie/)).toHaveAttribute('type', 'password');
    expect(panel.getByRole('button', { name: 'Speichern & testen' })).toBeDisabled(); // nothing entered yet
    expect(panel.getByRole('button', { name: 'Verbindung testen' })).toBeEnabled();
    expect(panel.getByRole('button', { name: 'Session löschen' })).toBeEnabled();
    expect(panel.getByText('@dummy_hsbi')).toBeInTheDocument();
    expect(panel.getAllByRole('listitem')).toHaveLength(3);
    expect(panel.getByText(/mindestens 10/)).toBeInTheDocument();

    expect(screen.queryByText('Mit Instagram verbinden')).not.toBeInTheDocument();
    expect(screen.queryByText('Erneut verbinden')).not.toBeInTheDocument();
    expect(screen.queryByText(/Läuft bald ab/)).not.toBeInTheDocument();
    expect(screen.queryByText('Nicht verbunden')).not.toBeInTheDocument();
    expect(screen.getByText(/Profil nicht gefunden/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Aktionen für @digital_hsbi' }));
    expect(await screen.findByText(/Kanal (entfernen|löschen)/)).toBeInTheDocument();
    expect(screen.queryByText('Verbindung trennen')).not.toBeInTheDocument();
  });

  it('empfiehlt ab 10 Minuten nichts mehr', async () => {
    await open(overview('session', { settings: { ...DEFAULT_INSTAGRAM_SETTINGS, providerMode: 'session', pollIntervalMinutes: 10 } }));
    expect(within(card()).queryByText(/mindestens 10/)).not.toBeInTheDocument();
  });

  it('speichert den Cookie, leert das Feld und zeigt das Ergebnis', async () => {
    const user = userEvent.setup();
    await open(overview('session', { dummySession: NO_SESSION }));
    vi.mocked(api.saveInstagramSession).mockResolvedValue({ dummySession: session() });
    vi.mocked(api.getInstagramOverview).mockResolvedValue(overview('session'));
    const input = within(card()).getByLabelText(/Session-Cookie/);
    await user.type(input, COOKIE);
    await user.click(within(card()).getByRole('button', { name: 'Speichern & testen' }));

    await waitFor(() => expect(api.saveInstagramSession).toHaveBeenCalledWith(COOKIE));
    await waitFor(() => expect(input).toHaveValue(''));
    expect(await within(card()).findByText('Verbunden')).toBeInTheDocument();
    expect(onNotice).toHaveBeenLastCalledWith(expect.stringContaining('@dummy_hsbi'));
    expect(document.body.innerHTML).not.toContain('topSECRET');
  });

  it('meldet eine gespeicherte, aber abgelehnte Session als Fehler und leert das Feld trotzdem', async () => {
    const user = userEvent.setup();
    await open(overview('session', { dummySession: NO_SESSION }));
    const rejected = session({ status: 'checkpoint', username: null, error: 'Instagram verlangt eine Bestätigung.' });
    vi.mocked(api.saveInstagramSession).mockResolvedValue({ dummySession: rejected });
    const input = within(card()).getByLabelText(/Session-Cookie/);
    await user.type(input, `${COOKIE}{Enter}`);
    expect(await within(card()).findByText('Checkpoint')).toBeInTheDocument();
    expect(input).toHaveValue('');
    expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('Instagram verlangt eine Bestätigung.'));
    expect(onNotice).not.toHaveBeenCalledWith(expect.any(String));
  });

  it('behält die Eingabe, wenn der Server den Cookie nicht annimmt', async () => {
    const user = userEvent.setup();
    await open(overview('session', { dummySession: NO_SESSION }));
    vi.mocked(api.saveInstagramSession).mockRejectedValue(new api.ApiError(400, 'Kein gültiger sessionid-Cookie gefunden.'));
    const input = within(card()).getByLabelText(/Session-Cookie/);
    await user.type(input, 'quatsch{Enter}');
    await waitFor(() => expect(onError).toHaveBeenLastCalledWith('Kein gültiger sessionid-Cookie gefunden.'));
    expect(input).toHaveValue('quatsch');
  });

  it('testet und löscht die gespeicherte Session', async () => {
    const user = userEvent.setup();
    await open(overview('session'));
    vi.mocked(api.testInstagramSession).mockResolvedValue({ dummySession: session({ status: 'expired', error: 'Die Session ist abgelaufen.' }) });
    await user.click(within(card()).getByRole('button', { name: 'Verbindung testen' }));
    expect(await within(card()).findByText('Abgelaufen')).toBeInTheDocument();
    expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('Die Session ist abgelaufen.'));

    vi.mocked(api.deleteInstagramSession).mockResolvedValue({ dummySession: NO_SESSION });
    await user.click(within(card()).getByRole('button', { name: 'Session löschen' }));
    expect(api.deleteInstagramSession).not.toHaveBeenCalled();
    const dialog = await screen.findByRole(view === 'Desktop' ? 'alertdialog' : 'dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Session löschen' }));
    await waitFor(() => expect(api.deleteInstagramSession).toHaveBeenCalledTimes(1));
    expect(await within(card()).findByText('Nicht eingerichtet')).toBeInTheDocument();
  });

  it.each([
    ['connected', 'Verbunden', null],
    ['checkpoint', 'Checkpoint', 'Bestätigung nötig'],
    ['expired', 'Abgelaufen', 'Session abgelaufen (HTTP 401)'],
    ['error', 'Fehler', 'Instagram drosselt'],
  ] as const)('zeigt den Status %s als "%s"', async (status, label, error) => {
    await open(overview('session', { dummySession: session({ status, error }) }));
    expect(within(card()).getByText(label)).toBeInTheDocument();
    if (error) expect(within(card()).getByText(error)).toBeInTheDocument();
    const halted = within(card()).queryByText(/Abruf ist angehalten/);
    if (status === 'checkpoint' || status === 'expired') expect(halted).toBeInTheDocument();
    else expect(halted).not.toBeInTheDocument();
  });

  it('bietet ohne Session weder Test noch Löschen noch Abruf an', async () => {
    await open(overview('session', { dummySession: NO_SESSION }));
    expect(within(card()).getByText('Nicht eingerichtet')).toBeInTheDocument();
    expect(within(card()).getByRole('button', { name: 'Verbindung testen' })).toBeDisabled();
    expect(within(card()).getByRole('button', { name: 'Session löschen' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Jetzt synchronisieren' })).toBeDisabled();
  });

  it('erklärt nach "Jetzt synchronisieren", warum nichts abgerufen wurde', async () => {
    const user = userEvent.setup();
    await open(overview('session', { dummySession: session({ status: 'expired', error: 'x' }) }));
    const skipped = { status: 'skipped' as const, skippedReason: 'session_unavailable', newStories: 0, expiredStories: 0 };
    vi.mocked(api.syncInstagramNow).mockResolvedValue({ channels: [{ channelId: 'ch-1', ...skipped }], synced: 0, failed: 0, skipped: 1 });
    await user.click(screen.getByRole('button', { name: 'Jetzt synchronisieren' }));
    await waitFor(() => expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('Session-Cookie')));
    expect(onNotice).not.toHaveBeenCalledWith(expect.any(String));
  });

  it('sperrt alle Aktionen, solange etwas läuft', async () => {
    await open(overview('session'), true);
    expect(within(card()).getByLabelText(/Session-Cookie/)).toBeDisabled();
    for (const name of ['Verbindung testen', 'Session löschen']) expect(within(card()).getByRole('button', { name })).toBeDisabled();
    expect(screen.getByRole('button', { name: META })).toBeDisabled();
  });

  it('lässt im Meta-Modus die OAuth-Steuerung unverändert', async () => {
    const user = userEvent.setup();
    await open(overview('meta'));
    expect(screen.getByRole('link', { name: 'Mit Instagram verbinden' })).toHaveAttribute(
      'href', '/api/admin/instagram/channels/ch-1/oauth/start',
    );
    expect(screen.getByRole('link', { name: 'Erneut verbinden' })).toBeInTheDocument();
    expect(screen.getByText('Läuft bald ab (3 Tage)')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Dummy-Account-Session' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Aktionen für @digital_hsbi' }));
    expect(await screen.findByText('Verbindung trennen')).toBeInTheDocument();
  });

  it('bietet im Meta-Modus ohne Meta-Konfiguration weder Verbinden noch Abruf an', async () => {
    await open(overview('meta', { metaConfigured: false }));
    expect(screen.queryByRole('link', { name: 'Mit Instagram verbinden' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Jetzt synchronisieren' })).toBeDisabled();
    expect(screen.getByText(/Einrichtung/)).toBeInTheDocument();
  });
});
