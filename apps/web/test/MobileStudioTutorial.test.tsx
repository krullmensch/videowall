import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { Asset, Beitrag, BeitragDetailResponse, Clip } from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';
import { MOBILE_DRAFT_STORAGE_KEY } from '../src/hooks/useStudioController';
import { MOBILE_MEDIA_QUERY } from '../src/hooks/useIsMobile';
import { TUTORIAL_STORAGE_KEY } from '../src/tutorial/storage';
import { MOBILE_IMAGE_DURATION } from '../src/lib/timelineOps';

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

const originalMatchMedia: typeof window.matchMedia | undefined = window.matchMedia;

const SAMPLE_ASSET: Asset = {
  id: 'asset-1',
  beitragId: 'b-1',
  originalName: 'plakat.png',
  typ: 'bild',
  mimeType: 'image/png',
  breite: 1080,
  hoehe: 1920,
  groesseBytes: 123456,
  pfad: '/tmp/plakat.png',
  erstelltAm: '2026-12-09T10:00:00.000Z',
};

const SAMPLE_CLIP: Clip = {
  id: 'clip-1',
  assetId: SAMPLE_ASSET.id,
  bereich: 1,
  projektion: 'monitor',
  start: 0,
  dauer: MOBILE_IMAGE_DURATION,
  einpassung: 'füllen',
  versatz: { x: 0, y: 0 },
};

function makeDraft(overrides: Partial<Beitrag> = {}): Beitrag {
  return {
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
    ...overrides,
  };
}

const DRAFT_WITH_CLIP = makeDraft({
  timeline: { version: 1, clips: [SAMPLE_CLIP] },
  dauer: MOBILE_IMAGE_DURATION,
});

/**
 * `useIsMobile()` queries MOBILE_MEDIA_QUERY; `TutorialTour` queries `(min-width: 768px)` and
 * `(prefers-reduced-motion: reduce)`. Only the mobile query may match, otherwise the tour renders
 * in desktop mode (no `data-dock`).
 */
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

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <LocationProbe />
    </MemoryRouter>,
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function expectNoWrites() {
  expect(api.createBeitrag).not.toHaveBeenCalled();
  expect(api.updateBeitrag).not.toHaveBeenCalled();
  expect(api.einreichen).not.toHaveBeenCalled();
  expect(api.deleteAsset).not.toHaveBeenCalled();
  expect(api.uploadAssetWithTus).not.toHaveBeenCalled();
}

/** Both MobileTopBar and the tour card carry a "Weiter" button; scope clicks to the dialog. */
function dialogButton(name: string): HTMLElement {
  return within(screen.getByRole('dialog')).getByRole('button', { name });
}

function dialogHasButton(name: string): boolean {
  const dialog = screen.queryByRole('dialog');
  return dialog ? within(dialog).queryByRole('button', { name }) !== null : false;
}

beforeEach(() => {
  vi.clearAllMocks();
  installMobileMatchMedia();
  vi.mocked(api.getPublicEinstellungen).mockResolvedValue({
    bezelPx: 99,
    fps: 30,
  } as Awaited<ReturnType<typeof api.getPublicEinstellungen>>);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  restoreMatchMedia();
  cleanup();
});

describe('MobileStudio tutorial', () => {
  it('starts on first visit with the demo in docked mode and writes nothing', async () => {
    localStorage.removeItem(TUTORIAL_STORAGE_KEY);
    renderAt('/');

    const dialog = await screen.findByRole('dialog', { name: /Medien hochladen/ });
    expect(dialog).toBeInTheDocument();
    // Mobile docked mode: the card is pinned to the top or bottom edge.
    expect(['top', 'bottom']).toContain(dialog.getAttribute('data-dock'));
    expect(screen.getByText('Schritt 1 von 5')).toBeInTheDocument();
    expectNoWrites();
  });

  it('does not start when the flag is already set', async () => {
    localStorage.setItem(TUTORIAL_STORAGE_KEY, 'done');
    renderAt('/');

    await waitFor(() => expect(api.getPublicEinstellungen).toHaveBeenCalled());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Schritt 1 von 5')).not.toBeInTheDocument();
  });

  it('skip closes the tour and stores "skipped"', async () => {
    const user = userEvent.setup();
    localStorage.removeItem(TUTORIAL_STORAGE_KEY);
    renderAt('/');

    await screen.findByRole('dialog');
    await user.click(dialogButton('Überspringen'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem(TUTORIAL_STORAGE_KEY)).toBe('skipped');
  });

  it('walks through all 5 steps with the live demo, back navigation and a clean finish', async () => {
    const user = userEvent.setup();
    localStorage.removeItem(TUTORIAL_STORAGE_KEY);
    renderAt('/');

    const dialog = await screen.findByRole('dialog', { name: /Medien hochladen/ });
    // Step 1: empty studio, disabled submit CTA, monitor-1 focus badge.
    expect(dialog).toHaveAttribute('data-dock');
    expect(screen.getByText('Schritt 1 von 5')).toBeInTheDocument();
    expect(screen.getByText('0:00 / 0:00')).toBeInTheDocument();
    expect((document.querySelector('[data-tour="mobile-weiter"]') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByText('1/3')).toBeInTheDocument();

    // Step 2: demo wall clip on all monitors.
    await user.click(dialogButton('Weiter'));
    expect(await screen.findByText('Schritt 2 von 5')).toBeInTheDocument();
    expect(screen.getByText('Wand-Vorschau & Stege')).toBeInTheDocument();
    expect(screen.getByText('0:00 / 0:30')).toBeInTheDocument();
    // "Wand" appears in the focus badge (and the layout hint); the badge is the first one.
    expect(screen.getAllByText('Wand').length).toBeGreaterThan(0);
    expect(screen.getByText('Steg-Abstand aktiv')).toBeInTheDocument();
    expect((document.querySelector('[data-tour="mobile-weiter"]') as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(document.querySelector('[data-stage-mode="overview"]')).not.toBeNull();
    // Playback is still paused: the transport shows "Abspielen".
    expect(screen.getByRole('button', { name: 'Abspielen' })).toBeInTheDocument();

    // Step 3: the demo starts playing.
    await user.click(dialogButton('Weiter'));
    expect(await screen.findByText('Schritt 3 von 5')).toBeInTheDocument();
    expect(screen.getByText('Vorschau & Clips')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();

    // Back to Step 2 stops the demo…
    await user.click(dialogButton('Zurück'));
    expect(await screen.findByText('Schritt 2 von 5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abspielen' })).toBeInTheDocument();

    // …and Weiter resumes playback.
    await user.click(dialogButton('Weiter'));
    expect(await screen.findByText('Schritt 3 von 5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();

    // Step 4: playback continues, the edit sheet becomes available.
    await user.click(dialogButton('Weiter'));
    expect(await screen.findByText('Schritt 4 von 5')).toBeInTheDocument();
    expect(screen.getByText('Layout & Bearbeiten')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bearbeiten' })).toBeEnabled();

    // Step 5: last step – "Fertig" instead of "Weiter".
    await user.click(dialogButton('Weiter'));
    expect(await screen.findByText('Schritt 5 von 5')).toBeInTheDocument();
    expect(screen.getByText('Angaben & Einreichen')).toBeInTheDocument();
    expect(dialogHasButton('Fertig')).toBe(true);
    expect(dialogHasButton('Weiter')).toBe(false);

    // Finish: demo is removed, the flag is persisted, nothing was written to the server.
    await user.click(dialogButton('Fertig'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem(TUTORIAL_STORAGE_KEY)).toBe('done');
    expect(screen.getByText('0:00 / 0:00')).toBeInTheDocument();
    expect(screen.queryByText('Steg-Abstand aktiv')).not.toBeInTheDocument();
    expectNoWrites();
  });

  it('keeps the real draft and monitor focus untouched when a tour is started manually', async () => {
    const user = userEvent.setup();
    localStorage.setItem(TUTORIAL_STORAGE_KEY, 'done');
    localStorage.setItem(MOBILE_DRAFT_STORAGE_KEY, 'b-1');
    vi.mocked(api.getBeitrag).mockResolvedValue({
      beitrag: DRAFT_WITH_CLIP,
      assets: [SAMPLE_ASSET],
    } as BeitragDetailResponse);
    renderAt('/');

    // Draft loaded: Monitor 1 shows the plakat thumbnail.
    await screen.findByRole('button', { name: 'Medien' });
    await waitFor(() =>
      expect(document.querySelector('button[aria-label="Monitor 1"] img')).not.toBeNull(),
    );

    // Switch focus to Monitor 2.
    await user.click(screen.getByRole('button', { name: 'Monitor 2' }));
    expect(screen.getByRole('button', { name: 'Monitor 2' })).toHaveAttribute('aria-pressed', 'true');

    // Start the tour manually.
    vi.mocked(api.updateBeitrag).mockClear();
    await user.click(screen.getByRole('button', { name: 'Tutorial starten' }));
    await screen.findByRole('dialog', { name: /Medien hochladen/ });

    // Step 1: the demo replaces the display (empty wall, no plakat thumbnail).
    expect(screen.getByText('0:00 / 0:00')).toBeInTheDocument();
    expect(document.querySelector('button[aria-label="Monitor 1"] img')).toBeNull();

    // Step 2: the demo clip is visible.
    await user.click(dialogButton('Weiter'));
    expect(await screen.findByText('Schritt 2 von 5')).toBeInTheDocument();
    expect(screen.getByText('0:00 / 0:30')).toBeInTheDocument();

    // Skip: the real draft and the monitor-2 focus come back.
    await user.click(dialogButton('Überspringen'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(document.querySelector('button[aria-label="Monitor 1"] img')).not.toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'Monitor 2' })).toHaveAttribute('aria-pressed', 'true');
    expectNoWrites();
  });

  describe('draft loading gates the auto-start', () => {
    it('waits for the stored draft to load before starting', async () => {
      const detail = deferred<BeitragDetailResponse>();
      localStorage.removeItem(TUTORIAL_STORAGE_KEY);
      localStorage.setItem(MOBILE_DRAFT_STORAGE_KEY, 'b-1');
      vi.mocked(api.getBeitrag).mockReturnValue(detail.promise);
      renderAt('/');

      // While loading, the studio shows its loading state and no tour.
      await screen.findByText('Lade Entwurf…');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      await act(async () => {
        detail.resolve({ beitrag: makeDraft(), assets: [] } as BeitragDetailResponse);
      });
      expect(await screen.findByRole('dialog', { name: /Medien hochladen/ })).toBeInTheDocument();
      expect(screen.getByText('Schritt 1 von 5')).toBeInTheDocument();
    });

    it('does not auto-start when the draft fails to load', async () => {
      localStorage.removeItem(TUTORIAL_STORAGE_KEY);
      localStorage.setItem(MOBILE_DRAFT_STORAGE_KEY, 'b-1');
      vi.mocked(api.getBeitrag).mockRejectedValue(new Error('network down'));
      renderAt('/');

      expect(await screen.findByText('Entwurf konnte nicht geladen werden')).toBeInTheDocument();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('redirects to the status page for a non-draft contribution and never starts the tour', async () => {
      localStorage.removeItem(TUTORIAL_STORAGE_KEY);
      localStorage.setItem(MOBILE_DRAFT_STORAGE_KEY, 'b-1');
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: makeDraft({ status: 'eingereicht' }),
        assets: [],
      } as BeitragDetailResponse);
      renderAt('/');

      await waitFor(() =>
        expect(document.querySelector('[data-testid="location"]')).toHaveTextContent('/beitrag/b-1'),
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.queryByText('Schritt 1 von 5')).not.toBeInTheDocument();
    });
  });

  it('never starts or offers a tutorial on the status page', async () => {
    localStorage.removeItem(TUTORIAL_STORAGE_KEY);
    vi.mocked(api.getBeitrag).mockResolvedValue({
      beitrag: makeDraft(),
      assets: [SAMPLE_ASSET],
    } as BeitragDetailResponse);
    renderAt('/beitrag/b-1');

    await screen.findByRole('button', { name: 'Medien' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tutorial starten' })).not.toBeInTheDocument();
  });

  it('starts after 1.5s when the settings request never resolves', async () => {
    vi.useFakeTimers();
    localStorage.removeItem(TUTORIAL_STORAGE_KEY);
    vi.mocked(api.getPublicEinstellungen).mockReturnValue(new Promise(() => {}));
    renderAt('/');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('skip still closes the tour when localStorage.setItem throws', async () => {
    const user = userEvent.setup();
    localStorage.removeItem(TUTORIAL_STORAGE_KEY);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    renderAt('/');

    await screen.findByRole('dialog');
    await user.click(dialogButton('Überspringen'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the docked tour card and 44px touch buttons on landscape phones (>=768px width)', async () => {
    localStorage.removeItem(TUTORIAL_STORAGE_KEY);
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === MOBILE_MEDIA_QUERY || query.includes('min-width: 768px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    renderAt('/');

    const dialog = await screen.findByRole('dialog', { name: /Medien hochladen/ });
    expect(['top', 'bottom']).toContain(dialog.getAttribute('data-dock'));
    expect(dialogButton('Überspringen').className).toContain('min-h-[44px]');
    expect(dialogButton('Überspringen').className).toContain('touch-manipulation');
    expect(dialogButton('Weiter').className).toContain('min-h-[44px]');
    expect(dialogButton('Weiter').className).toContain('touch-manipulation');
  });

  it('defers auto-placement and server writes for uploads that finish mid-tour until the tour ends', async () => {
    const user = userEvent.setup();
    localStorage.setItem(TUTORIAL_STORAGE_KEY, 'done');
    const uploadDeferred = deferred<string>();
    const draft = makeDraft();
    vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag: draft, assets: [] } as BeitragDetailResponse);
    vi.mocked(api.uploadAssetWithTus).mockReturnValue({
      promise: uploadDeferred.promise,
      abort: vi.fn(),
    });
    vi.mocked(api.getBeitrag).mockResolvedValue({
      beitrag: draft,
      assets: [SAMPLE_ASSET],
    } as BeitragDetailResponse);
    vi.mocked(api.updateBeitrag).mockResolvedValue({
      beitrag: DRAFT_WITH_CLIP,
      assets: [SAMPLE_ASSET],
    } as BeitragDetailResponse);

    renderAt('/');
    await screen.findByRole('button', { name: 'Medien' });

    // Start upload in the Media sheet, then close it and open the tutorial before upload finishes.
    await user.click(screen.getByRole('button', { name: 'Medien' }));
    await screen.findByRole('dialog', { name: /Medium hinzufügen/ });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, new File(['jpegdata'], 'foto.jpg', { type: 'image/jpeg' }));
    await waitFor(() => expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: 'Schließen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    vi.mocked(api.updateBeitrag).mockClear();
    await user.click(screen.getByRole('button', { name: 'Tutorial starten' }));
    await screen.findByRole('dialog', { name: /Medien hochladen/ });

    // Resolve the upload while the tour is active: asset must not be placed or saved yet.
    await act(async () => {
      uploadDeferred.resolve(SAMPLE_ASSET.id);
    });
    await waitFor(() => expect(api.getBeitrag).toHaveBeenCalled());
    expect(api.updateBeitrag).not.toHaveBeenCalled();
    expect(document.querySelector('button[aria-label="Monitor 1"] img')).toBeNull();

    // Closing the tour places the pending asset cleanly (portrait: on 1·2·3).
    await user.click(dialogButton('Überspringen'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector('button[aria-label="Monitor 1"] img')).not.toBeNull();
    });
  });
});
