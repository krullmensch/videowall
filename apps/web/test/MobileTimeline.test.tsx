import { act, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Asset, Clip, Timeline } from '@videowand/shared';
import { MobileTimeline, type MobileTimelineProps } from '../src/components/mobile/MobileTimeline';
import { __resetFilmstripCacheForTests } from '../src/components/ClipFilmstrip';
import { createPlaybackClock, type PlaybackClock } from '../src/hooks/usePlaybackClock';

const image = { id: 'img', typ: 'bild', originalName: 'a.jpg', breite: 1920, hoehe: 1080 } as unknown as Asset;
const video = { id: 'vid', typ: 'video', originalName: 'b.mp4', breite: 1920, hoehe: 1080, dauer: 5 } as unknown as Asset;

const clipA: Clip = { id: 'a', assetId: 'img', bereich: 1, start: 4, dauer: 2, einpassung: 'füllen' };
const clipB: Clip = { id: 'b', assetId: 'vid', bereich: 2, start: 0, dauer: 5, inPunkt: 0, einpassung: 'füllen' };
const clipC: Clip = { id: 'c', assetId: 'img', bereich: 'alle', start: 10, dauer: 3, einpassung: 'füllen' };
const timeline: Timeline = { version: 1, clips: [clipA, clipB, clipC] };

type PointerName = 'pointerDown' | 'pointerMove' | 'pointerUp';

/** jsdom lacks PointerEvent coordinates, so define them explicitly on the created event. */
function fire(target: Element | Window, name: PointerName, props: Record<string, unknown> = {}) {
  const event = createEvent[name](target);
  for (const [key, value] of Object.entries({ button: 0, pointerId: 1, pointerType: 'touch', ...props })) {
    Object.defineProperty(event, key, { configurable: true, value });
  }
  fireEvent(target, event);
}

function drag(target: Element, dx: number, dy = 0) {
  fire(target, 'pointerDown', { clientX: 100, clientY: 100 });
  fire(window, 'pointerMove', { clientX: 100 + dx / 2, clientY: 100 + dy / 2 });
  fire(window, 'pointerMove', { clientX: 100 + dx, clientY: 100 + dy });
  fire(window, 'pointerUp', { clientX: 100 + dx, clientY: 100 + dy });
}

let clock: PlaybackClock;

function setup(overrides: Partial<MobileTimelineProps> = {}) {
  const props: MobileTimelineProps = {
    timeline,
    assets: [image, video],
    clock,
    selectedClipId: null,
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onTrimImage: vi.fn(),
    onDeleteClip: vi.fn(),
    onUserScrub: vi.fn(),
    ...overrides,
  };
  const utils = render(<MobileTimeline {...props} />);
  const clipEl = (id: string) => utils.container.querySelector(`[data-clip-id="${id}"]`) as HTMLElement;
  const scroller = screen.getByTestId('timeline-scroller');
  return { ...utils, props, clipEl, scroller };
}

describe('MobileTimeline', () => {
  beforeEach(() => {
    __resetFilmstripCacheForTests();
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    clock = createPlaybackClock(13);
  });
  afterEach(() => {
    clock.destroy();
    vi.unstubAllGlobals();
  });

  it('renders the tour anchor, lanes 1/2/3 and the timecode', () => {
    const { container } = setup();
    expect(container.querySelector('[data-tour="mobile-clips"]')).not.toBeNull();
    const labels = screen.getByTestId('timeline-lane-labels');
    expect(labels).toHaveTextContent('123');
    expect(screen.getByText('0:00 / 0:13')).toBeInTheDocument();
  });

  it('positions clips from time × zoom; wall clips span all three lanes', () => {
    const { clipEl } = setup();
    expect(clipEl('a').style.left).toBe('160px');
    expect(clipEl('a').style.width).toBe('80px');
    expect(clipEl('a').style.top).toBe('0px');
    expect(clipEl('b').style.top).toBe('44px');
    expect(clipEl('c').dataset.span).toBe('3');
    expect(clipEl('c').style.height).toBe('132px');
    expect(clipEl('a').dataset.span).toBe('1');
  });

  it('tap on a clip selects it; tap on empty lane area deselects', () => {
    const { clipEl, props } = setup();
    fireEvent.click(clipEl('a'));
    expect(props.onSelectClip).toHaveBeenLastCalledWith('a');
    fireEvent.click(screen.getByTestId('timeline-lanes'));
    expect(props.onSelectClip).toHaveBeenLastCalledWith(null);
  });

  it('selected clip shows a yellow frame and a delete button', () => {
    const { props } = setup({ selectedClipId: 'a' });
    expect(screen.getByTestId('clip-selection-frame')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clip löschen' }));
    expect(props.onDeleteClip).toHaveBeenCalledWith('a');
    expect(props.onSelectClip).not.toHaveBeenCalled();
  });

  it('dragging an unselected clip never moves it', () => {
    const { clipEl, props } = setup({ selectedClipId: 'b' });
    drag(clipEl('a'), 100);
    expect(props.onMoveClip).not.toHaveBeenCalled();
    expect(clipEl('a').style.transform).toBe('');
  });

  it('dragging the selected image clip +100 px at 40 px/s moves it by 2.5 s', () => {
    const { clipEl, props } = setup({ selectedClipId: 'a' });
    drag(clipEl('a'), 100);
    expect(props.onMoveClip).toHaveBeenCalledTimes(1);
    expect(props.onMoveClip).toHaveBeenCalledWith('a', 6.5, 1);
  });

  it('a drop 3 px from another clip edge snaps to it', () => {
    const { clipEl, props } = setup({ selectedClipId: 'a' });
    // start 4 + 43 px / 40 = 5.075 -> 3 px from clip b's end (5)
    drag(clipEl('a'), 43);
    expect(props.onMoveClip).toHaveBeenCalledWith('a', 5, 1);
  });

  it('vertical drag changes the lane of monitor clips; wall clips stay on the wall', () => {
    const first = setup({ selectedClipId: 'a' });
    drag(first.clipEl('a'), 100, 88);
    expect(first.props.onMoveClip).toHaveBeenCalledWith('a', 6.5, 3);
    first.unmount();

    const second = setup({ selectedClipId: 'c' });
    drag(second.clipEl('c'), 100, 88);
    expect(second.props.onMoveClip).toHaveBeenCalledWith('c', 12.5, 'alle');
  });

  it('live drag preview turns red when the drop cannot be resolved', () => {
    const { clipEl } = setup({ selectedClipId: 'a' });
    const el = clipEl('a');
    fire(el, 'pointerDown', { clientX: 100, clientY: 100 });
    // lane 2 at start 1 overlaps clip b; nothing free within 2 s
    fire(window, 'pointerMove', { clientX: -20, clientY: 144 });
    expect(el.dataset.invalid).toBe('true');
    fire(window, 'pointerMove', { clientX: 200, clientY: 100 });
    expect(el.dataset.invalid).toBeUndefined();
    fire(window, 'pointerUp', { clientX: 200, clientY: 100 });
  });

  it('trim handles appear only on selected image clips and report the edge time', () => {
    const video = setup({ selectedClipId: 'b' });
    expect(screen.queryByRole('button', { name: 'Anfang trimmen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ende trimmen' })).toBeNull();
    video.unmount();

    const { props } = setup({ selectedClipId: 'a' });
    const end = screen.getByRole('button', { name: 'Ende trimmen' });
    fire(end, 'pointerDown', { clientX: 100, clientY: 100 });
    fire(window, 'pointerMove', { clientX: 140, clientY: 100 });
    fire(window, 'pointerUp', { clientX: 140, clientY: 100 });
    expect(props.onTrimImage).toHaveBeenLastCalledWith('a', 'end', 7);

    const start = screen.getByRole('button', { name: 'Anfang trimmen' });
    fire(start, 'pointerDown', { clientX: 100, clientY: 100 });
    fire(window, 'pointerMove', { clientX: 60, clientY: 100 });
    fire(window, 'pointerUp', { clientX: 60, clientY: 100 });
    expect(props.onTrimImage).toHaveBeenLastCalledWith('a', 'start', 3);
    expect(props.onMoveClip).not.toHaveBeenCalled();
  });

  it('zoom buttons rescale clip positions', () => {
    const { clipEl } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Hineinzoomen' }));
    expect(clipEl('a').style.width).toBe('160px');
    fireEvent.click(screen.getByRole('button', { name: 'Herauszoomen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Herauszoomen' }));
    expect(clipEl('a').style.width).toBe('40px');
  });

  it('two-pointer pinch zooms', () => {
    const { clipEl, scroller } = setup();
    fire(scroller, 'pointerDown', { pointerId: 1, clientX: 100, clientY: 50 });
    fire(scroller, 'pointerDown', { pointerId: 2, clientX: 200, clientY: 50 });
    fire(scroller, 'pointerMove', { pointerId: 2, clientX: 300, clientY: 50 });
    fire(scroller, 'pointerUp', { pointerId: 2, clientX: 300, clientY: 50 });
    fire(scroller, 'pointerUp', { pointerId: 1, clientX: 100, clientY: 50 });
    expect(clipEl('a').style.width).toBe('160px');
  });

  it('user scroll seeks the clock, pauses playback and reports the scrub once', async () => {
    const { scroller, props } = setup();
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, writable: true, value: 0 });
    const pause = vi.spyOn(clock, 'pause');
    vi.spyOn(clock, 'getPlaying').mockReturnValue(true);
    fireEvent.touchStart(scroller);
    scroller.scrollLeft = 40;
    fireEvent.scroll(scroller);
    scroller.scrollLeft = 80;
    fireEvent.scroll(scroller);
    expect(pause).toHaveBeenCalled();
    expect(props.onUserScrub).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(clock.getTime()).toBe(2));
  });

  it('clock changes scroll the timeline without counting as a user scrub', () => {
    const { scroller, props } = setup();
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, writable: true, value: 0 });
    const seek = vi.spyOn(clock, 'seek');
    act(() => clock.seek(2));
    expect(scroller.scrollLeft).toBe(80);
    fireEvent.scroll(scroller);
    expect(seek).toHaveBeenCalledTimes(1);
    expect(props.onUserScrub).not.toHaveBeenCalled();
  });

  it('a late echo of a playback scroll is not treated as a user scrub when a finger lands', () => {
    const { scroller, props } = setup();
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, writable: true, value: 0 });
    const pause = vi.spyOn(clock, 'pause');
    act(() => clock.seek(2));
    fireEvent.touchStart(scroller);
    fireEvent.scroll(scroller);
    expect(props.onUserScrub).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
  });

  it('stays paused after a user scrub settles (no resume outside a user gesture)', async () => {
    const { scroller } = setup();
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, writable: true, value: 0 });
    vi.spyOn(clock, 'getPlaying').mockReturnValue(true);
    const play = vi.spyOn(clock, 'play');
    fireEvent.touchStart(scroller);
    scroller.scrollLeft = 80;
    fireEvent.scroll(scroller);
    fireEvent.touchEnd(scroller, { touches: [] });
    await new Promise((r) => setTimeout(r, 250));
    expect(clock.getTime()).toBe(2);
    expect(play).not.toHaveBeenCalled();
  });

  it('dropping a clip back where it was does not report a move', () => {
    const { clipEl, props } = setup({ selectedClipId: 'a' });
    const el = clipEl('a');
    fire(el, 'pointerDown', { clientX: 100, clientY: 100 });
    fire(window, 'pointerMove', { clientX: 140, clientY: 100 });
    fire(window, 'pointerMove', { clientX: 100, clientY: 100 });
    fire(window, 'pointerUp', { clientX: 100, clientY: 100 });
    expect(props.onMoveClip).not.toHaveBeenCalled();
  });

  it('readOnly blocks every callback and playback', () => {
    const { clipEl, scroller, props } = setup({ selectedClipId: 'a', readOnly: true });
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, writable: true, value: 0 });
    fireEvent.click(clipEl('b'));
    fireEvent.click(screen.getByTestId('timeline-lanes'));
    fireEvent.click(screen.getByRole('button', { name: 'Clip löschen' }));
    drag(clipEl('a'), 100);
    const end = screen.getByRole('button', { name: 'Ende trimmen' });
    fire(end, 'pointerDown', { clientX: 100, clientY: 100 });
    fire(window, 'pointerMove', { clientX: 140, clientY: 100 });
    fire(window, 'pointerUp', { clientX: 140, clientY: 100 });
    fireEvent.click(screen.getByRole('button', { name: 'Abspielen' }));
    fireEvent.touchStart(scroller);
    scroller.scrollLeft = 80;
    fireEvent.scroll(scroller);
    expect(props.onSelectClip).not.toHaveBeenCalled();
    expect(props.onDeleteClip).not.toHaveBeenCalled();
    expect(props.onMoveClip).not.toHaveBeenCalled();
    expect(props.onTrimImage).not.toHaveBeenCalled();
    expect(props.onUserScrub).not.toHaveBeenCalled();
    expect(clock.getPlaying()).toBe(false);
    expect(clock.getTime()).toBe(0);
  });
});
