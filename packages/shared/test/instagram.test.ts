import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CENTER_BLUR_QR_CONFIG,
  DEFAULT_HSBI_CHANNELS,
  DEFAULT_INSTAGRAM_SETTINGS,
  STORY_PRESETS,
  buildInterleavedPlaylist,
  buildStoryRenderId,
  computeStoryLoopCount,
  getStoryPreset,
  isStoryRenderId,
  normalizeInstagramHandle,
  serializeStoryConfigForHash,
  validateStoryPresetConfig,
} from '../src/instagram.js';

describe('constants and registry', () => {
  it('exposes the four HSBI channels and defaults', () => {
    expect(DEFAULT_HSBI_CHANNELS).toEqual(['digital_hsbi', 'design_hsbi', 'fashion_hsbi', 'photography_hsbi']);
    expect(DEFAULT_CENTER_BLUR_QR_CONFIG).toEqual({
      showQr: true,
      qrPlacement: 'both',
      showHandleLabel: true,
      blurStrength: 'strong',
      zoomFactor: 2.2,
    });
    expect(DEFAULT_INSTAGRAM_SETTINGS).toEqual({
      providerMode: 'meta',
      pollIntervalMinutes: 3,
      minVideoDurationSec: 20,
      imageDurationSec: 12,
      insertEveryNBeitraege: 1,
      storiesPerSlot: 1,
      musicFallbackAsImage: true,
    });
  });

  it('registers both presets with default configs', () => {
    expect(STORY_PRESETS.map((p) => p.id)).toEqual(['sync_3x', 'center_blur_qr']);
    expect(getStoryPreset('sync_3x')?.defaultConfig).toEqual({});
    expect(getStoryPreset('center_blur_qr')?.defaultConfig).toEqual(DEFAULT_CENTER_BLUR_QR_CONFIG);
    expect(getStoryPreset('nope')).toBeUndefined();
  });
});

describe('validateStoryPresetConfig', () => {
  it('accepts sync_3x with an empty config', () => {
    expect(validateStoryPresetConfig('sync_3x', {})).toEqual({ ok: true, value: {} });
  });

  it('rejects non-object configs', () => {
    expect(validateStoryPresetConfig('sync_3x', 'x').ok).toBe(false);
    expect(validateStoryPresetConfig('center_blur_qr', [1]).ok).toBe(false);
  });

  it('fills defaults for center_blur_qr', () => {
    expect(validateStoryPresetConfig('center_blur_qr', {})).toEqual({
      ok: true,
      value: DEFAULT_CENTER_BLUR_QR_CONFIG,
    });
    expect(validateStoryPresetConfig('center_blur_qr', { qrPlacement: 'left', zoomFactor: 3 })).toEqual({
      ok: true,
      value: { ...DEFAULT_CENTER_BLUR_QR_CONFIG, qrPlacement: 'left', zoomFactor: 3 },
    });
  });

  it('rejects zoomFactor outside 1.5..3.5', () => {
    expect(validateStoryPresetConfig('center_blur_qr', { zoomFactor: 1.4 }).ok).toBe(false);
    expect(validateStoryPresetConfig('center_blur_qr', { zoomFactor: 3.6 }).ok).toBe(false);
    expect(validateStoryPresetConfig('center_blur_qr', { zoomFactor: 1.5 }).ok).toBe(true);
    expect(validateStoryPresetConfig('center_blur_qr', { zoomFactor: 3.5 }).ok).toBe(true);
    expect(validateStoryPresetConfig('center_blur_qr', { zoomFactor: Number.NaN }).ok).toBe(false);
  });

  it('rejects invalid qrPlacement, blurStrength and boolean fields', () => {
    expect(validateStoryPresetConfig('center_blur_qr', { qrPlacement: 'top' }).ok).toBe(false);
    expect(validateStoryPresetConfig('center_blur_qr', { blurStrength: 'weak' }).ok).toBe(false);
    expect(validateStoryPresetConfig('center_blur_qr', { showQr: 'yes' }).ok).toBe(false);
    expect(validateStoryPresetConfig('center_blur_qr', { showHandleLabel: 1 }).ok).toBe(false);
  });

  it('rejects an unknown preset id', () => {
    const result = validateStoryPresetConfig('bogus' as never, {});
    expect(result.ok).toBe(false);
  });
});

describe('normalizeInstagramHandle', () => {
  it('normalizes @handles and profile URLs', () => {
    expect(normalizeInstagramHandle('@Design_HSBI')).toBe('design_hsbi');
    expect(normalizeInstagramHandle('https://www.instagram.com/design_hsbi/')).toBe('design_hsbi');
    expect(normalizeInstagramHandle('  instagram.com/Fashion.HSBI?hl=de ')).toBe('fashion.hsbi');
    expect(normalizeInstagramHandle('photography_hsbi')).toBe('photography_hsbi');
  });

  it('rejects empty or invalid input', () => {
    expect(normalizeInstagramHandle('')).toBeNull();
    expect(normalizeInstagramHandle('   ')).toBeNull();
    expect(normalizeInstagramHandle('@')).toBeNull();
    expect(normalizeInstagramHandle('foo/bar')).toBeNull();
    expect(normalizeInstagramHandle('bad handle!')).toBeNull();
    expect(normalizeInstagramHandle('a'.repeat(31))).toBeNull();
    expect(normalizeInstagramHandle('https://example.com/design_hsbi')).toBeNull();
  });
});

describe('computeStoryLoopCount', () => {
  it('repeats short videos up to the minimum duration', () => {
    expect(computeStoryLoopCount(4, 20)).toBe(5);
    expect(computeStoryLoopCount(12, 20)).toBe(2);
    expect(computeStoryLoopCount(35, 20)).toBe(1);
  });

  it('caps extremely short clips', () => {
    expect(computeStoryLoopCount(0.5, 20)).toBe(10);
    expect(computeStoryLoopCount(0.5, 20, 4)).toBe(4);
  });

  it('falls back to one loop for invalid durations', () => {
    expect(computeStoryLoopCount(0, 20)).toBe(1);
    expect(computeStoryLoopCount(Number.NaN, 20)).toBe(1);
  });
});

describe('buildInterleavedPlaylist', () => {
  it('returns regular items when there are no stories', () => {
    expect(buildInterleavedPlaylist(['B1', 'B2'], [], 1, 1)).toEqual(['B1', 'B2']);
  });

  it('loops stories when the regular queue is empty', () => {
    expect(buildInterleavedPlaylist([], ['S1', 'S2'], 1, 1)).toEqual(['S1', 'S2']);
  });

  it('expands to a full cycle so every story appears equally often', () => {
    expect(buildInterleavedPlaylist(['B1', 'B2'], ['S1', 'S2', 'S3'], 1, 1)).toEqual([
      'B1', 'S1', 'B2', 'S2', 'B1', 'S3', 'B2', 'S1', 'B1', 'S2', 'B2', 'S3',
    ]);
  });

  it('inserts the whole story block when storiesPerSlot is 0', () => {
    expect(buildInterleavedPlaylist(['B1', 'B2', 'B3'], ['S1', 'S2'], 2, 0)).toEqual([
      'B1', 'B2', 'S1', 'S2', 'B3',
    ]);
  });

  it('appends stories once when fewer regular items than N exist', () => {
    expect(buildInterleavedPlaylist(['B1'], ['S1', 'S2'], 3, 0)).toEqual(['B1', 'S1', 'S2']);
    expect(buildInterleavedPlaylist(['B1'], ['S1', 'S2'], 3, 1)).toEqual(['B1', 'S1', 'B1', 'S2']);
  });

  it('needs only one pass when stories divide evenly', () => {
    expect(buildInterleavedPlaylist(['B1', 'B2'], ['S1', 'S2'], 1, 1)).toEqual(['B1', 'S1', 'B2', 'S2']);
    expect(buildInterleavedPlaylist(['B1'], ['S1', 'S2'], 1, 2)).toEqual(['B1', 'S1', 'S2']);
  });

  it('respects maxItems', () => {
    const regular = Array.from({ length: 7 }, (_, i) => `B${i}`);
    const stories = Array.from({ length: 11 }, (_, i) => `S${i}`);
    const result = buildInterleavedPlaylist(regular, stories, 1, 1, 30);
    expect(result.length).toBeLessThanOrEqual(30);
    expect(result.length).toBeGreaterThanOrEqual(14);
    expect(result.slice(0, 4)).toEqual(['B0', 'S0', 'B1', 'S1']);
  });

  it('does not mutate its inputs', () => {
    const regular = ['B1'];
    const stories = ['S1'];
    buildInterleavedPlaylist(regular, stories, 1, 1);
    expect(regular).toEqual(['B1']);
    expect(stories).toEqual(['S1']);
  });
});

describe('story render ids and config hashing', () => {
  it('builds and recognises render ids', () => {
    const id = buildStoryRenderId('abc-123', 'deadbeefcafebabe');
    expect(id).toBe('story_abc-123_deadbeef');
    expect(isStoryRenderId(id)).toBe(true);
    expect(isStoryRenderId('story_abc_DEADBEEF')).toBe(false);
    expect(isStoryRenderId('story_abc_deadbee')).toBe(false);
    expect(isStoryRenderId('some-beitrag-id')).toBe(false);
  });

  it('serializes configs deterministically regardless of key order', () => {
    const a = serializeStoryConfigForHash({
      presetId: 'center_blur_qr',
      presetConfig: { showQr: true, qrPlacement: 'both', showHandleLabel: true, blurStrength: 'strong', zoomFactor: 2.2 },
      minVideoDurationSec: 20,
      imageDurationSec: 12,
      bezelPx: 40,
      fps: 30,
    });
    const b = serializeStoryConfigForHash({
      fps: 30,
      bezelPx: 40,
      imageDurationSec: 12,
      minVideoDurationSec: 20,
      presetConfig: { zoomFactor: 2.2, blurStrength: 'strong', showHandleLabel: true, qrPlacement: 'both', showQr: true },
      presetId: 'center_blur_qr',
    });
    expect(a).toBe(b);
    const c = serializeStoryConfigForHash({
      presetId: 'sync_3x',
      presetConfig: {},
      minVideoDurationSec: 20,
      imageDurationSec: 12,
      bezelPx: 40,
      fps: 30,
    });
    expect(c).not.toBe(a);
  });
});
