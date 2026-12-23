import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../src/api/client';
import type { Asset, Beitrag } from '@videowand/shared';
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
    deleteAsset: vi.fn(),
    uploadAssetWithTus: vi.fn(),
  };
});

const KEY = 'videowand.tutorial.v1';

function renderApp() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <App />
    </MemoryRouter>,
  );
}

function expectNoWrites() {
  expect(api.createBeitrag).not.toHaveBeenCalled();
  expect(api.updateBeitrag).not.toHaveBeenCalled();
  expect(api.einreichen).not.toHaveBeenCalled();
  expect(api.uploadAssetWithTus).not.toHaveBeenCalled();
}

describe('UploadPage tutorial', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.removeItem(KEY);
    vi.mocked(api.getPublicEinstellungen).mockResolvedValue({ bezelPx: 99, fps: 30 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts on first visit with the demo asset', async () => {
    renderApp();
    expect(await screen.findByRole('dialog', { name: /Medien hochladen/ })).toBeInTheDocument();
    expect(screen.getAllByText('beispiel-clip.mp4').length).toBeGreaterThan(0);
  });

  it('does not start when the flag is set', async () => {
    localStorage.setItem(KEY, 'done');
    renderApp();
    await waitFor(() => expect(api.getPublicEinstellungen).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('skip stores "skipped"', async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'Überspringen' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem(KEY)).toBe('skipped');
  });

  it('completes all steps, stores "done", removes demo and writes nothing', async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole('dialog');
    for (let i = 0; i < 4; i++) await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.click(screen.getByRole('button', { name: 'Fertig' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem(KEY)).toBe('done');
    expect(screen.queryByText('beispiel-clip.mp4')).not.toBeInTheDocument();
    expectNoWrites();
  });

  it('restores real form state after skipping a manually started tour', async () => {
    localStorage.setItem(KEY, 'done');
    const user = userEvent.setup();
    renderApp();
    await user.type(screen.getByLabelText(/Titel/i), 'Mein Titel');
    await user.click(screen.getByRole('button', { name: 'Tutorial starten' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText(/Titel/i)).toHaveValue('Beispiel Clip');
    await user.click(screen.getByRole('button', { name: 'Überspringen' }));
    expect(screen.getByLabelText(/Titel/i)).toHaveValue('Mein Titel');
    expectNoWrites();
  });

  it('keeps real asset, clip and selection untouched across a manually started tour', async () => {
    localStorage.setItem(KEY, 'done');
    const user = userEvent.setup();
    const asset: Asset = {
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
    const beitrag: Beitrag = {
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
    vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag, assets: [] });
    vi.mocked(api.uploadAssetWithTus).mockReturnValue({ promise: Promise.resolve(asset.id), abort: vi.fn() });
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag, assets: [asset] });
    renderApp();
    await user.upload(
      document.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['x'], 'plakat.png', { type: 'image/png' }),
    );
    await screen.findByRole('checkbox', { name: 'plakat.png auswählen' });
    await user.click(screen.getByRole('checkbox', { name: 'plakat.png auswählen' }));
    await user.click(screen.getByRole('button', { name: /Querformat über alle drei verteilen/i }));
    expect(screen.queryByText('Kein Clip ausgewählt')).not.toBeInTheDocument();
    // Erst den Autosave der echten Änderung abwarten, damit er nicht als Tour-Schreibzugriff zählt.
    await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 4000 });
    vi.mocked(api.updateBeitrag).mockClear();
    vi.mocked(api.createBeitrag).mockClear();
    vi.mocked(api.uploadAssetWithTus).mockClear();

    await user.click(screen.getByRole('button', { name: 'Tutorial starten' }));
    await screen.findByRole('dialog');
    expect(screen.queryByText('plakat.png')).not.toBeInTheDocument();
    expect(screen.getByText('Kein Clip ausgewählt')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Überspringen' }));

    expect(screen.getAllByText('plakat.png').length).toBeGreaterThan(0);
    expect(screen.queryByText('Kein Clip ausgewählt')).not.toBeInTheDocument();
    expectNoWrites();
  });

  it('starts after 1.5s when settings never resolve', async () => {
    vi.useFakeTimers();
    vi.mocked(api.getPublicEinstellungen).mockReturnValue(new Promise(() => {}));
    renderApp();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('skip still closes the tour when localStorage.setItem throws', async () => {
    const user = userEvent.setup();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    renderApp();
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'Überspringen' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
