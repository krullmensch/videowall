import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type { AdminDashboardResponse, Beitrag } from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';
import { WeekdayPicker } from '../src/components/admin/WeekdayPicker';
import { clearToasts } from '../src/components/ui/Toaster';
import { MOBILE_MEDIA_QUERY } from '../src/hooks/useIsMobile';
import { abspielBadgeText, abspielInactiveHint, abspielStatus, deriveDashboardView } from '../src/lib/adminFormat';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    adminMe: vi.fn(),
    getDashboard: vi.fn(),
    freigeben: vi.fn(),
    adminUpdateBeitrag: vi.fn(),
    getAssetPreviewStatus: vi.fn(),
  };
});

/** Wednesday, 30 December 2026, local noon. */
const WEDNESDAY = new Date(2026, 11, 30, 12);
const STAMP = '2026-12-09T10:00:00.000Z';

function makeBeitrag(overrides: Partial<Beitrag>): Beitrag {
  return {
    id: 'id-1',
    titel: 'Beitrag',
    einreicherName: 'Person',
    status: 'freigegeben',
    erstelltAm: STAMP,
    aktualisiertAm: STAMP,
    timeline: { version: 1, clips: [] },
    renderStatus: 'fertig',
    sofortRendern: false,
    dauer: 30,
    ...overrides,
  };
}

const paused = makeBeitrag({ id: 'b-pause', titel: 'Montagsbeitrag', abspielWochentage: [1, 5] });
const running = makeBeitrag({ id: 'b-run', titel: 'Dauerbrenner' });
const inbox = makeBeitrag({ id: 'b-in', titel: 'Neuer Entwurf', status: 'eingereicht', renderStatus: 'ausstehend' });

const DASHBOARD: AdminDashboardResponse = {
  jetztLaeuft: {
    online: true,
    playerStatus: {
      currentBeitragId: 'b-run',
      positionSeconds: 5,
      ndiActive: true,
      diskUsedBytes: 1,
      diskFreeBytes: 1,
      hasPreviewImage: false,
      positionAgeMs: 0,
      liveVideoVersion: null,
      simulation: false,
      updatedAt: WEDNESDAY.toISOString(),
    },
    aktuellerBeitrag: running,
  },
  eingang: [{ beitrag: inbox, assets: [] }],
  queue: [
    { position: 0, beitrag: running },
    { position: 1, beitrag: paused },
  ],
  renderListe: [running, paused],
  archivierte: [],
  abgelehnte: [],
  einstellungen: {
    bezelPx: 99,
    fps: 30,
    notfallBeitragId: null,
    renderFensterAktiv: false,
    renderFensterStart: '23:00',
    renderFensterEnde: '05:00',
    archivZiel: '/Volumes/Archiv',
    drehungProMonitor: ['cw', 'cw', 'cw'],
    laufzeitbalken: true,
  },
  speicher: { serverBytes: 1, macUsedBytes: null, macFreeBytes: null },
};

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

function renderAdmin() {
  return render(
    <MemoryRouter initialEntries={['/admin']}>
      <App />
    </MemoryRouter>,
  );
}

const weekdayGroup = (scope: HTMLElement) => within(scope).getByRole('group', { name: 'Wochentage' });
const day = (scope: HTMLElement, name: string) => within(weekdayGroup(scope)).getByRole('button', { name });

describe('WeekdayPicker', () => {
  function Harness({ onChange }: { onChange: (next: number[] | null) => void }) {
    const [value, setValue] = useState<number[] | null>(null);
    return (
      <WeekdayPicker
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
    );
  }

  it('toggles seven weekday chips and offers presets', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { container } = render(<Harness onChange={onChange} />);
    for (const name of ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']) {
      expect(day(container, name)).toHaveAttribute('aria-pressed', 'false');
    }
    await user.click(day(container, 'Mi'));
    await user.click(day(container, 'Mo'));
    expect(onChange).toHaveBeenLastCalledWith([1, 3]);
    expect(day(container, 'Mo')).toHaveAttribute('aria-pressed', 'true');

    for (const name of ['Di', 'Do', 'Fr', 'Sa', 'So']) await user.click(day(container, name));
    expect(onChange).toHaveBeenLastCalledWith(null);

    await user.click(screen.getByRole('button', { name: 'Mo–Fr' }));
    expect(onChange).toHaveBeenLastCalledWith([1, 2, 3, 4, 5]);
    await user.click(screen.getByRole('button', { name: 'Jeden Tag' }));
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(screen.getByRole('button', { name: 'Jeden Tag' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('emits null when the last weekday is switched off', async () => {
    const onChange = vi.fn();
    const { container } = render(<WeekdayPicker value={[2]} onChange={onChange} />);
    await userEvent.setup().click(day(container, 'Di'));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('disables every button', () => {
    render(<WeekdayPicker value={null} onChange={() => {}} disabled />);
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled();
  });
});

describe('weekday pause status', () => {
  const now = WEDNESDAY.getTime();

  it('reports paused inside the range, but planned or expired outside it', () => {
    expect(abspielStatus({ abspielWochentage: [1, 5] }, now)).toBe('pausiert_wochentag');
    expect(abspielStatus({ abspielVon: '2026-12-01', abspielBis: '2027-01-31', abspielWochentage: [1] }, now)).toBe(
      'pausiert_wochentag',
    );
    expect(abspielStatus({ abspielVon: '2027-01-01', abspielWochentage: [1] }, now)).toBe('geplant');
    expect(abspielStatus({ abspielBis: '2026-12-01', abspielWochentage: [1] }, now)).toBe('abgelaufen');
    expect(abspielStatus({ abspielWochentage: [3] }, now)).toBe('aktiv');
  });

  it('names the weekdays in badge and play-now hint', () => {
    const b = { abspielWochentage: [1, 5] };
    expect(abspielBadgeText(b, 'pausiert_wochentag')).toBe('Heute pausiert (Mo, Fr)');
    expect(abspielInactiveHint(b, 'pausiert_wochentag', now)).toBe(
      'Heute pausiert: läuft nur Mo, Fr. Nächster Termin: 01.01.2027.',
    );
    expect(abspielInactiveHint({ ...b, abspielBis: '2026-12-31' }, 'pausiert_wochentag', now)).toBe(
      'Heute pausiert: läuft nur Mo, Fr.',
    );
    expect(abspielInactiveHint({ abspielBis: '2026-12-01' }, 'abgelaufen', now)).toBe(
      'Beitrag liegt außerhalb seines Abspielzeitraums.',
    );
  });

  it('keeps paused contributions out of the playable list and the ETAs', () => {
    const view = deriveDashboardView(DASHBOARD, now);
    expect(view.abspielStatusById.get('b-pause')).toBe('pausiert_wochentag');
    expect(view.playableItems.map((q) => q.beitrag.id)).toEqual(['b-run']);
    expect(view.etaById.has('b-pause')).toBe(false);
  });
});

describe('weekday editing in the admin', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(WEDNESDAY);
    vi.clearAllMocks();
    clearToasts();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue(DASHBOARD);
    vi.mocked(api.freigeben).mockResolvedValue({});
    vi.mocked(api.adminUpdateBeitrag).mockResolvedValue({ beitrag: paused });
    vi.mocked(api.getAssetPreviewStatus).mockResolvedValue({ status: 'ready' });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalMatchMedia === undefined) delete (window as unknown as { matchMedia?: unknown }).matchMedia;
    else window.matchMedia = originalMatchMedia;
  });

  const rowOf = (titel: string) => screen.getByRole('button', { name: `${titel} verschieben` }).closest('li')!;

  it('shows the pause badge, weekday summary and a hint on the disabled play button (desktop)', async () => {
    renderAdmin();
    await screen.findByRole('button', { name: 'Montagsbeitrag verschieben' });
    const row = rowOf('Montagsbeitrag');
    expect(within(row).getByText('Heute pausiert (Mo, Fr)')).toBeInTheDocument();
    expect(within(row).getByText('Wochentage: Mo, Fr')).toBeInTheDocument();
    const play = within(row).getByRole('button', { name: 'Jetzt abspielen' });
    expect(play).toBeDisabled();
    expect(play).toHaveAttribute('title', expect.stringContaining('läuft nur Mo, Fr'));
  });

  it('seeds the desktop schedule editor and saves changed weekdays', async () => {
    const user = userEvent.setup();
    renderAdmin();
    await user.click(await screen.findByRole('button', { name: 'Abspielzeitraum für Montagsbeitrag bearbeiten' }));
    const row = rowOf('Montagsbeitrag');
    expect(day(row, 'Mo')).toHaveAttribute('aria-pressed', 'true');
    await user.click(day(row, 'Mi'));
    await user.click(within(row).getByRole('button', { name: 'Speichern' }));
    expect(api.adminUpdateBeitrag).toHaveBeenCalledWith('b-pause', {
      abspielVon: null,
      abspielBis: null,
      abspielWochentage: [1, 3, 5],
    });
  });

  it('keeps a weekday-only inbox draft and approves with it (desktop)', async () => {
    const user = userEvent.setup();
    renderAdmin();
    const article = (await screen.findByRole('heading', { name: 'Neuer Entwurf' })).closest('article')!;
    await user.click(day(article, 'Di'));
    expect(day(article, 'Di')).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(article).getByRole('button', { name: 'Freigeben inkl. Zeitraum' }));
    expect(api.freigeben).toHaveBeenCalledWith('b-in', {
      expectedUpdatedAt: STAMP,
      abspielVon: null,
      abspielBis: null,
      abspielWochentage: [2],
    });
  });

  it('saves inbox weekdays without approving (desktop)', async () => {
    const user = userEvent.setup();
    renderAdmin();
    const article = (await screen.findByRole('heading', { name: 'Neuer Entwurf' })).closest('article')!;
    await user.click(day(article, 'Do'));
    await user.click(within(article).getByRole('button', { name: 'Zeitraum speichern' }));
    expect(api.adminUpdateBeitrag).toHaveBeenCalledWith('b-in', {
      abspielVon: null,
      abspielBis: null,
      abspielWochentage: [4],
    });
  });

  it('edits weekdays in the mobile schedule sheet', async () => {
    installMobileMatchMedia();
    const user = userEvent.setup();
    renderAdmin();
    const tabs = await screen.findByRole('navigation', { name: 'Admin-Bereiche' });
    await user.click(within(tabs).getByRole('button', { name: /Beiträge/ }));
    expect(screen.getByText('Heute pausiert (Mo, Fr)')).toBeInTheDocument();
    expect(screen.getByText('Wochentage: Mo, Fr')).toBeInTheDocument();
    const card = screen.getByRole('button', { name: 'Aktionen für Montagsbeitrag' }).closest('li')!;
    const play = within(card).getByRole('button', { name: 'Jetzt abspielen' });
    expect(play).toBeDisabled();
    expect(play).toHaveAttribute('title', expect.stringContaining('läuft nur Mo, Fr'));
    await user.click(screen.getByRole('button', { name: 'Aktionen für Montagsbeitrag' }));
    await user.click(await screen.findByRole('button', { name: 'Abspielzeitraum ändern' }));
    const sheet = await screen.findByRole('dialog', { name: 'Abspielzeitraum' });
    expect(day(sheet, 'Fr')).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(sheet).getByRole('button', { name: 'Jeden Tag' }));
    await user.click(within(sheet).getByRole('button', { name: 'Speichern' }));
    expect(api.adminUpdateBeitrag).toHaveBeenCalledWith('b-pause', {
      abspielVon: null,
      abspielBis: null,
      abspielWochentage: null,
    });
  });

  it('keeps weekdays saved from the mobile inbox sheet', async () => {
    installMobileMatchMedia();
    const user = userEvent.setup();
    renderAdmin();
    await user.click(await screen.findByRole('button', { name: /Neuer Entwurf/ }));
    await user.click(await screen.findByRole('button', { name: 'Zeitraum ändern' }));
    const sheet = await screen.findByRole('dialog', { name: 'Abspielzeitraum' });
    await user.click(day(sheet, 'Sa'));
    await user.click(within(sheet).getByRole('button', { name: 'Speichern' }));
    expect(api.adminUpdateBeitrag).toHaveBeenCalledWith('b-in', {
      abspielVon: null,
      abspielBis: null,
      abspielWochentage: [6],
    });
    await waitFor(() => expect(screen.getByText('Wochentage: Sa')).toBeInTheDocument());
  });
});
