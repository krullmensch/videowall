import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import type { Asset } from '@videowand/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DragThumbnailOverlay } from '../src/components/DragThumbnailOverlay';
import { MediaLibrary } from '../src/components/MediaLibrary';
import type { UploadQueue } from '../src/hooks/useUploadQueue';
import {
  PENDULUM_MAX_ANGLE,
  createPendulum,
  endDrag,
  getDragGhostSnapshot,
  inspectDataTransferItems,
  startAssetDrag,
  startExternalFileDrag,
  stepPendulum,
} from '../src/lib/dragGhost';

function asset(id: string, typ: Asset['typ'], originalName: string): Asset {
  return {
    id,
    beitragId: 'b1',
    originalName,
    typ,
    mimeType: typ === 'video' ? 'video/mp4' : 'image/png',
    breite: 1080,
    hoehe: 1920,
    groesseBytes: 1000,
    pfad: `/x/${id}`,
    erstelltAm: '2026-01-01T00:00:00Z',
  };
}

const DT = 1 / 60;

afterEach(() => {
  act(() => endDrag());
});

describe('stepPendulum', () => {
  it('swings the bottom behind the pointer when moving right (positive angle) and left (negative)', () => {
    let right = createPendulum(0, 0);
    let left = createPendulum(0, 0);
    for (let i = 1; i <= 12; i++) {
      right = stepPendulum(right, i * 8, 0, DT);
      left = stepPendulum(left, -i * 8, 0, DT);
    }
    expect(right.x).toBe(96);
    expect(right.angle).toBeGreaterThan(2);
    expect(left.angle).toBeLessThan(-2);
  });

  it('damps back to 0° once the pointer rests', () => {
    let s = createPendulum(0, 0);
    for (let i = 1; i <= 10; i++) s = stepPendulum(s, i * 15, 50, DT);
    expect(Math.abs(s.angle)).toBeGreaterThan(1);
    for (let i = 0; i < 240; i++) s = stepPendulum(s, 150, 50, DT);
    expect(Math.abs(s.angle)).toBeLessThan(0.05);
    expect(s).toMatchObject({ x: 150, y: 50 });
  });

  it('clamps the swing angle', () => {
    let s = createPendulum(0, 0);
    let max = 0;
    for (let i = 1; i <= 60; i++) {
      s = stepPendulum(s, i * 400, 0, DT);
      max = Math.max(max, Math.abs(s.angle));
    }
    expect(max).toBeLessThanOrEqual(PENDULUM_MAX_ANGLE);
    expect(max).toBeGreaterThan(PENDULUM_MAX_ANGLE - 1);
  });

  it('tolerates invalid frame deltas', () => {
    const s = stepPendulum(createPendulum(0, 0), 10, 0, Number.NaN);
    expect(Number.isFinite(s.angle)).toBe(true);
  });
});

describe('inspectDataTransferItems', () => {
  it('classifies dragged files from items or files and stays safe without data', () => {
    const items = [
      { kind: 'file', type: 'video/mp4' },
      { kind: 'string', type: 'text/plain' },
    ];
    expect(inspectDataTransferItems({ items } as unknown as DataTransfer)).toEqual({ count: 1, kind: 'video' });
    const files = [new File(['a'], 'a.png', { type: 'image/png' }), new File(['b'], 'b.jpg', { type: 'image/jpeg' })];
    expect(inspectDataTransferItems({ types: ['Files'], files } as unknown as DataTransfer)).toEqual({
      count: 2,
      kind: 'bild',
    });
    expect(inspectDataTransferItems({ types: ['Files'], files: [] } as unknown as DataTransfer)).toEqual({
      count: 0,
      kind: 'mixed',
    });
    expect(inspectDataTransferItems(null)).toEqual({ count: 0, kind: 'mixed' });
  });
});

describe('DragThumbnailOverlay', () => {
  it('renders nothing without an active drag', () => {
    render(<DragThumbnailOverlay />);
    expect(screen.queryByTestId('drag-thumbnail-overlay')).toBeNull();
  });

  it('hangs an image thumbnail with the file name at the cursor and follows dragover', () => {
    render(<DragThumbnailOverlay />);
    act(() => startAssetDrag(asset('a1', 'bild', 'sommerfest-plakat.png'), 120, 80));
    const overlay = screen.getByTestId('drag-thumbnail-overlay');
    expect(overlay.parentElement).toBe(document.body);
    expect(overlay).toHaveClass('pointer-events-none', 'fixed', 'z-[60]');
    expect(overlay.style.transformOrigin).toBe('50% 0%');
    expect(overlay.style.transform).toContain('translate3d(120px, 80px, 0)');
    expect(overlay.querySelector('img')).toHaveAttribute('src', '/api/assets/a1/file');
    expect(overlay).toHaveTextContent('sommerfest-plakat.png');

    const ev = createEvent.dragOver(window);
    Object.defineProperties(ev, { clientX: { value: 300 }, clientY: { value: 200 } });
    act(() => {
      fireEvent(window, ev);
    });
    expect(overlay.style.transform).toContain('translate3d(300px, 200px, 0)');

    // Synthetic (0, 0) end coordinates are ignored
    const end = createEvent.dragOver(window);
    Object.defineProperties(end, { clientX: { value: 0 }, clientY: { value: 0 } });
    act(() => {
      fireEvent(window, end);
    });
    expect(overlay.style.transform).toContain('translate3d(300px, 200px, 0)');
  });

  it('uses the video poster and falls back to an icon when it fails to load', () => {
    render(<DragThumbnailOverlay />);
    act(() => startAssetDrag(asset('v1', 'video', 'clip.mov'), 50, 50));
    const overlay = screen.getByTestId('drag-thumbnail-overlay');
    const img = overlay.querySelector('img')!;
    expect(img).toHaveAttribute('src', '/api/assets/v1/poster');
    fireEvent.error(img);
    expect(overlay.querySelector('img')).toBeNull();
    expect(overlay.querySelector('svg')).not.toBeNull();
    expect(overlay).toHaveTextContent('clip.mov');
  });

  it('labels external Finder files in German', () => {
    render(<DragThumbnailOverlay />);
    act(() => startExternalFileDrag({ count: 1, kind: 'video' }, 10, 10));
    expect(screen.getByTestId('drag-thumbnail-overlay')).toHaveTextContent('Video ablegen');
    act(() => startExternalFileDrag({ count: 1, kind: 'bild' }, 12, 12));
    expect(screen.getByTestId('drag-thumbnail-overlay')).toHaveTextContent('Bild ablegen');
    act(() => startExternalFileDrag({ count: 3, kind: 'mixed' }, 14, 14));
    expect(screen.getByTestId('drag-thumbnail-overlay')).toHaveTextContent('3 Dateien ablegen');
    expect(screen.getAllByTestId('drag-thumbnail-overlay')).toHaveLength(1);
  });

  it('cleans up on endDrag, drop and dragend', () => {
    render(<DragThumbnailOverlay />);
    act(() => startAssetDrag(asset('a1', 'bild', 'a.png'), 10, 10));
    expect(screen.getByTestId('drag-thumbnail-overlay')).toBeInTheDocument();
    act(() => endDrag());
    expect(screen.queryByTestId('drag-thumbnail-overlay')).toBeNull();

    act(() => startExternalFileDrag({ count: 1, kind: 'video' }, 10, 10));
    act(() => {
      fireEvent.drop(window);
    });
    expect(screen.queryByTestId('drag-thumbnail-overlay')).toBeNull();

    act(() => startAssetDrag(asset('a1', 'bild', 'a.png'), 10, 10));
    act(() => {
      fireEvent.dragEnd(window);
    });
    expect(screen.queryByTestId('drag-thumbnail-overlay')).toBeNull();
    expect(getDragGhostSnapshot()).toBeNull();
  });
});

const idleQueue: UploadQueue = {
  items: [],
  hasActiveUploads: false,
  activeCount: 0,
  enqueueFiles: async () => undefined,
  cancelUpload: () => undefined,
  retryUpload: () => undefined,
  dismissUpload: () => undefined,
  clearAll: () => undefined,
};

describe('MediaLibrary drag wiring', () => {
  function renderLibrary() {
    return render(
      <MediaLibrary
        uploadQueue={idleQueue}
        assets={[asset('a1', 'bild', 'poster.png')]}
        selectedAssetIds={[]}
        onToggleSelect={() => undefined}
      />,
    );
  }

  it('shows a row thumbnail and hangs the dragged asset at the cursor until dragend', () => {
    renderLibrary();
    const row = screen.getByText('poster.png').closest('li')!;
    expect(row.querySelector('img')).toHaveAttribute('src', '/api/assets/a1/file');

    const setDragImage = vi.fn();
    fireEvent.dragStart(row, { dataTransfer: { setData: vi.fn(), setDragImage, effectAllowed: 'none' } });
    expect(setDragImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 0, 0);
    expect(screen.getByTestId('drag-thumbnail-overlay')).toHaveTextContent('poster.png');
    expect(screen.getByTestId('drag-thumbnail-overlay').style.transform).not.toContain('NaN');

    // dragleave of the page handler must not kill an internal asset drag
    fireEvent.dragLeave(window);
    expect(screen.getByTestId('drag-thumbnail-overlay')).toBeInTheDocument();

    fireEvent.dragEnd(row);
    expect(screen.queryByTestId('drag-thumbnail-overlay')).toBeNull();
  });

  it('shows the Finder file ghost alongside the page drop overlay and clears both on drop', () => {
    renderLibrary();
    fireEvent.dragEnter(window, {
      dataTransfer: { types: ['Files'], files: [], items: [{ kind: 'file', type: 'video/mp4' }] },
    });
    expect(screen.getByTestId('page-drop-overlay')).toBeInTheDocument();
    expect(screen.getByTestId('drag-thumbnail-overlay')).toHaveTextContent('Video ablegen');

    const dropzone = screen.getByText(/überall auf der Seite ablegen/i).closest('div')!;
    fireEvent.drop(dropzone, { dataTransfer: { types: ['Files'], files: [] } });
    expect(screen.queryByTestId('page-drop-overlay')).toBeNull();
    expect(screen.queryByTestId('drag-thumbnail-overlay')).toBeNull();
  });
});
