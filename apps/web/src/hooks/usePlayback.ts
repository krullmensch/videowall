import { useCallback, useEffect, useRef, useState } from 'react';

export interface PlaybackState {
  currentTime: number;
  playing: boolean;
  seek: (t: number) => void;
  rewind: () => void;
  play: () => void;
  pause: () => void;
  togglePlay: () => void;
}

/** Shared requestAnimationFrame playback loop driving WallPreviewCanvas and the TimelineDock playhead. */
export function usePlayback(totalDuration: number): PlaybackState {
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);

  const timeRef = useRef(currentTime);
  timeRef.current = currentTime;
  const totalRef = useRef(totalDuration);
  totalRef.current = totalDuration;

  useEffect(() => {
    if (totalDuration <= 0) {
      setPlaying(false);
      setCurrentTime(0);
    } else if (timeRef.current > totalDuration) {
      setCurrentTime(totalDuration);
    }
  }, [totalDuration]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last: number | null = null;
    const tick = (now: number) => {
      if (last === null) last = now;
      const dt = (now - last) / 1000;
      last = now;
      const max = totalRef.current;
      const next = timeRef.current + dt;
      if (next >= max) {
        timeRef.current = max;
        setCurrentTime(max);
        setPlaying(false);
        return;
      }
      timeRef.current = next;
      setCurrentTime(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, totalDuration]);

  const seek = useCallback((t: number) => {
    const clamped = Math.max(0, Math.min(Math.max(0, totalRef.current), t));
    timeRef.current = clamped;
    setCurrentTime(clamped);
  }, []);

  const rewind = useCallback(() => {
    setPlaying(false);
    seek(0);
  }, [seek]);

  const pause = useCallback(() => {
    setPlaying(false);
  }, []);

  const play = useCallback(() => {
    const max = totalRef.current;
    if (max <= 0) return;
    if (timeRef.current >= max) {
      timeRef.current = 0;
      setCurrentTime(0);
    }
    setPlaying(true);
  }, []);

  const togglePlay = useCallback(() => {
    setPlaying((was) => {
      if (was) return false;
      const max = totalRef.current;
      if (max <= 0) return false;
      if (timeRef.current >= max) {
        timeRef.current = 0;
        setCurrentTime(0);
      }
      return true;
    });
  }, []);

  return { currentTime, playing, seek, rewind, play, pause, togglePlay };
}
