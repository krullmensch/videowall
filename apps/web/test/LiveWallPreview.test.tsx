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
const fills = () => [1, 2, 3].map((n) => screen.getByTestId(`live-progress-${n}`).style.width);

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

describe('LiveWallPreview ended video', () => {
  it('is not restarted by a new previewKey or by resuming', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    getStatus.mockResolvedValue(response({ positionSeconds: 31 }));
    const view = render(<LiveWallPreview previewKey={0} />);
    await tick();
    loadMetadata(30);
    Object.defineProperty(video()!, 'ended', { value: true, configurable: true });
    const element = video();
    play.mockClear();
    view.rerender(<LiveWallPreview previewKey={1} />);
    view.rerender(<LiveWallPreview previewKey={1} paused />);
    view.rerender(<LiveWallPreview previewKey={1} />);
    await tick(2000);
    expect(video()).toBe(element);
    expect(play).not.toHaveBeenCalled();
  });
});

describe('LiveWallPreview progress bar', () => {
  it.each([
    [10, ['75%', '0%', '0%']],
    [20, ['100%', '50%', '0%']],
    [30, ['100%', '100%', '25%']],
  ])('fills the monitors one after the other at %i of 40 s', async (time, widths) => {
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    expect(bar()).not.toBeInTheDocument();
    loadMetadata(40);
    video()!.currentTime = time;
    await tick(50);
    expect(fills()).toEqual(widths);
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

describe('LiveWallPreview wall layout', () => {
  it('uses the real wall ratio with three monitors and keeps the video rendered', async () => {
    getStatus.mockResolvedValue(response({}, { bezelPx: 60 }));
    const { container } = render(<LiveWallPreview previewKey={0} />);
    await tick();
    expect((container.firstChild as HTMLElement).style.aspectRatio).toBe('3360 / 1920');
    const second = screen.getByTestId('live-monitor-2');
    expect(parseFloat(second.style.left)).toBeCloseTo((1140 / 3360) * 100, 3);
    expect(parseFloat(second.style.width)).toBeCloseTo((1080 / 3360) * 100, 3);
    expect(screen.getByTestId('live-monitor-3')).toBeInTheDocument();
    expect(video()).toHaveClass('opacity-0');
    expect(video()).not.toHaveClass('hidden');
    const canvas = container.querySelector('canvas')!;
    expect(canvas.width).toBe(960);
    expect(canvas.height).toBe(Math.round((960 * 1920) / 3360));
  });

  it('draws one third of the source into each monitor', async () => {
    const ctx = {
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      fillText: vi.fn(),
      drawImage: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    Object.defineProperties(video()!, {
      readyState: { value: 2, configurable: true },
      videoWidth: { value: 3240, configurable: true },
      videoHeight: { value: 1920, configurable: true },
    });
    ctx.drawImage.mockClear();
    fireEvent.loadedData(video()!);
    expect(ctx.drawImage.mock.calls.map((c) => c.slice(1, 5))).toEqual([
      [0, 0, 1080, 1920],
      [1080, 0, 1080, 1920],
      [2160, 0, 1080, 1920],
    ]);
    expect(ctx.drawImage.mock.calls[1][5]).toBeCloseTo((1179 * 960) / 3438, 3);
    expect(ctx.fillText).not.toHaveBeenCalled();
  });

  it('slices a still image into the three monitors and numbers them in the DOM', async () => {
    const ctx = { fillRect: vi.fn(), strokeRect: vi.fn(), drawImage: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    getStatus.mockResolvedValue(response({ liveVideoVersion: null }));
    render(<LiveWallPreview previewKey={0} />);
    await tick();
    Object.defineProperties(still()!, {
      complete: { value: true, configurable: true },
      naturalWidth: { value: 1620, configurable: true },
      naturalHeight: { value: 960, configurable: true },
    });
    ctx.drawImage.mockClear();
    fireEvent.load(still()!);
    expect(ctx.drawImage.mock.calls.map((c) => c.slice(1, 5))).toEqual([
      [0, 0, 540, 960],
      [540, 0, 540, 960],
      [1080, 0, 540, 960],
    ]);
    expect([1, 2, 3].map((n) => screen.getByTestId(`live-monitor-${n}`).textContent)).toEqual(['1', '2', '3']);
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
