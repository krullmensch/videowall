import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { AdminDashboardResponse, Beitrag } from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';
import { AdminCalendarView, buildMonthGrid } from '../src/components/admin/AdminCalendarView';
import { clearToasts } from '../src/components/ui/Toaster';
import { MOBILE_MEDIA_QUERY } from '../src/hooks/useIsMobile';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    adminMe: vi.fn(),
    getDashboard: vi.fn(),
    adminUpdateBeitrag: vi.fn(),
    getAssetPreviewStatus: vi.fn(),
  };
});

/** Wednesday, 30 December 2026, local noon. December 2026 starts on a Tuesday. */
const TODAY = new Date(2026, 11, 30, 12);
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

const ranged = makeBeitrag({ id: 'r', titel: 'Messewoche', abspielVon: '2026-12-10', abspielBis: '2026-12-12' });
const weekly = makeBeitrag({ id: 'w', titel: 'Montagsgruss', abspielWochentage: [1] });
const evergreen = makeBeitrag({ id: 'e', titel: 'Imagefilm' });
const parked = makeBeitrag({ id: 'p', titel: 'Geparkt' });

const cell = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return screen.getByRole('button', { name: new RegExp(`^${d}\\.${m}\\.${y},`) });
};
const details = () => screen.getByRole('region', { name: 'Tagesdetails' });

function renderCalendar(active: Beitrag[] = [ranged, evergreen], inactive: Beitrag[] = [weekly, parked]) {
  const onEditSchedule = vi.fn();
  render(
    <AdminCalendarView
      activeBeitraege={active}
      inactiveBeitraege={inactive}
      initialDate={TODAY}
      onEditSchedule={onEditSchedule}
    />,
  );
  return { onEditSchedule, user: userEvent.setup() };
}

describe('buildMonthGrid', () => {
  it('pads a month starting on Sunday to six Monday-first weeks', () => {
    const grid = buildMonthGrid(2026, 10);
    expect(grid).toHaveLength(42);
    expect(grid[0]).toEqual({ iso: '2026-10-26', day: 26, inCurrentMonth: false });
    expect(grid[6]).toEqual({ iso: '2026-11-01', day: 1, inCurrentMonth: true });
    expect(grid[41]!.iso).toBe('2026-12-06');
  });

  it('includes the leap day and always shows at least five weeks', () => {
    const leap = buildMonthGrid(2028, 1);
    expect(leap.find((c) => c.iso === '2028-02-29')).toMatchObject({ day: 29, inCurrentMonth: true });
    // February 2027 starts on a Monday and has exactly four weeks.
    expect(buildMonthGrid(2027, 1)).toHaveLength(35);
  });
});

describe('AdminCalendarView', () => {
  it('shows ranged and weekday-only posts on their days and hides evergreen ones by default', () => {
    renderCalendar();
    expect(screen.getByRole('checkbox', { name: 'Dauerläufer anzeigen' })).not.toBeChecked();
    expect(screen.getByText('Dezember 2026')).toBeInTheDocument();
    expect(within(cell('2026-12-10')).getByText('Messewoche')).toBeInTheDocument();
    expect(within(cell('2026-12-09')).queryByText('Messewoche')).not.toBeInTheDocument();
    expect(within(cell('2026-12-14')).getByText('Montagsgruss')).toBeInTheDocument();
    expect(within(cell('2026-12-15')).queryByText('Montagsgruss')).not.toBeInTheDocument();
    expect(screen.queryByText('Imagefilm')).not.toBeInTheDocument();
    expect(screen.queryByText('Geparkt')).not.toBeInTheDocument();
    expect(cell('2026-12-30')).toHaveAttribute('aria-current', 'date');
  });

  it('adds active evergreen posts when the toggle is on', async () => {
    const { user } = renderCalendar();
    await user.click(screen.getByRole('checkbox', { name: 'Dauerläufer anzeigen' }));
    expect(within(cell('2026-12-01')).getByText('Imagefilm')).toBeInTheDocument();
    expect(within(cell('2026-12-31')).getByText('Imagefilm')).toBeInTheDocument();
    expect(screen.queryByText('Geparkt')).not.toBeInTheDocument();
  });

  it('navigates between months and back to today', async () => {
    const { user } = renderCalendar();
    await user.click(screen.getByRole('button', { name: 'Nächster Monat' }));
    expect(screen.getByText('Januar 2027')).toBeInTheDocument();
    expect(within(cell('2027-01-04')).getByText('Montagsgruss')).toBeInTheDocument();
    expect(screen.queryByText('Messewoche')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Vorheriger Monat' }));
    await user.click(screen.getByRole('button', { name: 'Vorheriger Monat' }));
    expect(screen.getByText('November 2026')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Heute' }));
    expect(screen.getByText('Dezember 2026')).toBeInTheDocument();
    expect(cell('2026-12-30')).toHaveAttribute('aria-pressed', 'true');
  });

  it('lists a day with status and schedule and hands the post to the editor', async () => {
    const { user, onEditSchedule } = renderCalendar();
    await user.click(cell('2026-12-14'));
    const panel = details();
    expect(within(panel).getByText('Montagsgruss')).toBeInTheDocument();
    expect(within(panel).getByText('Inaktiv')).toBeInTheDocument();
    expect(within(panel).getByText('Wochentage: Mo')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: /Zeitraum bearbeiten/ }));
    expect(onEditSchedule).toHaveBeenCalledWith(weekly);

    await user.click(cell('2026-12-10'));
    expect(within(details()).getByText('Aktiv')).toBeInTheDocument();
    expect(within(details()).getByText('Abspielzeitraum: 10.12.2026 – 12.12.2026')).toBeInTheDocument();
  });

  it('collapses more than three posts into „+N weitere“ and lists all of them for the day', async () => {
    const many = ['Eins', 'Zwei', 'Drei', 'Vier', 'Fünf'].map((titel) =>
      makeBeitrag({ id: titel, titel, abspielVon: '2026-12-15', abspielBis: '2026-12-15' }),
    );
    const { user } = renderCalendar(many, []);
    const day = cell('2026-12-15');
    expect(within(day).getByText('Drei')).toBeInTheDocument();
    expect(within(day).queryByText('Vier')).not.toBeInTheDocument();
    expect(within(day).getByText('+2 weitere')).toBeInTheDocument();
    await user.click(day);
    expect(within(details()).getAllByRole('button', { name: /Zeitraum bearbeiten/ })).toHaveLength(5);
  });
});

describe('calendar in the admin', () => {
  const originalMatchMedia: typeof window.matchMedia | undefined = window.matchMedia;

  const dashboard: AdminDashboardResponse = {
    jetztLaeuft: { online: false, playerStatus: null, aktuellerBeitrag: null },
    eingang: [],
    queue: [
      { position: 0, beitrag: weekly },
      { position: 1, beitrag: evergreen },
    ],
    renderListe: [weekly, evergreen, ranged],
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

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(TODAY);
    vi.clearAllMocks();
    clearToasts();
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockResolvedValue(dashboard);
    vi.mocked(api.adminUpdateBeitrag).mockResolvedValue({ beitrag: weekly });
    vi.mocked(api.getAssetPreviewStatus).mockResolvedValue({ status: 'ready' });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalMatchMedia === undefined) delete (window as unknown as { matchMedia?: unknown }).matchMedia;
    else window.matchMedia = originalMatchMedia;
  });

  function renderAdmin() {
    return render(
      <MemoryRouter initialEntries={['/admin']}>
        <App />
      </MemoryRouter>,
    );
  }

  it('edits dates and weekdays from the desktop Kalender tab and reloads on entry', async () => {
    const user = userEvent.setup();
    renderAdmin();
    const nav = await screen.findByRole('navigation', { name: 'Verwaltungsbereiche' });
    const loads = vi.mocked(api.getDashboard).mock.calls.length;
    await user.click(within(nav).getByRole('button', { name: 'Kalender' }));
    await waitFor(() => expect(vi.mocked(api.getDashboard).mock.calls.length).toBeGreaterThan(loads));

    // Inactive posts with a schedule are listed too.
    expect(within(cell('2026-12-10')).getByText('Messewoche')).toBeInTheDocument();
    await user.click(cell('2026-12-28'));
    await user.click(within(details()).getByRole('button', { name: 'Zeitraum bearbeiten: Montagsgruss' }));
    const panel = details();
    expect(within(panel).getByRole('textbox', { name: 'Anfangsdatum' })).toBeInTheDocument();
    expect(within(panel).getByRole('textbox', { name: 'Enddatum' })).toBeInTheDocument();
    const days = within(panel).getByRole('group', { name: 'Wochentage' });
    await user.click(within(days).getByRole('button', { name: 'Mi' }));
    await user.click(within(panel).getByRole('button', { name: 'Speichern' }));
    expect(api.adminUpdateBeitrag).toHaveBeenCalledWith('w', {
      abspielVon: null,
      abspielBis: null,
      abspielWochentage: [1, 3],
    });
    await waitFor(() =>
      expect(within(details()).queryByRole('group', { name: 'Wochentage' })).not.toBeInTheDocument(),
    );
  });

  it('switches Beiträge between Liste and Kalender on mobile', async () => {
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
    const user = userEvent.setup();
    renderAdmin();
    const tabs = await screen.findByRole('navigation', { name: 'Admin-Bereiche' });
    await user.click(within(tabs).getByRole('button', { name: /Beiträge/ }));
    expect(screen.getByRole('button', { name: 'Liste' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Sortieren' }));
    expect(screen.queryByRole('button', { name: 'Kalender' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Abbrechen' }));

    await user.click(screen.getByRole('button', { name: 'Kalender' }));
    expect(screen.queryByRole('button', { name: 'Sortieren' })).not.toBeInTheDocument();
    await user.click(cell('2026-12-28'));
    await user.click(within(details()).getByRole('button', { name: 'Zeitraum bearbeiten: Montagsgruss' }));
    const sheet = await screen.findByRole('dialog', { name: 'Abspielzeitraum' });
    const days = within(sheet).getByRole('group', { name: 'Wochentage' });
    await user.click(within(days).getByRole('button', { name: 'Fr' }));
    await user.click(within(sheet).getByRole('button', { name: 'Speichern' }));
    expect(api.adminUpdateBeitrag).toHaveBeenCalledWith('w', {
      abspielVon: null,
      abspielBis: null,
      abspielWochentage: [1, 5],
    });
  });
});
