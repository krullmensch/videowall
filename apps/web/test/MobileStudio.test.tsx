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
import { HEIC_ERROR_MESSAGE, useUploadQueue } from '../src/hooks/useUploadQueue';
import {
  MOBILE_DRAFT_STORAGE_KEY,
  useStudioController,
  type StudioController,
} from '../src/hooks/useStudioController';
import { MobileChromeProvider } from '../src/components/mobile/MobileChromeContext';
import { MobileStudio } from '../src/components/mobile/MobileStudio';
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
  return screen.findByRole('dialog', { name: /Medium hinzufügen/ });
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
  it('renders the mobile studio at / without desktop header, with monitor strip, dock and tutorial trigger', async () => {
    renderAt('/');

    await waitFor(() => expect(document.querySelector('header')).toBeNull());
    expect(screen.getByRole('button', { name: 'Weiter' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tutorial starten' })).toBeInTheDocument();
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

  it('uploads a portrait JPEG without a chosen layout and places it on 1·2·3 with a way back to Monitor 1', async () => {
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

    // The uploaded asset appears in the media sheet and gets placed on all three monitors.
    expect(
      await screen.findByRole('button', { name: 'Foto „plakat.png“ platzieren' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector('button[aria-label="Monitor 1"] img')).not.toBeNull();
    });

    // Autosave (debounced) PATCHes the new timeline with one clip per monitor.
    await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 3000 });
    const clips = () => (vi.mocked(api.updateBeitrag).mock.calls.at(-1)![1] as UpdateBeitragRequest).timeline!.clips;
    expect(clips().map((c) => c.bereich)).toEqual([1, 2, 3]);
    for (const clip of clips()) {
      expect(clip).toMatchObject({
        assetId: SAMPLE_ASSET.id,
        projektion: 'monitor',
        start: 0,
        dauer: MOBILE_IMAGE_DURATION,
      });
    }

    const toast = (await screen.findByText('Hochformat läuft auf allen 3 Monitoren')).closest('[role="status"]') as HTMLElement;
    expect(within(toast).getByRole('button', { name: 'Layout ändern', hidden: true })).toBeInTheDocument();
    fireEvent.click(within(toast).getByRole('button', { name: 'Nur Monitor 1', hidden: true }));
    await waitFor(() => expect(clips().map((c) => c.bereich)).toEqual([1]), { timeout: 3000 });
  });

  it('places a retried upload on the originally chosen monitor', async () => {
    vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag: makeDraft(), assets: [] } as BeitragDetailResponse);
    vi.mocked(api.uploadAssetWithTus)
      .mockImplementationOnce(() => ({ promise: Promise.reject(new Error('Netz weg')), abort: vi.fn() }))
      .mockReturnValue({ promise: Promise.resolve(SAMPLE_ASSET.id), abort: vi.fn() });
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: makeDraft(), assets: [SAMPLE_ASSET] } as BeitragDetailResponse);
    vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: DRAFT_WITH_CLIP, assets: [SAMPLE_ASSET] } as BeitragDetailResponse);

    const user = userEvent.setup();
    renderAt('/');
    await user.click(screen.getByRole('button', { name: 'Monitor 2' }));
    await user.click(screen.getByRole('button', { name: 'Medien' }));
    await screen.findByRole('dialog', { name: /Medium für Monitor 2/ });
    await user.upload(getFileInput(), new File(['jpegdata'], 'foto.jpg', { type: 'image/jpeg' }));
    await user.click(await screen.findByRole('button', { name: 'Erneut versuchen' }));

    await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 4000 });
    const body = vi.mocked(api.updateBeitrag).mock.calls[0]![1] as UpdateBeitragRequest;
    expect(body.timeline?.clips).toHaveLength(1);
    expect(body.timeline?.clips[0]).toMatchObject({ assetId: SAMPLE_ASSET.id, bereich: 2 });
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

    it('rolls back local clips and assets when updateBeitrag fails', async () => {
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

    it('rolls back local clips and assets when deleteAsset fails', async () => {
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
      dauer: MOBILE_IMAGE_DURATION,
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

  describe('timeline editing (no scenes)', () => {
    function lastPatchedClips(): Clip[] {
      const body = vi.mocked(api.updateBeitrag).mock.calls.at(-1)![1] as UpdateBeitragRequest;
      return body.timeline!.clips;
    }

    function clipEl(id: string): HTMLElement {
      const el = document.querySelector(`[data-clip-id="${id}"]`) as HTMLElement | null;
      if (!el) throw new Error(`clip ${id} not rendered`);
      return el;
    }

    it('loads a desktop-built draft (gap, inPunkt 2, non-integer loops) and autosaves it byte-identical until edited', async () => {
      const video: Asset = {
        ...SAMPLE_ASSET,
        id: 'video-1',
        originalName: 'clip.mp4',
        typ: 'video',
        mimeType: 'video/mp4',
        breite: 1920,
        hoehe: 1080,
        dauer: 12.5,
      };
      const desktopTimeline: Timeline = {
        version: 1,
        clips: [
          { id: 'd-1', assetId: SAMPLE_ASSET.id, bereich: 1, projektion: 'wand', start: 0, dauer: 3.3, einpassung: 'einpassen' },
          { id: 'd-2', assetId: video.id, bereich: 2, start: 5, dauer: 14.2, inPunkt: 2, einpassung: 'füllen', verschiebung: { x: 0.2, y: 0 } },
          { id: 'd-3', assetId: video.id, bereich: 'alle', start: 22.5, dauer: 4, inPunkt: 0, einpassung: 'füllen', drehung: 90 },
        ],
      };
      const draft = makeDraft({ timeline: desktopTimeline, dauer: 26.5 });
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: draft, assets: [SAMPLE_ASSET, video] } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: draft, assets: [SAMPLE_ASSET, video] } as BeitragDetailResponse);

      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });

      // Fully editable timeline, no read-only fallback.
      expect(clipEl('d-1')).toBeInTheDocument();
      expect(clipEl('d-2')).toBeInTheDocument();
      expect(clipEl('d-3')).toHaveAttribute('data-span', '3');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(api.updateBeitrag).not.toHaveBeenCalled();

      // A non-timeline edit triggers autosave: the timeline goes out unchanged.
      await userEvent.setup().click(screen.getByRole('button', { name: 'Weiter' }));
      fireEvent.change(screen.getByLabelText('Titel *'), { target: { value: 'Neu' } });
      await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 3000 });
      const body = vi.mocked(api.updateBeitrag).mock.calls.at(-1)![1] as UpdateBeitragRequest;
      expect(JSON.stringify(body.timeline)).toBe(JSON.stringify(desktopTimeline));
    });

    it('places two uploaded portraits side by side on tracks 1 and 2 at the playhead', async () => {
      const second: Asset = { ...SAMPLE_ASSET, id: 'asset-2', originalName: 'zweit.png' };
      vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag: makeDraft(), assets: [] } as BeitragDetailResponse);
      vi.mocked(api.uploadAssetWithTus)
        .mockReturnValueOnce({ promise: Promise.resolve(SAMPLE_ASSET.id), abort: vi.fn() })
        .mockReturnValueOnce({ promise: Promise.resolve(second.id), abort: vi.fn() });
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: makeDraft(), assets: [SAMPLE_ASSET, second] } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: makeDraft(), assets: [SAMPLE_ASSET, second] } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/');
      await openMediaSheet();
      await user.upload(getFileInput(), [
        new File(['a'], 'a.jpg', { type: 'image/jpeg' }),
        new File(['b'], 'b.jpg', { type: 'image/jpeg' }),
      ]);

      await waitFor(
        () => {
          expect(api.updateBeitrag).toHaveBeenCalled();
          expect(lastPatchedClips()).toHaveLength(2);
        },
        { timeout: 4000 },
      );
      const clips = lastPatchedClips();
      expect(clips.find((c) => c.assetId === SAMPLE_ASSET.id)).toMatchObject({ bereich: 1, start: 0, dauer: MOBILE_IMAGE_DURATION });
      expect(clips.find((c) => c.assetId === second.id)).toMatchObject({ bereich: 2, start: 0, dauer: MOBILE_IMAGE_DURATION });
    });

    describe('edits while the next file of the batch is still uploading', () => {
      const wallVideo = (id: string, dauer: number): Asset => ({
        ...SAMPLE_ASSET,
        id,
        originalName: `${id}.mp4`,
        typ: 'video',
        mimeType: 'video/mp4',
        breite: 1920,
        hoehe: 1080,
        dauer,
      });
      const v1 = wallVideo('v1', 120);
      const v2 = wallVideo('v2', 30);

      it.each([
        ['automatic', 'shortened', 45],
        ['automatic', 'deleted', 0],
        ['wall', 'shortened', 45],
        ['wall', 'deleted', 0],
      ] as const)('%s layout: video 2 follows a %s video 1 at %i s', async (layoutMode, change, expectedStart) => {
        const secondUpload = deferred<string>();
        const detail = (assets: Asset[]) => ({ beitrag: makeDraft(), assets }) as BeitragDetailResponse;
        vi.mocked(api.createBeitrag).mockResolvedValue(detail([]));
        vi.mocked(api.uploadAssetWithTus)
          .mockReturnValueOnce({ promise: Promise.resolve(v1.id), abort: vi.fn() })
          .mockReturnValueOnce({ promise: secondUpload.promise, abort: vi.fn() });
        vi.mocked(api.getBeitrag).mockResolvedValue(detail([v1]));
        vi.mocked(api.updateBeitrag).mockResolvedValue(detail([v1]));

        const user = userEvent.setup();
        renderAt('/');
        if (layoutMode === 'wall') {
          await user.click(await screen.findByRole('button', { name: /Layout/ }));
          await user.click(await screen.findByRole('button', { name: /Ganze Wand \(alle 3\)/ }));
          await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        }
        await user.click(await screen.findByRole('button', { name: 'Medien' }));
        await screen.findByRole('dialog', { name: /Medium/ });
        await user.upload(getFileInput(), [
          new File(['a'], 'v1.mp4', { type: 'video/mp4' }),
          new File(['b'], 'v2.mp4', { type: 'video/mp4' }),
        ]);
        await waitFor(() => expect(document.querySelectorAll('[data-clip-id]')).toHaveLength(1));
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        if (change === 'shortened') {
          await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
          await user.click(await screen.findByRole('button', { name: 'Auf 45 s kürzen' }));
        } else {
          await user.click(screen.getByRole('button', { name: 'Clip löschen' }));
          expect(document.querySelectorAll('[data-clip-id]')).toHaveLength(0);
        }

        vi.mocked(api.getBeitrag).mockResolvedValue(detail([v1, v2]));
        await act(async () => secondUpload.resolve(v2.id));
        await waitFor(() => expect(lastPatchedClips().some((c) => c.assetId === v2.id)).toBe(true), { timeout: 4000 });
        expect(lastPatchedClips().find((c) => c.assetId === v2.id)).toMatchObject({ bereich: 'alle', start: expectedStart });
      });
    });

    it.each([
      ['Nur Monitor 1', false],
      ['Layout ändern', false],
      ['Synchron auf 1·2·3', true],
      ['Weitere Medien wählen', true],
    ])('ignores the toast button „%s“ while the tutorial runs', async (label, onWall) => {
      localStorage.setItem(MOBILE_DRAFT_STORAGE_KEY, 'b-1');
      const detail = { beitrag: makeDraft(), assets: [SAMPLE_ASSET] } as BeitragDetailResponse;
      vi.mocked(api.getBeitrag).mockResolvedValue(detail);
      vi.mocked(api.updateBeitrag).mockResolvedValue(detail);
      const clipIds = () => [...document.querySelectorAll('[data-clip-id]')].map((el) => el.getAttribute('data-clip-id'));

      const user = userEvent.setup();
      renderAt('/');
      await screen.findByRole('button', { name: 'Medien' });
      if (onWall) {
        await user.click(screen.getByRole('button', { name: /Layout/ }));
        await user.click(await screen.findByRole('button', { name: /Ganze Wand \(alle 3\)/ }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      }
      await user.click(screen.getByRole('button', { name: 'Medien' }));
      await user.click(await screen.findByRole('button', { name: 'Foto „plakat.png“ platzieren' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      const before = clipIds();
      expect(before).toHaveLength(onWall ? 1 : 3);

      const action = await screen.findByRole('button', { name: label });
      await user.click(screen.getByRole('button', { name: 'Tutorial starten' }));
      await screen.findByRole('dialog', { name: /Medien hochladen/ });
      fireEvent.click(action);
      await user.click(screen.getByRole('button', { name: 'Überspringen', hidden: true }));

      await waitFor(() => expect(clipIds()).toEqual(before));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('removes a clip with ✕ and undo restores it', async () => {
      localStorage.setItem(MOBILE_DRAFT_STORAGE_KEY, 'b-1');
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: DRAFT_WITH_CLIP, assets: [SAMPLE_ASSET] } as BeitragDetailResponse);
      const controllerRef: { current: StudioController | null } = { current: null };
      function Harness() {
        const controller = useStudioController({ persistDraft: true, autoSaveEnabled: false });
        const uploadQueue = useUploadQueue({
          ensureBeitrag: controller.ensureBeitrag,
          onReloadAssets: () => controller.reloadBeitrag(),
        });
        controllerRef.current = controller;
        return <MobileStudio controller={controller} uploadQueue={uploadQueue} />;
      }
      render(
        <MemoryRouter>
          <MobileChromeProvider>
            <Harness />
          </MobileChromeProvider>
        </MemoryRouter>,
      );
      await screen.findByRole('button', { name: 'Medien' });
      await waitFor(() => expect(clipEl('clip-1')).toBeInTheDocument());

      const user = userEvent.setup();
      // Re-tapping the active "Bildschirmfüllend" is not an edit: no undo step.
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      const dialog = await screen.findByRole('dialog', { name: /Clip bearbeiten/ });
      await user.click(within(dialog).getByRole('button', { name: 'Bildschirmfüllend' }));
      expect(controllerRef.current!.canUndo).toBe(false);
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      // Vor jeder Bearbeitung: Rückgängig in der Top-Bar ist deaktiviert.
      expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Wiederholen' })).toBeDisabled();

      await user.click(clipEl('clip-1'));
      await user.click(screen.getByRole('button', { name: 'Clip löschen' }));
      expect(document.querySelector('[data-clip-id="clip-1"]')).toBeNull();
      expect(controllerRef.current!.timeline.clips).toEqual([]);

      // Nach dem Löschen: Rückgängig ist aktiv und stellt den Clip über die Top-Bar wieder her.
      await waitFor(() => expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Rückgängig' }));
      expect(clipEl('clip-1')).toBeInTheDocument();
      expect(controllerRef.current!.timeline.clips).toEqual([SAMPLE_CLIP]);

      // Der Undo-Button macht den gelöschten Clip wieder rückgängig (Redo danach).
      await user.click(clipEl('clip-1'));
      await user.click(screen.getByRole('button', { name: 'Clip löschen' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Rückgängig' }));
      expect(clipEl('clip-1')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Wiederholen' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Wiederholen' }));
      expect(document.querySelector('[data-clip-id="clip-1"]')).toBeNull();
    });

    it('steps a 12.5 s video clip to 2 loops (dauer 25) via the edit sheet', async () => {
      const video: Asset = {
        ...SAMPLE_ASSET,
        id: 'video-1',
        originalName: 'clip.mp4',
        typ: 'video',
        mimeType: 'video/mp4',
        dauer: 12.5,
      };
      const videoClip: Clip = { ...SAMPLE_CLIP, id: 'v-1', assetId: video.id, dauer: 12.5, inPunkt: 0 };
      const draft = makeDraft({ timeline: { version: 1, clips: [videoClip] }, dauer: 12.5 });
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: draft, assets: [video] } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: draft, assets: [video] } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      // Nothing selected: Bearbeiten edits the clip under the playhead on the focused monitor.
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      const dialog = await screen.findByRole('dialog', { name: /Clip bearbeiten/ });
      expect(within(dialog).getByText('× 1')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Weniger Wiederholungen' })).toBeDisabled();
      expect(within(dialog).queryByText(/Start im Video/)).not.toBeInTheDocument();

      await user.click(within(dialog).getByRole('button', { name: 'Mehr Wiederholungen' }));
      expect(within(dialog).getByText('× 2')).toBeInTheDocument();
      await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 3000 });
      expect(lastPatchedClips()[0]).toMatchObject({ id: 'v-1', dauer: 25 });
    });

    it('steps loops reliably for a cycle that does not round to whole milliseconds (1 → 3 → 2)', async () => {
      const video: Asset = { ...SAMPLE_ASSET, id: 'video-1', originalName: 'clip.mp4', typ: 'video', mimeType: 'video/mp4', dauer: 12.345678 };
      const videoClip: Clip = { ...SAMPLE_CLIP, id: 'v-1', assetId: video.id, dauer: 12.345678, inPunkt: 0 };
      const draft = makeDraft({ timeline: { version: 1, clips: [videoClip] }, dauer: 12.345678 });
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: draft, assets: [video] } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: draft, assets: [video] } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      const dialog = await screen.findByRole('dialog', { name: /Clip bearbeiten/ });

      await user.click(within(dialog).getByRole('button', { name: 'Mehr Wiederholungen' }));
      expect(within(dialog).getByText('× 2')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Mehr Wiederholungen' }));
      expect(within(dialog).getByText('× 3')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Weniger Wiederholungen' }));
      expect(within(dialog).getByText('× 2')).toBeInTheDocument();
      expect(screen.queryByText(/Kein Platz für/)).not.toBeInTheDocument();

      await waitFor(() => expect(lastPatchedClips()[0]?.dauer).toBe(24.691), { timeout: 3000 });
    });

    it('hides the loops stepper for a video whose length is still unknown', async () => {
      const probing: Asset = { ...SAMPLE_ASSET, id: 'video-1', originalName: 'neu.mp4', typ: 'video', mimeType: 'video/mp4', dauer: undefined };
      const videoClip: Clip = { ...SAMPLE_CLIP, id: 'v-1', assetId: probing.id, dauer: 10, inPunkt: 0 };
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: makeDraft({ timeline: { version: 1, clips: [videoClip] }, dauer: 10 }),
        assets: [probing],
      } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(clipEl('v-1'));
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      const dialog = await screen.findByRole('dialog', { name: /Clip bearbeiten/ });
      expect(within(dialog).getByRole('spinbutton', { name: 'Länge' })).toHaveValue('10');
      expect(within(dialog).queryByRole('button', { name: 'Mehr Wiederholungen' })).not.toBeInTheDocument();
      expect(within(dialog).queryByText(/×/)).not.toBeInTheDocument();
    });

    it('shows read-only duration with the trim hint for image clips and deletes from the sheet', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: DRAFT_WITH_CLIP, assets: [SAMPLE_ASSET] } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: DRAFT_WITH_CLIP, assets: [SAMPLE_ASSET] } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(clipEl('clip-1'));
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      const dialog = await screen.findByRole('dialog', { name: /Clip bearbeiten/ });

      expect(within(dialog).getByText('Monitor 1 · plakat.png')).toBeInTheDocument();
      expect(within(dialog).getByText('15,0 s')).toBeInTheDocument();
      expect(within(dialog).getByText('Länge per Griffe in der Timeline')).toBeInTheDocument();
      expect(within(dialog).queryByRole('slider')).not.toBeInTheDocument();
      expect(within(dialog).queryByRole('spinbutton')).not.toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: 'Mehr Wiederholungen' })).not.toBeInTheDocument();

      await user.click(within(dialog).getByRole('button', { name: 'Ganz sichtbar' }));
      expect(within(dialog).getByRole('button', { name: 'Ganz sichtbar' })).toHaveAttribute('aria-pressed', 'true');

      await user.click(within(dialog).getByRole('button', { name: 'Clip löschen' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(document.querySelector('[data-clip-id="clip-1"]')).toBeNull();
      await waitFor(() => expect(lastPatchedClips()).toEqual([]), { timeout: 3000 });
    });

    it('focuses the selected clip: track clip -> its monitor, wall clip -> overview', async () => {
      const draft = makeDraft({
        timeline: {
          version: 1,
          clips: [
            { ...SAMPLE_CLIP, id: 'm2', bereich: 2 },
            { ...SAMPLE_CLIP, id: 'w', bereich: 'alle', projektion: 'wand', start: MOBILE_IMAGE_DURATION },
          ],
        },
        dauer: 2 * MOBILE_IMAGE_DURATION,
      });
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: draft, assets: [SAMPLE_ASSET] } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });

      await user.click(clipEl('m2'));
      expect(document.querySelector('[data-monitor-snap="2"]')).toHaveAttribute('aria-pressed', 'true');
      await user.click(clipEl('w'));
      expect(document.querySelector('[data-stage-mode]')).toHaveAttribute('data-stage-mode', 'overview');
      expect(api.updateBeitrag).not.toHaveBeenCalled();
    });

    it('warns when a portrait image lands on the whole wall and offers Synchron auf 1·2·3', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: makeDraft(), assets: [SAMPLE_ASSET] } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: makeDraft(), assets: [SAMPLE_ASSET] } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });

      await user.click(screen.getByRole('button', { name: /Layout/ }));
      const layout = await screen.findByRole('dialog', { name: /Layout/ });
      await user.click(within(layout).getByRole('button', { name: /Ganze Wand \(alle 3\)/ }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      await user.click(screen.getByRole('button', { name: 'Medien' }));
      await screen.findByRole('dialog', { name: /Medium für Ganze Wand/ });
      await user.click(screen.getByRole('button', { name: 'Foto „plakat.png“ platzieren' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      const toast = await screen.findByText('Hochformat passt genau auf einen Bildschirm');
      const card = toast.closest('[role="status"]') as HTMLElement;
      expect(within(card).getByRole('button', { name: 'Weitere Medien wählen' })).toBeInTheDocument();
      await user.click(within(card).getByRole('button', { name: 'Synchron auf 1·2·3' }));

      await waitFor(
        () => {
          expect(api.updateBeitrag).toHaveBeenCalled();
          expect(lastPatchedClips()).toHaveLength(3);
        },
        { timeout: 3000 },
      );
      expect(lastPatchedClips().map((c) => [c.bereich, c.start, c.assetId])).toEqual([
        [1, 0, SAMPLE_ASSET.id],
        [2, 0, SAMPLE_ASSET.id],
        [3, 0, SAMPLE_ASSET.id],
      ]);
      // The placement target stays Synchron for the next medium.
      await user.click(screen.getByRole('button', { name: 'Medien' }));
      expect(await screen.findByRole('dialog', { name: /Medium für Monitor 1·2·3 \(synchron\)/ })).toBeInTheDocument();
    });

    const portraitVideo: Asset = {
      ...SAMPLE_ASSET,
      id: 'video-1',
      originalName: 'clip.mp4',
      typ: 'video',
      mimeType: 'video/mp4',
      dauer: 90,
    };

    it('also warns when a portrait video is put on the whole wall', async () => {
      const videoClip: Clip = { ...SAMPLE_CLIP, id: 'v-1', assetId: portraitVideo.id, dauer: 90, inPunkt: 0 };
      const detail = {
        beitrag: makeDraft({ timeline: { version: 1, clips: [videoClip] }, dauer: 90 }),
        assets: [portraitVideo],
      } as BeitragDetailResponse;
      vi.mocked(api.getBeitrag).mockResolvedValue(detail);
      vi.mocked(api.updateBeitrag).mockResolvedValue(detail);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(clipEl('v-1'));
      await user.click(screen.getByRole('button', { name: /Layout/ }));
      const layout = await screen.findByRole('dialog', { name: /Layout/ });
      await user.click(within(layout).getByRole('button', { name: /Ganze Wand \(alle 3\)/ }));
      expect(await screen.findByText('Hochformat passt genau auf einen Bildschirm')).toBeInTheDocument();
    });

    it('cuts a synchronous video on all monitors from the edit sheet', async () => {
      const clips = ([1, 2, 3] as const).map(
        (slot): Clip => ({ ...SAMPLE_CLIP, id: `s-${slot}`, assetId: portraitVideo.id, bereich: slot, dauer: 90, inPunkt: 0 }),
      );
      const detail = {
        beitrag: makeDraft({ timeline: { version: 1, clips }, dauer: 90 }),
        assets: [portraitVideo],
      } as BeitragDetailResponse;
      vi.mocked(api.getBeitrag).mockResolvedValue(detail);
      vi.mocked(api.updateBeitrag).mockResolvedValue(detail);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(clipEl('s-1'));
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      const dialog = await screen.findByRole('dialog', { name: /Clip bearbeiten/ });
      expect(within(dialog).getByRole('button', { name: 'Startpunkt −1 s' })).toBeDisabled();
      expect(within(dialog).getByRole('button', { name: 'Startpunkt +5 s' })).toHaveClass('min-h-[44px]');

      await user.click(within(dialog).getByRole('button', { name: 'Startpunkt +5 s' }));
      expect(within(dialog).getByRole('spinbutton', { name: 'Video beginnt bei' })).toHaveValue('5');
      expect(within(dialog).getByText('s von 90,0 s')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Auf 45 s kürzen' }));
      expect(within(dialog).queryByRole('button', { name: 'Auf 45 s kürzen' })).not.toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Dauer −5 s' }));
      await user.click(within(dialog).getByRole('button', { name: 'Dauer +1 s' }));

      await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 3000 });
      expect(lastPatchedClips().map((c) => [c.bereich, c.start, c.inPunkt, c.dauer])).toEqual([
        [1, 0, 5, 41],
        [2, 0, 5, 41],
        [3, 0, 5, 41],
      ]);
    });

    it('commits a typed length and start point for the whole Synchron group', async () => {
      const clips = ([1, 2, 3] as const).map(
        (slot): Clip => ({ ...SAMPLE_CLIP, id: `s-${slot}`, assetId: portraitVideo.id, bereich: slot, dauer: 30, inPunkt: 0 }),
      );
      const detail = {
        beitrag: makeDraft({ timeline: { version: 1, clips }, dauer: 30 }),
        assets: [portraitVideo],
      } as BeitragDetailResponse;
      vi.mocked(api.getBeitrag).mockResolvedValue(detail);
      vi.mocked(api.updateBeitrag).mockResolvedValue(detail);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(clipEl('s-1'));
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      const dialog = await screen.findByRole('dialog', { name: /Clip bearbeiten/ });
      const length = within(dialog).getByRole('spinbutton', { name: 'Länge' });
      expect(length).toHaveClass('h-11', 'text-[16px]');

      await user.clear(length);
      await user.type(length, '12,5{Enter}');
      const start = within(dialog).getByRole('spinbutton', { name: 'Video beginnt bei' });
      await user.clear(start);
      await user.type(start, '7{Enter}');

      await waitFor(
        () => expect(lastPatchedClips().map((c) => [c.inPunkt, c.dauer])).toEqual([[7, 12.5], [7, 12.5], [7, 12.5]]),
        { timeout: 3000 },
      );
    });

    it('shows one decimal in the length field without committing the rounded value', async () => {
      const video: Asset = { ...portraitVideo, dauer: 12.345678 };
      const videoClip: Clip = { ...SAMPLE_CLIP, id: 'v-1', assetId: video.id, dauer: 12.345678, inPunkt: 0 };
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: makeDraft({ timeline: { version: 1, clips: [videoClip] }, dauer: 12.345678 }),
        assets: [video],
      } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(clipEl('v-1'));
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      const dialog = await screen.findByRole('dialog', { name: /Clip bearbeiten/ });
      const length = within(dialog).getByRole('spinbutton', { name: 'Länge' });
      expect(length).toHaveValue('12.3');

      await user.click(length);
      await user.tab();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeDisabled();
    });

    it('applies a typed length before a step button works on it, even while the field keeps focus (iOS)', async () => {
      const clip: Clip = { ...SAMPLE_CLIP, id: 'v-1', assetId: portraitVideo.id, dauer: 12, inPunkt: 0 };
      vi.mocked(api.getBeitrag).mockResolvedValue({
        beitrag: makeDraft({ timeline: { version: 1, clips: [clip] }, dauer: 12 }),
        assets: [portraitVideo],
      } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(clipEl('v-1'));
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      const dialog = await screen.findByRole('dialog', { name: /Clip bearbeiten/ });
      const length = within(dialog).getByRole('spinbutton', { name: 'Länge' });
      await user.clear(length);
      await user.type(length, '20');
      const plusOne = within(dialog).getByRole('button', { name: 'Dauer +1 s' });
      // fireEvent moves no focus, like a tap on a button in iOS Safari.
      fireEvent.pointerDown(plusOne);
      fireEvent.click(plusOne);
      expect(length).toHaveValue('21');
    });

    it('turns a whole Synchron group into one wall clip via Layout', async () => {
      const clips = ([1, 2, 3] as const).map((slot) => ({ ...SAMPLE_CLIP, id: `s-${slot}`, bereich: slot }));
      const detail = { beitrag: makeDraft({ timeline: { version: 1, clips } }), assets: [SAMPLE_ASSET] } as BeitragDetailResponse;
      vi.mocked(api.getBeitrag).mockResolvedValue(detail);
      vi.mocked(api.updateBeitrag).mockResolvedValue(detail);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(clipEl('s-2'));
      await user.click(screen.getByRole('button', { name: /Layout/ }));
      const layout = await screen.findByRole('dialog', { name: /Layout/ });
      await user.click(within(layout).getByRole('button', { name: /Ganze Wand \(alle 3\)/ }));
      await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 3000 });
      expect(lastPatchedClips().map((c) => [c.id, c.bereich, c.start])).toEqual([['s-2', 'alle', 0]]);
    });

    it('highlights Synchron in Layout for a clip of a 1·2·3 group', async () => {
      const draft = makeDraft({
        timeline: {
          version: 1,
          clips: ([1, 2, 3] as const).map((slot) => ({ ...SAMPLE_CLIP, id: `s-${slot}`, bereich: slot })),
        },
        dauer: 10,
      });
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: draft, assets: [SAMPLE_ASSET] } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(clipEl('s-2'));
      await user.click(screen.getByRole('button', { name: /Layout/ }));
      const layout = await screen.findByRole('dialog', { name: /Layout/ });
      expect(within(layout).getByRole('button', { name: /Synchron auf 1·2·3/ })).toHaveAttribute('aria-pressed', 'true');
      expect(within(layout).getByRole('button', { name: 'Monitor 2' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('switches the selected clip to the whole wall via Layout', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: DRAFT_WITH_CLIP, assets: [SAMPLE_ASSET] } as BeitragDetailResponse);
      vi.mocked(api.updateBeitrag).mockResolvedValue({ beitrag: DRAFT_WITH_CLIP, assets: [SAMPLE_ASSET] } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(clipEl('clip-1'));
      await user.click(screen.getByRole('button', { name: /Layout/ }));
      const layout = await screen.findByRole('dialog', { name: /Layout/ });
      await user.click(within(layout).getByRole('button', { name: /Ganze Wand \(alle 3\)/ }));

      await waitFor(() => expect(api.updateBeitrag).toHaveBeenCalled(), { timeout: 3000 });
      expect(lastPatchedClips()).toEqual([{ ...SAMPLE_CLIP, bereich: 'alle', projektion: 'wand' }]);
      expect(await screen.findByText('Hochformat passt genau auf einen Bildschirm')).toBeInTheDocument();
    });

    it('pauses playback when the edit or media sheet opens', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: DRAFT_WITH_CLIP, assets: [SAMPLE_ASSET] } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      await user.click(clipEl('clip-1'));

      await user.click(screen.getByRole('button', { name: 'Abspielen' }));
      expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      await screen.findByRole('dialog', { name: /Clip bearbeiten/ });
      expect(screen.queryByRole('button', { name: 'Pause', hidden: true })).not.toBeInTheDocument();

      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await user.click(screen.getByRole('button', { name: 'Abspielen' }));
      expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Medien' }));
      await screen.findByRole('dialog', { name: /Medium hinzufügen/ });
      expect(screen.queryByRole('button', { name: 'Pause', hidden: true })).not.toBeInTheDocument();
    });

    it('renders no "Szene" wording in the studio, timeline, edit and layout sheets', async () => {
      vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: DRAFT_WITH_CLIP, assets: [SAMPLE_ASSET] } as BeitragDetailResponse);

      const user = userEvent.setup();
      renderAt('/beitrag/b-1');
      await screen.findByRole('button', { name: 'Medien' });
      expect(screen.queryByText(/Szene/)).toBeNull();

      await user.click(clipEl('clip-1'));
      await user.click(screen.getByRole('button', { name: 'Bearbeiten' }));
      await screen.findByRole('dialog', { name: /Clip bearbeiten/ });
      expect(screen.queryByText(/Szene/)).toBeNull();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      await user.click(screen.getByRole('button', { name: /Layout/ }));
      await screen.findByRole('dialog', { name: /Layout/ });
      expect(screen.queryByText(/Szene/)).toBeNull();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      await user.click(screen.getByRole('button', { name: 'Weiter' }));
      await screen.findByRole('dialog');
      expect(screen.queryByText(/Szene/)).toBeNull();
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
});
