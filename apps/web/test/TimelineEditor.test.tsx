import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Asset, Timeline } from '@videowand/shared';
import { describe, expect, it, vi } from 'vitest';
import { TimelineEditor } from '../src/components/TimelineEditor';
import { WallPreviewCanvas } from '../src/components/WallPreviewCanvas';

function asset(
  id: string,
  typ: 'bild' | 'video' = 'bild',
  dauer?: number,
  size: { breite: number; hoehe: number } = { breite: 1080, hoehe: 1920 },
): Asset {
  return {
    id,
    beitragId: 'b1',
    originalName: `${id}.${typ === 'bild' ? 'png' : 'mp4'}`,
    typ,
    mimeType: typ === 'bild' ? 'image/png' : 'video/mp4',
    breite: size.breite,
    hoehe: size.hoehe,
    dauer,
    groesseBytes: 1000,
    pfad: `/x/${id}`,
    erstelltAm: '2026-01-01T00:00:00Z',
  };
}

const empty: Timeline = { version: 1, clips: [] };

describe('TimelineEditor', () => {
  it('zeigt genau drei Monitor-Spuren und keine separate Ganze-Wand-Spur', () => {
    render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
    expect(screen.queryByText('Ganze Wand')).toBeNull();
    for (const label of ['Monitor 1', 'Monitor 2', 'Monitor 3']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByTestId('track-1')).toBeInTheDocument();
    expect(screen.getByTestId('track-2')).toBeInTheDocument();
    expect(screen.getByTestId('track-3')).toBeInTheDocument();
  });

  it('rendert genau einen einheitlichen vertikalen Playhead und hat keine Canvas-Abspielleiste', () => {
    const { container } = render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
    const playheads = screen.getAllByTestId('timeline-playhead');
    expect(playheads).toHaveLength(1);
    expect(playheads[0]).toHaveStyle({ left: '0%' });
    expect(container.querySelector('.wall-preview .playback')).toBeNull();
  });

  it('verteilt ein Bild über die ganze Wand via Vorlagen-Menü und spannt alle drei Zeilen', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TimelineEditor timeline={empty} assets={[asset('a1')]} bezelPx={99} onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: 'Layout-Vorlagen' }));
    await user.click(await screen.findByRole('menuitem', { name: /Querformat über alle drei verteilen/i }));

    expect(onChange).toHaveBeenCalledTimes(1);
    const next: Timeline = onChange.mock.calls[0][0];
    expect(next.clips).toHaveLength(1);
    expect(next.clips[0]).toMatchObject({
      bereich: 'alle',
      einpassung: 'füllen',
      dauer: 30,
      assetId: 'a1',
    });

    render(<TimelineEditor timeline={next} assets={[asset('a1')]} bezelPx={99} />);
    const clipEl = screen.getByRole('button', { name: /a1\.png, Monitor 1–3/i });
    expect(clipEl).toHaveStyle({ top: '4px', height: 'calc(100% - 8px)' });
  });

  it('legt drei Hochformate mit gleicher Mindestdauer und projektion=monitor an', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const assets = [asset('a1', 'video', 12), asset('a2'), asset('a3', 'video', 20)];
    render(<TimelineEditor timeline={empty} assets={assets} bezelPx={99} onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: 'Layout-Vorlagen' }));
    await user.click(await screen.findByRole('menuitem', { name: /Drei Hochformate nebeneinander/i }));

    const next: Timeline = onChange.mock.calls[0][0];
    expect(next.clips.map((c) => c.bereich)).toEqual([1, 2, 3]);
    expect(next.clips.every((c) => c.projektion === 'monitor')).toBe(true);
    expect(new Set(next.clips.map((c) => c.dauer))).toEqual(new Set([12]));
    expect(next.clips.every((c) => c.start === 0)).toBe(true);
  });

  it('setzt für Querformat auf Einzelmonitor projektion=wand und für Hochformat monitor-Fallback mit Undo', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const landscape = asset('land', 'bild', undefined, { breite: 1920, hoehe: 1080 });
    const { rerender } = render(
      <TimelineEditor timeline={empty} assets={[landscape]} bezelPx={99} onChange={onChange} />,
    );

    await user.click(screen.getByRole('button', { name: 'Clip zu „Monitor 1“ hinzufügen' }));
    expect(onChange.mock.calls[0][0].clips[0].projektion).toBe('wand');

    onChange.mockClear();
    const portrait = asset('port', 'bild', undefined, { breite: 1080, hoehe: 1920 });
    rerender(<TimelineEditor timeline={empty} assets={[portrait]} bezelPx={99} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: 'Clip zu „Monitor 2“ hinzufügen' }));

    const created: Timeline = onChange.mock.calls[0][0];
    expect(created.clips[0].projektion).toBe('monitor');
    expect(screen.getByRole('status')).toHaveTextContent('Monitor 2');

    rerender(<TimelineEditor timeline={created} assets={[portrait]} bezelPx={99} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: 'Als Wand-Ausschnitt' }));
    expect(onChange.mock.calls[1][0].clips[0].projektion).toBe('wand');
  });

  it('lehnt Änderungen mit Überschneidung ab und zeigt eine Konfliktmeldung', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const timeline: Timeline = {
      version: 1,
      clips: [
        { id: 'c1', assetId: 'a1', bereich: 1, projektion: 'monitor', start: 0, dauer: 10, einpassung: 'füllen' },
        { id: 'c2', assetId: 'a2', bereich: 2, projektion: 'monitor', start: 0, dauer: 10, einpassung: 'füllen' },
      ],
    };
    render(
      <TimelineEditor
        timeline={timeline}
        assets={[asset('a1'), asset('a2')]}
        bezelPx={99}
        onChange={onChange}
      />,
    );
    await user.click(screen.getByText('a1.png'));

    // Wechsel auf „Alle“ (Ganze Wand) kollidiert mit Monitor 2
    const bereichGroup = screen.getByRole('group', { name: 'Bereich' });
    await user.click(within(bereichGroup).getByRole('button', { name: 'Alle' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Konflikt: Clips dürfen sich auf demselben Monitor oder mit „Ganze Wand“ nicht überschneiden.',
    );

    // Gültige Änderung geht durch
    fireEvent.change(screen.getByLabelText('Startzeit (Sekunden)'), { target: { value: '12' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].clips[0].start).toBe(12);
  });

  it('blendet im Lesemodus Bearbeitungselemente aus', async () => {
    const user = userEvent.setup();
    const timeline: Timeline = {
      version: 1,
      clips: [{ id: 'c1', assetId: 'a1', bereich: 1, projektion: 'monitor', start: 0, dauer: 10, einpassung: 'füllen' }],
    };
    render(<TimelineEditor timeline={timeline} assets={[asset('a1')]} bezelPx={99} readOnly />);
    expect(screen.queryByRole('button', { name: 'Layout-Vorlagen' })).toBeNull();
    await user.click(screen.getByText('a1.png'));
    expect(screen.queryByRole('button', { name: 'Clip entfernen' })).toBeNull();
    expect(screen.queryByLabelText('Startzeit (Sekunden)')).toBeNull();
    expect(within(screen.getByLabelText('Zeitleiste')).queryAllByRole('button', { name: /hinzufügen/ })).toHaveLength(0);
  });

  it('pausiert gecachte Videos im WallPreviewCanvas, wenn kein aktiver Clip das Asset nutzt', () => {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origCreateElement = document.createElement.bind(document);
    const createdVideos: HTMLVideoElement[] = [];

    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      clip: vi.fn(),
      drawImage: vi.fn(),
      strokeRect: vi.fn(),
      fillText: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'top',
    };
    HTMLCanvasElement.prototype.getContext = vi.fn(() => mockCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      const el = origCreateElement(tag, options);
      if (tag === 'video') {
        const video = el as HTMLVideoElement;
        let isPaused = false;
        Object.defineProperty(video, 'readyState', { configurable: true, get: () => 4 });
        Object.defineProperty(video, 'paused', { configurable: true, get: () => isPaused });
        vi.spyOn(video, 'play').mockImplementation(async () => { isPaused = false; });
        vi.spyOn(video, 'pause').mockImplementation(() => { isPaused = true; });
        createdVideos.push(video);
      }
      return el;
    }) as typeof document.createElement);

    try {
      const videoAsset = asset('v1', 'video', 15);
      const timeline: Timeline = {
        version: 1,
        clips: [{ id: 'c1', assetId: 'v1', bereich: 1, projektion: 'monitor', start: 0, dauer: 5, einpassung: 'füllen' }],
      };
      const { rerender } = render(
        <WallPreviewCanvas
          bezelPx={99}
          timeline={timeline}
          assets={[videoAsset]}
          currentTime={1}
          playing
        />,
      );
      expect(createdVideos).toHaveLength(1);
      expect(createdVideos[0]!.pause).not.toHaveBeenCalled();

      rerender(
        <WallPreviewCanvas
          bezelPx={99}
          timeline={timeline}
          assets={[videoAsset]}
          currentTime={6}
          playing
        />,
      );
      expect(createdVideos[0]!.pause).toHaveBeenCalledTimes(1);
    } finally {
      createSpy.mockRestore();
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it('platziert Lineal und Monitore-Kopfzelle explizit im Timeline-Grid (kein Ueberlappen unten links)', () => {
    render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
    const ruler = screen.getByRole('slider', { name: 'Abspielposition' });
    expect(ruler).toHaveStyle({ gridColumn: '2', gridRow: '1' });

    const headerCell = screen.getByText('Monitore').closest('div');
    expect(headerCell).not.toBeNull();
    expect(headerCell).toHaveStyle({ gridColumn: '1', gridRow: '1' });
  });

  it('rendert WallPreviewCanvas in adaptivem Stage-Container ohne max-w-4xl-Begrenzung', () => {
    const { container } = render(
      <WallPreviewCanvas bezelPx={99} timeline={empty} assets={[]} currentTime={0} playing={false} />,
    );
    const stage = container.querySelector('.wall-stage') as HTMLElement | null;
    expect(stage).not.toBeNull();
    expect(Number(stage?.style.getPropertyValue('--wall-aspect'))).toBeCloseTo(3438 / 1920, 4);

    const frame = stage?.querySelector('.wall-stage-frame') ?? null;
    expect(frame).not.toBeNull();
    const canvas = frame?.querySelector('canvas') ?? null;
    expect(canvas).not.toBeNull();
    expect(canvas).toHaveAttribute('width', '1920');
    expect(container.querySelector('.max-w-4xl')).toBeNull();
  });

  it('zeigt Poster-Fallback und lädt Vorschau nach bei 202→200 auf /preview', async () => {
    vi.useFakeTimers();
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origCreateElement = document.createElement.bind(document);
    const origImage = globalThis.Image;
    const createdVideos: HTMLVideoElement[] = [];
    const createdImages: HTMLImageElement[] = [];

    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      clip: vi.fn(),
      drawImage: vi.fn(),
      strokeRect: vi.fn(),
      fillText: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'top',
    };
    HTMLCanvasElement.prototype.getContext = vi.fn(() => mockCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      const el = origCreateElement(tag, options);
      if (tag === 'video') {
        createdVideos.push(el as HTMLVideoElement);
      }
      return el;
    }) as typeof document.createElement);

    globalThis.Image = class extends origImage {
      constructor() {
        super();
        createdImages.push(this);
      }
    } as typeof Image;

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    try {
      const videoAsset = asset('v1', 'video', 15);
      const timeline: Timeline = {
        version: 1,
        clips: [{ id: 'c1', assetId: 'v1', bereich: 1, projektion: 'monitor', start: 0, dauer: 5, einpassung: 'füllen' }],
      };
      render(
        <WallPreviewCanvas
          bezelPx={99}
          timeline={timeline}
          assets={[videoAsset]}
          currentTime={0}
          playing={false}
        />,
      );

      expect(createdVideos).toHaveLength(1);
      expect(createdVideos[0]!.src).toContain('/api/assets/v1/preview');

      await act(async () => {
        fireEvent.error(createdVideos[0]!);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenLastCalledWith('/api/assets/v1/preview', { method: 'HEAD', cache: 'no-store' });
      expect(screen.getByTestId('video-preview-processing')).toBeInTheDocument();

      expect(createdImages).toHaveLength(1);
      const posterImg = createdImages[0]!;
      expect(posterImg.src).toContain('/api/assets/v1/poster');
      Object.defineProperty(posterImg, 'complete', { configurable: true, get: () => true });
      Object.defineProperty(posterImg, 'naturalWidth', { configurable: true, get: () => 320 });

      await act(async () => {
        fireEvent.load(posterImg);
      });
      expect(mockCtx.drawImage).toHaveBeenCalledWith(posterImg, expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(createdVideos[0]!.src).toContain('/api/assets/v1/preview?v=');

      await act(async () => {
        fireEvent(createdVideos[0]!, new Event('loadeddata'));
      });
      expect(screen.queryByTestId('video-preview-processing')).toBeNull();
    } finally {
      fetchSpy.mockRestore();
      createSpy.mockRestore();
      globalThis.Image = origImage;
      HTMLCanvasElement.prototype.getContext = origGetContext;
      vi.useRealTimers();
    }
  });
});
