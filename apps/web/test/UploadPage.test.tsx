import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { Asset, Beitrag } from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';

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
    vi.mocked(api.getPublicEinstellungen).mockResolvedValue({ bezelPx: 99, fps: 30 });
  });

  it('validates missing title and submitter before calling einreichen', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Bitte gib einen Titel an.');
    expect(api.einreichen).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/Titel/i), 'Semesterfilm');
    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Bitte gib deinen Namen an.');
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

    await screen.findByText('plakat.png');
    await user.click(screen.getByRole('button', { name: /Querformat über alle drei verteilen/i }));
    await user.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));

    await waitFor(() => expect(api.einreichen).toHaveBeenCalledWith('b-1'));
    expect(await screen.findByText(/Privater Status-Link/i)).toBeInTheDocument();
    expect(screen.getByText(/\/beitrag\/b-1$/)).toBeInTheDocument();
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
    expect(await screen.findByText('plakat.png')).toBeInTheDocument();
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
    expect(await screen.findByText('plakat.png')).toBeInTheDocument();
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
});
