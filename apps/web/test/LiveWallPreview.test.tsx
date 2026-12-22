import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { AdminPlayerStatusResponse, PlayerStatus } from '@videowand/shared';
import * as api from '../src/api/client';
import { LiveWallPreview } from '../src/components/admin/LiveWallPreview';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return { ...actual, getAdminPlayerStatus: vi.fn() };
});

function response(
  status: Partial<PlayerStatus> = {},
  rest: Partial<Omit<AdminPlayerStatusResponse, 'status'>> = {},
): AdminPlayerStatusResponse {
  return {
    online: true,
    laufzeitbalken: true,
    ...rest,
    status: {
      currentBeitragId: 'b1',
      positionSeconds: 0,
      positionAgeMs: 0,
      simulation: false,
      liveVideoVersion: 'v1',
      ndiActive: true,
      diskUsedBytes: 0,
      diskFreeBytes: 0,
      hasPreviewImage: true,
      updatedAt: '2026-12-22T10:00:00.000Z',
      ...status,
    },
  };
}

const getStatus = vi.mocked(api.getAdminPlayerStatus);
let play: ReturnType<typeof vi.spyOn>;
let hidden = false;

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const video = () => document.querySelector('video');
const still = () => screen.queryByRole('img', { name: 'Live-Vorschau der Videowand' });
const bar = () => screen.queryByTestId('live-progress');

/** jsdom has no media pipeline: fake duration and report it loaded. */
function loadMetadata(duration: number) {
  Object.defineProperty(video()!, 'duration', { value: duration, configurable: true });
  fireEvent.loadedMetadata(video()!);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'performance',
      'Date',
    ],
  });
  getStatus.mockReset();
  getStatus.mockResolvedValue(response());
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('LiveWallPreview video', () => {
  it('plays the live copy muted and inline, without a still', async () => {
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    expect(video()).toHaveAttribute('src', '/api/admin/live-videos/b1?v=v1');
    expect(video()!.muted).toBe(true);
    expect(video()).toHaveAttribute('playsinline');
    expect(play).toHaveBeenCalled();
    expect(still()).not.toBeInTheDocument();
  });

  it.each([
    ['no item', response({ currentBeitragId: null })],
    ['no copy yet', response({ liveVideoVersion: null })],
  ])('shows only the still with %s', async (_, res) => {
    getStatus.mockResolvedValue(res);
    render(<LiveWallPreview previewKey={3} />);
    await tick();
    expect(video()).toBeNull();
    expect(still()).toHaveAttribute('src', expect.stringContaining('/api/admin/player/preview?t=3'));
    expect(bar()).not.toBeInTheDocument();
    expect(screen.queryByText('Vorschau veraltet')).not.toBeInTheDocument();
  });

  it('stops polling and pauses the video while paused, and resumes afterwards', async () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const view = render(<LiveWallPreview previewKey={0} />);
    await tick();
    view.rerender(<LiveWallPreview previewKey={0} paused />);
    expect(pause).toHaveBeenCalled();
    getStatus.mockClear();
    play.mockClear();
    loadMetadata(10);
    await tick(6000);
    expect(getStatus).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();

    view.rerender(<LiveWallPreview previewKey={0} />);
    await tick();
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalled();
  });

  it('marks the still as outdated while offline', async () => {
    getStatus.mockResolvedValue(response({}, { online: false }));
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    expect(video()).toBeNull();
    expect(still()).toBeInTheDocument();
    expect(screen.getByText('Vorschau veraltet')).toBeInTheDocument();
  });

  it('treats repeatedly failing polls as outdated', async () => {
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    getStatus.mockRejectedValue(new Error('down'));
    await tick(2000);
    expect(video()).not.toBeNull();
    await tick(4000);
    expect(video()).toBeNull();
    expect(screen.getByText('Vorschau veraltet')).toBeInTheDocument();
  });

  it('falls back to the still when the video fails to load', async () => {
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    fireEvent.error(video()!);
    expect(video()).toBeNull();
    expect(still()).toBeInTheDocument();
  });

  it('falls back to the still when autoplay is refused', async () => {
    play.mockRejectedValue(new DOMException('refused', 'NotAllowedError'));
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    expect(video()).toBeNull();
    expect(still()).toBeInTheDocument();
  });

  it('keeps the video when play() is merely interrupted', async () => {
    play.mockRejectedValue(new DOMException('interrupted', 'AbortError'));
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    expect(video()).not.toBeNull();
  });
});

describe('LiveWallPreview sync', () => {
  it('jumps to the reported position once the duration is known, ignoring the wall clock', async () => {
    getStatus.mockResolvedValue(
      response({ positionSeconds: 10, positionAgeMs: 2000, updatedAt: '1999-01-01T00:00:00.000Z' }),
    );
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    await tick(1000);
    loadMetadata(30);
    expect(video()!.currentTime).toBeCloseTo(13, 1);
  });

  it('restarts from the beginning when the same item loops', async () => {
    getStatus.mockResolvedValue(response({ positionSeconds: 30 }));
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    loadMetadata(30);
    expect(video()!.currentTime).toBe(30);
    play.mockClear();
    getStatus.mockResolvedValue(response({ positionSeconds: 0 }));
    await tick(2000);
    expect(video()!.currentTime).toBeCloseTo(0, 1);
    expect(play).toHaveBeenCalled();
  });

  it('does not restart an ended video while the position stays at the end', async () => {
    getStatus.mockResolvedValue(response({ positionSeconds: 31 }));
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    loadMetadata(30);
    play.mockClear();
    await tick(2000);
    expect(video()!.currentTime).toBe(30);
    expect(play).not.toHaveBeenCalled();
  });
});

describe('LiveWallPreview progress bar', () => {
  it('follows currentTime / duration', async () => {
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    expect(bar()).not.toBeInTheDocument();
    loadMetadata(40);
    video()!.currentTime = 10;
    await tick(50);
    expect(bar()!.style.width).toBe('25%');
    video()!.currentTime = 30;
    await tick(50);
    expect(bar()!.style.width).toBe('75%');
  });

  it('stays after a manual refresh, which does not reload the metadata', async () => {
    const { rerender } = render(<LiveWallPreview previewKey={0} />);
    await tick();
    loadMetadata(40);
    rerender(<LiveWallPreview previewKey={1} />);
    expect(bar()).toBeInTheDocument();
  });

  it('is absent when switched off', async () => {
    getStatus.mockResolvedValue(response({}, { laufzeitbalken: false }));
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    loadMetadata(40);
    expect(bar()).not.toBeInTheDocument();
  });

  it('is absent when the duration is unknown', async () => {
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    loadMetadata(Number.NaN);
    expect(bar()).not.toBeInTheDocument();
  });
});

describe('LiveWallPreview polling', () => {
  it('polls every 2 s, pauses in a hidden tab and stops on unmount', async () => {
    const { unmount } = render(<LiveWallPreview previewKey={0} />);
    await tick();
    expect(getStatus).toHaveBeenCalledTimes(1);
    await tick(4000);
    expect(getStatus).toHaveBeenCalledTimes(3);
    hidden = true;
    await tick(6000);
    expect(getStatus).toHaveBeenCalledTimes(3);
    hidden = false;
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(getStatus).toHaveBeenCalledTimes(4);
    unmount();
    await tick(6000);
    expect(getStatus).toHaveBeenCalledTimes(4);
  });
});
