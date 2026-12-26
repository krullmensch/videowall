import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { INVALID_ABSPIELZEITRAUM_ERROR, type Asset, type Beitrag } from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';
import { FakeEventSource } from './fakeEventSource';
import { CONFLICT_MESSAGE } from '../src/components/TimelineEditor';
import { clearToasts } from '../src/components/ui/Toaster';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    getPublicEinstellungen: vi.fn(),
    createBeitrag: vi.fn(),
    getBeitrag: vi.fn(),
    updateBeitrag: vi.fn(),
    einreichen: vi.fn(),
    zurueckziehen: vi.fn(),
    deleteAsset: vi.fn(),
    uploadAssetWithTus: vi.fn(),
  };
});

const SAMPLE_ASSET: Asset = {
  id: 'asset-1',
  beitragId: 'b-1',
  originalName: 'plakat.png',
  typ: 'bild',
  mimeType: 'image/png',
  breite: 3438,
  hoehe: 1920,
  groesseBytes: 123456,
  pfad: '/tmp/plakat.png',
  erstelltAm: '2026-12-09T10:00:00.000Z',
};

const DRAFT_BEITRAG: Beitrag = {
  id: 'b-1',
  titel: '',
  einreicherName: '',
  status: 'entwurf',
  erstelltAm: '2026-12-09T10:00:00.000Z',
  aktualisiertAm: '2026-12-09T10:00:00.000Z',
  timeline: { version: 1, clips: [] },
  renderStatus: 'ausstehend',
  sofortRendern: false,
  dauer: 0,
};

describe('UploadPage & StatusPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearToasts();
    vi.mocked(api.getPublicEinstellungen).mockResolvedValue({ bezelPx: 99, fps: 30 });
  });

  it('keeps only a screen-reader heading in the sidebar and the submit button', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );
    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveClass('sr-only');
    expect(screen.queryByText(/Ordne Bilder und Videos/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Beitrag einreichen' })).toBeInTheDocument();
  });

  it('validates missing title and submitter before calling einreichen', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));
    // Beide Feldfehler stehen am Feld, das Banner nennt nur den fehlenden Clip.
    const alerts = () => screen.queryAllByRole('alert').map((el) => el.textContent);
    expect(alerts()).toEqual([
      'Bitte füge mindestens einen Clip in die Timeline ein.',
      'Bitte gib einen Titel an.',
      'Bitte gib deinen Namen an.',
    ]);
    expect(screen.getByLabelText(/Titel/i)).toHaveFocus();
    expect(api.einreichen).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/Titel/i), 'Semesterfilm');
    expect(alerts()).not.toContain('Bitte gib einen Titel an.');
    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));
    expect(alerts()).toEqual(['Bitte füge mindestens einen Clip in die Timeline ein.', 'Bitte gib deinen Namen an.']);
    expect(screen.getByLabelText(/Dein Name/i)).toHaveFocus();
    expect(api.einreichen).not.toHaveBeenCalled();
  });

  it('submits contribution with clip and shows private status link on /beitrag/:id', async () => {
    const user = userEvent.setup();
    const submittedBeitrag: Beitrag = {
      ...DRAFT_BEITRAG,
      titel: 'Semesterfilm',
      einreicherName: 'Mara Muster',
      status: 'eingereicht',
      dauer: 30,
      timeline: {
        version: 1,
        clips: [
          {
            id: 'c-1',
            assetId: SAMPLE_ASSET.id,
            bereich: 'alle',
            start: 0,
            dauer: 30,
            einpassung: 'füllen',
          },
        ],
      },
    };

    vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [] });
    vi.mocked(api.uploadAssetWithTus).mockReturnValue({
      promise: Promise.resolve(SAMPLE_ASSET.id),
      abort: vi.fn(),
    });
    vi.mocked(api.getBeitrag)
      .mockResolvedValueOnce({ beitrag: DRAFT_BEITRAG, assets: [SAMPLE_ASSET] })
      .mockResolvedValue({ beitrag: submittedBeitrag, assets: [SAMPLE_ASSET] });
    vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: submittedBeitrag, assets: [SAMPLE_ASSET] });
    vi.mocked(api.einreichen).mockResolvedValue({ beitrag: submittedBeitrag, assets: [SAMPLE_ASSET] });

    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText(/Titel/i), 'Semesterfilm');
    await user.type(screen.getByLabelText(/Dein Name/i), 'Mara Muster');

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['pngdata'], 'plakat.png', { type: 'image/png' });
    await user.upload(fileInput, file);

    await screen.findByRole('checkbox', { name: 'plakat.png auswählen' });
    await user.click(screen.getByRole('checkbox', { name: 'plakat.png auswählen' }));
    await user.click(screen.getByRole('button', { name: /Querformat über alle drei verteilen/i }));
    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));

    await waitFor(() => expect(api.einreichen).toHaveBeenCalledWith('b-1'));
    expect(await screen.findByText(/Privater Status-Link/i)).toBeInTheDocument();
    expect(screen.getByText(/\/beitrag\/b-1$/)).toBeInTheDocument();
  });

  it('löscht alle ausgewählten Clips und stellt sie mit einem Undo wieder her', async () => {
    const user = userEvent.setup();
    vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [] });
    vi.mocked(api.uploadAssetWithTus).mockReturnValue({ promise: Promise.resolve(SAMPLE_ASSET.id), abort: vi.fn() });
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [SAMPLE_ASSET] });

    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );
    await user.upload(
      document.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['pngdata'], 'plakat.png', { type: 'image/png' }),
    );
    await screen.findByRole('checkbox', { name: 'plakat.png auswählen' });
    await user.click(screen.getByRole('checkbox', { name: 'plakat.png auswählen' }));
    const clips = () => document.querySelectorAll('[data-clip-id]');
    // Der Upload in die leere Timeline legt das Plakat selbst auf die ganze Wand.
    await waitFor(() => expect(clips()).toHaveLength(1));
    for (const m of [1, 2, 3]) {
      await user.click(screen.getByRole('button', { name: `Clip zu „Monitor ${m}“ hinzufügen` }));
    }
    expect(clips()).toHaveLength(4);
    // Außerhalb des Zusammenführungsfensters der Undo-Historie.
    await new Promise((resolve) => setTimeout(resolve, 450));

    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(window, { key: 'a', metaKey: true });
    expect(screen.getByText('4 Clips ausgewählt')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Startzeit/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Clips entfernen' }));
    expect(clips()).toHaveLength(0);

    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(clips()).toHaveLength(4);
  });

  it('shows read-only notice and hides edit/withdraw buttons on StatusPage when approved', async () => {
    const approvedBeitrag: Beitrag = {
      ...DRAFT_BEITRAG,
      titel: 'Freigegebenes Werk',
      einreicherName: 'Timo Test',
      status: 'freigegeben',
      renderStatus: 'fertig',
      dauer: 30,
      timeline: {
        version: 1,
        clips: [
          {
            id: 'c-1',
            assetId: SAMPLE_ASSET.id,
            bereich: 'alle',
            start: 0,
            dauer: 30,
            einpassung: 'füllen',
          },
        ],
      },
    };
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: approvedBeitrag, assets: [SAMPLE_ASSET] });

    render(
      <MemoryRouter initialEntries={['/beitrag/b-1']}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText('Dieser Beitrag wurde bereits geprüft und kann nicht mehr geändert werden.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Änderungen speichern/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Beitrag zurückziehen/i })).not.toBeInTheDocument();
  });

  it('shows private status link in notice after saving a draft', async () => {
    const user = userEvent.setup();
    vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [] });
    vi.mocked(api.updateBeitrag).mockResolvedValue({
      beitrag: { ...DRAFT_BEITRAG, titel: 'Entwurfstest', einreicherName: 'Max' },
      assets: [],
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText(/Titel/i), 'Entwurfstest');
    await user.type(screen.getByLabelText(/Dein Name/i), 'Max');
    await user.click(screen.getByRole('button', { name: 'Entwurf speichern' }));

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Entwurf gespeichert.');
    expect(status).toHaveTextContent('/beitrag/b-1');
    expect(screen.getByRole('link', { name: /\/beitrag\/b-1$/ })).toHaveAttribute('href', '/beitrag/b-1');
  });

  it('uploads files dropped anywhere on UploadPage (including on the canvas)', async () => {
    vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [] });
    vi.mocked(api.uploadAssetWithTus).mockReturnValue({
      promise: Promise.resolve(SAMPLE_ASSET.id),
      abort: vi.fn(),
    });
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [SAMPLE_ASSET] });

    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    fireEvent.dragEnter(window, { dataTransfer: { types: ['Files'], files: [] } });
    expect(screen.getByTestId('page-drop-overlay')).toBeInTheDocument();

    const file = new File(['pngdata'], 'plakat.png', { type: 'image/png' });
    const canvas = screen.getByRole('img', { name: /Vorschau der Videowand/i });
    fireEvent.drop(canvas, { dataTransfer: { types: ['Files'], files: [file] } });

    expect(screen.queryByTestId('page-drop-overlay')).not.toBeInTheDocument();
    await waitFor(() => expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(1));
    expect(api.uploadAssetWithTus).toHaveBeenCalledWith(expect.objectContaining({ beitragId: 'b-1', file }));
    expect(await screen.findByRole('checkbox', { name: 'plakat.png auswählen' })).toBeInTheDocument();
  });

  it('does not double-upload when dropping directly on the local MediaLibrary dropzone', async () => {
    vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [] });
    vi.mocked(api.uploadAssetWithTus).mockReturnValue({
      promise: Promise.resolve(SAMPLE_ASSET.id),
      abort: vi.fn(),
    });
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [SAMPLE_ASSET] });

    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    const dropzone = screen.getByText(/überall auf der Seite ablegen/i).closest('div')!;
    const file = new File(['pngdata'], 'plakat.png', { type: 'image/png' });
    fireEvent.drop(dropzone, { dataTransfer: { types: ['Files'], files: [file] } });

    await waitFor(() => expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('checkbox', { name: 'plakat.png auswählen' })).toBeInTheDocument();
  });

  it('does not trigger page drop overlay for internal asset drags', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    fireEvent.dragEnter(window, { dataTransfer: { types: ['application/x-videowand-asset'] } });
    expect(screen.queryByTestId('page-drop-overlay')).not.toBeInTheDocument();
  });

  it('ignores external file drops on read-only StatusPage', async () => {
    const approvedBeitrag: Beitrag = {
      ...DRAFT_BEITRAG,
      titel: 'Freigegebenes Werk',
      einreicherName: 'Timo Test',
      status: 'freigegeben',
      renderStatus: 'fertig',
      dauer: 30,
      timeline: { version: 1, clips: [] },
    };
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: approvedBeitrag, assets: [SAMPLE_ASSET] });

    render(
      <MemoryRouter initialEntries={['/beitrag/b-1']}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText('Dieser Beitrag wurde bereits geprüft und kann nicht mehr geändert werden.'),
    ).toBeInTheDocument();

    const file = new File(['pngdata'], 'plakat.png', { type: 'image/png' });
    fireEvent.dragEnter(window, { dataTransfer: { types: ['Files'], files: [] } });
    expect(screen.queryByTestId('page-drop-overlay')).not.toBeInTheDocument();

    fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: [file] } });
    expect(api.uploadAssetWithTus).not.toHaveBeenCalled();
  });

  it('shows Beitrag details, Abspielzeitraum, Ausgewähltes Medium and Vorlagen together without tabs', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Titel/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Dein Name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Kontakt/i)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Abspielzeitraum (optional)' })).toBeInTheDocument();
    expect(screen.getByLabelText('Anfangsdatum')).toBeInTheDocument();
    expect(screen.getByLabelText('Enddatum')).toBeInTheDocument();
    expect(screen.getByText('Ausgewähltes Medium')).toBeInTheDocument();
    expect(screen.getByText('Kein Clip ausgewählt')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Vorlagen' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Querformat über alle drei verteilen/i })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /Drei Hochformate nebeneinander/i })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Layout-Vorlagen' })).not.toBeInTheDocument();
  });

  it('sends Abspielzeitraum with updateBeitrag when saving a draft', async () => {
    const user = userEvent.setup();
    vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [] });
    vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [] });

    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText(/Titel/i), 'Zeitraumtest');
    await user.type(screen.getByLabelText(/Dein Name/i), 'Max');
    await user.type(screen.getByLabelText('Anfangsdatum'), '15.01.2027');
    await user.type(screen.getByLabelText('Enddatum'), '31.01.2027');
    await user.click(screen.getByRole('button', { name: 'Entwurf speichern' }));

    await waitFor(() =>
      expect(api.updateBeitrag).toHaveBeenCalledWith(
        'b-1',
        expect.objectContaining({ abspielVon: '2027-01-15', abspielBis: '2027-01-31' }),
      ),
    );
  });

  it('prevents submitting a draft when the end date lies before the start date', async () => {
    const user = userEvent.setup();
    const draftWithClip: Beitrag = {
      ...DRAFT_BEITRAG,
      titel: 'Entwurf',
      einreicherName: 'Mara',
      dauer: 30,
      timeline: {
        version: 1,
        clips: [{ id: 'c-1', assetId: SAMPLE_ASSET.id, bereich: 'alle', start: 0, dauer: 30, einpassung: 'füllen' }],
      },
    };
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: draftWithClip, assets: [SAMPLE_ASSET] });

    render(
      <MemoryRouter initialEntries={['/beitrag/b-1']}>
        <App />
      </MemoryRouter>,
    );

    const von = await screen.findByLabelText('Anfangsdatum');
    await user.type(von, '20.01.2027');
    await user.type(screen.getByLabelText('Enddatum'), '10.01.2027');
    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));

    expect(await screen.findByText(INVALID_ABSPIELZEITRAUM_ERROR)).toBeInTheDocument();
    expect(api.updateBeitrag).not.toHaveBeenCalled();
    expect(api.einreichen).not.toHaveBeenCalled();
  });

  it('renders the editable workbench with unified sidebar for a draft on StatusPage', async () => {
    vi.mocked(api.getBeitrag).mockResolvedValue({
      beitrag: { ...DRAFT_BEITRAG, titel: 'Mein Entwurf', abspielVon: '2027-02-01' },
      assets: [SAMPLE_ASSET],
    });

    render(
      <MemoryRouter initialEntries={['/beitrag/b-1']}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('track-1')).toBeInTheDocument();
    expect(screen.queryByTestId('submitted-status-view')).not.toBeInTheDocument();
    expect(screen.getByText(/überall auf der Seite ablegen/i)).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Titel/i)).toHaveValue('Mein Entwurf');
    expect(screen.getByLabelText('Anfangsdatum')).toHaveValue('01.02.2027');
    expect(screen.getByText('Ausgewähltes Medium')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Querformat über alle drei verteilen/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Änderungen speichern' })).toBeInTheDocument();
  });

  it.each([
    ['eingereicht', 'Dein Beitrag wurde eingereicht und wartet auf Freigabe.'],
    ['freigegeben', 'Dieser Beitrag wurde bereits geprüft und kann nicht mehr geändert werden.'],
  ] as const)('shows only preview and status for a %s contribution', async (status, text) => {
    const beitrag: Beitrag = {
      ...DRAFT_BEITRAG,
      titel: 'Fertiges Werk',
      einreicherName: 'Timo Test',
      status,
      renderStatus: 'fertig',
      dauer: 30,
      abspielVon: '2027-01-15',
      abspielBis: '2027-01-31',
      timeline: {
        version: 1,
        clips: [{ id: 'c-1', assetId: SAMPLE_ASSET.id, bereich: 'alle', start: 0, dauer: 30, einpassung: 'füllen' }],
      },
    };
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag, assets: [SAMPLE_ASSET] });

    render(
      <MemoryRouter initialEntries={['/beitrag/b-1']}>
        <App />
      </MemoryRouter>,
    );

    const view = await screen.findByTestId('submitted-status-view');
    const card = screen.getByTestId('submitted-status-card');
    expect(view).toContainElement(card);
    expect(view.querySelector('canvas')).not.toBeNull();
    // Die Leinwand misst sich an ihrer Höhe; ohne feste Höhe fällt sie ab md auf 0 zusammen.
    expect(view.querySelector('canvas')!.closest('[class*="md:h-["]')).not.toBeNull();
    expect(card).toHaveTextContent(text);
    expect(card).toHaveTextContent('Fertiges Werk');
    expect(card).toHaveTextContent('Von Timo Test · 30.0 s');
    expect(card).toHaveTextContent('Abspielzeitraum: 15.01.2027 – 31.01.2027');
    expect(screen.getByText(/Privater Status-Link/i)).toBeInTheDocument();

    expect(screen.queryByTestId('track-1')).not.toBeInTheDocument();
    expect(screen.queryByText(/überall auf der Seite ablegen/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Ausgewähltes Medium')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Änderungen speichern/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Beitrag einreichen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Weitere Aktionen' }) !== null).toBe(status === 'eingereicht');
  });

  it.each([
    ['abgelehnt', 'Kein HSBI-Bezug', true],
    ['abgelehnt', undefined, false],
    ['eingereicht', 'Kein HSBI-Bezug', false],
  ] as const)('shows the rejection reason only on rejected contributions (%s, %s)', async (status, ablehnungsgrund, shown) => {
    vi.mocked(api.getBeitrag).mockResolvedValue({
      beitrag: { ...DRAFT_BEITRAG, titel: 'Werk', status, ablehnungsgrund },
      assets: [],
    });
    render(
      <MemoryRouter initialEntries={['/beitrag/b-1']}>
        <App />
      </MemoryRouter>,
    );

    await screen.findByTestId('submitted-status-card');
    if (shown) expect(screen.getByTestId('rejection-reason')).toHaveTextContent('Begründung: Kein HSBI-Bezug');
    else expect(screen.queryByTestId('rejection-reason')).not.toBeInTheDocument();
  });

  it('falls back to a placeholder when no preview is available', async () => {
    vi.mocked(api.getBeitrag).mockResolvedValue({
      beitrag: { ...DRAFT_BEITRAG, titel: 'Abgelehnt', status: 'abgelehnt' },
      assets: [],
    });

    render(
      <MemoryRouter initialEntries={['/beitrag/b-1']}>
        <App />
      </MemoryRouter>,
    );

    const card = await screen.findByTestId('submitted-status-card');
    expect(screen.getByText('Vorschau nicht verfügbar')).toBeInTheDocument();
    expect(card).toHaveTextContent('Dieser Beitrag wurde abgelehnt.');
  });

  it('updates the status page on server events and keeps polling while the review is pending', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.useFakeTimers();
    const pending: Beitrag = { ...DRAFT_BEITRAG, titel: 'Wartet', einreicherName: 'Mara', status: 'eingereicht' };
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: pending, assets: [] });
    try {
      const view = render(
        <MemoryRouter initialEntries={['/beitrag/b-1']}>
          <App />
        </MemoryRouter>,
      );
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(api.getBeitrag).toHaveBeenCalledTimes(1);
      const source = FakeEventSource.for('/api/beitraege/b-1/events');

      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(api.getBeitrag).toHaveBeenCalledTimes(2);

      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: { ...pending, status: 'abgelehnt' }, assets: [] });
      await act(async () => source.update({ beitragId: 'b-1' }));
      expect(screen.getAllByText('Abgelehnt').length).toBeGreaterThan(0);

      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(api.getBeitrag).toHaveBeenCalledTimes(3);
      view.unmount();
      expect(source.closed).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('reconnects after a fatal stream close, catches up and keeps polling while disconnected', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.useFakeTimers();
    const pending: Beitrag = { ...DRAFT_BEITRAG, titel: 'Wartet', einreicherName: 'Mara', status: 'eingereicht' };
    vi.mocked(api.getBeitrag).mockClear();
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: pending, assets: [] });
    try {
      const view = render(
        <MemoryRouter initialEntries={['/beitrag/b-1']}>
          <App />
        </MemoryRouter>,
      );
      await act(() => vi.advanceTimersByTimeAsync(0));
      act(() => FakeEventSource.for('/api/beitraege/b-1/events').failFatally());
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      vi.mocked(api.getBeitrag).mockClear();
      const next = FakeEventSource.for('/api/beitraege/b-1/events');
      await act(async () => next.open());
      expect(api.getBeitrag).toHaveBeenCalledTimes(1);

      act(() => next.fail());
      await act(() => vi.advanceTimersByTimeAsync(11 * 60_000));
      vi.mocked(api.getBeitrag).mockClear();
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(api.getBeitrag).toHaveBeenCalledTimes(2);
      view.unmount();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('UploadPage Desktop: Entwurf, Autosave und Uploads', () => {
  const KEY = 'videowand.mobileDraftId.v1';
  const CLIP_DRAFT: Beitrag = {
    ...DRAFT_BEITRAG,
    titel: 'Gespeichert',
    einreicherName: 'Mara',
    dauer: 30,
    timeline: {
      version: 1,
      clips: [{ id: 'c-1', assetId: SAMPLE_ASSET.id, bereich: 'alle', start: 0, dauer: 30, einpassung: 'füllen' }],
    },
  };
  const detail = { beitrag: CLIP_DRAFT, assets: [SAMPLE_ASSET] };
  const slow = { timeout: 4000 };

  beforeEach(() => {
    vi.clearAllMocks();
    clearToasts();
    vi.mocked(api.getPublicEinstellungen).mockResolvedValue({ bezelPx: 99, fps: 30 });
    vi.mocked(api.getBeitrag).mockResolvedValue(detail);
    vi.mocked(api.updateBeitrag).mockResolvedValue(detail);
  });

  const renderPage = () =>
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );
  const renderRecovered = async () => {
    localStorage.setItem(KEY, 'b-1');
    renderPage();
    await waitFor(() => expect(screen.getByLabelText(/Titel/i)).toHaveValue('Gespeichert'));
  };
  const unloadPrevented = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const upload = async (user: ReturnType<typeof userEvent.setup>, file: File) =>
    user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file);

  it('stellt den Entwurf wieder her, zeigt den Autosave-Status und warnt nur bei offenen Änderungen', async () => {
    const user = userEvent.setup();
    await renderRecovered();
    expect(api.getBeitrag).toHaveBeenCalledWith('b-1');
    expect(screen.getByRole('checkbox', { name: 'plakat.png auswählen' })).not.toBeChecked();
    expect(unloadPrevented()).toBe(false);

    await user.type(screen.getByLabelText(/Titel/i), '!');
    expect(screen.getByText('Speichert…')).toBeInTheDocument();
    expect(unloadPrevented()).toBe(true);
    expect(await screen.findByText('Gespeichert', {}, slow)).toBeInTheDocument();
    expect(api.updateBeitrag).toHaveBeenCalledWith('b-1', expect.objectContaining({ titel: 'Gespeichert!' }));
    expect(unloadPrevented()).toBe(false);
  });

  it('bietet bei einem Speicherfehler einen erneuten Versuch an', async () => {
    const user = userEvent.setup();
    vi.mocked(api.updateBeitrag).mockRejectedValueOnce(new api.ApiError(500, 'kaputt'));
    await renderRecovered();
    await user.type(screen.getByLabelText(/Titel/i), '!');
    await user.click(await screen.findByRole('button', { name: 'Speicherfehler · Erneut' }, slow));
    expect(await screen.findByText('Gespeichert')).toBeInTheDocument();
    expect(api.updateBeitrag).toHaveBeenCalledTimes(2);
  });

  it('wiederholt einen mit 409 abgelehnten Autosave nicht von selbst', async () => {
    const user = userEvent.setup();
    vi.mocked(api.updateBeitrag).mockRejectedValue(new api.ApiError(409, 'Beitrag kann nicht mehr bearbeitet werden.'));
    await renderRecovered();
    await user.type(screen.getByLabelText(/Titel/i), '!');

    const retry = await screen.findByRole('button', { name: 'Speicherfehler · Erneut' }, slow);
    expect(retry).toHaveAttribute('title', 'Beitrag kann nicht mehr bearbeitet werden.');
    // Länger als zwei Debounce-Fenster.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 2600)));
    expect(api.updateBeitrag).toHaveBeenCalledTimes(1);
  });

  it('zeigt Ladefehler mit erneutem Laden und Neustart', async () => {
    const user = userEvent.setup();
    localStorage.setItem(KEY, 'b-1');
    vi.mocked(api.getBeitrag).mockRejectedValue(new api.ApiError(500, 'Serverfehler.'));
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Erneut laden' }));
    await waitFor(() => expect(api.getBeitrag).toHaveBeenCalledTimes(2));
    await user.click(await screen.findByRole('button', { name: 'Neuen Entwurf starten' }));
    expect(screen.getByLabelText(/Titel/i)).toHaveValue('');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('verwirft den Entwurf erst nach Bestätigung', async () => {
    const user = userEvent.setup();
    vi.mocked(api.zurueckziehen).mockResolvedValue({ ok: true });
    await renderRecovered();
    await user.click(screen.getByRole('button', { name: 'Entwurf verwerfen' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(api.zurueckziehen).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Verwerfen' }));

    await waitFor(() => expect(screen.getByLabelText(/Titel/i)).toHaveValue(''));
    expect(api.zurueckziehen).toHaveBeenCalledWith('b-1', 'entwurf');
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Entwurf verwerfen' })).not.toBeInTheDocument();
  });

  it('setzt auch lokal zurück, wenn der Beitrag inzwischen eingereicht wurde (409)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.zurueckziehen).mockRejectedValue(new api.ApiError(409, 'Beitrag wurde bereits eingereicht.'));
    await renderRecovered();
    await user.click(screen.getByRole('button', { name: 'Entwurf verwerfen' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Verwerfen' }));

    await waitFor(() => expect(screen.getByLabelText(/Titel/i)).toHaveValue(''));
    expect(api.zurueckziehen).toHaveBeenCalledWith('b-1', 'entwurf');
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('zeigt nach fehlgeschlagenem „Entwurf speichern“ den Fehler statt dauerhaft „Speichert…“', async () => {
    const user = userEvent.setup();
    vi.mocked(api.updateBeitrag).mockRejectedValueOnce(new api.ApiError(500, 'kaputt'));
    await renderRecovered();
    await user.type(screen.getByLabelText(/Titel/i), '!');
    await user.click(screen.getByRole('button', { name: 'Entwurf speichern' }));

    const retry = await screen.findByRole('button', { name: 'Speicherfehler · Erneut' });
    expect(screen.queryByText('Speichert…')).not.toBeInTheDocument();
    await user.click(retry);
    expect(await screen.findByText('Gespeichert')).toBeInTheDocument();
    expect(api.updateBeitrag).toHaveBeenCalledTimes(2);
  });

  it('zeigt den Autosave-Status auch auf der Statusseite und öffnet Datenschutz in neuem Tab', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/beitrag/b-1']}>
        <App />
      </MemoryRouter>,
    );
    await user.type(await screen.findByLabelText(/Titel/i), '!');
    expect(screen.getByText('Speichert…')).toBeInTheDocument();
    expect(await screen.findByText('Gespeichert', {}, slow)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Datenschutz' })).toHaveAttribute('target', '_blank');
  });

  it('wartet beim Einreichen auf den laufenden Autosave', async () => {
    const user = userEvent.setup();
    let finishSave: () => void = () => {};
    vi.mocked(api.updateBeitrag).mockImplementationOnce(
      () => new Promise((resolve) => (finishSave = () => resolve(detail))),
    );
    vi.mocked(api.einreichen).mockResolvedValue({ ...detail, beitrag: { ...CLIP_DRAFT, status: 'eingereicht' } });
    await renderRecovered();
    await user.type(screen.getByLabelText(/Titel/i), '!');
    await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalledTimes(1), slow);

    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));
    expect(api.einreichen).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await act(async () => finishSave());
    await waitFor(() => expect(api.einreichen).toHaveBeenCalledWith('b-1'));
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('sperrt das Einreichen während eines Uploads und kann abbrechen und wiederholen', async () => {
    const user = userEvent.setup();
    const abort = vi.fn();
    vi.mocked(api.uploadAssetWithTus)
      .mockReturnValueOnce({ promise: new Promise(() => {}), abort })
      .mockReturnValue({ promise: Promise.resolve(SAMPLE_ASSET.id), abort: vi.fn() });
    await renderRecovered();
    await upload(user, new File(['x'], 'neu.png', { type: 'image/png' }));

    expect(await screen.findByRole('progressbar', { name: 'Upload-Fortschritt für neu.png' })).toBeInTheDocument();
    expect(unloadPrevented()).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Bitte warte, bis alle Uploads abgeschlossen sind.');
    expect(api.einreichen).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Upload „neu.png“ abbrechen' }));
    expect(abort).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('Bitte warte, bis alle Uploads abgeschlossen sind.')).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Erneut versuchen' }));
    await waitFor(() => expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('neu.png')).not.toBeInTheDocument());
  });

  it('meldet einen fehlenden Titel nur am Feld, nicht im Banner', async () => {
    const user = userEvent.setup();
    await renderRecovered();
    await user.clear(screen.getByLabelText(/Titel/i));
    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));
    expect(screen.getByRole('alert')).toHaveAttribute('id', 'titel-error');
    await user.type(screen.getByLabelText(/Titel/i), 'Neu');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('meldet auch einen Titel, der beim Warten auf den Autosave gelöscht wurde, nur am Feld', async () => {
    const user = userEvent.setup();
    let finishSave: () => void = () => {};
    vi.mocked(api.updateBeitrag).mockImplementationOnce(
      () => new Promise((resolve) => (finishSave = () => resolve(detail))),
    );
    await renderRecovered();
    await user.type(screen.getByLabelText(/Titel/i), '!');
    await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalledTimes(1), slow);
    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));
    await user.clear(screen.getByLabelText(/Titel/i));
    await act(async () => finishSave());

    expect(await screen.findByRole('alert')).toHaveAttribute('id', 'titel-error');
    expect(api.einreichen).not.toHaveBeenCalled();
  });

  it('nimmt die Meldung zum fehlenden Clip zurück, sobald einer da ist, und zeigt sie nicht von selbst wieder', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getBeitrag).mockResolvedValue({
      beitrag: { ...CLIP_DRAFT, timeline: { version: 1, clips: [] } },
      assets: [SAMPLE_ASSET],
    });
    await renderRecovered();
    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Bitte füge mindestens einen Clip in die Timeline ein.');

    await user.click(screen.getByRole('button', { name: 'plakat.png auf die Wand legen' }));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(document.querySelectorAll('[data-clip-id]')).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['Beitrag einreichen', 'Entwurf speichern'])(
    'nimmt die Meldung zum Abspielzeitraum nach „%s“ zurück, sobald er stimmt',
    async (button) => {
      const user = userEvent.setup();
      await renderRecovered();
      await user.type(screen.getByLabelText('Anfangsdatum'), '20.01.2027');
      await user.type(screen.getByLabelText('Enddatum'), '10.01.2027');
      await user.click(screen.getByRole('button', { name: button }));
      expect(screen.getByText(INVALID_ABSPIELZEITRAUM_ERROR)).toBeInTheDocument();

      await user.clear(screen.getByLabelText('Enddatum'));
      await user.type(screen.getByLabelText('Enddatum'), '30.01.2027');
      await user.tab();
      expect(screen.queryByText(INVALID_ABSPIELZEITRAUM_ERROR)).toBeNull();
    },
  );

  it('zeigt Serverfehler beim Einreichen im Banner', async () => {
    const user = userEvent.setup();
    vi.mocked(api.einreichen).mockRejectedValue(new api.ApiError(500, 'Server kaputt.'));
    await renderRecovered();
    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server kaputt.');
  });

  describe('Synchron-Gruppe', () => {
    const syncClip = (bereich: 1 | 2 | 3) =>
      ({ id: `s-${bereich}`, assetId: SAMPLE_ASSET.id, bereich, start: 0, dauer: 12, einpassung: 'füllen' }) as const;
    const labels = () =>
      Array.from(document.querySelectorAll('[data-clip-id]'), (el) => el.getAttribute('aria-label') ?? '');
    const setDauer = (value: string) => {
      const input = screen.getByLabelText('Dauer (Sekunden)');
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);
    };
    const renderGroup = async (extra: Beitrag['timeline']['clips'] = []) => {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: { ...CLIP_DRAFT, timeline: { version: 1, clips: [syncClip(1), syncClip(2), syncClip(3), ...extra] } },
        assets: [SAMPLE_ASSET],
      });
      await renderRecovered();
      fireEvent.click(document.querySelector('[data-clip-id="s-1"]')!);
    };

    it('ändert die Dauer eines Clips für alle drei Monitore', async () => {
      await renderGroup();
      setDauer('16');
      expect(labels().filter((l) => l.includes('0.0–16.0 s'))).toHaveLength(3);
    });

    it('ändert nichts, wenn die Gruppe auf einem anderen Monitor anstößt', async () => {
      await renderGroup([{ ...syncClip(2), id: 'danach', start: 14 }]);
      setDauer('16');
      expect(labels().filter((l) => l.includes('0.0–12.0 s'))).toHaveLength(3);
      expect(screen.getByText(CONFLICT_MESSAGE)).toBeInTheDocument();
    });

    it('setzt die Dauer der ausgewählten Gruppe gemeinsam', async () => {
      await renderGroup();
      fireEvent.click(document.querySelector('[data-clip-id="s-2"]')!, { shiftKey: true });
      fireEvent.click(document.querySelector('[data-clip-id="s-3"]')!, { shiftKey: true });
      expect(screen.getByText('3 Clips ausgewählt')).toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Monitor der Clips' })).toBeNull();
      setDauer('20');
      expect(labels().filter((l) => l.includes('0.0–20.0 s'))).toHaveLength(3);
    });

    it('legt mehrere ausgewählte Clips über den Inspektor auf einen anderen Monitor', async () => {
      await renderGroup([
        { ...syncClip(1), id: 'x', start: 20 },
        { ...syncClip(1), id: 'y', start: 40 },
      ]);
      fireEvent.click(document.querySelector('[data-clip-id="x"]')!);
      fireEvent.click(document.querySelector('[data-clip-id="y"]')!, { shiftKey: true });
      const picker = screen.getByRole('group', { name: 'Monitor der Clips' });
      fireEvent.click(within(picker).getByRole('button', { name: '3' }));
      expect(labels().filter((l) => l.includes('Monitor 3'))).toHaveLength(3);
    });
  });

  it('lehnt HEIC ohne Upload und ohne Wiederholen ab', async () => {
    // Der Dateidialog lässt über „Alle Dateien“ (und Drag & Drop) auch nicht gelistete Typen durch.
    const user = userEvent.setup({ applyAccept: false });
    await renderRecovered();
    await upload(user, new File(['x'], 'foto.heic', { type: 'image/heic' }));

    expect(screen.getAllByText(/HEIC-Fotos werden nicht direkt unterstützt/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).not.toBeInTheDocument();
    expect(api.uploadAssetWithTus).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Eintrag „foto.heic“ schließen' }));
    expect(screen.queryByText('foto.heic')).not.toBeInTheDocument();
  });
});

describe('Studio-Seitenleiste und Fußzeile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearToasts();
    localStorage.setItem('videowand.tutorial.v1', 'done');
    vi.mocked(api.getPublicEinstellungen).mockResolvedValue({ bezelPx: 99, fps: 30 });
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [SAMPLE_ASSET] });
  });

  const renderAt = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );

  it.each(['/', '/beitrag/b-1'])('zeigt auf %s die Vorlagen vor dem Medium, Ton-Hinweis und Admin-Link unten', async (path) => {
    renderAt(path);
    const templates = await screen.findByRole('group', { name: 'Vorlagen' });
    const inspector = screen.getByText('Ausgewähltes Medium');
    expect(templates.compareDocumentPosition(inspector) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Hinweis: Die Videowand spielt keinen Ton ab.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Admin' })).toHaveAttribute('href', '/admin');
  });

  it('löscht ein Medium erst nach Rückfrage', async () => {
    const user = userEvent.setup();
    vi.mocked(api.deleteAsset).mockResolvedValue(undefined as never);
    vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [] });
    renderAt('/beitrag/b-1');

    await user.click(await screen.findByRole('button', { name: 'plakat.png löschen' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Medium löschen?');
    expect(dialog).toHaveTextContent('Clips mit diesem Medium werden aus der Timeline entfernt.');
    await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.deleteAsset).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'plakat.png löschen' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(api.deleteAsset).toHaveBeenCalled());
  });

  it('nennt Formate und Größe ohne Canva-Hinweis und nimmt nur unterstützte Bildtypen an', async () => {
    renderAt('/beitrag/b-1');
    expect(
      await screen.findByText(
        'JPG, PNG, GIF oder MP4, MOV · max. 4 GB · Kein Ton auf der Wand',
      ),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/canva/i);
    expect(screen.getByLabelText('Dateien hochladen')).toHaveAttribute(
      'accept',
      'image/jpeg,image/png,image/webp,image/gif,video/*',
    );
  });
});

describe('Desktop: Upload legt Medien selbst in die leere Timeline', () => {
  const medium = (id: string, breite: number, hoehe: number): Asset => ({
    ...SAMPLE_ASSET,
    id,
    originalName: `${id}.png`,
    breite,
    hoehe,
  });
  const clipAttr = (name: string) =>
    Array.from(document.querySelectorAll('[data-clip-id]'), (el) => el.getAttribute(name));
  const areas = () => clipAttr('data-bereich');

  beforeEach(() => {
    vi.clearAllMocks();
    clearToasts();
    localStorage.clear();
    localStorage.setItem('videowand.tutorial.v1', 'done');
    vi.mocked(api.getPublicEinstellungen).mockResolvedValue({ bezelPx: 99, fps: 30 });
    vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [] });
    vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [] });
  });

  async function setup(assets: Asset[], { path = '/', beitrag = DRAFT_BEITRAG } = {}) {
    const user = userEvent.setup();
    for (const a of assets) {
      vi.mocked(api.uploadAssetWithTus).mockReturnValueOnce({ promise: Promise.resolve(a.id), abort: vi.fn() });
    }
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag, assets });
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByLabelText('Dateien hochladen');
    return user;
  }
  const upload = (user: ReturnType<typeof userEvent.setup>, assets: Asset[]) =>
    user.upload(
      screen.getByLabelText('Dateien hochladen'),
      assets.map((a) => new File(['x'], a.originalName, { type: 'image/png' })),
    );

  it('legt ein Querformat auf die ganze Wand und meldet es', async () => {
    const assets = [medium('quer', 1920, 1080)];
    const user = await setup(assets);
    await upload(user, assets);

    await waitFor(() => expect(areas()).toEqual(['alle']));
    expect(clipAttr('aria-pressed')).toEqual(['true']);
    expect(screen.getByText('Foto auf Ganze Wand platziert')).toBeInTheDocument();
  });

  it('legt ein einzelnes Hochformat synchron auf 1·2·3, „Nur Monitor 1“ nimmt das zurück', async () => {
    const assets = [medium('hoch', 1080, 1920)];
    const user = await setup(assets);
    await upload(user, assets);

    await waitFor(() => expect(areas()).toEqual(['1', '2', '3']));
    expect(screen.getByText('Hochformat synchron auf allen 3 Monitoren platziert')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Nur Monitor 1' }));
    expect(areas()).toEqual(['1']);
    expect(clipAttr('aria-pressed')).toEqual(['true']);
  });

  it('stellt drei zusammen hochgeladene Hochformate nebeneinander', async () => {
    const assets = [medium('h1', 1080, 1920), medium('h2', 1080, 1920), medium('h3', 1080, 1920)];
    const user = await setup(assets);
    await upload(user, assets);

    await waitFor(() => expect(areas()).toEqual(['1', '2', '3']));
    expect(clipAttr('aria-label').map((l) => l!.split(',')[0])).toEqual(['h1.png', 'h2.png', 'h3.png']);
    expect(clipAttr('aria-label').every((l) => l!.includes(' 0.0–'))).toBe(true);
    expect(clipAttr('aria-pressed')).toEqual(['true', 'true', 'true']);
    expect(screen.getByText('3 Medien platziert')).toBeInTheDocument();
  });

  it('hängt das zweite Video an das inzwischen gekürzte erste an und lässt die Auswahl stehen', async () => {
    const video = (id: string, dauer: number): Asset => ({
      ...medium(id, 1920, 1080),
      originalName: `${id}.mp4`,
      typ: 'video',
      mimeType: 'video/mp4',
      dauer,
    });
    const assets = [video('v1', 120), video('v2', 30)];
    const user = await setup(assets);
    let finish: (id: string) => void = () => undefined;
    vi.mocked(api.uploadAssetWithTus)
      .mockReset()
      .mockReturnValueOnce({ promise: Promise.resolve('v1'), abort: vi.fn() })
      .mockReturnValueOnce({ promise: new Promise<string>((resolve) => (finish = resolve)), abort: vi.fn() });
    await user.upload(
      screen.getByLabelText('Dateien hochladen'),
      assets.map((a) => new File(['x'], a.originalName, { type: 'video/mp4' })),
    );
    await waitFor(() => expect(areas()).toEqual(['alle']));

    fireEvent.change(screen.getByLabelText('Dauer (Sekunden)'), { target: { value: '45' } });
    fireEvent.blur(screen.getByLabelText('Dauer (Sekunden)'));
    await act(async () => finish('v2'));

    await waitFor(() => expect(areas()).toEqual(['alle', 'alle']));
    expect(clipAttr('aria-label')[1]).toContain('45.0–75.0 s');
    expect(clipAttr('aria-pressed')).toEqual(['true', 'false']);
    expect(screen.queryByText(/Clips ausgewählt/)).toBeNull();
  });

  it('lässt eine nicht leere Timeline beim Upload in Ruhe', async () => {
    const assets = [medium('quer', 1920, 1080)];
    const beitrag: Beitrag = {
      ...DRAFT_BEITRAG,
      timeline: {
        version: 1,
        clips: [{ id: 'c-1', assetId: 'quer', bereich: 2, start: 0, dauer: 10, einpassung: 'füllen' }],
      },
    };
    const user = await setup(assets, { path: '/beitrag/b-1', beitrag });
    await upload(user, assets);

    await waitFor(() => expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull());
    expect(areas()).toEqual(['2']);
    expect(screen.queryByText(/platziert/)).toBeNull();
  });

  it('platziert nicht mehr, wenn während des Uploads von Hand eingefügt wurde', async () => {
    const assets = [medium('da', 1920, 1080)];
    localStorage.setItem('videowand.mobileDraftId.v1', 'b-1');
    const user = await setup(assets);
    let finish: (id: string) => void = () => undefined;
    vi.mocked(api.uploadAssetWithTus).mockReset().mockReturnValue({
      promise: new Promise<string>((resolve) => (finish = resolve)),
      abort: vi.fn(),
    });
    await upload(user, [medium('neu', 1920, 1080)]);
    await user.click(await screen.findByRole('button', { name: 'da.png auf die Wand legen' }));
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: DRAFT_BEITRAG, assets: [...assets, medium('neu', 1920, 1080)] });
    await act(async () => finish('neu'));

    await screen.findByText('neu.png');
    expect(areas()).toEqual(['alle']);
    expect(screen.queryByText(/platziert/)).toBeNull();
  });

  it.each([
    ['UploadPage', '/'],
    ['StatusPage-Entwurf', '/beitrag/b-1'],
  ])('meldet auf der %s ein Enddatum in der Vergangenheit', async (_name, path) => {
    const user = await setup([], { path });
    await user.type(screen.getByLabelText('Enddatum'), '01.01.2020');
    expect(
      screen.getByText('Das Enddatum liegt in der Vergangenheit – der Beitrag würde nie abgespielt.'),
    ).toBeInTheDocument();
  });
});
