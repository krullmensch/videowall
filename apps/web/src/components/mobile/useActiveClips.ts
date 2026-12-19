import { useEffect, useRef, useState } from 'react';
import { computeTimelineDuration, type Clip, type Timeline } from '@videowand/shared';
import type { PlaybackClock } from '../../hooks/usePlaybackClock';

/** Clip under the playhead per track (`alle` = wall clip spanning all three). */
export interface ActiveClips {
  1: Clip | null;
  2: Clip | null;
  3: Clip | null;
  alle: Clip | null;
}

const KEYS = [1, 2, 3, 'alle'] as const;
const EPS = 1e-6;

/** Clips playing at `time`; at the very end the last frame still counts (paused at the end shows content). */
export function activeClipsAt(timeline: Timeline, time: number): ActiveClips {
  const total = computeTimelineDuration(timeline);
  const t = total > 0 ? Math.min(Math.max(0, time), total - 1e-3) : time;
  const out: ActiveClips = { 1: null, 2: null, 3: null, alle: null };
  for (const clip of timeline.clips) {
    if (t < clip.start - EPS || t >= clip.start + clip.dauer - EPS) continue;
    if (!out[clip.bereich]) out[clip.bereich] = clip;
  }
  return out;
}

function sameActive(a: ActiveClips, b: ActiveClips): boolean {
  return KEYS.every((k) => a[k] === b[k]);
}

/**
 * Active clips at the clock time. Re-renders only when the set of active clips changes
 * (clip boundaries, edits), never per clock tick.
 */
export function useActiveClips(clock: PlaybackClock, timeline: Timeline): ActiveClips {
  const [active, setActive] = useState(() => activeClipsAt(timeline, clock.getTime()));
  const activeRef = useRef(active);

  useEffect(() => {
    const update = () => {
      const next = activeClipsAt(timeline, clock.getTime());
      if (sameActive(activeRef.current, next)) return;
      activeRef.current = next;
      setActive(next);
    };
    update();
    return clock.subscribeTime(update);
  }, [clock, timeline]);

  return active;
}
