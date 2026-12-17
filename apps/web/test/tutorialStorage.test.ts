import { afterEach, describe, expect, it, vi } from 'vitest';
import { TUTORIAL_STORAGE_KEY, hasSeenTutorial, markTutorialSeen } from '../src/tutorial/storage';

describe('tutorial storage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('uses the documented key', () => {
    expect(TUTORIAL_STORAGE_KEY).toBe('videowand.tutorial.v1');
  });

  it('is false on empty storage and true after marking', () => {
    localStorage.clear();
    expect(hasSeenTutorial()).toBe(false);
    markTutorialSeen('skipped');
    expect(hasSeenTutorial()).toBe(true);
    expect(localStorage.getItem(TUTORIAL_STORAGE_KEY)).toBe('skipped');
  });

  it('returns false when getItem throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(hasSeenTutorial()).toBe(false);
  });

  it('does not throw when setItem throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => markTutorialSeen('done')).not.toThrow();
  });
});
