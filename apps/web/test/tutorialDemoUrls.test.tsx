import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/api/client', async (orig) => ({
  ...(await orig<typeof import('../src/api/client')>()),
  getAssetPreviewStatus: vi.fn(),
}));

import {
  assetFileUrl,
  assetVideoPosterUrl,
  assetVideoPreviewUrl,
  getAssetPreviewStatus,
} from '../src/api/client';
import { useVideoPreviewStatus } from '../src/hooks/useVideoPreviewStatus';

const DEMO = '__tutorial_demo__';

describe('tutorial demo asset resolution', () => {
  it('maps the demo id to bundled static files', () => {
    expect(assetFileUrl(DEMO)).toBe('/tutorial/werkschau.mp4');
    expect(assetVideoPreviewUrl(DEMO)).toBe('/tutorial/werkschau.mp4');
    expect(assetVideoPosterUrl(DEMO)).toBe('/tutorial/werkschau-poster.jpg');
  });

  it('leaves regular asset urls unchanged', () => {
    expect(assetFileUrl('abc')).toBe('/api/assets/abc/file');
    expect(assetVideoPreviewUrl('abc')).toBe('/api/assets/abc/preview');
    expect(assetVideoPosterUrl('abc')).toBe('/api/assets/abc/poster');
  });

  it('reports ready immediately for the demo asset without polling', () => {
    const { result } = renderHook(() => useVideoPreviewStatus(DEMO));
    expect(result.current.status).toBe('ready');
    expect(getAssetPreviewStatus).not.toHaveBeenCalled();
  });
});
