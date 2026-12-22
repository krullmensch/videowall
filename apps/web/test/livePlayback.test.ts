import { describe, expect, it } from 'vitest';
import { correctedTime, expectedPosition } from '../src/lib/livePlayback';

describe('expectedPosition', () => {
  it('adds the reported age and the time since the response', () => {
    expect(expectedPosition({ positionSeconds: 10, positionAgeMs: 2400 }, 600)).toBe(13);
  });
});

describe('correctedTime', () => {
  it.each([
    [10, 10.8, 30, null],
    [10, 11.2, 30, 11.2],
    [30, 0.5, 30, 0.5],
    [30, 31, 30, null],
    [20, 40, 30, 30],
  ])('current %s, expected %s, duration %s → %s', (current, expected, duration, result) => {
    expect(correctedTime(current, expected, duration)).toBe(result);
  });
});
