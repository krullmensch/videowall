import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import type { Asset, Clip, Timeline } from '@videowand/shared';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelineEditor } from '../src/components/TimelineEditor';
import {
  WallPreviewCanvas,
  type WallPreviewCanvasHandle,
  angleAround,
  clientToWall,
  dropZoneAt,
  rotationFromDrag,
  videoLanes,
} from '../src/components/WallPreviewCanvas';

function asset(id: string, breite = 1080, hoehe = 1920): Asset {
  return {
    id,
    beitragId: 'b1',
    originalName: `${id}.png`,
    typ: 'bild',
    mimeType: 'image/png',
    breite,
    hoehe,
    groesseBytes: 1000,
    pfad: `/x/${id}`,
    erstelltAm: '2026-01-01T00:00:00Z',
  };
}

// Wall with bezel 99 = 3438 x 1920; mock the stage at 1/2 scale -> 1719 x 960 client px.
const STAGE = { left: 0, top: 0, width: 1719, height: 960, right: 1719, bottom: 960, x: 0, y: 0, toJSON: () => ({}) };

afterEach(() => {
  vi.restoreAllMocks();
});

type EventName = 'dragOver' | 'drop' | 'pointerDown' | 'pointerMove' | 'pointerUp';

/** jsdom lacks DragEvent/PointerEvent coordinates, so define them explicitly on the created event. */
function fire(target: Element | Window, name: EventName, props: Record<string, unknown> = {}) {
  const event = createEvent[name](target);
  for (const [key, value] of Object.entries({ button: 0, shiftKey: false, altKey: false, ...props })) {
    Object.defineProperty(event, key, { configurable: true, value });
  }
  fireEvent(target, event);
}

function mockStageRect() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(STAGE as DOMRect);
}

describe('WallPreviewCanvas helpers', () => {
  it('maps client coordinates to wall pixels', () => {
    expect(clientToWall(859.5, 480, STAGE, { width: 3438, height: 1920 })).toEqual({ x: 1719, y: 960 });
  });

  it('splits the middle screen into "alle" (top) and monitor 2 (bottom)', () => {
    expect(dropZoneAt(0.1, 0.2)).toBe(1);
    expect(dropZoneAt(0.1, 0.9)).toBe(1);
    expect(dropZoneAt(0.5, 0.2)).toBe('alle');
    expect(dropZoneAt(0.5, 0.8)).toBe(2);
    expect(dropZoneAt(0.9, 0.2)).toBe(3);
  });

  it('computes clockwise drag rotation with normalization and optional snapping', () => {
    const c = { x: 0, y: 0 };
    expect(angleAround(c, { x: 0, y: 10 })).toBeCloseTo(90, 6);
    expect(rotationFromDrag(0, -90, 0)).toBe(90);
    expect(rotationFromDrag(170, 0, 30)).toBe(-160);
    expect(rotationFromDrag(0, 0, 37, true)).toBe(30);
  });
});

describe('WallPreviewCanvas interactions', () => {
  it('no longer offers a "Raster" toggle', () => {
    render(
      <WallPreviewCanvas bezelPx={99} timeline={{ version: 1, clips: [] }} assets={[]} currentTime={0} playing={false} />,
    );
    expect(screen.queryByRole('button', { name: /Raster/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Vorschau/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Ghost/ })).toBeNull();
  });

  it('shows labelled drop zones and drops onto all screens from the top of the middle screen', () => {
    mockStageRect();
    const onDrop = vi.fn();
    render(
      <WallPreviewCanvas
        bezelPx={99}
        timeline={{ version: 1, clips: [] }}
        assets={[asset('a1')]}
        currentTime={0}
        playing={false}
        onDropAssetOnMonitor={onDrop}
      />,
    );
    const stage = screen.getByRole('img', { name: /Vorschau der Videowand/ }).parentElement!;
    const dataTransfer = {
      types: ['application/x-videowand-asset'],
      getData: () => 'a1',
    };

    fire(stage, 'dragOver', { clientX: 860, clientY: 100, dataTransfer });
    const zones = screen.getByTestId('wall-drop-zones');
    expect(zones).toHaveTextContent('Alle 3 Screens');
    expect(zones).toHaveTextContent('Nur Monitor 2');
    expect(zones.querySelector('[data-active="true"]')).toHaveAttribute('data-drop-zone', 'alle');

    fire(stage, 'dragOver', { clientX: 860, clientY: 800, dataTransfer });
    expect(zones.querySelector('[data-active="true"]')).toHaveAttribute('data-drop-zone', '2');

    fire(stage, 'drop', { clientX: 860, clientY: 100, dataTransfer });
    expect(onDrop).toHaveBeenCalledWith('a1', 'alle');
    fire(stage, 'drop', { clientX: 860, clientY: 900, dataTransfer });
    expect(onDrop).toHaveBeenLastCalledWith('a1', 2);
    fire(stage, 'drop', { clientX: 100, clientY: 100, dataTransfer });
    expect(onDrop).toHaveBeenLastCalledWith('a1', 1);
  });

  it('moves the clip under the pointer by updating verschiebung in wall pixels', () => {
    mockStageRect();
    const clip: Clip = {
      id: 'c1',
      assetId: 'a1',
      bereich: 1,
      projektion: 'monitor',
      start: 0,
      dauer: 10,
      einpassung: 'füllen',
    };
    const timeline: Timeline = { version: 1, clips: [clip] };
    const onUpdate = vi.fn();
    const onSelect = vi.fn();
    render(
      <WallPreviewCanvas
        bezelPx={99}
        timeline={timeline}
        assets={[asset('a1')]}
        currentTime={1}
        playing={false}
        onUpdateClip={onUpdate}
        onSelectClip={onSelect}
      />,
    );
    const layer = screen.getByTestId('wall-interaction-layer');
    // Monitor 1 spans client x 0..540; press in its centre and drag 50 px right / 20 px down (= 100 / 40 wall px)
    fire(layer, 'pointerDown', { clientX: 270, clientY: 480, button: 0 });
    expect(onSelect).toHaveBeenCalledWith('c1');
    fire(window, 'pointerMove', { clientX: 320, clientY: 500 });
    fire(window, 'pointerUp');
    expect(onUpdate).toHaveBeenLastCalledWith({ ...clip, verschiebung: { x: 100, y: 40 } });

    // Click on empty monitor 3 clears the selection
    fire(layer, 'pointerDown', { clientX: 1500, clientY: 480, button: 0 });
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it('rotates the selected clip via the rotate handle', () => {
    mockStageRect();
    const clip: Clip = { id: 'c1', assetId: 'a1', bereich: 'alle', start: 0, dauer: 10, einpassung: 'einpassen' };
    const onUpdate = vi.fn();
    render(
      <WallPreviewCanvas
        bezelPx={99}
        timeline={{ version: 1, clips: [clip] }}
        assets={[asset('a1')]}
        currentTime={0}
        playing={false}
        selectedClipId="c1"
        onUpdateClip={onUpdate}
      />,
    );
    // Clip centre is the wall centre (client 859.5, 480); drag from straight above to straight right = +90°
    fire(screen.getByRole('button', { name: 'Clip drehen' }), 'pointerDown', { clientX: 859.5, clientY: 0, button: 0 });
    fire(window, 'pointerMove', { clientX: 1300, clientY: 480 });
    fire(window, 'pointerUp');
    expect(onUpdate).toHaveBeenLastCalledWith({ ...clip, drehung: 90 });
  });

  it('magnetically snaps a moved clip to the wall centre and shows snap guides (Alt disables)', () => {
    mockStageRect();
    // Portrait clip contained on all screens: 1080 wide, centred at x 1179..2259, nudged 7 px right
    const clip: Clip = {
      id: 'c1',
      assetId: 'a1',
      bereich: 'alle',
      start: 0,
      dauer: 10,
      einpassung: 'einpassen',
      verschiebung: { x: 7, y: 0 },
    };
    const onUpdate = vi.fn();
    render(
      <WallPreviewCanvas
        bezelPx={99}
        timeline={{ version: 1, clips: [clip] }}
        assets={[asset('a1')]}
        currentTime={0}
        playing={false}
        selectedClipId="c1"
        onUpdateClip={onUpdate}
      />,
    );
    const layer = screen.getByTestId('wall-interaction-layer');
    fire(layer, 'pointerDown', { clientX: 863, clientY: 480, button: 0 });
    // -1 client px = -2 wall px -> raw x 5, within the 16 px magnet of the wall centre / monitor 2 edges
    fire(window, 'pointerMove', { clientX: 862, clientY: 480 });
    expect(onUpdate).toHaveBeenLastCalledWith({ ...clip, verschiebung: { x: 0, y: 0 } });
    const guides = screen.getByTestId('wall-snap-guides');
    expect(guides.querySelector('[data-snap-guide="x-1719-center"]')).not.toBeNull();
    expect(guides.querySelector('.snap-guide-line')).toHaveClass('bg-[#ff3b6b]');

    fire(window, 'pointerMove', { clientX: 862, clientY: 480, altKey: true });
    expect(onUpdate).toHaveBeenLastCalledWith({ ...clip, verschiebung: { x: 5, y: 0 } });
    expect(guides.querySelectorAll('[data-snap-guide]')).toHaveLength(0);

    fire(window, 'pointerMove', { clientX: 862, clientY: 480 });
    expect(guides.querySelectorAll('[data-snap-guide]').length).toBeGreaterThan(0);
    fire(window, 'pointerUp');
    expect(guides.querySelectorAll('[data-snap-guide]')).toHaveLength(0);
  });

  it('snaps rotation magnetically to 90° with an angle badge; Alt rotates freely', () => {
    mockStageRect();
    const clip: Clip = { id: 'c1', assetId: 'a1', bereich: 'alle', start: 0, dauer: 10, einpassung: 'einpassen' };
    const onUpdate = vi.fn();
    render(
      <WallPreviewCanvas
        bezelPx={99}
        timeline={{ version: 1, clips: [clip] }}
        assets={[asset('a1')]}
        currentTime={0}
        playing={false}
        selectedClipId="c1"
        onUpdateClip={onUpdate}
      />,
    );
    // Centre at client (859.5, 480); start straight above (-90°), move to -2° => raw rotation 88°
    const rad = (-2 * Math.PI) / 180;
    const target = { clientX: 859.5 + 400 * Math.cos(rad), clientY: 480 + 400 * Math.sin(rad) };
    fire(screen.getByRole('button', { name: 'Clip drehen' }), 'pointerDown', { clientX: 859.5, clientY: 0, button: 0 });
    fire(window, 'pointerMove', target);
    expect(onUpdate).toHaveBeenLastCalledWith({ ...clip, drehung: 90 });
    expect(screen.getByTestId('wall-snap-angle')).toHaveTextContent('90°');
    expect(screen.getByTestId('wall-snap-guides').querySelectorAll('[data-snap-guide]')).toHaveLength(2);

    fire(window, 'pointerMove', { ...target, altKey: true });
    expect(onUpdate.mock.lastCall![0].drehung).toBeCloseTo(88, 1);
    expect(screen.queryByTestId('wall-snap-angle')).toBeNull();
    fire(window, 'pointerUp');
  });

  it('keeps the rotate handle on the wall for an oversized portrait clip filling all screens', () => {
    const clip: Clip = { id: 'c1', assetId: 'a1', bereich: 'alle', start: 0, dauer: 10, einpassung: 'füllen' };
    render(
      <WallPreviewCanvas
        bezelPx={99}
        timeline={{ version: 1, clips: [clip] }}
        assets={[asset('a1')]}
        currentTime={0}
        playing={false}
        selectedClipId="c1"
        onUpdateClip={vi.fn()}
      />,
    );
    const box = screen.getByTestId('wall-selection');
    const boxTop = (parseFloat(box.style.top) / 100) * 1920;
    const boxHeight = (parseFloat(box.style.height) / 100) * 1920;
    expect(boxTop).toBeLessThan(-2000);
    const handle = screen.getByRole('button', { name: 'Clip drehen' });
    const handleY = boxTop + (parseFloat(handle.style.top) / 100) * boxHeight;
    expect(handleY).toBeGreaterThan(0);
    expect(handleY).toBeLessThan(1920);
  });

  it('keeps inspector coordinates and degree input in sync with the clip', () => {
    const clip: Clip = {
      id: 'c1',
      assetId: 'a1',
      bereich: 1,
      projektion: 'monitor',
      start: 0,
      dauer: 10,
      einpassung: 'füllen',
      verschiebung: { x: 120, y: -30 },
      drehung: 15,
    };
    const onChange = vi.fn();
    render(
      <TimelineEditor
        timeline={{ version: 1, clips: [clip] }}
        assets={[asset('a1')]}
        bezelPx={99}
        selectedClipIds={['c1']}
        onChange={onChange}
      />,
    );
    expect(screen.getByLabelText('X (px)')).toHaveValue('120');
    expect(screen.getByLabelText('Y (px)')).toHaveValue('-30');
    expect(screen.getByLabelText('Drehung (°)')).toHaveValue('15');

    fireEvent.change(screen.getByLabelText('Drehung (°)'), { target: { value: '200' } });
    fireEvent.blur(screen.getByLabelText('Drehung (°)'));
    expect(onChange.mock.calls.at(-1)![0].clips[0].drehung).toBe(-160);
    fireEvent.change(screen.getByLabelText('X (px)'), { target: { value: '-400' } });
    fireEvent.blur(screen.getByLabelText('X (px)'));
    expect(onChange.mock.calls.at(-1)![0].clips[0].verschiebung).toEqual({ x: -400, y: -30 });
  });

  it('wraps video.currentTime across loop iterations for looped video clips', () => {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origCreateElement = document.createElement.bind(document);
    const createdVideos: HTMLVideoElement[] = [];

    const mockCtx = {
      setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), save: vi.fn(), restore: vi.fn(),
      scale: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), drawImage: vi.fn(),
      strokeRect: vi.fn(), fillText: vi.fn(), fillStyle: '', strokeStyle: '', lineWidth: 1,
      globalAlpha: 1, font: '', textAlign: 'left', textBaseline: 'top',
    };
    HTMLCanvasElement.prototype.getContext = vi.fn(() => mockCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      const el = origCreateElement(tag, options);
      if (tag === 'video') {
        const video = el as HTMLVideoElement;
        Object.defineProperty(video, 'readyState', { configurable: true, get: () => 4 });
        Object.defineProperty(video, 'paused', { configurable: true, get: () => true });
        vi.spyOn(video, 'play').mockResolvedValue(undefined);
        vi.spyOn(video, 'pause').mockImplementation(() => {});
        createdVideos.push(video);
      }
      return el;
    }) as typeof document.createElement);

    try {
      const vidAsset: Asset = { ...asset('v1'), typ: 'video', mimeType: 'video/mp4', dauer: 5 };
      const clipFull: Clip = { id: 'c1', assetId: 'v1', bereich: 1, projektion: 'monitor', start: 0, dauer: 12, inPunkt: 0, einpassung: 'füllen' };
      const { rerender } = render(
        <WallPreviewCanvas bezelPx={99} timeline={{ version: 1, clips: [clipFull] }} assets={[vidAsset]} currentTime={6.5} playing={false} />,
      );
      expect(createdVideos[0]!.loop).toBe(true);
      expect(createdVideos[0]!.currentTime).toBeCloseTo(1.5, 4);

      const clipWithIn: Clip = { ...clipFull, inPunkt: 1, dauer: 12 };
      rerender(
        <WallPreviewCanvas bezelPx={99} timeline={{ version: 1, clips: [clipWithIn] }} assets={[vidAsset]} currentTime={11} playing={false} />,
      );
      expect(createdVideos[0]!.loop).toBe(false);
      expect(createdVideos[0]!.currentTime).toBeCloseTo(4.0, 4);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it('lists the three steps on the empty canvas', () => {
    render(
      <WallPreviewCanvas bezelPx={99} timeline={{ version: 1, clips: [] }} assets={[]} currentTime={0} playing={false} />,
    );
    const items = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      'Medien links hochladen',
      'Auf Monitor, Zeitleiste oder Vorlage legen',
      'Rechts prüfen & einreichen',
    ]);
  });

  it('always draws the cut-off wall part of the selected clip as a ghost', () => {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const alphas: number[] = [];
    const mockCtx = {
      setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), save: vi.fn(),
      restore: vi.fn(() => { mockCtx.globalAlpha = 1; }),
      scale: vi.fn(), translate: vi.fn(), rotate: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
      drawImage: vi.fn(() => { alphas.push(mockCtx.globalAlpha); }),
      strokeRect: vi.fn(), fillText: vi.fn(), fillStyle: '', strokeStyle: '', lineWidth: 1,
      globalAlpha: 1, font: '', textAlign: 'left', textBaseline: 'top',
    };
    HTMLCanvasElement.prototype.getContext = vi.fn(() => mockCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1920);
    const clip: Clip = { id: 'c1', assetId: 'a1', bereich: 1, projektion: 'wand', start: 0, dauer: 10, inPunkt: 0, einpassung: 'füllen' };
    try {
      render(
        <WallPreviewCanvas bezelPx={99} timeline={{ version: 1, clips: [clip] }} assets={[asset('a1', 1920, 1080)]} currentTime={1} playing={false} selectedClipId="c1" />,
      );
      expect(alphas).toContain(0.16);
      expect(alphas).toContain(1);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

});

describe('WallPreviewCanvas video loading and seeking', () => {
  interface FakeVideo {
    el: HTMLVideoElement;
    readyState: number;
    seeking: boolean;
    paused: boolean;
    time: number;
    seeks: number[];
    buffered: Array<[number, number]>;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
  }
  let videos: FakeVideo[];
  let drawn: unknown[];
  const origGetContext = HTMLCanvasElement.prototype.getContext;

  beforeEach(() => {
    vi.useFakeTimers();
    videos = [];
    drawn = [];
    // Each canvas remembers what was drawn; only draws onto the visible stage are recorded.
    HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement) {
      const isStage = this.getAttribute('role') === 'img';
      return new Proxy({} as Record<string | symbol, unknown>, {
        get: (target, key) => {
          if (key === 'clearRect') return () => { if (isStage) drawn = []; };
          if (key === 'drawImage') return (src: unknown) => { if (isStage) drawn.push(src); };
          return key in target ? target[key] : () => undefined;
        },
      });
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      const el = createElement(tag, options);
      if (tag !== 'video') return el;
      const v: FakeVideo = {
        el: el as HTMLVideoElement, readyState: 0, seeking: false, paused: true, time: 0, seeks: [], buffered: [],
        play: vi.fn(() => { v.paused = false; return Promise.resolve(); }),
        pause: vi.fn(() => { v.paused = true; }),
      };
      Object.defineProperties(el, {
        readyState: { get: () => v.readyState },
        seeking: { get: () => v.seeking },
        paused: { get: () => v.paused },
        duration: { get: () => 90 },
        videoWidth: { get: () => 720 },
        videoHeight: { get: () => 1280 },
        buffered: { get: () => ({ length: v.buffered.length, start: (i: number) => v.buffered[i]![0], end: (i: number) => v.buffered[i]![1] }) },
        currentTime: {
          get: () => v.time,
          // Like a jump to a part that is not buffered: the browser drops to HAVE_METADATA until data arrives.
          set: (t: number) => { v.time = t; v.seeks.push(t); v.seeking = true; v.readyState = 1; },
        },
        play: { value: v.play },
        pause: { value: v.pause },
      });
      videos.push(v);
      return el;
    }) as typeof document.createElement);
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = origGetContext;
    vi.useRealTimers();
  });

  const vid: Asset = { ...asset('v1'), typ: 'video', mimeType: 'video/mp4', dauer: 90 };
  const clip: Clip = { id: 'c1', assetId: 'v1', bereich: 2, projektion: 'monitor', start: 0, dauer: 90, einpassung: 'füllen' };
  const timeline: Timeline = { version: 1, clips: [clip] };
  const handle = createRef<WallPreviewCanvasHandle>();
  const assets = [vid];
  const ui = (currentTime: number, playing = false) => (
    <WallPreviewCanvas bezelPx={99} timeline={timeline} assets={assets} currentTime={currentTime} playing={playing} readOnly canvasHandleRef={handle} />
  );
  const finishSeek = (v: FakeVideo) => act(() => {
    v.seeking = false;
    v.readyState = 4;
    fireEvent(v.el, new Event('seeked'));
  });
  const load = (v: FakeVideo) => act(() => {
    v.readyState = 4;
    fireEvent(v.el, new Event('loadeddata'));
  });
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const loadingText = () => screen.queryByTestId('video-preview-loading-overlay')?.textContent ?? null;

  it('names the first load', async () => {
    render(ui(0));
    expect(loadingText()).toBeNull();
    await advance(350);
    expect(loadingText()).toBe('Video lädt…');
    load(videos[0]!);
    await advance(250);
    expect(loadingText()).toBeNull();
    expect(drawn).toEqual([videos[0]!.el]);
  });

  it('starts loading through play() and never seeks while the browser has only the metadata (iOS)', async () => {
    const { rerender } = render(ui(0));
    const v = videos[0]!;
    v.readyState = 1;
    act(() => { fireEvent(v.el, new Event('loadedmetadata')); });
    expect(v.play).toHaveBeenCalledTimes(1);
    expect(v.paused).toBe(true);

    // WebKit never finishes a seek started here and holds back every later one.
    rerender(ui(48));
    await advance(3000);
    act(() => { void handle.current!.unlockPlayback(48); });
    rerender(ui(48, true));
    expect(v.seeks).toEqual([]);
    expect(v.paused).toBe(false);

    v.readyState = 2;
    act(() => { fireEvent(v.el, new Event('loadeddata')); });
    expect(v.seeks).toEqual([48]);
  });

  it('asks for a tap when the browser refuses to load without one', async () => {
    const onPlaybackBlocked = vi.fn();
    render(
      <WallPreviewCanvas bezelPx={99} timeline={timeline} assets={assets} currentTime={0} playing={false} readOnly onPlaybackBlocked={onPlaybackBlocked} />,
    );
    const v = videos[0]!;
    v.readyState = 1;
    v.play.mockImplementation(() => Promise.reject(new DOMException('', 'NotAllowedError')));
    await act(async () => { fireEvent(v.el, new Event('loadedmetadata')); await vi.advanceTimersByTimeAsync(0); });
    expect(onPlaybackBlocked).toHaveBeenCalled();
  });

  it('undoes the scale of a zoomed-out stage on the state cards', async () => {
    render(
      <WallPreviewCanvas bezelPx={99} timeline={timeline} assets={assets} currentTime={0} playing={false} readOnly ancestorScale={0.5} />,
    );
    await advance(350);
    expect(screen.getByTestId('video-preview-loading-overlay')).toHaveStyle({ transform: 'scale(2)' });
  });

  it('keeps the last frame while scrubbing into parts that are not loaded, with a hint only for long seeks', async () => {
    const { rerender } = render(ui(0));
    const v = videos[0]!;
    load(v);
    await advance(250);

    rerender(ui(30));
    rerender(ui(40));
    expect(v.readyState).toBe(1);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toBeInstanceOf(HTMLCanvasElement);
    await advance(200);
    expect(loadingText()).toBeNull();
    await advance(150);
    expect(loadingText()).toBe('Stelle lädt…');

    // The seek to 30 lands first, then the video is taken to the current position.
    finishSeek(v);
    expect(v.seeks).toEqual([30, 40]);
    finishSeek(v);
    await advance(250);
    expect(loadingText()).toBeNull();
    expect(drawn).toEqual([v.el]);
  });

  it('replaces a seek in flight on play and does not pause again after priming', async () => {
    const { rerender } = render(ui(0));
    const v = videos[0]!;
    load(v);
    rerender(ui(30));
    rerender(ui(75));
    expect(v.seeks).toEqual([30]);

    let unlocked: Promise<boolean> | undefined;
    act(() => { unlocked = handle.current!.unlockPlayback(); });
    expect(v.seeks).toEqual([30, 75]);
    rerender(ui(75, true));
    await act(async () => { await unlocked; });
    expect(v.time).toBe(75);
    expect(v.play).toHaveBeenCalled();
    expect(v.paused).toBe(false);
  });

  it('starts at the clock position on play without priming, even before any frame is loaded', () => {
    const { rerender } = render(ui(0));
    const v = videos[0]!;
    load(v);
    rerender(ui(30));
    rerender(ui(75));
    rerender(ui(75.02, true));
    expect(v.seeks).toEqual([30, 75.02]);
    expect(v.readyState).toBe(1);
    expect(v.play).toHaveBeenCalledTimes(1);
  });

  it('keeps playing through a short lag that is being buffered instead of chasing the clock', async () => {
    const { rerender } = render(ui(10));
    const v = videos[0]!;
    load(v);
    finishSeek(v);
    rerender(ui(10, true));
    v.seeks = [];
    v.buffered = [[0, 11]];
    rerender(ui(12, true));
    expect(v.seeks).toEqual([]);
    await advance(350);
    expect(loadingText()).toBe('Video puffert…');

    v.buffered = [[0, 20]];
    rerender(ui(12.5, true));
    expect(v.seeks).toEqual([12.5]);
    finishSeek(v);
    v.buffered = [[0, 13]];
    rerender(ui(19, true));
    expect(v.seeks).toEqual([12.5, 19]);
  });

  it('shows the last frame at the very end and stays black in a real gap', () => {
    const { rerender } = render(ui(90));
    load(videos[0]!);
    finishSeek(videos[0]!);
    expect(drawn).toEqual([videos[0]!.el]);

    const gap: Timeline = { version: 1, clips: [{ ...clip, dauer: 5 }, { ...clip, id: 'c2', start: 20, dauer: 5 }] };
    rerender(<WallPreviewCanvas bezelPx={99} timeline={gap} assets={assets} currentTime={10} playing={false} readOnly />);
    expect(drawn).toEqual([]);
  });

  it('explains a video that cannot be loaded and loads it again on request', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status: 404 }));
    render(ui(0));
    const v = videos[0]!;
    await act(async () => { fireEvent.error(v.el); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByTestId('video-preview-error-overlay')).toHaveTextContent('Vorschau konnte nicht geladen werden.');

    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status: 200 }));
    fireEvent.click(screen.getByRole('button', { name: 'v1.png erneut laden' }));
    await advance(0);
    expect(v.el.src).toContain('/api/assets/v1/preview?v=');
    expect(screen.queryByTestId('video-preview-error-overlay')).toBeNull();
  });

  it('gives overlapping clips of one video their own element unless they run in sync', () => {
    const lanes = videoLanes([
      clip,
      { ...clip, id: 'sync', bereich: 1 },
      { ...clip, id: 'later', bereich: 3, start: 4, dauer: 6 },
      { ...clip, id: 'after', bereich: 3, start: 95 },
    ]);
    expect(Object.fromEntries(lanes)).toEqual({ c1: 0, sync: 0, later: 1, after: 0 });
  });
});
