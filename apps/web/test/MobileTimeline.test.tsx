import { useState } from 'react';
import { act, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Asset, Clip, Timeline } from '@videowand/shared';
import { MobileTimeline, snapClipStart, type MobileTimelineProps } from '../src/components/mobile/MobileTimeline';
import { lengthEditClipIds, trimClipsTogether } from '../src/lib/timelineOps';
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

const grip = () => screen.getByRole('button', { name: 'Clip verschieben' });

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
    const bar = clipEl('a').querySelector<HTMLElement>('[data-testid="clip-label-bar"]')!;
    expect(bar.style.height).toBe('14px');
    expect(bar.textContent).not.toBe('');
    expect(clipEl('a').querySelector<HTMLElement>('[data-testid="clip-filmstrip"]')!.style.height).toBe('30px');
    expect(clipEl('a').dataset.span).toBe('1');
  });

  it('tap on a clip selects it; tap on empty lane area deselects', () => {
    const { clipEl, props } = setup();
    fireEvent.click(clipEl('a'));
    expect(props.onSelectClip).toHaveBeenLastCalledWith('a');
    fireEvent.click(screen.getByTestId('timeline-lanes'));
    expect(props.onSelectClip).toHaveBeenLastCalledWith(null);
  });

  it('selected clip shows a yellow frame, a grip and a delete button', () => {
    const { props } = setup({ selectedClipId: 'a' });
    expect(screen.getByTestId('clip-selection-frame')).toBeInTheDocument();
    expect(grip()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clip löschen' }));
    expect(props.onDeleteClip).toHaveBeenCalledWith('a');
    expect(props.onSelectClip).not.toHaveBeenCalled();
  });

  it('dragging an unselected clip never moves it (and it has no grip)', () => {
    const { clipEl, props } = setup({ selectedClipId: 'b' });
    expect(clipEl('a').querySelector('[aria-label="Clip verschieben"]')).toBeNull();
    drag(clipEl('a'), 100);
    expect(props.onMoveClip).not.toHaveBeenCalled();
    expect(clipEl('a').style.transform).toBe('');
  });

  it('dragging the selected clip body scrolls natively and never moves it', () => {
    const { clipEl, props } = setup({ selectedClipId: 'a' });
    drag(clipEl('a'), 100);
    expect(props.onMoveClip).not.toHaveBeenCalled();
    expect(clipEl('a').style.transform).toBe('');
  });

  it('touch-action none only on the grip and the trim handles', () => {
    const { clipEl } = setup({ selectedClipId: 'a' });
    expect(clipEl('a').style.touchAction).not.toBe('none');
    expect(grip().style.touchAction).toBe('none');
    expect(screen.getByRole('button', { name: 'Anfang trimmen' }).style.touchAction).toBe('none');
    expect(screen.getByRole('button', { name: 'Ende trimmen' }).style.touchAction).toBe('none');
    expect(screen.getByTestId('timeline-scroller').style.touchAction).toBe('pan-x');
  });

  it('dragging the grip +100 px at 40 px/s moves the clip by 2.5 s', () => {
    const { props } = setup({ selectedClipId: 'a' });
    drag(grip(), 100);
    expect(props.onMoveClip).toHaveBeenCalledTimes(1);
    expect(props.onMoveClip).toHaveBeenCalledWith('a', 6.5, 1);
  });

  it('a drop 3 px from another clip edge snaps to it', () => {
    const { props } = setup({ selectedClipId: 'a' });
    // start 4 + 43 px / 40 = 5.075 -> 3 px from clip b's end (5)
    drag(grip(), 43);
    expect(props.onMoveClip).toHaveBeenCalledWith('a', 5, 1);
  });

  it('the dragged clip end also snaps (3 px before the wall clip start)', () => {
    const { props } = setup({ selectedClipId: 'a' });
    // end 6 + 157 px / 40 = 9.925 -> 3 px before clip c's start (10); start 7.925 is far from any point
    drag(grip(), 157);
    expect(props.onMoveClip).toHaveBeenCalledWith('a', 8, 1);
  });

  it('vertical drag changes the lane of monitor clips; wall clips stay on the wall', () => {
    const first = setup({ selectedClipId: 'a' });
    drag(grip(), 100, 88);
    expect(first.props.onMoveClip).toHaveBeenCalledWith('a', 6.5, 3);
    first.unmount();

    const second = setup({ selectedClipId: 'c' });
    drag(grip(), 100, 88);
    expect(second.props.onMoveClip).toHaveBeenCalledWith('c', 12.5, 'alle');
  });

  it('live drag preview turns red when the drop cannot be resolved', () => {
    const { clipEl } = setup({ selectedClipId: 'a' });
    const el = clipEl('a');
    fire(grip(), 'pointerDown', { clientX: 100, clientY: 100 });
    // lane 2 at start 1 overlaps clip b; nothing free within 2 s
    fire(window, 'pointerMove', { clientX: -20, clientY: 144 });
    expect(el.dataset.invalid).toBe('true');
    fire(window, 'pointerMove', { clientX: 200, clientY: 100 });
    expect(el.dataset.invalid).toBeUndefined();
    fire(window, 'pointerUp', { clientX: 200, clientY: 100 });
  });

  it('trim handles appear on selected image and video clips and report the edge time', () => {
    const none = setup();
    expect(screen.queryByRole('button', { name: 'Anfang trimmen' })).toBeNull();
    none.unmount();

    const onVideo = setup({ selectedClipId: 'b' });
    const videoEnd = screen.getByRole('button', { name: 'Ende trimmen' });
    fire(videoEnd, 'pointerDown', { clientX: 200, clientY: 100 });
    fire(window, 'pointerMove', { clientX: 120, clientY: 100 });
    fire(window, 'pointerUp', { clientX: 120, clientY: 100 });
    expect(onVideo.props.onTrimImage).toHaveBeenLastCalledWith('b', 'end', 3);
    expect(screen.getByRole('button', { name: 'Anfang trimmen' })).toBeInTheDocument();
    onVideo.unmount();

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

  it('a slow trim of a Synchron group is not held back by the edges of its other clips', () => {
    const trims: number[] = [];
    function Harness() {
      const [current, setCurrent] = useState<Timeline>({
        version: 1,
        clips: ([1, 2, 3] as const).map((m) => ({ ...clipB, id: `s${m}`, bereich: m })),
      });
      return (
        <MobileTimeline
          timeline={current}
          assets={[video]}
          clock={clock}
          selectedClipId="s1"
          onSelectClip={vi.fn()}
          onMoveClip={vi.fn()}
          onDeleteClip={vi.fn()}
          onTrimImage={(id, edge, t) => {
            trims.push(t);
            setCurrent((tl) => {
              const ids = lengthEditClipIds(tl.clips, tl.clips.find((c) => c.id === id)!);
              return trimClipsTogether(tl, ids, video, edge, t);
            });
          }}
        />
      );
    }
    const { container } = render(<Harness />);
    fire(screen.getByRole('button', { name: 'Ende trimmen' }), 'pointerDown', { clientX: 200, clientY: 100 });
    for (const x of [198, 196, 194, 192, 190, 188]) fire(window, 'pointerMove', { clientX: x, clientY: 100 });
    fire(window, 'pointerUp', { clientX: 188, clientY: 100 });
    expect(trims).toEqual([4.95, 4.9, 4.85, 4.8, 4.75, 4.7]);
    for (const id of ['s1', 's2', 's3']) {
      expect(parseFloat((container.querySelector(`[data-clip-id="${id}"]`) as HTMLElement).style.width)).toBeCloseTo(188);
    }
  });

  it('zoom buttons rescale clip positions', () => {
    const { clipEl } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Hineinzoomen' }));
    expect(clipEl('a').style.width).toBe('160px');
    fireEvent.click(screen.getByRole('button', { name: 'Herauszoomen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Herauszoomen' }));
    expect(clipEl('a').style.width).toBe('40px');
  });

  it('two-finger touch pinch zooms, anchored at the pinch centre', () => {
    const { clipEl, scroller } = setup();
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, writable: true, value: 0 });
    // jsdom: rect.left 0, clientWidth 0 -> time under the centre (150 px) = 150 / 40 = 3.75 s
    fireEvent.touchStart(scroller, { touches: [{ clientX: 100 }, { clientX: 200 }] });
    const notPrevented = fireEvent.touchMove(scroller, { touches: [{ clientX: 0 }, { clientX: 300 }] });
    expect(notPrevented).toBe(false);
    fireEvent.touchEnd(scroller, { touches: [] });
    expect(clipEl('a').style.width).toBe('240px');
    // 3.75 s × 120 px/s - 150 px: the same time stays under the fingers
    expect(scroller.scrollLeft).toBe(300);
  });

  it('single-finger touchmove is left to native scrolling', () => {
    const { scroller } = setup();
    fireEvent.touchStart(scroller, { touches: [{ clientX: 100 }] });
    expect(fireEvent.touchMove(scroller, { touches: [{ clientX: 50 }] })).toBe(true);
  });

  it('pinch is ignored while a grip drag is running', () => {
    const { clipEl, scroller } = setup({ selectedClipId: 'a' });
    fire(grip(), 'pointerDown', { clientX: 100, clientY: 100 });
    fireEvent.touchStart(scroller, { touches: [{ clientX: 100 }, { clientX: 200 }] });
    fireEvent.touchMove(scroller, { touches: [{ clientX: 0 }, { clientX: 300 }] });
    fire(window, 'pointerUp', { clientX: 100, clientY: 100 });
    expect(clipEl('a').style.width).toBe('80px');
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

  it('stays paused after a user scrub settles (no resume outside a user gesture)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { scroller } = setup();
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, writable: true, value: 0 });
    vi.spyOn(clock, 'getPlaying').mockReturnValue(true);
    const play = vi.spyOn(clock, 'play');
    fireEvent.touchStart(scroller);
    scroller.scrollLeft = 80;
    fireEvent.scroll(scroller);
    fireEvent.touchEnd(scroller, { touches: [] });
    act(() => vi.advanceTimersByTime(200));
    expect(clock.getTime()).toBe(2);
    expect(play).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('dropping a clip back where it was does not report a move', () => {
    const { props } = setup({ selectedClipId: 'a' });
    fire(grip(), 'pointerDown', { clientX: 100, clientY: 100 });
    fire(window, 'pointerMove', { clientX: 140, clientY: 100 });
    fire(window, 'pointerMove', { clientX: 100, clientY: 100 });
    fire(window, 'pointerUp', { clientX: 100, clientY: 100 });
    expect(props.onMoveClip).not.toHaveBeenCalled();
  });

  it('readOnly hides the edit controls and blocks every callback and playback', () => {
    const { clipEl, scroller, props } = setup({ selectedClipId: 'a', readOnly: true });
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, writable: true, value: 0 });
    for (const name of ['Clip löschen', 'Clip verschieben', 'Anfang trimmen', 'Ende trimmen']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    fireEvent.click(clipEl('b'));
    fireEvent.click(screen.getByTestId('timeline-lanes'));
    drag(clipEl('a'), 100);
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

describe('snapClipStart float tolerance', () => {
  it('snaps the clip end to a point even when (p - dauer) + dauer !== p in floating point', () => {
    const point = 3.4;
    const dauer = 0.7;
    expect(point - dauer + dauer).not.toBe(point); // premise: exact round-trip fails
    expect(snapClipStart(2.71, dauer, [point], 0.05)).toBeCloseTo(2.7, 6);
  });
});
