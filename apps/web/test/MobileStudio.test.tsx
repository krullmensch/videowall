import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type {
  Asset,
  Beitrag,
  BeitragDetailResponse,
  Clip,
  Timeline,
  UpdateBeitragRequest,
} from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';
import { HEIC_ERROR_MESSAGE } from '../src/hooks/useUploadQueue';
import { MOBILE_DRAFT_STORAGE_KEY } from '../src/hooks/useStudioController';
import { MobileLayoutSheet } from '../src/components/mobile/MobileLayoutSheet';
import { DEFAULT_MOBILE_IMAGE_DURATION, createEmptyScene } from '../src/lib/mobileScenes';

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
  dauer: DEFAULT_MOBILE_IMAGE_DURATION,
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
  dauer: DEFAULT_MOBILE_IMAGE_DURATION,
});

function installMobileMatchMedia() {
  window.matchMedia = vi.fn((query: string) => ({
    matches: true,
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

async function flushWithFakeTimers() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function openMediaSheet() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Medien' }));
  return screen.findByRole('dialog', { name: /Medium für Monitor 1/ });
}

function getFileInput(): HTMLInputElement {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement | null;
  if (!input) throw new Error('file input not found');
  return input;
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
  localStorage.clear();
  restoreMatchMedia();
  cleanup();
});

describe('MobileStudio', () => {
  it('renders the mobile studio at / without desktop header or tutorial, with monitor strip and dock', async () => {
    // Prove the desktop tutorial does not auto-start when the seen flag is missing.
    localStorage.removeItem('videowand.tutorial.v1');

    renderAt('/');

    await waitFor(() => expect(document.querySelector('header')).toBeNull());
    expect(screen.getByRole('button', { name: 'Weiter' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Monitor 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Monitor 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Monitor 3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Gesamt|Ganze Wand/ })).toHaveTextContent('Gesamt');
    expect(screen.getByRole('button', { name: 'Medien' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Layout/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bearbeiten' })).toBeInTheDocument();

    await waitFor(() => expect(api.getPublicEinstellungen).toHaveBeenCalled());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Schritt 1 von 5')).not.toBeInTheDocument();
  });

  it('uploads a JPEG from the media sheet and assigns a valid Monitor 1 clip', async () => {
    vi.mocked(api.createBeitrag).mockResolvedValue({
      beitrag: makeDraft(),
      assets: [],
    } as BeitragDetailResponse);
    vi.mocked(api.uploadAssetWithTus).mockReturnValue({
      promise: Promise.resolve(SAMPLE_ASSET.id),
      abort: vi.fn(),
    });
    vi.mocked(api.getBeitrag).mockResolvedValue({
      beitrag: makeDraft(),
      assets: [SAMPLE_ASSET],
    } as BeitragDetailResponse);
    vi.mocked(api.updateBeitrag).mockResolvedValue({
      beitrag: DRAFT_WITH_CLIP,
      assets: [SAMPLE_ASSET],
    } as BeitragDetailResponse);

    const user = userEvent.setup();
    renderAt('/');

    await openMediaSheet();
    const file = new File(['jpegdata'], 'foto.jpg', { type: 'image/jpeg' });
    await user.upload(getFileInput(), file);

    await waitFor(() =>
      expect(api.uploadAssetWithTus).toHaveBeenCalledWith(
        expect.objectContaining({ beitragId: 'b-1', file }),
      ),
    );

    // The uploaded asset appears in the media sheet and gets placed on Monitor 1.
    expect(
      await screen.findByRole('button', { name: 'Foto „plakat.png“ platzieren' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector('button[aria-label="Monitor 1"] img')).not.toBeNull();
    });

    // Autosave (debounced) PATCHes the new timeline with a monitor clip.
    await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 3000 });
    const body = vi.mocked(api.updateBeitrag).mock.calls[0]![1] as UpdateBeitragRequest;
    expect(body.timeline?.clips).toHaveLength(1);
    expect(body.timeline?.clips[0]).toMatchObject({
      assetId: SAMPLE_ASSET.id,
      bereich: 1,
      projektion: 'monitor',
      dauer: DEFAULT_MOBILE_IMAGE_DURATION,
    });
  });

  it('rejects HEIC files with the German error message and never calls uploadAssetWithTus', async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderAt('/');

    await openMediaSheet();
    const heic = new File(['heicdata'], 'IMG_0001.heic', { type: 'image/heic' });
    await user.upload(getFileInput(), heic);

    expect(await screen.findByText(HEIC_ERROR_MESSAGE)).toBeInTheDocument();
    expect(api.uploadAssetWithTus).not.toHaveBeenCalled();
    expect(api.createBeitrag).not.toHaveBeenCalled();
  });

  describe('deleting an asset used in the timeline', () => {
    async function confirmDeleteAsset() {
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await openMediaSheet();
      await userEvent.setup().click(
        screen.getByRole('button', { name: '„plakat.png“ löschen' }),
      );
      await screen.findByRole('alertdialog');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Löschen' }));
    }

    it('PATCHes the pruned timeline before DELETE', async () => {
      const update = deferred<BeitragDetailResponse>();
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: DRAFT_WITH_CLIP,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockReturnValue(update.promise);
      vi.mocked(api.deleteAsset).mockResolvedValue({ ok: true });

      await confirmDeleteAsset();

      await waitFor(() =>
        expect(api.updateBeitrag).toHaveBeenCalledWith('b-1', {
          timeline: { version: 1, clips: [] },
        }),
      );
      expect(api.deleteAsset).not.toHaveBeenCalled();

      await act(async () => {
        update.resolve({
          beitrag: makeDraft({ timeline: { version: 1, clips: [] } }),
          assets: [SAMPLE_ASSET],
        } as BeitragDetailResponse);
      });

      await waitFor(() => expect(api.deleteAsset).toHaveBeenCalledWith('b-1', SAMPLE_ASSET.id));
      expect(vi.mocked(api.deleteAsset).mock.invocationCallOrder[0]!).toBeGreaterThan(
        vi.mocked(api.updateBeitrag).mock.invocationCallOrder[0]!,
      );
      await waitFor(() => {
        expect(
          screen.queryByRole('button', { name: 'Foto „plakat.png“ platzieren' }),
        ).not.toBeInTheDocument();
        expect(document.querySelector('button[aria-label="Monitor 1"] img')).toBeNull();
      });
    });

    it('rolls back local scenes and assets when updateBeitrag fails', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: DRAFT_WITH_CLIP,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockRejectedValue(new Error('PATCH failed'));
      vi.mocked(api.deleteAsset).mockResolvedValue({ ok: true });

      await confirmDeleteAsset();

      await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled());
      expect(api.deleteAsset).not.toHaveBeenCalled();

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: 'Foto „plakat.png“ platzieren' }),
        ).toBeInTheDocument();
        expect(document.querySelector('button[aria-label="Monitor 1"] img')).not.toBeNull();
      });
    });

    it('rolls back local scenes and assets when deleteAsset fails', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: DRAFT_WITH_CLIP,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockResolvedValue({
        beitrag: makeDraft({ timeline: { version: 1, clips: [] } }),
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);
      vi.mocked(api.deleteAsset).mockRejectedValue(new Error('DELETE failed'));

      await confirmDeleteAsset();

      await waitFor(() => expect(api.deleteAsset).toHaveBeenCalledWith('b-1', SAMPLE_ASSET.id));

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: 'Foto „plakat.png“ platzieren' }),
        ).toBeInTheDocument();
        expect(document.querySelector('button[aria-label="Monitor 1"] img')).not.toBeNull();
      });
    });
  });

  it('serializes autosave so rapid edits are not overwritten when an earlier PATCH resolves late', async () => {
    vi.useFakeTimers();

    const pending: Array<{
      body: UpdateBeitragRequest;
      resolve: (value: BeitragDetailResponse) => void;
    }> = [];
    vi.mocked(api.getBeitrag).mockResolvedValue({
      beitrag: DRAFT_WITH_CLIP,
      assets: [SAMPLE_ASSET],
    } as BeitragDetailResponse);
    vi.mocked(api.updateBeitrag).mockImplementation((_id, body) => {
      const d = deferred<BeitragDetailResponse>();
      pending.push({ body: body as UpdateBeitragRequest, resolve: d.resolve });
      return d.promise;
    });

    renderAt('/beitrag/b-1');
    await flushWithFakeTimers();

    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    const titleInput = screen.getByLabelText('Titel *') as HTMLInputElement;

    // First edit triggers the debounced autosave.
    fireEvent.change(titleInput, { target: { value: 'Erster Titel' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(pending).toHaveLength(1);
    expect(pending[0]!.body.titel).toBe('Erster Titel');

    // Rapider second edit while the first PATCH is still in flight: no concurrent request.
    fireEvent.change(titleInput, { target: { value: 'Zweiter Titel' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(pending).toHaveLength(1);

    // Third edit lands before the first response arrives.
    fireEvent.change(titleInput, { target: { value: 'Dritter Titel' } });
    expect(titleInput.value).toBe('Dritter Titel');

    // Resolve the stale first PATCH late: it must not overwrite the newer local edit.
    await act(async () => {
      pending[0]!.resolve({
        beitrag: DRAFT_WITH_CLIP,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(pending).toHaveLength(2);
    expect(pending[1]!.body.titel).toBe('Dritter Titel');
    expect(titleInput.value).toBe('Dritter Titel');
    expect(screen.queryByText('Gespeichert')).not.toBeInTheDocument();

    await act(async () => {
      pending[1]!.resolve({
        beitrag: { ...DRAFT_WITH_CLIP, titel: 'Dritter Titel' },
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(pending).toHaveLength(2);
    expect(titleInput.value).toBe('Dritter Titel');
    expect(screen.getByText('Gespeichert')).toBeInTheDocument();
  });

  it('submits from the Weiter sheet: PATCH timeline, einreichen, then navigates to /beitrag/:id', async () => {
    localStorage.setItem(MOBILE_DRAFT_STORAGE_KEY, 'b-1');
    const submitted = makeDraft({
      titel: 'Mein Titel',
      einreicherName: 'Mara Muster',
      status: 'eingereicht',
      dauer: DEFAULT_MOBILE_IMAGE_DURATION,
      timeline: { version: 1, clips: [SAMPLE_CLIP] },
    });
    const update = deferred<BeitragDetailResponse>();

    vi.mocked(api.getBeitrag)
      .mockResolvedValueOnce({
        beitrag: DRAFT_WITH_CLIP,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse)
      .mockResolvedValue({
        beitrag: submitted,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);
    vi.mocked(api.updateBeitrag).mockReturnValue(update.promise);
    vi.mocked(api.einreichen).mockResolvedValue({
      beitrag: submitted,
      assets: [SAMPLE_ASSET],
    } as BeitragDetailResponse);

    const user = userEvent.setup();
    renderAt('/');

    await screen.findByRole('button', { name: 'Weiter' });
    expect(api.getBeitrag).toHaveBeenCalledWith('b-1');

    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    const titleInput = screen.getByLabelText('Titel *');
    const nameInput = screen.getByLabelText('Dein Name *');
    fireEvent.change(titleInput, { target: { value: 'Mein Titel' } });
    fireEvent.change(nameInput, { target: { value: 'Mara Muster' } });

    fireEvent.click(screen.getByRole('button', { name: 'Beitrag einreichen' }));

    await waitFor(() =>
      expect(api.updateBeitrag).toHaveBeenCalledWith(
        'b-1',
        expect.objectContaining({
          titel: 'Mein Titel',
          einreicherName: 'Mara Muster',
          timeline: { version: 1, clips: [SAMPLE_CLIP] },
        }),
      ),
    );
    expect(api.einreichen).not.toHaveBeenCalled();

    await act(async () => {
      update.resolve({
        beitrag: submitted,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);
    });

    await waitFor(() => expect(api.einreichen).toHaveBeenCalledWith('b-1'));
    expect(vi.mocked(api.einreichen).mock.invocationCallOrder[0]!).toBeGreaterThan(
      vi.mocked(api.updateBeitrag).mock.invocationCallOrder[0]!,
    );
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/beitrag/b-1'),
    );
    expect(await screen.findByTestId('submitted-status-view')).toBeInTheDocument();
  });

  it('renders the read-only fallback banner for an incompatible desktop multi-lane draft without corrupting it', async () => {
    const incompatibleTimeline: Timeline = {
      version: 1,
      clips: [
        {
          id: 'lane-1',
          assetId: SAMPLE_ASSET.id,
          bereich: 1,
          projektion: 'monitor',
          start: 0,
          dauer: 10,
          einpassung: 'füllen',
        },
        {
          id: 'lane-2',
          assetId: SAMPLE_ASSET.id,
          bereich: 2,
          projektion: 'monitor',
          start: 4,
          dauer: 10,
          einpassung: 'füllen',
        },
      ],
    };
    const draft = makeDraft({ timeline: incompatibleTimeline, dauer: 14 });
    vi.mocked(api.getBeitrag).mockResolvedValue({
      beitrag: draft,
      assets: [SAMPLE_ASSET],
    } as BeitragDetailResponse);

    renderAt('/beitrag/b-1');

    expect(
      await screen.findByText(/Dieser Entwurf nutzt komplexe Desktop-Spuren/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Dieser Entwurf nutzt komplexe Desktop-Spuren. Vorschau und Einreichen sind hier möglich — zum Bearbeiten der Timeline bitte am Desktop öffnen.',
      ),
    ).toBeInTheDocument();

    // Read-only fallback instead of the scene editor.
    expect(screen.getByRole('button', { name: 'Weiter' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Medien' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Szene hinzufügen' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abspielen' })).toBeInTheDocument();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(api.updateBeitrag).not.toHaveBeenCalled();
  });
  describe('Gesamt view vs. full-wall scenes (P0-1)', () => {
    it('places a picked asset on the last monitor without wiping the other monitors', async () => {
      const second: Asset = { ...SAMPLE_ASSET, id: 'asset-2', originalName: 'zweit.png' };
      const threeClips: Clip[] = [1, 2, 3].map((slot) => ({
        ...SAMPLE_CLIP,
        id: `clip-m${slot}`,
        bereich: slot as 1 | 2 | 3,
      }));
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: makeDraft({ timeline: { version: 1, clips: threeClips }, dauer: DEFAULT_MOBILE_IMAGE_DURATION }),
        assets: [SAMPLE_ASSET, second],
      } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockResolvedValue({
        beitrag: DRAFT_WITH_CLIP,
        assets: [SAMPLE_ASSET, second],
      } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });

      await user.click(screen.getByRole('button', { name: 'Monitor 3' }));
      await user.click(screen.getByRole('button', { name: /Gesamt|Ganze Wand/ }));
      expect(screen.getByRole('button', { name: /Gesamt|Ganze Wand/ })).toHaveAttribute('aria-pressed', 'true');

      await user.click(screen.getByRole('button', { name: 'Medien' }));
      await screen.findByRole('dialog', { name: /Medium für Monitor 3/ });
      await user.click(screen.getByRole('button', { name: 'Foto „zweit.png“ platzieren' }));

      await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 3000 });
      const body = vi.mocked(api.updateBeitrag).mock.calls.at(-1)![1] as UpdateBeitragRequest;
      const clips = body.timeline!.clips;
      expect(clips).toHaveLength(3);
      expect(clips.some((c) => c.bereich === 'alle')).toBe(false);
      expect(clips.find((c) => c.bereich === 1)?.assetId).toBe(SAMPLE_ASSET.id);
      expect(clips.find((c) => c.bereich === 2)?.assetId).toBe(SAMPLE_ASSET.id);
      expect(clips.find((c) => c.bereich === 3)?.assetId).toBe(second.id);
      // Overwriting an occupied monitor offers undo.
      expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeInTheDocument();
    });
  });

  describe('clock / scene sync (P0-2)', () => {
    const TWO_SCENES = makeDraft({
      timeline: {
        version: 1,
        clips: [
          { ...SAMPLE_CLIP, id: 'clip-a', bereich: 1, start: 0, dauer: 10 },
          { ...SAMPLE_CLIP, id: 'clip-b', bereich: 2, start: 10, dauer: 10 },
        ],
      },
      dauer: 20,
    });

    it('updates the active scene when scrubbing while paused', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: TWO_SCENES,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);

      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });

      const scene1 = screen.getByRole('button', { name: /Szene 1/ });
      const scene2 = screen.getByRole('button', { name: /Szene 2/ });
      expect(scene1).toHaveAttribute('aria-current', 'true');
      expect(screen.getByRole('button', { name: 'Abspielen' })).toBeInTheDocument();

      fireEvent.change(screen.getByRole('slider', { name: 'Abspielposition' }), { target: { value: '15' } });

      await waitFor(() => expect(scene2).toHaveAttribute('aria-current', 'true'));
      expect(scene1).not.toHaveAttribute('aria-current');
    });

    it('pauses playback when the edit or media sheet opens', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: TWO_SCENES,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });

      await user.click(screen.getByRole('button', { name: 'Abspielen' }));
      expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      await screen.findByRole('dialog', { name: /Szene & Clip bearbeiten/ });
      expect(screen.getByRole('button', { name: 'Abspielen', hidden: true })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Pause', hidden: true })).not.toBeInTheDocument();

      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await user.click(screen.getByRole('button', { name: 'Abspielen' }));
      expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Medien' }));
      await screen.findByRole('dialog', { name: /Medium für/ });
      expect(screen.queryByRole('button', { name: 'Pause', hidden: true })).not.toBeInTheDocument();
    });
  });

  describe('undo (P0-3)', () => {
    it('clearing a monitor shows "Rückgängig" and restores the removed clip', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: DRAFT_WITH_CLIP,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      expect(document.querySelector('button[aria-label="Monitor 1"] img')).not.toBeNull();

      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      await screen.findByRole('dialog', { name: /Szene & Clip bearbeiten/ });
      await user.click(screen.getByRole('button', { name: 'Monitor leeren' }));

      await waitFor(() => expect(document.querySelector('button[aria-label="Monitor 1"] img')).toBeNull());
      const undo = await screen.findByRole('button', { name: 'Rückgängig' });
      expect(screen.getByText('Monitor 1 geleert')).toBeInTheDocument();

      await user.click(undo);
      await waitFor(() =>
        expect(document.querySelector('button[aria-label="Monitor 1"] img')).not.toBeNull(),
      );
      expect(screen.queryByRole('button', { name: 'Rückgängig' })).not.toBeInTheDocument();
    });
  });

  describe('draft load failure (P0-4)', () => {
    it('shows "Erneut laden" / "Neuen Entwurf starten" and never drops the stored draft silently', async () => {
      localStorage.setItem(MOBILE_DRAFT_STORAGE_KEY, 'b-1');
      vi.mocked(api.getBeitrag).mockRejectedValue(new Error('offline'));

      const user = userEvent.setup();
      renderAt('/');

      const retry = await screen.findByRole('button', { name: 'Erneut laden' });
      expect(screen.getByRole('button', { name: 'Neuen Entwurf starten' })).toBeInTheDocument();
      expect(screen.getByText('Beitrag konnte nicht geladen werden.')).toBeInTheDocument();
      expect(localStorage.getItem(MOBILE_DRAFT_STORAGE_KEY)).toBe('b-1');

      await user.click(retry);
      await waitFor(() => expect(api.getBeitrag).toHaveBeenCalledTimes(2));
      expect(await screen.findByRole('button', { name: 'Erneut laden' })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Neuen Entwurf starten' }));
      expect(await screen.findByRole('button', { name: 'Weiter' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Erneut laden' })).not.toBeInTheDocument();
      expect(localStorage.getItem(MOBILE_DRAFT_STORAGE_KEY)).toBeNull();
    });
  });

  describe('layout sheet reference medium (Bild 2)', () => {
    const SECOND_ASSET: Asset = { ...SAMPLE_ASSET, id: 'asset-2', originalName: 'zweit.png' };
    const THIRD_ASSET: Asset = { ...SAMPLE_ASSET, id: 'asset-3', originalName: 'dritt.png' };
    const THREE_ASSETS = [SAMPLE_ASSET, SECOND_ASSET, THIRD_ASSET];

    const THREE_MONITOR_DRAFT = makeDraft({
      timeline: {
        version: 1,
        clips: ([1, 2, 3] as const).map((slot) => ({
          ...SAMPLE_CLIP,
          id: `clip-slot-${slot}`,
          assetId: THREE_ASSETS[slot - 1]!.id,
          bereich: slot,
        })),
      },
      dauer: DEFAULT_MOBILE_IMAGE_DURATION,
    });

    function mockThreeMonitorDraft() {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: THREE_MONITOR_DRAFT,
        assets: THREE_ASSETS,
      } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockResolvedValue({
        beitrag: THREE_MONITOR_DRAFT,
        assets: THREE_ASSETS,
      } as BeitragDetailResponse);
    }

    it('lets the user pick Monitor 2 as reference and converts the scene to Ganze Wand with it', async () => {
      mockThreeMonitorDraft();
      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: /Layout/ });

      await user.click(screen.getByRole('button', { name: /Layout/ }));
      const dialog = await screen.findByRole('dialog', { name: /Wand-Layout für Szene/ });

      const reference = within(dialog).getByRole('region', { name: 'Bezugsmedium' });
      expect(within(reference).getByRole('button', { name: /Monitor 1/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(within(reference).getByText('plakat.png')).toBeInTheDocument();
      expect(within(reference).getByText('zweit.png')).toBeInTheDocument();
      expect(within(reference).getByText('dritt.png')).toBeInTheDocument();

      const monitor2 = within(reference).getByRole('button', { name: /Monitor 2/ });
      await user.click(monitor2);
      expect(monitor2).toHaveAttribute('aria-pressed', 'true');
      expect(within(dialog).getByText(/Übernimmt „zweit\.png“ \(Monitor 2\)/)).toBeInTheDocument();

      await user.click(within(dialog).getByRole('button', { name: /Ganze Wand \(alle 3\)/ }));

      await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 3000 });
      const body = vi.mocked(api.updateBeitrag).mock.calls.at(-1)![1] as UpdateBeitragRequest;
      expect(body.timeline?.clips).toHaveLength(1);
      expect(body.timeline?.clips[0]).toMatchObject({
        assetId: SECOND_ASSET.id,
        bereich: 'alle',
      });
    });

    it('applies Monitor 3’s medium to all three monitors via 3× Gleich (Synchron)', async () => {
      mockThreeMonitorDraft();
      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: /Layout/ });

      await user.click(screen.getByRole('button', { name: /Layout/ }));
      const dialog = await screen.findByRole('dialog', { name: /Wand-Layout für Szene/ });

      const reference = within(dialog).getByRole('region', { name: 'Bezugsmedium' });
      await user.click(within(reference).getByRole('button', { name: /Monitor 3/ }));

      expect(within(dialog).getByText(/„dritt\.png“ gleichzeitig auf Monitor 1, 2 & 3/)).toBeInTheDocument();
      expect(within(dialog).getByText('Überschreibt die anderen Monitore')).toBeInTheDocument();

      await user.click(within(dialog).getByRole('button', { name: /3× Gleich \(Synchron\)/ }));

      await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 3000 });
      const body = vi.mocked(api.updateBeitrag).mock.calls.at(-1)![1] as UpdateBeitragRequest;
      const clips = body.timeline?.clips ?? [];
      expect(clips).toHaveLength(3);
      expect(clips.map((c) => c.bereich)).toEqual([1, 2, 3]);
      expect(clips.every((c) => c.assetId === THIRD_ASSET.id)).toBe(true);
    });
  });

  describe('edit sheet in Gesamt mode (Bild 3)', () => {
    const SECOND_ASSET: Asset = { ...SAMPLE_ASSET, id: 'asset-2', originalName: 'zweit.png' };
    const THIRD_ASSET: Asset = { ...SAMPLE_ASSET, id: 'asset-3', originalName: 'dritt.png' };
    const THREE_ASSETS = [SAMPLE_ASSET, SECOND_ASSET, THIRD_ASSET];

    const THREE_MONITOR_DRAFT = makeDraft({
      timeline: {
        version: 1,
        clips: ([1, 2, 3] as const).map((slot) => ({
          ...SAMPLE_CLIP,
          id: `clip-slot-${slot}`,
          assetId: THREE_ASSETS[slot - 1]!.id,
          bereich: slot,
        })),
      },
      dauer: DEFAULT_MOBILE_IMAGE_DURATION,
    });

    it('shows Alle Monitore, edits all three clips together and clears all slots with undo', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: THREE_MONITOR_DRAFT,
        assets: THREE_ASSETS,
      } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockResolvedValue({
        beitrag: THREE_MONITOR_DRAFT,
        assets: THREE_ASSETS,
      } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Bearbeiten' });

      const gesamt = screen.getByRole('button', { name: /Gesamt|Ganze Wand/ });
      await user.click(gesamt);
      expect(gesamt).toHaveAttribute('aria-pressed', 'true');

      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      const dialog = await screen.findByRole('dialog', { name: /Szene & Clip bearbeiten/ });

      expect(within(dialog).getByText('Szene 1 · Alle Monitore')).toBeInTheDocument();
      expect(within(dialog).queryByText(/Szene 1 · Monitor 1/)).not.toBeInTheDocument();

      const area = within(dialog).getByRole('group', { name: 'Bearbeitungsbereich' });
      expect(within(area).getByRole('button', { name: 'Alle' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(area).getByRole('button', { name: 'Monitor 1' })).toBeInTheDocument();
      expect(within(area).getByRole('button', { name: 'Monitor 2' })).toBeInTheDocument();
      expect(within(area).getByRole('button', { name: 'Monitor 3' })).toBeInTheDocument();

      expect(within(dialog).getByRole('button', { name: 'Ausschnitt' })).toBeDisabled();
      expect(within(dialog).getByText('Einzelnen Monitor wählen')).toBeInTheDocument();

      // Einpassen updates all occupied clips at once (aria-pressed reflects every clip).
      await user.click(within(dialog).getByRole('button', { name: 'Einpassen' }));
      expect(within(dialog).getByRole('button', { name: 'Einpassen' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(within(dialog).getByRole('button', { name: 'Füllen' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );

      // Switching the edit target to Monitor 2 narrows subtitle and controls.
      await user.click(within(area).getByRole('button', { name: 'Monitor 2' }));
      expect(within(dialog).getByText('Szene 1 · Monitor 2 · zweit.png')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Monitor 2' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      // Back to Alle: clearing wipes all three monitors and offers undo.
      await user.click(within(area).getByRole('button', { name: 'Alle' }));
      expect(within(dialog).getByText('Szene 1 · Alle Monitore')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Alle Monitore leeren' }));

      expect(await screen.findByRole('button', { name: 'Rückgängig' })).toBeInTheDocument();
      expect(screen.getByText('Alle Monitore geleert')).toBeInTheDocument();
      expect(document.querySelector('button[aria-label="Monitor 1"] img')).toBeNull();
      expect(document.querySelector('button[aria-label="Monitor 2"] img')).toBeNull();
      expect(document.querySelector('button[aria-label="Monitor 3"] img')).toBeNull();

      await waitFor(
        () => {
          const last = vi.mocked(api.updateBeitrag).mock.calls.at(-1)?.[1] as
            | UpdateBeitragRequest
            | undefined;
          expect(last?.timeline?.clips).toEqual([]);
        },
        { timeout: 3000 },
      );
    });

    it('shows a clean empty hint when a single monitor is empty and keeps scene actions available', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: DRAFT_WITH_CLIP,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Bearbeiten' });

      await user.click(screen.getByRole('button', { name: 'Monitor 2' }));
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      const dialog = await screen.findByRole('dialog', { name: /Szene & Clip bearbeiten/ });

      expect(within(dialog).getByText('Szene 1 · Monitor 2')).toBeInTheDocument();
      expect(within(dialog).getByText('Monitor 2 ist aktuell leer.')).toBeInTheDocument();
      expect(within(dialog).getByRole('region', { name: 'Szenen-Dauer' })).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Szene löschen' })).toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: 'Füllen' })).not.toBeInTheDocument();
    });
  });

  describe('monitor carousel & Gesamt zoom-out (Bild 4)', () => {
    it('renders snap targets in a horizontal snap container and toggles the zoomed-out Gesamt overview', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: DRAFT_WITH_CLIP,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Bearbeiten' });

      const snap1 = document.querySelector('[data-monitor-snap="1"]') as HTMLElement | null;
      const snap2 = document.querySelector('[data-monitor-snap="2"]') as HTMLElement | null;
      const snap3 = document.querySelector('[data-monitor-snap="3"]') as HTMLElement | null;
      expect(snap1).not.toBeNull();
      expect(snap2).not.toBeNull();
      expect(snap3).not.toBeNull();
      expect(snap1).toHaveAttribute('aria-pressed', 'true');

      const scroller = (snap1 as HTMLElement).closest('.no-scrollbar');
      expect(scroller).not.toBeNull();
      expect(scroller).toHaveClass('snap-x', 'snap-mandatory', 'overflow-x-auto');

      const stage = document.querySelector('[data-stage-mode]');
      expect(stage).toHaveAttribute('data-stage-mode', 'carousel');

      // Tapping the peeking neighbour monitor zooms into it.
      await user.click(snap2!);
      expect(snap2).toHaveAttribute('aria-pressed', 'true');
      expect(snap1).toHaveAttribute('aria-pressed', 'false');

      const gesamt = screen.getByRole('button', { name: /Gesamt|Ganze Wand/ });
      expect(gesamt).toHaveAttribute('aria-pressed', 'false');

      // First press: zoom out into the overview showing all three monitors.
      await user.click(gesamt);
      expect(gesamt).toHaveAttribute('aria-pressed', 'true');
      expect(stage).toHaveAttribute('data-stage-mode', 'overview');
      const wallEl = document.querySelector('[data-stage-wall]') as HTMLElement | null;
      expect(wallEl).not.toBeNull();
      expect(wallEl!.style.transform).toContain('scale(');
      expect(Number(wallEl!.style.transform.match(/scale\(([\d.]+)\)/)?.[1] ?? '1')).toBeLessThan(1);
      expect(scroller).toHaveClass('overflow-hidden');
      expect(scroller).not.toHaveClass('snap-x');

      // Second press: zoom back into the last focused monitor (Monitor 2).
      await user.click(gesamt);
      expect(gesamt).toHaveAttribute('aria-pressed', 'false');
      expect(stage).toHaveAttribute('data-stage-mode', 'carousel');
      expect(snap2).toHaveAttribute('aria-pressed', 'true');
    });

    it('syncs monitor focus from horizontal carousel scroll without flickering during programmatic jumps', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: DRAFT_WITH_CLIP,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Bearbeiten' });

      const scroller = document.querySelector('[data-stage-mode="carousel"] .no-scrollbar') as HTMLElement;
      const snap1 = document.querySelector('[data-monitor-snap="1"]') as HTMLElement;
      const snap2 = document.querySelector('[data-monitor-snap="2"]') as HTMLElement;
      const snap3 = document.querySelector('[data-monitor-snap="3"]') as HTMLElement;
      expect(snap1).toHaveAttribute('aria-pressed', 'true');

      // Compute one monitor step from the rendered wall geometry (monitorW + bezelCssPx).
      const monitorW = parseFloat(snap1.style.width);
      const wallW = parseFloat((document.querySelector('[data-stage-wall]') as HTMLElement).style.width);
      const step = monitorW + wallW * (99 / 3438);

      // User scrolls to Monitor 2: scroll -> focus sync activates Monitor 2.
      Object.defineProperty(scroller, 'scrollLeft', { configurable: true, writable: true, value: step });
      fireEvent.scroll(scroller);
      expect(snap2).toHaveAttribute('aria-pressed', 'true');

      // Programmatic jump from Monitor 1 -> Monitor 3: passing Monitor 2 mid-animation must NOT flip focus back to 2.
      await user.click(screen.getByRole('button', { name: 'Monitor 1' }));
      scroller.scrollLeft = 0;
      fireEvent.scroll(scroller);
      await user.click(screen.getByRole('button', { name: 'Monitor 3' }));
      expect(snap3).toHaveAttribute('aria-pressed', 'true');

      // Simulate mid-scroll frame passing Monitor 2: focus stays on Monitor 3.
      scroller.scrollLeft = step;
      fireEvent.scroll(scroller);
      expect(snap3).toHaveAttribute('aria-pressed', 'true');
      expect(snap2).toHaveAttribute('aria-pressed', 'false');

      // Reaching target unlocks programmatic scroll for subsequent user swipes.
      scroller.scrollLeft = 2 * step;
      fireEvent.scroll(scroller);
      scroller.scrollLeft = step;
      fireEvent.scroll(scroller);
      expect(snap2).toHaveAttribute('aria-pressed', 'true');
    });

    it('offsets --toaster-top below the top chrome and raises it while a bottom sheet is open', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: DRAFT_WITH_CLIP,
        assets: [SAMPLE_ASSET],
      } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });

      expect(document.documentElement.style.getPropertyValue('--toaster-top')).toContain('6.5rem');

      await user.click(screen.getByRole('button', { name: 'Medien' }));
      await screen.findByRole('dialog');
      expect(document.documentElement.style.getPropertyValue('--toaster-top')).toContain('0.5rem');
    });
  });

  describe('layout sheet selection stability', () => {
    it('preserves the user-selected reference monitor when assets reload while open', async () => {
      const second: Asset = { ...SAMPLE_ASSET, id: 'asset-2', originalName: 'zweit.png' };
      const scene = createEmptyScene('monitors');
      if (scene.mode !== 'monitors') throw new Error('expected monitors scene');
      scene.clips[1] = { ...SAMPLE_CLIP, id: 'c1', assetId: SAMPLE_ASSET.id, bereich: 1 };
      scene.clips[2] = { ...SAMPLE_CLIP, id: 'c2', assetId: second.id, bereich: 2 };

      const user = userEvent.setup();
      const { rerender } = render(
        <MobileLayoutSheet
          open
          onOpenChange={vi.fn()}
          activeScene={scene}
          assets={[SAMPLE_ASSET, second]}
          focus={1}
          lastMonitorSlot={1}
          onSelectMonitorsMode={vi.fn()}
          onSelectFullWallMode={vi.fn()}
          onApplySameToAllThree={vi.fn()}
        />,
      );

      const ref = screen.getByRole('region', { name: 'Bezugsmedium' });
      const mon2 = within(ref).getByRole('button', { name: /Monitor 2/ });
      await user.click(mon2);
      expect(mon2).toHaveAttribute('aria-pressed', 'true');

      // New assets array reference (e.g. background reload) must NOT reset selection back to Monitor 1.
      const third: Asset = { ...SAMPLE_ASSET, id: 'asset-3', originalName: 'dritt.png' };
      rerender(
        <MobileLayoutSheet
          open
          onOpenChange={vi.fn()}
          activeScene={scene}
          assets={[SAMPLE_ASSET, second, third]}
          focus={1}
          lastMonitorSlot={1}
          onSelectMonitorsMode={vi.fn()}
          onSelectFullWallMode={vi.fn()}
          onApplySameToAllThree={vi.fn()}
        />,
      );
      expect(within(screen.getByRole('region', { name: 'Bezugsmedium' })).getByRole('button', { name: /Monitor 2/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });
  });
});
