import { useEffect, useRef, useSyncExternalStore } from 'react';

const MAX_TICK_DT = 0.25;

export interface PlaybackClockOptions {
  /** Runs synchronously inside the user gesture, right before playback starts (iOS unlock). */
  onBeforePlay?: (startTime: number) => void;
  /** Wrap back to 0 at the end instead of stopping. Default: true. */
  loop?: boolean;
}

export interface PlaybackClock {
  getTime(): number;
  getPlaying(): boolean;
  getTotal(): number;
  setLoop(loop: boolean): void;
  subscribeTime(fn: () => void): () => void;
  subscribePlaying(fn: () => void): () => void;
  seek(t: number): void;
  play(): void;
  pause(): void;
  togglePlay(): void;
  rewind(): void;
  setTotal(t: number): void;
  setOnBeforePlay(fn?: (startTime: number) => void): void;
  /** Runs right before playback starts, ahead of `onBeforePlay`; may still seek (e.g. to a scrub in flight). */
  subscribeBeforePlay(fn: () => void): () => void;
  /** Stops the rAF loop and drops all subscribers. */
  destroy(): void;
}

/**
 * Pub/sub playback clock. Time and playing state live outside React state so a 60 fps rAF loop only
 * re-renders components that subscribe via `useClockTime` / `useClockPlaying`.
 */
export function createPlaybackClock(initialTotal = 0, options: PlaybackClockOptions = {}): PlaybackClock {
  let time = 0;
  let playing = false;
  let total = Math.max(0, initialTotal);
  let onBeforePlay = options.onBeforePlay;
  let loop = options.loop ?? true;
  let raf: number | null = null;
  let last: number | null = null;
  const timeSubs = new Set<() => void>();
  const playingSubs = new Set<() => void>();
  const beforePlaySubs = new Set<() => void>();

  const emit = (subs: Set<() => void>) => {
    Array.from(subs).forEach((fn) => fn());
  };

  const setTime = (t: number) => {
    if (t === time) return;
    time = t;
    emit(timeSubs);
  };

  const cancelRaf = () => {
    if (raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
    raf = null;
    last = null;
  };

  const setPlaying = (next: boolean) => {
    if (playing === next) return;
    playing = next;
    if (!next) cancelRaf();
    emit(playingSubs);
  };

  const tick = (now: number) => {
    if (!playing) return;
    if (last === null) last = now;
    // Clamp so a suspended/backgrounded tab never jumps the clock to the end.
    const dt = Math.max(0, Math.min((now - last) / 1000, MAX_TICK_DT));
    last = now;
    const next = time + dt;
    if (next >= total) {
      if (loop && total > 0) {
        // dt kann total übertreffen → Modulo hält die Zeit in [0, total).
        setTime((next - total) % total);
      } else {
        setTime(total);
        setPlaying(false);
        return;
      }
    } else {
      setTime(next);
    }
    raf = requestAnimationFrame(tick);
  };

  const startPlaying = () => {
    if (playing) return;
    if (total <= 0) return;
    emit(beforePlaySubs);
    // Must run synchronously inside the user gesture (iOS Low Power Mode blocks later play()).
    onBeforePlay?.(time >= total ? 0 : time);
    if (time >= total) setTime(0);
    last = null;
    playing = true;
    emit(playingSubs);
    if (typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(tick);
  };

  const onVisibilityChange = () => {
    if (document.hidden === true) setPlaying(false);
  };
  const hasDocument = typeof document !== 'undefined';
  if (hasDocument) document.addEventListener('visibilitychange', onVisibilityChange);

  const clock: PlaybackClock = {
    getTime: () => time,
    getPlaying: () => playing,
    getTotal: () => total,
    subscribeTime(fn) {
      timeSubs.add(fn);
      return () => void timeSubs.delete(fn);
    },
    subscribePlaying(fn) {
      playingSubs.add(fn);
      return () => void playingSubs.delete(fn);
    },
    seek(t) {
      setTime(Math.max(0, Math.min(total, Number.isFinite(t) ? t : 0)));
    },
    play: startPlaying,
    pause() {
      setPlaying(false);
    },
    togglePlay() {
      if (playing) setPlaying(false);
      else startPlaying();
    },
    rewind() {
      setPlaying(false);
      setTime(0);
    },
    setTotal(t) {
      total = Math.max(0, Number.isFinite(t) ? t : 0);
      if (total <= 0) {
        setPlaying(false);
        setTime(0);
      } else if (time > total) {
        setTime(total);
      }
    },
    setOnBeforePlay(fn) {
      onBeforePlay = fn;
    },
    subscribeBeforePlay(fn) {
      beforePlaySubs.add(fn);
      return () => void beforePlaySubs.delete(fn);
    },
    setLoop(next) {
      loop = next;
    },
    destroy() {
      if (hasDocument) document.removeEventListener('visibilitychange', onVisibilityChange);
      cancelRaf();
      playing = false;
      timeSubs.clear();
      playingSubs.clear();
      beforePlaySubs.clear();
    },
  };
  return clock;
}

/** Stable-reference playback clock for the lifetime of the component. */
export function usePlaybackClock(totalDuration: number, options: PlaybackClockOptions = {}): PlaybackClock {
  const ref = useRef<PlaybackClock | null>(null);
  if (ref.current === null) ref.current = createPlaybackClock(totalDuration, options);
  const clock = ref.current;

  useEffect(() => {
    clock.setTotal(totalDuration);
  }, [clock, totalDuration]);

  useEffect(() => {
    clock.setOnBeforePlay(options.onBeforePlay);
  }, [clock, options.onBeforePlay]);

  const loop = options.loop;
  useEffect(() => {
    if (loop !== undefined) clock.setLoop(loop);
  }, [clock, loop]);

  useEffect(() => () => clock.pause(), [clock]);

  return clock;
}

export function useClockTime(clock: PlaybackClock): number {
  return useSyncExternalStore(clock.subscribeTime, clock.getTime, clock.getTime);
}

export function useClockPlaying(clock: PlaybackClock): boolean {
  return useSyncExternalStore(clock.subscribePlaying, clock.getPlaying, clock.getPlaying);
}
