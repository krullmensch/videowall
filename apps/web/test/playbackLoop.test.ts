import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPlaybackClock } from '../src/hooks/usePlaybackClock';
import { act, renderHook } from '@testing-library/react';
import { usePlayback } from '../src/hooks/usePlayback';

/**
 * Manuelle rAF-Queue: statt echter Frameticks lassen wir Zeit in exakten
 * Schritten laufen und feuern die Callbacks deterministisch ab.
 */
function mockRaf() {
  const frame = { now: 0 };
  let queue: Array<{ cb: FrameRequestCallback; id: number }> = [];
  let nextId = 1;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.push({ cb, id });
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    queue = queue.filter((q) => q.id !== id);
  });
  const tick = (dtMs: number) => {
    frame.now += dtMs;
    const [next] = queue;
    queue = queue.slice(1);
    if (next) {
      // Neu eingestellte Callbacks (tick rescheduled sich) bleiben in der Queue.
      next.cb(frame.now);
    }
  };
  return { frame, tick };
}

describe('createPlaybackClock loop', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaultet auf loop: true', () => {
    const { tick } = mockRaf();
    const clock = createPlaybackClock(2);
    act(() => clock.play());
    expect(clock.getPlaying()).toBe(true);
    // Der erste rAF-Callback legt die Zeitreferenz fest (dt = 0), danach 2,1 s in 21 × 0,1 s Schritten.
    tick(0);
    for (let i = 0; i < 21; i++) tick(100);
    expect(clock.getPlaying()).toBe(true);
    expect(clock.getTime()).toBeCloseTo(0.1, 5);
    clock.destroy();
  });

  it('loop: false stoppt am Ende (bestehendes Verhalten)', () => {
    const { tick } = mockRaf();
    const clock = createPlaybackClock(2, { loop: false });
    act(() => clock.play());
    tick(0);
    for (let i = 0; i < 21; i++) tick(100);
    expect(clock.getPlaying()).toBe(false);
    expect(clock.getTime()).toBe(2);
    clock.destroy();
  });

  it('setLoop(false) stoppt, setLoop(true) schaltet Loop wieder ein', () => {
    const { tick } = mockRaf();
    const clock = createPlaybackClock(2);
    clock.setLoop(false);
    act(() => clock.play());
    tick(0);
    for (let i = 0; i < 21; i++) tick(100);
    expect(clock.getPlaying()).toBe(false);
    expect(clock.getTime()).toBe(2);

    clock.setLoop(true);
    act(() => clock.play());
    tick(0);
    for (let i = 0; i < 3; i++) tick(100);
    expect(clock.getPlaying()).toBe(true);
    expect(clock.getTime()).toBeCloseTo(0.3, 5);
    clock.destroy();
  });
});

describe('usePlayback loop', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaultet auf loop: true und wrappt', () => {
    const { tick } = mockRaf();
    const { result } = renderHook(() => usePlayback(2));
    act(() => {
      result.current.play();
    });
    act(() => tick(0));
    for (let i = 0; i < 21; i++) act(() => tick(100));
    expect(result.current.playing).toBe(true);
    expect(result.current.currentTime).toBeCloseTo(0.1, 5);
  });

  it('loop: false stoppt am Ende (bestehendes Verhalten)', () => {
    const { tick } = mockRaf();
    const { result } = renderHook(() => usePlayback(2, { loop: false }));
    act(() => {
      result.current.play();
    });
    act(() => tick(0));
    for (let i = 0; i < 21; i++) act(() => tick(100));
    expect(result.current.playing).toBe(false);
    expect(result.current.currentTime).toBe(2);
  });
});
