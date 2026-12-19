import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Asset, Clip } from '@videowand/shared';
import { ClipFilmstrip } from '../src/components/ClipFilmstrip';

const video: Asset = {
  id: 'v1',
  typ: 'video',
  originalName: 'v.mp4',
  breite: 192,
  hoehe: 96,
  dauer: 10,
} as unknown as Asset;
const image = { id: 'i1', typ: 'bild', originalName: 'i.png', breite: 96, hoehe: 96 } as unknown as Asset;

const clipOf = (a: Asset, dauer: number, inPunkt = 0): Clip =>
  ({ id: 'c', assetId: a.id, bereich: 1, start: 0, dauer, inPunkt }) as Clip;

const tiles = () => screen.getAllByTestId('filmstrip-tile');

describe('ClipFilmstrip', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('image: repeats the image file as tile background', () => {
    render(<ClipFilmstrip asset={image} clip={clipOf(image, 5)} widthPx={200} heightPx={48} />);
    expect(tiles()).toHaveLength(5);
    expect(tiles()[0].style.backgroundImage).toContain('/api/assets/i1/file');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('video with ready sprite: tiles use /filmstrip with computed background-position', async () => {
    vi.mocked(fetch).mockResolvedValue({ status: 200 } as Response);
    // scale 0.5 -> tile 96px wide, 48px high; width 480 -> 5 tiles, 2 s per tile
    render(<ClipFilmstrip asset={video} clip={clipOf(video, 10)} widthPx={480} heightPx={48} />);
    await waitFor(() => expect(tiles()[0].style.backgroundImage).toContain('/api/assets/v1/filmstrip'));
    expect(fetch).toHaveBeenCalledWith('/api/assets/v1/filmstrip', { method: 'HEAD' });
    // sprite: 10 frames * 192 * 0.5 = 960px wide; tile k -> frame 2k
    expect(tiles()[0].style.backgroundSize).toBe('960px 48px');
    expect(tiles()[0].style.backgroundPosition).toBe('0px 0px');
    expect(tiles()[2].style.backgroundPosition).toBe('-384px 0px');
  });

  it('video loops repeat the sprite frames', async () => {
    vi.mocked(fetch).mockResolvedValue({ status: 200 } as Response);
    const a = { ...video, id: 'v2', dauer: 4 } as Asset;
    render(<ClipFilmstrip asset={a} clip={clipOf(a, 8)} widthPx={480} heightPx={48} />);
    await waitFor(() => expect(tiles()[0].style.backgroundImage).toContain('/filmstrip'));
    // 4 frames, interval 1 s; tile k at 1.6k s -> t%4 => frame idx floor
    expect(tiles()[3].style.backgroundPosition).toBe(`${-Math.floor((4.8 % 4) / 1) * 96}px 0px`);
  });

  it('sprite failure falls back to the poster', async () => {
    vi.mocked(fetch).mockResolvedValue({ status: 404 } as Response);
    const a = { ...video, id: 'v4' } as Asset;
    render(<ClipFilmstrip asset={a} clip={clipOf(a, 10)} widthPx={480} heightPx={48} />);
    expect(tiles()[0].style.backgroundImage).toContain('/api/assets/v4/poster');
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await waitFor(() => expect(tiles()[0].style.backgroundImage).toContain('/poster'));
    expect(tiles()[0].style.backgroundImage).not.toContain('/filmstrip');
  });

  it('202 keeps the poster and polls again', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(fetch).mockResolvedValueOnce({ status: 202 } as Response).mockResolvedValue({ status: 200 } as Response);
      const a = { ...video, id: 'v3' } as Asset;
      render(<ClipFilmstrip asset={a} clip={clipOf(a, 10)} widthPx={480} heightPx={48} />);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(tiles()[0].style.backgroundImage).toContain('/poster');
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(tiles()[0].style.backgroundImage).toContain('/api/assets/v3/filmstrip');
    } finally {
      vi.useRealTimers();
    }
  });
});
