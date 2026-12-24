import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Timeline } from '@videowand/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminMobileWallPreview } from '../src/components/admin/mobile/AdminMobileWallPreview';

vi.mock('../src/components/WallPreviewCanvas', () => ({ WallPreviewCanvas: () => null }));

const timeline: Timeline = {
  version: 1,
  clips: [{ id: 'c1', assetId: 'a1', bereich: 1, start: 0, dauer: 20, einpassung: 'füllen' }],
};

afterEach(() => vi.unstubAllGlobals());

describe('AdminMobileWallPreview', () => {
  it('springt zum letzten Reglerwert eines Frames, nicht zum ersten', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    render(<AdminMobileWallPreview bezelPx={0} timeline={timeline} assets={[]} />);
    const slider = screen.getByRole('slider', { name: 'Abspielposition' });
    frames.length = 0;

    for (const value of ['3', '8', '14.5']) fireEvent.change(slider, { target: { value } });
    expect(frames).toHaveLength(1);
    act(() => frames[0]!(0));
    expect(slider).toHaveValue('14.5');
  });
});
