import type { PlayerStatus } from '@videowand/shared';

/** Smallest deviation that makes the preview jump. */
const SEEK_THRESHOLD_SECONDS = 1;

/**
 * Where the player is now. `msSinceResponse` must come from a monotonic clock
 * (`performance.now()`), so a wrong browser clock does not matter.
 */
export function expectedPosition(
  status: Pick<PlayerStatus, 'positionSeconds' | 'positionAgeMs'>,
  msSinceResponse: number,
): number {
  return status.positionSeconds + (status.positionAgeMs + msSinceResponse) / 1000;
}

/** The time to seek to, or `null` to let the video run on. */
export function correctedTime(current: number, expected: number, duration: number): number | null {
  const target = Math.min(Math.max(expected, 0), duration);
  return Math.abs(target - current) < SEEK_THRESHOLD_SECONDS ? null : target;
}
