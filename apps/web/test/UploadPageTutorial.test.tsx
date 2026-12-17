import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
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
    expect(screen.getAllByText('werkschau-beispiel.mp4').length).toBeGreaterThan(0);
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
    expect(screen.queryByText('werkschau-beispiel.mp4')).not.toBeInTheDocument();
    expectNoWrites();
  });

  it('restores real form state after skipping a manually started tour', async () => {
    localStorage.setItem(KEY, 'done');
    const user = userEvent.setup();
    renderApp();
    await user.type(screen.getByLabelText(/Titel/i), 'Mein Titel');
    await user.click(screen.getByRole('button', { name: 'Tutorial starten' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText(/Titel/i)).toHaveValue('Werkschau Gestaltung');
    await user.click(screen.getByRole('button', { name: 'Überspringen' }));
    expect(screen.getByLabelText(/Titel/i)).toHaveValue('Mein Titel');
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
