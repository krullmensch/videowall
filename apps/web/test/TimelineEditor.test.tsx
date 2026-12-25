import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { defaultProjektionForAsset, MAX_VERSCHIEBUNG_PX, type Asset, type Timeline } from '@videowand/shared';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipInspector, CONFLICT_MESSAGE, MultiClipInspector, TimelineEditor, TIMELINE_LABEL_WIDTH_PX, timelineContentWidth } from '../src/components/TimelineEditor';
import { WallPreviewCanvas } from '../src/components/WallPreviewCanvas';
import { insertAssets } from '../src/lib/timelineOps';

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

/** jsdom ordnet calc()-Ausdrücke um; die Erwartung durchläuft dieselbe Normalisierung. */
function gridWidth(viewDuration: number): string {
  const el = document.createElement('div');
  el.style.width = timelineContentWidth(viewDuration);
  return el.style.width;
}

/** Zahlenfelder übernehmen erst bei Enter oder Verlassen. */
function setNumber(label: string, value: string) {
  const field = screen.getByLabelText(label);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}

/** `onInsert` steht hier für die Seite: das erste Medium gilt als angehakt. */
function Harness({
  initial = empty,
  assets,
  onChange,
}: {
  initial?: Timeline;
  assets: Asset[];
  onChange?: (t: Timeline) => void;
}) {
  const [timeline, setTimeline] = useState<Timeline>(initial);
  const change = (next: Timeline) => {
    onChange?.(next);
    setTimeline(next);
  };
  return (
    <TimelineEditor
      timeline={timeline}
      assets={assets}
      bezelPx={99}
      onChange={change}
      onInsert={(bereich) => change(insertAssets(timeline, assets.slice(0, 1), bereich, 0).timeline)}
    />
  );
}

describe('TimelineEditor', () => {
  it('bricht die Transportleiste in schmalen Spalten um, statt seitlich zu scrollen', () => {
    render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
    const bar = screen.getByRole('button', { name: 'Zum Anfang' }).parentElement!;
    expect(bar).toHaveClass('flex-wrap');
    expect(bar).not.toHaveClass('overflow-x-auto');
  });

  it('zeigt genau drei Monitor-Spuren und keine separate Ganze-Wand-Spur', () => {
    render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
    expect(screen.queryByText('Ganze Wand')).toBeNull();
    for (const label of ['1', '2', '3']) {
      expect(screen.getByText(label, { selector: 'span.font-mono' })).toBeInTheDocument();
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

  it('spannt einen Wand-Clip über alle drei Zeilen', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [{ id: 'c1', assetId: 'a1', bereich: 'alle', start: 0, dauer: 30, einpassung: 'füllen' }],
    };
    render(<TimelineEditor timeline={timeline} assets={[asset('a1')]} bezelPx={99} />);
    const clipEl = screen.getByRole('button', { name: /a1\.png, Monitor 1–3/i });
    expect(clipEl).toHaveStyle({ top: '4px', height: 'calc(100% - 8px)' });
  });

  it('setzt auf Einzelmonitor die Standard-Projektion und bietet beim Hochformat den Wand-Ausschnitt an', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const landscape = asset('land', 'bild', undefined, { breite: 1920, hoehe: 1080 });
    const first = render(<Harness assets={[landscape]} onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: 'Clip zu „Monitor 1“ hinzufügen' }));
    expect(onChange.mock.calls[0][0].clips[0].projektion).toBe(defaultProjektionForAsset(landscape, 1));
    first.unmount();

    onChange.mockClear();
    const portrait = asset('port', 'bild', undefined, { breite: 1080, hoehe: 1920 });
    render(<Harness assets={[portrait]} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: 'Clip zu „Monitor 2“ hinzufügen' }));

    const created: Timeline = onChange.mock.calls[0][0];
    expect(created.clips[0].projektion).toBe('monitor');
    expect(screen.getByRole('status')).toHaveTextContent('Monitor 2');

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
    const bereichGroup = screen.getByRole('group', { name: 'Monitor des Clips' });
    await user.click(within(bereichGroup).getByRole('button', { name: 'Alle' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Konflikt: Clips dürfen sich auf demselben Monitor oder mit „Ganze Wand“ nicht überschneiden.',
    );

    // Gültige Änderung geht durch
    setNumber('Startzeit (Sekunden)', '12');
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
    expect(screen.queryByRole('button', { name: /Querformat über alle drei verteilen/i })).toBeNull();
    await user.click(screen.getByText('a1.png'));
    expect(screen.queryByRole('button', { name: 'Clip entfernen' })).toBeNull();
    expect(screen.queryByLabelText('Startzeit (Sekunden)')).toBeNull();
    expect(within(screen.getByLabelText('Zeitleiste')).queryAllByRole('button', { name: /hinzufügen/ })).toHaveLength(0);
  });

  it('zeigt im Standard-Zoom eine 1-Minuten-Skala in 5-s-Schritten', () => {
    render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
    const ruler = screen.getByRole('slider', { name: 'Abspielposition' });
    const labels = Array.from(ruler.querySelectorAll('span'))
      .map((el) => el.textContent)
      .filter((t): t is string => Boolean(t));
    expect(labels).toEqual(Array.from({ length: 13 }, (_, i) => `${i * 5}s`));
    expect(ruler.parentElement!.style.width).toBe(gridWidth(60));
    expect(screen.queryByTestId('duration-warning')).toBeNull();
    expect(screen.queryByTestId('timeline-one-minute-marker')).toBeNull();
  });

  it('zeigt keinen Hinweis bei genau 60 s', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [{ id: 'c1', assetId: 'a1', bereich: 1, projektion: 'monitor', start: 30, dauer: 30, einpassung: 'füllen' }],
    };
    render(<TimelineEditor timeline={timeline} assets={[asset('a1')]} bezelPx={99} />);
    expect(screen.queryByTestId('duration-warning')).toBeNull();
  });

  it('warnt bei einem hinzugefügten Video über 60 s und zeigt die 1-Minuten-Markierung', async () => {
    const user = userEvent.setup();
    render(<Harness assets={[asset('long', 'video', 90)]} />);
    expect(screen.queryByTestId('duration-warning')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Clip zu „Monitor 1“ hinzufügen' }));

    const warning = screen.getByTestId('duration-warning');
    expect(warning).toHaveAttribute('role', 'alert');
    expect(warning).toHaveTextContent(
      'Hinweis: Dein Beitrag ist länger als 1 Minute und wird womöglich abgelehnt. Empfohlen sind 30–45 Sekunden (max. 60 Sekunden).',
    );
    const marker = screen.getByTestId('timeline-one-minute-marker');
    // 90 s → Ansicht 95 s, 1-Minuten-Grenze bei 60/95
    expect(marker).toHaveStyle({ left: `${(60 / 95) * 100}%` });
    const ruler = screen.getByRole('slider', { name: 'Abspielposition' });
    expect(ruler.parentElement!.style.width).toBe(gridWidth(95));
    expect(screen.getByTestId('timeline-total')).toHaveClass('text-amber-300');
  });

  it('warnt, wenn ein Bild-Clip über 60 s hinaus verlängert wird', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [{ id: 'c1', assetId: 'a1', bereich: 1, projektion: 'monitor', start: 0, dauer: 10, einpassung: 'füllen' }],
    };
    render(<Harness initial={timeline} assets={[asset('a1')]} />);
    fireEvent.click(screen.getByText('a1.png'));
    expect(screen.queryByTestId('duration-warning')).toBeNull();

    setNumber('Dauer (Sekunden)', '70');
    expect(screen.getByTestId('duration-warning')).toBeInTheDocument();
    expect(screen.getByTestId('timeline-one-minute-marker')).toBeInTheDocument();

    setNumber('Dauer (Sekunden)', '40');
    expect(screen.queryByTestId('duration-warning')).toBeNull();

    setNumber('Startzeit (Sekunden)', '25');
    expect(screen.getByTestId('duration-warning')).toBeInTheDocument();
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

  it('zeigt im Clip-Inspektor kein „Start im Video“-/In-Punkt-Numerikfeld', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [
        { id: 'c1', assetId: 'vid', bereich: 1, projektion: 'monitor', start: 0, dauer: 5, inPunkt: 2, einpassung: 'füllen' },
      ],
    };
    render(
      <TimelineEditor timeline={timeline} assets={[asset('vid', 'video', 30)]} bezelPx={99} selectedClipIds={['c1']} />,
    );
    expect(screen.queryByLabelText(/In-Punkt/)).toBeNull();
    expect(screen.queryByLabelText(/Start im Video/)).toBeNull();
    // Start- und Dauer-Felder bleiben erhalten
    expect(screen.getByLabelText('Startzeit (Sekunden)')).toBeInTheDocument();
    expect(screen.getByLabelText('Dauer (Sekunden)')).toBeInTheDocument();
  });

  it('stellt geloopte Videos über ihre Quelllänge hinaus als DAW-Loop-Segmente dar und unterstützt Drag-Stretching mit Einrasten', () => {
    const vid = asset('v10', 'video', 10);
    const initial: Timeline = {
      version: 1,
      clips: [{ id: 'c1', assetId: 'v10', bereich: 1, projektion: 'monitor', start: 0, dauer: 10, inPunkt: 0, einpassung: 'füllen' }],
    };
    const onChange = vi.fn();
    const { container, rerender } = render(
      <TimelineEditor timeline={initial} assets={[vid]} bezelPx={99} selectedClipIds={['c1']} onChange={onChange} />,
    );

    // Noch nicht geloopt -> keine Loop-Segmente und kein Badge
    expect(screen.queryAllByTestId('clip-loop-segment')).toHaveLength(0);
    expect(screen.queryByTestId('clip-loop-badge')).toBeNull();

    // Dauer über ClipInspector auf 25s setzen -> 3 DAW-Segmente + Loop-Badge
    setNumber('Dauer (Sekunden)', '25');
    expect(onChange).toHaveBeenCalledTimes(1);
    const stretched: Timeline = onChange.mock.calls[0][0];
    expect(stretched.clips[0].dauer).toBe(25);

    rerender(<TimelineEditor timeline={stretched} assets={[vid]} bezelPx={99} selectedClipIds={['c1']} onChange={onChange} />);
    const segments = screen.getAllByTestId('clip-loop-segment');
    expect(segments).toHaveLength(3);
    expect(segments[0]).toHaveAttribute('data-is-loop', 'false');
    expect(segments[1]).toHaveAttribute('data-is-loop', 'true');
    expect(segments[1]).toHaveTextContent('×2');
    expect(segments[2]).toHaveTextContent('×3');
    for (const seg of segments) expect(seg.querySelector('[class*="bg-black/50"]')).toBeNull();
    expect(screen.getByTestId('clip-loop-badge')).toHaveTextContent('Wiederholungen · 2.5× (10.0 s)');
    expect(container.querySelector('[data-clip-id="c1"]')!.getAttribute('aria-label')).toMatch(/, 3 Wiederholungen$/);

    // Zurück unter Videolänge -> Loop-Segmente verschwinden wieder
    rerender(
      <TimelineEditor
        timeline={{ ...stretched, clips: [{ ...stretched.clips[0], dauer: 8 }] }}
        assets={[vid]}
        bezelPx={99}
        selectedClipIds={['c1']}
        onChange={onChange}
      />,
    );
    expect(screen.queryAllByTestId('clip-loop-segment')).toHaveLength(0);

    // Drag am rechten Trim-Griff: 600px Lane => 10px = 1s; +98px (~19.8s) rastet auf exakt 20.0s ein, mit Alt ungerastert
    onChange.mockClear();
    rerender(<TimelineEditor timeline={initial} assets={[vid]} bezelPx={99} selectedClipIds={['c1']} onChange={onChange} />);
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 600, height: 120, right: 600, bottom: 120, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    try {
      const trimHandle = container.querySelector('.trim')!;
      const down = createEvent.pointerDown(trimHandle);
      Object.defineProperty(down, 'clientX', { value: 100 });
      Object.defineProperty(down, 'clientY', { value: 20 });
      fireEvent(trimHandle, down);

      const moveSnap = createEvent.pointerMove(window);
      Object.defineProperty(moveSnap, 'clientX', { value: 198 }); // +9.8s -> 19.8s -> snappt auf 20s
      Object.defineProperty(moveSnap, 'clientY', { value: 20 });
      fireEvent(window, moveSnap);
      expect(screen.getAllByTestId('clip-loop-segment')).toHaveLength(2);

      const up = createEvent.pointerUp(window);
      fireEvent(window, up);
      expect(onChange.mock.calls[0][0].clips[0].dauer).toBe(20);

      // Mit Alt kein Einrasten
      onChange.mockClear();
      fireEvent(trimHandle, down);
      const moveAlt = createEvent.pointerMove(window);
      Object.defineProperty(moveAlt, 'clientX', { value: 198 });
      Object.defineProperty(moveAlt, 'clientY', { value: 20 });
      Object.defineProperty(moveAlt, 'altKey', { value: true });
      fireEvent(window, moveAlt);
      fireEvent(window, createEvent.pointerUp(window));
      expect(onChange.mock.calls[0][0].clips[0].dauer).toBe(19.8);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('rastet beim Trimmen auf genau 60 s ein, ohne Längenwarnung oder Konflikt', () => {
    const onChange = vi.fn();
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 600, height: 120, right: 600, bottom: 120, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    try {
      const timeline: Timeline = {
        version: 1,
        clips: [{ id: 'c1', assetId: 'a1', bereich: 1, projektion: 'monitor', start: 0.1, dauer: 50.2, einpassung: 'füllen' }],
      };
      const { container } = render(
        <TimelineEditor timeline={timeline} assets={[asset('a1')]} bezelPx={99} onChange={onChange} />,
      );
      const handle = container.querySelector('.trim')!;
      for (const [type, target, x] of [
        ['pointerDown', handle, 100],
        ['pointerMove', window, 196],
        ['pointerUp', window, 196],
      ] as const) {
        const event = createEvent[type](target);
        Object.defineProperty(event, 'clientX', { value: x });
        Object.defineProperty(event, 'clientY', { value: 20 });
        fireEvent(target, event);
      }
      const clip = onChange.mock.calls[0][0].clips[0];
      expect(clip.start + clip.dauer).toBeCloseTo(60, 6);
      expect(screen.queryByTestId('duration-warning')).toBeNull();
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('zeigt Dateiname und Dauer in einer Leiste unter den Vorschaubildern', () => {
    const timeline: Timeline = {
      version: 1,
      clips: [{ id: 'c1', assetId: 'a1', bereich: 1, projektion: 'monitor', start: 0, dauer: 30, einpassung: 'füllen' }],
    };
    render(<TimelineEditor timeline={timeline} assets={[asset('a1')]} bezelPx={99} selectedClipIds={['c1']} />);
    const bar = screen.getByTestId('clip-label-bar');
    expect(bar).toHaveTextContent('a1.png');
    expect(bar).toHaveTextContent('30.0s');
    expect(bar).toHaveClass('h-[20px]', 'bg-[#27272f]');
    expect(bar.closest('[data-clip-id]')!.querySelector('.opacity-95')).not.toBeNull();
  });

  it('löst beim Strecken eines Videos über 60 Sekunden sowohl Loop-Segmente als auch die Längenwarnung aus', () => {
    const vid = asset('v20', 'video', 20);
    const timeline: Timeline = {
      version: 1,
      clips: [{ id: 'c1', assetId: 'v20', bereich: 'alle', start: 0, dauer: 70, inPunkt: 0, einpassung: 'füllen' }],
    };
    render(<TimelineEditor timeline={timeline} assets={[vid]} bezelPx={99} />);
    expect(screen.getAllByTestId('clip-loop-segment')).toHaveLength(4);
    expect(screen.getByTestId('duration-warning')).toBeInTheDocument();
  });
  describe('fester Zeitleisten-Maßstab', () => {
    const clip = (dauer: number): Timeline => ({
      version: 1,
      clips: [{ id: 'c1', assetId: 'a1', bereich: 1, projektion: 'monitor', start: 0, dauer, einpassung: 'füllen' }],
    });

    function pointer(type: 'pointerDown' | 'pointerMove' | 'pointerUp', el: Element | Window, clientX: number) {
      const ev = createEvent[type](el);
      Object.defineProperty(ev, 'clientX', { value: clientX });
      Object.defineProperty(ev, 'clientY', { value: 20 });
      fireEvent(el, ev);
    }

    const mockLane = () =>
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, width: 600, height: 120, right: 600, bottom: 120, x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect);

    it('rechnet die Beschriftungsspalte aus dem Maßstab heraus', () => {
      expect(TIMELINE_LABEL_WIDTH_PX).toBe(92);
      expect(timelineContentWidth(60)).toBe('calc(92px + (100% - 92px) * 1)');
      expect(timelineContentWidth(120)).toBe('calc(92px + (100% - 92px) * 2)');
    });

    it.each([
      [60, 60],
      [65, 70],
      [120, 125],
    ])('gibt dem Raster bei %i s Gesamtlänge die Breite für %i s Ansicht', (dauer, view) => {
      render(<TimelineEditor timeline={clip(dauer)} assets={[asset('a1')]} bezelPx={99} />);
      const grid = screen.getByTestId('timeline-grid');
      expect(grid.style.width).toBe(gridWidth(view));
      expect(grid.style.gridTemplateColumns).toBe('92px 1fr');
      expect(grid.parentElement).toHaveClass('overflow-x-scroll');
    });

    it('verkleinert die Ansicht beim Zurückziehen erst nach pointerup', () => {
      const rectSpy = mockLane();
      try {
        const { container } = render(<Harness initial={clip(70)} assets={[asset('a1')]} />);
        const grid = screen.getByTestId('timeline-grid');
        const handle = container.querySelector('.trim')!;
        pointer('pointerDown', handle, 500);
        pointer('pointerMove', window, 100); // 600 px = 75 s => -400 px = -50 s
        expect(screen.getByTestId('timeline-total')).toHaveTextContent('00:20');
        expect(grid.style.width).toBe(gridWidth(75));
        pointer('pointerUp', window, 100);
        expect(grid.style.width).toBe(gridWidth(60));
      } finally {
        rectSpy.mockRestore();
      }
    });

    it('behält die größte Ansicht bis zum Loslassen, damit nichts unter der Maus springt', () => {
      const rectSpy = mockLane();
      try {
        const { container } = render(<Harness initial={clip(10)} assets={[asset('a1')]} />);
        const grid = screen.getByTestId('timeline-grid');
        const block = container.querySelector('[data-clip-id="c1"]')!;
        pointer('pointerDown', block, 100);
        pointer('pointerMove', window, 900); // +80 s => Ende 90 s
        expect(grid.style.width).toBe(gridWidth(95));
        pointer('pointerMove', window, 100);
        expect(grid.style.width).toBe(gridWidth(95));
        pointer('pointerUp', window, 100);
        expect(grid.style.width).toBe(gridWidth(60));
      } finally {
        rectSpy.mockRestore();
      }
    });

    it('führt den Clip beim Scrollen ohne Mausbewegung mit', () => {
      const rectSpy = mockLane();
      const onChange = vi.fn();
      try {
        const { container } = render(
          <TimelineEditor timeline={clip(10)} assets={[asset('a1')]} bezelPx={99} onChange={onChange} />,
        );
        const scroller = screen.getByTestId('timeline-grid').parentElement!;
        Object.defineProperty(scroller, 'scrollLeft', { value: 0, writable: true });
        const block = container.querySelector('[data-clip-id="c1"]')!;
        pointer('pointerDown', block, 100);
        pointer('pointerMove', window, 130); // +3 s
        scroller.scrollLeft = 50;
        fireEvent.scroll(scroller); // +5 s
        pointer('pointerUp', window, 130);
        expect(onChange.mock.calls[0][0].clips[0].start).toBe(8);
      } finally {
        rectSpy.mockRestore();
      }
    });

    it('rechnet Scrollen während des Ziehens in die Verschiebung ein', () => {
      const rectSpy = mockLane();
      const onChange = vi.fn();
      try {
        const { container } = render(
          <TimelineEditor timeline={clip(10)} assets={[asset('a1')]} bezelPx={99} onChange={onChange} />,
        );
        const scroller = screen.getByTestId('timeline-grid').parentElement!;
        Object.defineProperty(scroller, 'scrollLeft', { value: 20, writable: true });
        const block = container.querySelector('[data-clip-id="c1"]')!;
        pointer('pointerDown', block, 100);
        scroller.scrollLeft = 70;
        pointer('pointerMove', window, 130); // (30 px + 50 px) * 0,1 s/px
        pointer('pointerUp', window, 130);
        expect(onChange.mock.calls[0][0].clips[0].start).toBe(8);
      } finally {
        rectSpy.mockRestore();
      }
    });
  });

  describe('externe Wiedergabe-Steuerung', () => {
    const demo: Timeline = {
      version: 1,
      clips: [{ id: 'c1', assetId: 'v1', bereich: 'alle', projektion: 'wand', start: 0, dauer: 10, einpassung: 'füllen' }],
    };
    const assets = [asset('v1', 'video', 10)];

    beforeEach(() => {
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    });

    it('starts playback from 0 when playbackCommand switches to play-from-start', () => {
      const { rerender } = render(
        <TimelineEditor timeline={demo} assets={assets} bezelPx={99} playbackCommand="stop" />,
      );
      expect(screen.getByRole('button', { name: 'Abspielen' })).toBeInTheDocument();
      rerender(<TimelineEditor timeline={demo} assets={assets} bezelPx={99} playbackCommand="play-from-start" />);
      expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
      rerender(<TimelineEditor timeline={demo} assets={assets} bezelPx={99} playbackCommand="stop" />);
      expect(screen.getByRole('button', { name: 'Abspielen' })).toBeInTheDocument();
    });

    it('starts playback when timeline and command arrive in the same render', () => {
      const { rerender } = render(<TimelineEditor timeline={empty} assets={assets} bezelPx={99} playbackCommand={null} />);
      rerender(<TimelineEditor timeline={demo} assets={assets} bezelPx={99} playbackCommand="play-from-start" />);
      expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    });

    it('markiert Wand-Vorschau und Timeline-Dock für die Tour', () => {
      const { container } = render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
      expect(container.querySelector('[data-tour="wand"]')).not.toBeNull();
      expect(container.querySelector('[data-tour="timeline"]')).not.toBeNull();
    });
  });

  describe('Undo/Redo-Buttons und Tastenkürzel', () => {
    function UndoHarness({
      initial = empty,
      assets = [],
      selectedClipIds,
      onUndo,
      onRedo,
      canUndo = false,
      canRedo = false,
    }: {
      initial?: Timeline;
      assets?: Asset[];
      selectedClipIds?: string[];
      onUndo: () => void;
      onRedo: () => void;
      canUndo?: boolean;
      canRedo?: boolean;
    }) {
      const [timeline, setTimeline] = useState<Timeline>(initial);
      return (
        <TimelineEditor
          timeline={timeline}
          assets={assets}
          bezelPx={99}
          selectedClipIds={selectedClipIds}
          onChange={setTimeline}
          onUndo={onUndo}
          onRedo={onRedo}
          canUndo={canUndo}
          canRedo={canRedo}
        />
      );
    }

    it('zeigt keine Undo/Redo-Buttons ohne onUndo/onRedo', () => {
      render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
      expect(screen.queryByRole('button', { name: 'Rückgängig' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Wiederholen' })).toBeNull();
    });

    it('aktiviert Undo/Redo je nach Verlauf und ruft die Handler auf', async () => {
      const onUndo = vi.fn();
      const onRedo = vi.fn();
      const user = userEvent.setup();
      const { rerender } = render(<UndoHarness onUndo={onUndo} onRedo={onRedo} />);

      expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Wiederholen' })).toBeDisabled();

      rerender(<UndoHarness onUndo={onUndo} onRedo={onRedo} canUndo canRedo />);
      await user.click(screen.getByRole('button', { name: 'Rückgängig' }));
      expect(onUndo).toHaveBeenCalledTimes(1);
      expect(onRedo).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Wiederholen' }));
      expect(onRedo).toHaveBeenCalledTimes(1);
    });

    it('führt Cmd/Ctrl+Z als Undo und mit Shift als Redo aus (mit preventDefault)', () => {
      const onUndo = vi.fn();
      const onRedo = vi.fn();
      render(<UndoHarness onUndo={onUndo} onRedo={onRedo} canUndo canRedo />);

      // preventDefault wird aufgerufen -> dispatchEvent gibt false zurück
      expect(fireEvent.keyDown(window, { key: 'z', metaKey: true })).toBe(false);
      expect(onUndo).toHaveBeenCalledTimes(1);
      expect(fireEvent.keyDown(window, { key: 'Z', metaKey: true, shiftKey: true })).toBe(false);
      expect(onRedo).toHaveBeenCalledTimes(1);
      expect(fireEvent.keyDown(window, { key: 'z', ctrlKey: true })).toBe(false);
      expect(onUndo).toHaveBeenCalledTimes(2);
      expect(fireEvent.keyDown(window, { key: 'Z', ctrlKey: true, shiftKey: true })).toBe(false);
      expect(onRedo).toHaveBeenCalledTimes(2);

      // Ohne Meta-/Strg-Strang greift das Kürzel nicht.
      fireEvent.keyDown(window, { key: 'z' });
      fireEvent.keyDown(window, { key: 'z', shiftKey: true });
      expect(onUndo).toHaveBeenCalledTimes(2);
      expect(onRedo).toHaveBeenCalledTimes(2);

      // Ein anderes Zeichen mit Strg bleibt unberührt.
      expect(fireEvent.keyDown(window, { key: 's', metaKey: true })).toBe(true);
      expect(onUndo).toHaveBeenCalledTimes(2);
      expect(onRedo).toHaveBeenCalledTimes(2);
    });

    it('ignoriert Cmd+Z, wenn der Fokus in einem Eingabefeld liegt', () => {
      const onUndo = vi.fn();
      const onRedo = vi.fn();
      const oneClip: Timeline = {
        version: 1,
        clips: [{ id: 'c1', assetId: 'a1', bereich: 1, projektion: 'monitor', start: 0, dauer: 10, einpassung: 'füllen' }],
      };
      render(
        <UndoHarness
          initial={oneClip}
          assets={[asset('a1')]}
          selectedClipIds={['c1']}
          onUndo={onUndo}
          onRedo={onRedo}
          canUndo
        />,
      );

      const input = screen.getByLabelText('Startzeit (Sekunden)') as HTMLInputElement;
      input.focus();
      // Eingabefeld hat Fokus: das Kürzel wird ignoriert, kein preventDefault (-> true)
      expect(fireEvent.keyDown(input, { key: 'z', metaKey: true })).toBe(true);
      expect(onUndo).not.toHaveBeenCalled();
      expect(onRedo).not.toHaveBeenCalled();
    });

    it('blendet die Buttons im Lesemodus aus', () => {
      render(
        <TimelineEditor
          timeline={empty}
          assets={[]}
          bezelPx={99}
          readOnly
          onUndo={vi.fn()}
          onRedo={vi.fn()}
          canUndo
        />,
      );
      expect(screen.queryByRole('button', { name: 'Rückgängig' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Wiederholen' })).toBeNull();
    });
  });

  describe('Magnetisches Einrasten', () => {
    // Spurbreite 600 px = 60 s: 10 px = 1 s, Toleranz 8 px = 0,8 s.
    const c = (id: string, bereich: 1 | 2 | 3, start: number, dauer: number, assetId = 'a1') => ({
      id, assetId, bereich, projektion: 'monitor' as const, start, dauer, einpassung: 'füllen' as const,
    });
    const tl = (...clips: Timeline['clips']): Timeline => ({ version: 1, clips });

    function pointer(type: 'pointerDown' | 'pointerMove' | 'pointerUp', el: Element | Window, clientX: number, altKey = false) {
      const ev = createEvent[type](el);
      Object.defineProperty(ev, 'clientX', { value: clientX });
      // Zeile 1, damit horizontales Ziehen die Spur nicht wechselt.
      Object.defineProperty(ev, 'clientY', { value: 20 });
      Object.defineProperty(ev, 'altKey', { value: altKey });
      Object.defineProperty(ev, 'button', { value: 0 });
      fireEvent(el, ev);
    }

    let rectSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, width: 600, height: 120, right: 600, bottom: 120, x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect);
    });
    afterEach(() => rectSpy.mockRestore());

    function setup(initial: Timeline, assets: Asset[] = [asset('a1')]) {
      const onChange = vi.fn();
      const utils = render(<TimelineEditor timeline={initial} assets={assets} bezelPx={99} onChange={onChange} />);
      const block = (id: string) => utils.container.querySelector(`[data-clip-id="${id}"]`)!;
      const last = (id: string) =>
        (onChange.mock.calls.at(-1)![0] as Timeline).clips.find((x) => x.id === id)!;
      const drag = (el: Element, dx: number, altKey = false) => {
        pointer('pointerDown', el, 100);
        pointer('pointerMove', window, 100 + dx, altKey);
        pointer('pointerUp', window, 100 + dx, altKey);
      };
      const trimLeft = (id: string) => block(id).querySelector('.cursor-ew-resize:not(.trim)')!;
      const trimRight = (id: string) => block(id).querySelector('.trim')!;
      return { ...utils, onChange, block, last, drag, trimLeft, trimRight };
    }

    const magnetButton = () => screen.getByRole('button', { name: 'Magnetisches Einrasten' });

    it('rastet beim Verschieben an den Nachbarn an und zeigt nur währenddessen die Hilfslinie', () => {
      const t = setup(tl(c('c1', 1, 0, 10), c('c2', 1, 20, 10)));
      pointer('pointerDown', t.block('c2'), 200);
      pointer('pointerMove', window, 105); // Start 10,5
      expect(screen.getByTestId('timeline-snap-guide')).toBeInTheDocument();
      pointer('pointerUp', window, 105);
      expect(screen.queryByTestId('timeline-snap-guide')).toBeNull();
      expect(t.last('c2').start).toBe(10);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('meldet bei krummen Nachbarkanten keinen Konflikt', () => {
      const t = setup(tl(c('c1', 1, 0.1, 0.2), c('c2', 1, 20, 10)));
      t.drag(t.block('c2'), -192); // Start 0,8 bei Nachbarende 0.30000000000000004
      expect(screen.queryByRole('alert')).toBeNull();
      expect(t.last('c2').start).toBeCloseTo(0.3, 2);
    });

    it('rastet mit dem Ende am Abspielkopf ein', () => {
      const t = setup(tl(c('c1', 1, 0, 5), c('c2', 2, 0, 30)));
      pointer('pointerDown', screen.getByRole('slider', { name: 'Abspielposition' }), 200); // 20 s
      t.drag(t.block('c1'), 145); // Ende 19,5
      expect(t.last('c1').start).toBe(15);
    });

    it('rastet beim Trimmen rechts an fremden Kanten ein, mit Alt nicht', () => {
      const t = setup(tl(c('c1', 1, 0, 5), c('c2', 2, 10.5, 5)));
      t.drag(t.trimRight('c1'), 50);
      expect(t.last('c1').dauer).toBe(10.5);
      t.drag(t.trimRight('c1'), 50, true);
      expect(t.last('c1').dauer).toBe(10);
    });

    it('rastet beim Trimmen links an fremden Kanten ein, mit Alt nicht', () => {
      const t = setup(tl(c('c1', 1, 20, 10), c('c2', 2, 0, 14.5)));
      t.drag(t.trimLeft('c1'), -50);
      expect(t.last('c1')).toMatchObject({ start: 14.5, dauer: 15.5 });
      t.drag(t.trimLeft('c1'), -50, true);
      expect(t.last('c1')).toMatchObject({ start: 15, dauer: 15 });
    });

    it('trimmt links an eine krumme Kante ohne Konfliktmeldung', () => {
      const t = setup(tl(c('c1', 1, 0.1, 0.2), c('c2', 1, 20, 10)));
      t.drag(t.trimLeft('c2'), -192);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(t.last('c2').start).toBeCloseTo(0.3, 2);
    });

    it('lässt die nähere von Loop-Grenze und fremder Kante gewinnen', () => {
      const vid = asset('v', 'video', 10);
      const t = setup(tl({ ...c('c1', 1, 0, 5, 'v'), inPunkt: 0 }, c('c2', 2, 10.5, 5, 'v')), [vid]);
      t.drag(t.trimRight('c1'), 54); // 10,4
      expect(t.last('c1').dauer).toBe(10.5);
      t.drag(t.trimRight('c1'), 51); // 10,1
      expect(t.last('c1').dauer).toBe(10);
    });

    it('lehnt das Trimmen eines einzelnen Clips in seinen Nachbarn ab', () => {
      const t = setup(tl(c('a', 1, 0, 10), c('b', 1, 12, 5)), [asset('a1')]);
      t.drag(t.trimRight('a'), 60);
      expect(t.onChange).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent(CONFLICT_MESSAGE);
    });

    describe('Synchron-Gruppe', () => {
      const vid = asset('v', 'video', 60);
      const g = (id: string, bereich: 1 | 2 | 3) => ({ ...c(id, bereich, 10, 12, 'v'), inPunkt: 5 });
      const sync = () => [g('s1', 1), g('s2', 2), g('s3', 3)];
      const times = (t: ReturnType<typeof setup>) =>
        ['s1', 's2', 's3'].map((id) => [t.last(id).start, t.last(id).dauer, t.last(id).inPunkt]);

      it('bleibt beim Trimmen beider Kanten gleich, mit gemeinsamer Vorschau und einem onChange', () => {
        const t = setup(tl(...sync()), [vid]);
        pointer('pointerDown', t.trimRight('s2'), 100);
        pointer('pointerMove', window, 104); // 0,4 s: die alten Kanten der Gruppe halten nicht fest
        expect(['s1', 's2', 's3'].map((id) => t.block(id).getAttribute('aria-label')!.match(/[\d.]+–[\d.]+/)![0])).toEqual(
          Array(3).fill('10.0–22.4'),
        );
        pointer('pointerUp', window, 104);
        expect(t.onChange).toHaveBeenCalledTimes(1);
        expect(times(t)).toEqual(Array(3).fill([10, 12.4, 5]));

        t.onChange.mockClear();
        t.drag(t.trimLeft('s2'), 20);
        expect(t.onChange).toHaveBeenCalledTimes(1);
        expect(times(t)).toEqual(Array(3).fill([12, 10, 7]));
      });

      it('lehnt das Trimmen ab, wenn auf einem anderen Monitor ein Clip im Weg ist', () => {
        const t = setup(tl(...sync(), c('x', 3, 22, 5)), [vid, asset('a1')]);
        pointer('pointerDown', t.trimRight('s1'), 100);
        pointer('pointerMove', window, 130);
        expect(t.block('s3')).toHaveClass('border-red-400');
        pointer('pointerUp', window, 130);
        expect(t.onChange).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toHaveTextContent(CONFLICT_MESSAGE);
      });

      it('verschiebt weiterhin nur den gegriffenen Clip', () => {
        const t = setup(tl(...sync()), [vid]);
        t.drag(t.block('s1'), 100);
        expect(times(t)).toEqual([[20, 12, 5], [10, 12, 5], [10, 12, 5]]);
      });

      it('ändert die Zeiten im Inspektor gemeinsam und auf Wunsch nur einen Monitor', async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        const { container } = render(<Harness initial={tl(...sync())} assets={[vid]} onChange={onChange} />);
        const dauern = () => (onChange.mock.calls.at(-1)![0] as Timeline).clips.map((x) => x.dauer);
        const pick = (id: string) => fireEvent.click(container.querySelector(`[data-clip-id="${id}"]`)!);
        const single = () => screen.getByRole('button', { name: 'Nur diesen Monitor ändern' });
        pick('s1');
        expect(screen.getByLabelText('Dauer (Sekunden)')).toHaveAccessibleDescription('Startzeit und Dauer gelten für Monitor 1, 2 und 3.');
        setNumber('Dauer (Sekunden)', '16');
        expect(dauern()).toEqual([16, 16, 16]);

        await user.click(single());
        expect(single()).toHaveAttribute('aria-pressed', 'true');
        pick('s2');
        expect(single()).toHaveAttribute('aria-pressed', 'false');
        pick('s1');
        expect(single()).toHaveAttribute('aria-pressed', 'false');

        await user.click(single());
        setNumber('Dauer (Sekunden)', '8');
        expect(dauern()).toEqual([8, 16, 16]);
        expect(screen.queryByRole('button', { name: 'Nur diesen Monitor ändern' })).toBeNull();
      });

      it('bietet bei ausgewählter Gruppe eine gemeinsame Dauer an', () => {
        const onChange = vi.fn();
        render(<Harness initial={tl(...sync())} assets={[vid]} onChange={onChange} />);
        fireEvent.keyDown(window, { key: 'a', metaKey: true });
        expect(screen.getByText('Gilt für Monitor 1, 2 und 3.')).toBeInTheDocument();
        setNumber('Dauer (Sekunden)', '16');
        expect(onChange).toHaveBeenCalledTimes(1);
        expect((onChange.mock.calls[0][0] as Timeline).clips.map((x) => x.dauer)).toEqual([16, 16, 16]);
      });
    });

    it('ist standardmäßig an und folgt ausgeschaltet dem Zeiger, auch an der Loop-Grenze', async () => {
      const user = userEvent.setup();
      const vid = asset('v', 'video', 10);
      const t = setup(tl(c('c1', 1, 0, 10), c('c2', 1, 20, 10), { ...c('c3', 2, 0, 5, 'v'), inPunkt: 0 }), [
        asset('a1'),
        vid,
      ]);
      expect(magnetButton()).toHaveAttribute('aria-pressed', 'true');
      await user.click(magnetButton());
      expect(magnetButton()).toHaveAttribute('aria-pressed', 'false');

      pointer('pointerDown', t.block('c2'), 200);
      pointer('pointerMove', window, 105);
      expect(screen.queryByTestId('timeline-snap-guide')).toBeNull();
      pointer('pointerUp', window, 105);
      expect(t.last('c2').start).toBe(10.5);
      t.drag(t.trimRight('c3'), 51);
      expect(t.last('c3').dauer).toBe(10.1);
    });

    it.each([
      ['an', false, 10],
      ['aus', true, 10.5],
    ])('legt Medien aus der Bibliothek ab (Magnet %s)', async (_label, off, start) => {
      const user = userEvent.setup();
      const t = setup(tl(c('c1', 1, 0, 10)));
      if (off) await user.click(magnetButton());
      const lane = screen.getByTestId('track-1');
      const drop = createEvent.drop(lane, {
        dataTransfer: { types: ['application/x-videowand-asset'], getData: () => 'a1' },
      });
      Object.defineProperty(drop, 'clientX', { value: 105 });
      fireEvent(lane, drop);
      expect((t.onChange.mock.calls[0][0] as Timeline).clips[1].start).toBe(start);
    });
  });

  describe('Mehrfachauswahl', () => {
    // Spur 600 × 120 px: 10 px = 1 s, Monitorzeilen bei y = 20 / 60 / 100.
    const c = (id: string, bereich: 1 | 2 | 3 | 'alle', start: number, dauer = 5) => ({
      id, assetId: 'a1', bereich, start, dauer, einpassung: 'füllen' as const,
      ...(bereich === 'alle' ? {} : { projektion: 'monitor' as const }),
    });
    const three = [c('c1', 1, 0), c('c2', 2, 10), c('c3', 3, 20)];

    type Mods = { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean };
    function pointer(
      type: 'pointerDown' | 'pointerMove' | 'pointerUp',
      el: Element | Window,
      x: number,
      y: number,
      mods: Mods = {},
    ) {
      const ev = createEvent[type](el);
      const props = { clientX: x, clientY: y, button: 0, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...mods };
      for (const [key, value] of Object.entries(props)) Object.defineProperty(ev, key, { value });
      fireEvent(el, ev);
    }

    let rectSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, width: 600, height: 120, right: 600, bottom: 120, x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect);
    });
    afterEach(() => rectSpy.mockRestore());

    function setup(clips: Timeline['clips'] = three) {
      const onChange = vi.fn();
      function Spy() {
        const [timeline, setTimeline] = useState<Timeline>({ version: 1, clips });
        return (
          <>
            <input aria-label="feld" />
            <TimelineEditor
              timeline={timeline}
              assets={[asset('a1')]}
              bezelPx={99}
              onChange={(next) => {
                onChange(next);
                setTimeline(next);
              }}
            />
          </>
        );
      }
      const { container } = render(<Spy />);
      const block = (id: string) => container.querySelector(`[data-clip-id="${id}"]`)!;
      const selected = () =>
        [...container.querySelectorAll('[data-clip-id][aria-pressed="true"]')].map((el) => el.getAttribute('data-clip-id'));
      const click = (el: Element, mods: Mods = {}) => {
        pointer('pointerDown', el, 100, 20, mods);
        pointer('pointerUp', window, 100, 20, mods);
        fireEvent.click(el, { detail: 1, ...mods });
      };
      const drag = (el: Element, from: [number, number], to: [number, number], mods: Mods = {}) => {
        pointer('pointerDown', el, ...from, mods);
        pointer('pointerMove', window, ...to, mods);
        pointer('pointerUp', window, ...to, mods);
      };
      const last = () => (onChange.mock.calls.at(-1)![0] as Timeline).clips;
      const all = () => fireEvent.keyDown(window, { key: 'a', metaKey: true });
      return { container, onChange, block, selected, click, drag, last, all };
    }

    it.each([['shiftKey'], ['metaKey'], ['ctrlKey']] as const)('fügt mit %s hinzu und entfernt wieder', (key) => {
      const t = setup();
      t.click(t.block('c1'));
      t.click(t.block('c2'), { [key]: true });
      expect(t.selected()).toEqual(['c1', 'c2']);
      t.click(t.block('c1'), { [key]: true });
      expect(t.selected()).toEqual(['c2']);
      t.click(t.block('c3'));
      expect(t.selected()).toEqual(['c3']);
    });

    it('wählt mit Cmd/Ctrl+A alle, nicht im Eingabefeld, und hebt mit Escape auf', () => {
      const t = setup();
      screen.getByRole('textbox', { name: 'feld' }).focus();
      t.all();
      expect(t.selected()).toEqual([]);
      (document.activeElement as HTMLElement).blur();
      expect(fireEvent.keyDown(window, { key: 'a', ctrlKey: true })).toBe(false);
      expect(t.selected()).toEqual(['c1', 'c2', 'c3']);
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(t.selected()).toEqual([]);
    });

    it('wählt per Rahmen alle berührten Clips, mit Shift zusätzlich', () => {
      const t = setup();
      const lane = screen.getByTestId('track-1');
      pointer('pointerDown', lane, 70, 10);
      pointer('pointerMove', window, 120, 70); // 7–12 s, Zeilen 1–2
      expect(screen.getByTestId('timeline-marquee')).toBeInTheDocument();
      pointer('pointerUp', window, 120, 70);
      // Das Klick-Ereignis nach dem Loslassen hebt nicht auf.
      fireEvent.click(lane, { detail: 1 });
      expect(screen.queryByTestId('timeline-marquee')).toBeNull();
      expect(t.selected()).toEqual(['c2']);
      t.drag(screen.getByTestId('track-3'), [260, 110], [190, 90], { shiftKey: true });
      expect(t.selected()).toEqual(['c2', 'c3']);
      expect(t.onChange).not.toHaveBeenCalled();

      pointer('pointerDown', lane, 400, 20);
      pointer('pointerUp', window, 400, 20);
      fireEvent.click(lane, { detail: 1 });
      expect(t.selected()).toEqual([]);
    });

    it('verschiebt die Gruppe mit genau einem onChange', () => {
      const t = setup();
      t.all();
      t.drag(t.block('c2'), [120, 60], [150, 60]);
      expect(t.onChange).toHaveBeenCalledTimes(1);
      expect(t.last().map((x) => [x.start, x.bereich])).toEqual([[3, 1], [13, 2], [23, 3]]);
      expect(t.selected()).toEqual(['c1', 'c2', 'c3']);
    });

    it('wandert vertikal gemeinsam, Wand-Clips bleiben Wand-Clips, Shift wandelt nicht um', () => {
      const t = setup([c('c1', 1, 0), c('c2', 2, 10), c('w', 'alle', 30)]);
      t.all();
      t.drag(t.block('c1'), [20, 20], [20, 60], { shiftKey: true });
      expect(t.last().map((x) => x.bereich)).toEqual([2, 3, 'alle']);
    });

    it('rastet mit Anfang und Ende aller bewegten Clips ein', () => {
      const t = setup([c('c1', 1, 0), c('c2', 2, 10), c('x', 3, 30)]);
      t.click(t.block('c1'));
      t.click(t.block('c2'), { shiftKey: true });
      t.drag(t.block('c1'), [20, 20], [165, 20]); // Ende von c2 bei 29,5 → 30
      expect(t.last().map((x) => x.start)).toEqual([15, 25, 30]);
    });

    it('verschiebt bei Kollision nichts und meldet den Konflikt', () => {
      const t = setup([c('c1', 1, 0), c('c2', 2, 10), c('x', 2, 20)]);
      t.click(t.block('c1'));
      t.click(t.block('c2'), { shiftKey: true });
      t.drag(t.block('c1'), [20, 20], [130, 20]); // c2 auf 21 s
      expect(t.onChange).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent('Konflikt');
    });

    it('wählt beim Klick ohne Bewegung auf ein Gruppenmitglied nur dieses', () => {
      const t = setup();
      t.all();
      t.click(t.block('c2'));
      expect(t.selected()).toEqual(['c2']);
      expect(t.onChange).not.toHaveBeenCalled();
    });

    it('löscht mit Entf alle ausgewählten Clips in einem Schritt', () => {
      const t = setup();
      t.all();
      fireEvent.keyDown(window, { key: 'Delete' });
      expect(t.onChange).toHaveBeenCalledTimes(1);
      expect(t.last()).toEqual([]);
    });

    it('trimmt nur den gegriffenen Clip', () => {
      const t = setup();
      t.all();
      t.drag(t.block('c2').querySelector('.trim')!, [150, 60], [170, 60]);
      expect(t.last().map((x) => x.dauer)).toEqual([5, 7, 5]);
      expect(t.selected()).toEqual(['c1', 'c2', 'c3']);
    });

    it('macht einen einzelnen Monitor-Clip mit Shift beim Ziehen weiterhin zum Wand-Clip', () => {
      const t = setup([c('c1', 1, 0)]);
      t.drag(t.block('c1'), [20, 20], [120, 20], { shiftKey: true });
      expect(t.last()[0]).toMatchObject({ bereich: 'alle', start: 10 });
      expect(t.selected()).toEqual(['c1']);
    });

    it('zeigt bei mehreren Clips keine Einzelwerte und keinen Rahmen auf der Canvas', () => {
      const t = setup();
      t.click(t.block('c1'));
      expect(screen.getByTestId('wall-selection')).toBeInTheDocument();
      t.all();
      expect(screen.getByText('3 Clips ausgewählt')).toBeInTheDocument();
      expect(screen.queryByLabelText(/Startzeit/)).toBeNull();
      expect(screen.queryByTestId('wall-selection')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Clips entfernen' }));
      expect(t.onChange).toHaveBeenCalledTimes(1);
      expect(t.last()).toEqual([]);
    });

    it('wählt in der Nur-Lesen-Ansicht weiterhin per Klick aus', () => {
      render(<TimelineEditor timeline={{ version: 1, clips: three }} assets={[asset('a1')]} bezelPx={99} readOnly />);
      const block = document.querySelector('[data-clip-id="c2"]')!;
      fireEvent.click(block, { detail: 1 });
      expect(block).toHaveAttribute('aria-pressed', 'true');
    });
  });
});

describe('Zoom der Zeitleiste', () => {
  const grid = () => screen.getByTestId('timeline-grid');
  const zoomedWidth = (zoom: number) => {
    const el = document.createElement('div');
    el.style.width = timelineContentWidth(60, zoom);
    return el.style.width;
  };
  const button = (name: string) => screen.getByRole('button', { name });

  it('skaliert nur die Spurbreite, ohne Angabe mit Faktor 1', () => {
    expect(timelineContentWidth(60)).toBe(timelineContentWidth(60, 1));
    expect(timelineContentWidth(60, 2)).toBe('calc(92px + (100% - 92px) * 2)');
  });

  it('zoomt stufenweise zwischen 0,5× und 4× und passt wieder ein', async () => {
    const user = userEvent.setup();
    render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
    const level = () => screen.getByTestId('timeline-zoom-level').textContent;
    expect(level()).toBe('1×');

    await user.click(button('Hineinzoomen'));
    expect(level()).toBe('1,5×');
    expect(grid().style.width).toBe(zoomedWidth(1.5));

    for (let i = 0; i < 3; i++) await user.click(button('Hineinzoomen'));
    expect(level()).toBe('4×');
    expect(button('Hineinzoomen')).toBeDisabled();

    await user.click(button('Alles zeigen'));
    expect(level()).toBe('1×');
    expect(grid().style.width).toBe(gridWidth(60));

    await user.click(button('Herauszoomen'));
    expect(level()).toBe('0,5×');
    expect(button('Herauszoomen')).toBeDisabled();
  });

  const longClip = (dauer: number): Timeline => ({
    version: 1,
    clips: [{ id: 'c1', assetId: 'a1', bereich: 1, projektion: 'monitor', start: 0, dauer, einpassung: 'füllen' }],
  });
  const fittedWidth = (viewDuration: number, zoom: number) => {
    const el = document.createElement('div');
    el.style.width = timelineContentWidth(viewDuration, zoom);
    return el.style.width;
  };
  const zoomLevel = () => screen.getByTestId('timeline-zoom-level').textContent;

  it.each([
    [30, 60, 1, '1×'],
    [60, 60, 1, '1×'],
    [120, 125, 60 / 125, '0,48×'],
    [240, 245, 60 / 245, '0,24×'],
  ])('zeigt mit „Alles zeigen“ einen %i-s-Beitrag vollständig', async (dauer, viewDuration, zoom, level) => {
    const user = userEvent.setup();
    render(<TimelineEditor timeline={longClip(dauer)} assets={[asset('a1')]} bezelPx={99} />);
    await user.click(button('Hineinzoomen'));
    await user.click(button('Alles zeigen'));
    expect(zoomLevel()).toBe(level);
    expect(grid().style.width).toBe(fittedWidth(viewDuration, zoom));
  });

  it.each([120, 240])('kommt nach „Alles zeigen“ eines %i-s-Beitrags mit + sauber auf 0,5× zurück', async (dauer) => {
    const user = userEvent.setup();
    render(<TimelineEditor timeline={longClip(dauer)} assets={[asset('a1')]} bezelPx={99} />);
    await user.click(button('Alles zeigen'));
    expect(button('Herauszoomen')).toBeDisabled();

    await user.click(button('Hineinzoomen'));
    expect(zoomLevel()).toBe('0,5×');
    expect(button('Herauszoomen')).toBeDisabled();

    await user.click(button('Hineinzoomen'));
    expect(zoomLevel()).toBe('1×');
    await user.click(button('Herauszoomen'));
    expect(zoomLevel()).toBe('0,5×');
  });

  it('zoomt per Mausrad nach „Alles zeigen“ weder kleiner noch sprunghaft auf 0,5×', async () => {
    const user = userEvent.setup();
    render(<TimelineEditor timeline={longClip(240)} assets={[asset('a1')]} bezelPx={99} />);
    await user.click(button('Alles zeigen'));
    const scroller = grid().parentElement!;

    fireEvent.wheel(scroller, { deltaY: 50, ctrlKey: true });
    expect(zoomLevel()).toBe('0,24×');

    fireEvent.wheel(scroller, { deltaY: -20, ctrlKey: true });
    expect(zoomLevel()).toBe('0,27×');
  });

  it('zoomt stufenlos mit Strg/Cmd + Mausrad, auch nach Ein- und Ausklappen', async () => {
    const user = userEvent.setup();
    render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
    await user.click(button('Timeline einklappen'));
    await user.click(button('Timeline ausklappen'));
    const scroller = grid().parentElement!;

    const plain = createEvent.wheel(scroller, { deltaY: -100 });
    fireEvent(scroller, plain);
    expect(plain.defaultPrevented).toBe(false);
    expect(grid().style.width).toBe(gridWidth(60));

    for (const init of [{ ctrlKey: true }, { metaKey: true }]) {
      const before = grid().style.width;
      const ev = createEvent.wheel(scroller, { deltaY: -100, ...init });
      fireEvent(scroller, ev);
      expect(ev.defaultPrevented).toBe(true);
      expect(grid().style.width).not.toBe(before);
    }
  });
});

describe('Bedienhilfen der Zeitleiste', () => {
  const wallClip = (extra: Partial<Timeline['clips'][number]> = {}): Timeline => ({
    version: 1,
    clips: [{ id: 'c1', assetId: 'a1', bereich: 1, projektion: 'monitor', start: 0, dauer: 10, einpassung: 'füllen', ...extra }],
  });
  const playing = () => screen.queryByRole('button', { name: 'Pause' }) !== null;

  it('löst mit der Leertaste nichts aus, solange ein Button den Fokus hat', () => {
    render(<TimelineEditor timeline={wallClip()} assets={[asset('a1')]} bezelPx={99} />);
    screen.getByRole('button', { name: 'Zum Anfang' }).focus();
    fireEvent.keyDown(document.activeElement!, { key: ' ' });
    expect(playing()).toBe(false);

    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(window, { key: ' ' });
    expect(playing()).toBe(true);
  });

  it('schaltet mit der Leertaste die Wiedergabe um, wenn ein Clip den Fokus hat', () => {
    render(<TimelineEditor timeline={wallClip()} assets={[asset('a1')]} bezelPx={99} />);
    const clipEl = document.querySelector<HTMLElement>('[data-clip-id="c1"]')!;
    fireEvent.click(clipEl);
    clipEl.focus();
    fireEvent.keyDown(clipEl, { key: ' ' });
    expect(playing()).toBe(true);
    fireEvent.keyDown(clipEl, { key: ' ' });
    expect(playing()).toBe(false);
    expect(clipEl).toHaveAttribute('aria-pressed', 'true');

    // Mit Zusatztaste schaltet sie nur die Auswahl um.
    fireEvent.keyDown(clipEl, { key: ' ', shiftKey: true });
    expect(clipEl).toHaveAttribute('aria-pressed', 'false');
    expect(playing()).toBe(false);
  });

  it('lässt Entf auch bei fokussiertem Clip wirken', () => {
    const onChange = vi.fn();
    render(<Harness initial={wallClip()} assets={[asset('a1')]} onChange={onChange} />);
    const clipEl = document.querySelector<HTMLElement>('[data-clip-id="c1"]')!;
    fireEvent.click(clipEl);
    clipEl.focus();
    fireEvent.keyDown(clipEl, { key: 'Delete' });
    expect(onChange.mock.calls[0]![0].clips).toHaveLength(0);
  });

  it('lässt die Bereichsauswahl der Leiste immer das Ziel für „Einfügen“ sein', () => {
    const onChange = vi.fn();
    render(<TimelineEditor timeline={wallClip()} assets={[asset('a1')]} bezelPx={99} onChange={onChange} />);
    fireEvent.click(document.querySelector('[data-clip-id="c1"]')!);
    expect(screen.getByText('Ziel:')).toHaveAttribute('title', 'Monitor für Einfügen');
    const target = screen.getByRole('group', { name: 'Ziel für Einfügen' });
    fireEvent.click(within(target).getByRole('button', { name: '3' }));
    expect(within(target).getByRole('button', { name: '3' })).toHaveAttribute('aria-pressed', 'true');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('zeigt die Tastenkürzel in einem Hilfe-Fenster', async () => {
    const user = userEvent.setup();
    render(<TimelineEditor timeline={empty} assets={[]} bezelPx={99} />);
    await user.click(screen.getByRole('button', { name: 'Tastenkürzel anzeigen' }));
    const help = await screen.findByTestId('shortcut-help');
    for (const key of ['Leertaste', 'Entf / Backspace', 'Cmd/Ctrl + Z', 'Alt', 'Shift', 'Cmd/Ctrl + Scroll']) {
      expect(within(help).getByText(key)).toBeInTheDocument();
    }
  });

  it('macht beide Trim-Griffe 10 px breit, höchstens 30 % eines kurzen Clips', () => {
    const { container } = render(<TimelineEditor timeline={wallClip()} assets={[asset('a1')]} bezelPx={99} />);
    const handles = container.querySelectorAll('[data-clip-id="c1"] > span.cursor-ew-resize');
    expect(handles).toHaveLength(2);
    for (const handle of handles) expect(handle).toHaveClass('w-2.5', 'max-w-[30%]');
  });
});

describe('Inspektor „Ausgewähltes Medium“', () => {
  const portrait = asset('p', 'bild', undefined, { breite: 1080, hoehe: 1920 });
  const base = { id: 'c1', assetId: 'p', bereich: 'alle', start: 0, dauer: 10, einpassung: 'füllen' } as const;
  const inspector = (clip: Timeline['clips'][number], a: Asset = portrait, onUpdate = vi.fn(() => true)) => {
    render(<ClipInspector clip={clip} asset={a} bezelPx={99} onUpdate={onUpdate} onRemove={vi.fn()} />);
    return onUpdate;
  };
  it('lässt die Dauer leeren und neu tippen: 12 → 6', async () => {
    const user = userEvent.setup();
    const onUpdate = inspector({ ...base, dauer: 12 });
    await user.click(screen.getByLabelText('Dauer (Sekunden)'));
    await user.keyboard('{End}{Backspace}{Backspace}6{Enter}');
    expect(onUpdate.mock.calls).toEqual([[{ ...base, dauer: 6 }]]);
  });

  it('zeigt nach einer abgelehnten Zeit wieder den alten Wert', () => {
    inspector({ ...base }, portrait, vi.fn(() => false));
    setNumber('Dauer (Sekunden)', '30');
    expect(screen.getByLabelText('Dauer (Sekunden)')).toHaveValue('10');
  });

  it('begrenzt X und Y und rechnet 270° in −90° um', () => {
    const onUpdate = inspector({ ...base });
    setNumber('X (px)', '99999');
    expect(onUpdate).toHaveBeenLastCalledWith({ ...base, verschiebung: { x: MAX_VERSCHIEBUNG_PX, y: 0 } });
    setNumber('Y (px)', '12.4');
    expect(onUpdate).toHaveBeenLastCalledWith({ ...base, verschiebung: { x: 0, y: 12 } });
    setNumber('Drehung (°)', '270');
    expect(onUpdate).toHaveBeenLastCalledWith({ ...base, drehung: -90 });
  });

  it('legt den Clip auf einen anderen Monitor und passt die Projektion an', () => {
    const onUpdate = inspector({ ...base });
    const monitor = screen.getByRole('group', { name: 'Monitor des Clips' });
    fireEvent.click(within(monitor).getByRole('button', { name: 'Alle' }));
    expect(onUpdate).not.toHaveBeenCalled();
    fireEvent.click(within(monitor).getByRole('button', { name: '2' }));
    expect(onUpdate).toHaveBeenCalledWith({ ...base, bereich: 2, projektion: defaultProjektionForAsset(portrait, 2) });
  });

  it('zeigt bei mehreren Clips ohne Gruppe nur Anzahl und Entfernen', () => {
    render(<MultiClipInspector count={3} onRemove={vi.fn()} />);
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  const advanced = () => screen.getByText('Erweitert (Position, Drehung, Projektion)').closest('details')!;

  it.each([
    ['Bild', portrait],
    ['Video', asset('p', 'video', 10, { breite: 1000, hoehe: 1200 })],
  ])('warnt, wenn ein hochformatiges %s die ganze Wand füllt, und löst es mit einem Klick', (_typ, a) => {
    const onUpdate = inspector({ ...base }, a);
    const warning = screen.getByTestId('portrait-wall-warning');
    expect(warning).toHaveTextContent('Hochformat über alle 3 Monitore schneidet ~⅔ ab.');
    fireEvent.click(within(warning).getByRole('button', { name: 'Ganz sichtbar' }));
    expect(onUpdate).toHaveBeenCalledWith({ ...base, einpassung: 'einpassen' });
  });

  it.each([
    ['Einzelmonitor', { ...base, bereich: 1 as const }, portrait],
    ['ganz sichtbar', { ...base, einpassung: 'einpassen' as const }, portrait],
    ['Querformat', { ...base }, asset('p', 'bild', undefined, { breite: 1920, hoehe: 1080 })],
  ])('warnt nicht bei %s', (_name, clip, a) => {
    inspector(clip, a);
    expect(screen.queryByTestId('portrait-wall-warning')).toBeNull();
  });

  it('benennt die Einpassung verständlich', () => {
    inspector({ ...base });
    const group = screen.getByRole('group', { name: 'Einpassung' });
    expect(within(group).getByRole('button', { name: 'Bildschirmfüllend' })).toHaveAttribute('title');
    expect(within(group).getByRole('button', { name: 'Ganz sichtbar' })).toHaveAttribute('title');
  });

  it.each([
    [undefined, 90],
    [90, -180],
    [-180, -90],
    [45, 90],
  ])('dreht von %s° auf den nächsten 90°-Schritt %s°', (drehung, next) => {
    const onUpdate = inspector({ ...base, drehung });
    const rotate = screen.getByRole('button', { name: '90° drehen' });
    expect(rotate.closest('details')).toBeNull();
    fireEvent.click(rotate);
    expect(onUpdate).toHaveBeenCalledWith({ ...base, drehung: next });
  });

  it('klappt Position, Drehung, Versatz und Projektion unter „Erweitert“ ein', () => {
    inspector({ ...base, bereich: 1, projektion: 'monitor' });
    expect(advanced().open).toBe(false);
    for (const el of [
      screen.getByRole('group', { name: 'Projektion' }),
      screen.getByRole('button', { name: /Versatz anpassen/ }),
      screen.getByLabelText('X (px)'),
      screen.getByLabelText('Drehung (°)'),
    ]) {
      expect(advanced()).toContainElement(el);
    }
  });

  it('hält die Warnung „nichts sichtbar“ samt Abhilfe außerhalb von „Erweitert“', () => {
    const onUpdate = inspector({ ...base, bereich: 1, projektion: 'wand', verschiebung: { x: 9000, y: 0 } });
    const warning = screen.getByTestId('invisible-warning');
    expect(warning.closest('details')).toBeNull();
    fireEvent.click(within(warning).getByRole('button', { name: 'Monitor füllen' }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ projektion: 'monitor' }));
  });
});
