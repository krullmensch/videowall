import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Asset, Timeline } from '@videowand/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MediaLibrary } from '../src/components/MediaLibrary';
import { WallPreviewCanvas } from '../src/components/WallPreviewCanvas';
import { Toaster } from '../src/components/ui/Toaster';

function videoAsset(id: string): Asset {
  return {
    id,
    beitragId: 'b1',
    originalName: `${id}.mov`,
    typ: 'video',
    mimeType: 'video/quicktime',
    breite: 1920,
    hoehe: 1080,
    dauer: 10,
    groesseBytes: 1000,
    pfad: `/x/${id}`,
    erstelltAm: '2026-01-01T00:00:00Z',
  };
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

function renderLibrary(assets: Asset[]) {
  return render(
    <MediaLibrary
      beitragId="b1"
      ensureBeitrag={async () => 'b1'}
      assets={assets}
      selectedAssetIds={[]}
      onToggleSelect={() => undefined}
      onUploaded={async () => undefined}
    />,
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('MediaLibrary Vorschau-Status', () => {
  it('zeigt Fortschritt während die Vorschau erstellt wird und blendet ihn aus, wenn sie fertig ist', async () => {
    vi.useFakeTimers();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ status: 'processing', progress: 42 }))
      .mockResolvedValueOnce(json({ status: 'ready' }));

    renderLibrary([videoAsset('v1')]);
    render(<Toaster />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(fetchSpy).toHaveBeenCalledWith('/api/assets/v1/preview/status', expect.objectContaining({ method: 'GET' }));
    expect(screen.getByTestId('asset-preview-processing')).toBeInTheDocument();
    expect(screen.getByText('Hochgeladen')).toBeInTheDocument();
    expect(screen.getByText('Vorschau wird konvertiert')).toBeInTheDocument();
    expect(screen.getByText(/Der Upload selbst ist schon fertig/)).toBeInTheDocument();
    // jsdom kann kein MOV abspielen → einmaliger Hinweis auf Safari
    expect(screen.getByText('Upload fertig – Vorschau wird konvertiert')).toBeInTheDocument();
    expect(screen.getByText(/Safari spielt MOV/)).toBeInTheDocument();
    expect(screen.getByText('42 %')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: /Vorschau für v1.mov/ })).toHaveAttribute('aria-valuenow', '42');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('asset-preview-processing')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('zeigt einen unbestimmten Balken ohne Prozentwert und einen Fehlerzustand', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ status: 'processing' }))
      .mockResolvedValueOnce(json({ status: 'failed' }));

    renderLibrary([videoAsset('v2')]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const bar = screen.getByRole('progressbar', { name: /Vorschau für v2.mov/ });
    expect(bar).not.toHaveAttribute('aria-valuenow');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.getByTestId('asset-preview-failed')).toHaveTextContent('Vorschau fehlgeschlagen');
  });

  it('fragt bei Bildern keinen Vorschau-Status ab', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderLibrary([{ ...videoAsset('i1'), typ: 'bild', mimeType: 'image/png' }]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('WallPreviewCanvas Vorschau-Overlay', () => {
  it('zeigt ein großes Overlay mit Fortschritt über dem Clip-Bereich', async () => {
    vi.useFakeTimers();
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const target: Record<string | symbol, unknown> = {};
    const mockCtx = new Proxy(target, {
      get: (t, k) => {
        if (!(k in t)) t[k] = vi.fn();
        return t[k];
      },
    });
    HTMLCanvasElement.prototype.getContext = vi.fn(() => mockCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    const createdVideos: HTMLVideoElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      const el = origCreateElement(tag, options);
      if (tag === 'video') createdVideos.push(el as HTMLVideoElement);
      return el;
    }) as typeof document.createElement);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 202, headers: { 'X-Preview-Progress': '37' } }),
    );

    try {
      const timeline: Timeline = {
        version: 1,
        clips: [{ id: 'c1', assetId: 'v3', bereich: 2, projektion: 'monitor', start: 0, dauer: 5, einpassung: 'füllen' }],
      };
      render(
        <WallPreviewCanvas bezelPx={99} timeline={timeline} assets={[videoAsset('v3')]} currentTime={0} playing={false} />,
      );
      // Ohne src: Feature-Probe von canPlayType, kein Wiedergabe-Element.
      const playbackVideos = createdVideos.filter((v) => v.getAttribute('src'));
      expect(playbackVideos).toHaveLength(1);
      await act(async () => {
        fireEvent.error(playbackVideos[0]!);
        await vi.advanceTimersByTimeAsync(0);
      });

      const overlay = screen.getByTestId('video-preview-processing-overlay');
      expect(overlay).toHaveTextContent('Upload fertig');
      expect(overlay).toHaveTextContent('Vorschau wird konvertiert…');
      expect(overlay).toHaveTextContent('37 %');
      expect(overlay.style.left).not.toBe('0%');
      expect(overlay.style.width).not.toBe('100%');
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it('zeigt das Overlay auch für einen Clip außerhalb des Playheads (Status per /preview/status)', async () => {
    vi.useFakeTimers();
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const target: Record<string | symbol, unknown> = {};
    const mockCtx = new Proxy(target, {
      get: (t, k) => {
        if (!(k in t)) t[k] = vi.fn();
        return t[k];
      },
    });
    HTMLCanvasElement.prototype.getContext = vi.fn(() => mockCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ status: 'processing', progress: 64 }))
      .mockResolvedValueOnce(json({ status: 'ready' }));

    try {
      const timeline: Timeline = {
        version: 1,
        clips: [{ id: 'c1', assetId: 'v4', bereich: 3, projektion: 'monitor', start: 20, dauer: 5, einpassung: 'füllen' }],
      };
      render(
        <WallPreviewCanvas bezelPx={99} timeline={timeline} assets={[videoAsset('v4')]} currentTime={0} playing={false} />,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fetchSpy).toHaveBeenCalledWith('/api/assets/v4/preview/status', expect.objectContaining({ method: 'GET' }));
      expect(screen.getByTestId('video-preview-processing-overlay')).toHaveTextContent('64 %');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(screen.queryByTestId('video-preview-processing-overlay')).toBeNull();
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });
});

describe('browserPlayback', () => {
  it('spielt MOV direkt ab und gibt keinen Browser-Hinweis, wenn der Browser QuickTime kann', async () => {
    vi.resetModules();
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((mime: string) =>
      mime === 'video/quicktime' ? 'maybe' : '',
    );
    const mod = await import('../src/lib/browserPlayback');
    expect(mod.canPlayOriginalDirectly(videoAsset('s1'))).toBe(true);
    expect(mod.fasterBrowserHint(videoAsset('s1'))).toBeNull();
  });

  it('gibt für MP4 keinen Hinweis und nutzt die Server-Vorschau', async () => {
    vi.resetModules();
    const mod = await import('../src/lib/browserPlayback');
    const mp4 = { ...videoAsset('m1'), originalName: 'm1.mp4', mimeType: 'video/mp4' };
    expect(mod.canPlayOriginalDirectly(mp4)).toBe(false);
    expect(mod.fasterBrowserHint(mp4)).toBeNull();
  });
});
