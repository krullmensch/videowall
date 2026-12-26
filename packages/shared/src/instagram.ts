import type { RenderStatus } from './types.js';

// NOTE: This module is imported by apps/web (browser), apps/server and apps/worker.
// Keep it free of Node built-ins (no node:crypto etc.). SHA-256 hashing of
// serializeStoryConfigForHash() output lives in apps/server.

export type InstagramConnectionStatus = 'disconnected' | 'connected' | 'expiring' | 'error';
export type InstagramMediaType = 'VIDEO' | 'IMAGE';
export type InstagramSourceKind = 'video' | 'image' | 'music_thumbnail_fallback';
export type InstagramStoryStatus = 'active' | 'blocked' | 'expired';
/** `meta` = official Graph API per channel; `session` = one dummy account's browser session for all channels. */
export type InstagramProviderMode = 'meta' | 'session';
export type InstagramDummySessionStatus = 'disconnected' | 'connected' | 'checkpoint' | 'expired' | 'error';

/** Dummy-account session as exposed to the admin UI (never contains the cookie). */
export interface InstagramDummySessionInfo {
  /** True when an encrypted session cookie is stored, whatever its status. */
  configured: boolean;
  status: InstagramDummySessionStatus;
  username: string | null;
  updatedAt: string | null;
  error: string | null;
}

export type StoryPresetId = 'sync_3x' | 'center_blur_qr';
export type Sync3xConfig = Record<string, never>;
export type QrPlacement = 'both' | 'left' | 'right';
export type BlurStrength = 'medium' | 'strong';

export interface CenterBlurQrConfig {
  showQr: boolean;
  qrPlacement: QrPlacement;
  showHandleLabel: boolean;
  blurStrength: BlurStrength;
  zoomFactor: number;
}

export type StoryPresetConfig = Sync3xConfig | CenterBlurQrConfig;

export interface StoryPresetDefinition {
  id: StoryPresetId;
  name: string;
  description: string;
  defaultConfig: StoryPresetConfig;
}

/** Channel as exposed to the admin UI (never contains tokens). */
export interface InstagramChannel {
  id: string;
  handle: string;
  profileUrl: string;
  sortOrder: number;
  enabled: boolean;
  presetId: StoryPresetId;
  presetConfig: StoryPresetConfig;
  connectionStatus: InstagramConnectionStatus;
  tokenExpiresAt: string | null;
  /** Remaining token lifetime in days (null when not connected). */
  tokenDaysRemaining: number | null;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InstagramStory {
  id: string;
  channelId: string;
  channelHandle: string;
  igMediaId: string;
  mediaType: InstagramMediaType;
  sourceKind: InstagramSourceKind;
  postedAt: string;
  expiresAt: string;
  status: InstagramStoryStatus;
  renderStatus: RenderStatus;
  renderFortschritt?: number;
  renderFehler?: string;
  sourceDauer: number | null;
  renderedDauer: number | null;
  activeRenderId: string | null;
  vorschauBild?: string;
  createdAt: string;
  updatedAt: string;
}

export interface InstagramSettings {
  providerMode: InstagramProviderMode;
  pollIntervalMinutes: number;
  minVideoDurationSec: number;
  imageDurationSec: number;
  insertEveryNBeitraege: number;
  /** 0 = all active stories as one block per slot. */
  storiesPerSlot: number;
  musicFallbackAsImage: boolean;
}

export const DEFAULT_HSBI_CHANNELS = [
  'digital_hsbi',
  'design_hsbi',
  'fashion_hsbi',
  'photography_hsbi',
] as const;

export const DEFAULT_CENTER_BLUR_QR_CONFIG: CenterBlurQrConfig = {
  showQr: true,
  qrPlacement: 'both',
  showHandleLabel: true,
  blurStrength: 'strong',
  zoomFactor: 2.2,
};

export const DEFAULT_INSTAGRAM_SETTINGS: InstagramSettings = {
  providerMode: 'meta',
  pollIntervalMinutes: 3,
  minVideoDurationSec: 20,
  imageDurationSec: 12,
  insertEveryNBeitraege: 1,
  storiesPerSlot: 1,
  musicFallbackAsImage: true,
};

export const ZOOM_FACTOR_MIN = 1.5;
export const ZOOM_FACTOR_MAX = 3.5;

export const STORY_PRESETS: readonly StoryPresetDefinition[] = [
  {
    id: 'sync_3x',
    name: '3× Synchron',
    description: 'Alle drei Monitore zeigen dieselbe Story bildgenau synchron.',
    defaultConfig: {},
  },
  {
    id: 'center_blur_qr',
    name: 'Mitte + geblurrte Seiten',
    description:
      'Scharfe Story in der Mitte, links und rechts gezoomt und weichgezeichnet, optional mit QR-Code zum Kanal.',
    defaultConfig: { ...DEFAULT_CENTER_BLUR_QR_CONFIG },
  },
];

export function getStoryPreset(id: string): StoryPresetDefinition | undefined {
  return STORY_PRESETS.find((preset) => preset.id === id);
}

type ValidationResult = { ok: true; value: StoryPresetConfig } | { ok: false; error: string };

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function validateStoryPresetConfig(presetId: StoryPresetId, raw: unknown): ValidationResult {
  const input = raw === undefined || raw === null ? {} : raw;
  if (!isPlainObject(input)) return { ok: false, error: 'presetConfig muss ein Objekt sein.' };

  if (presetId === 'sync_3x') {
    return { ok: true, value: {} };
  }

  if (presetId === 'center_blur_qr') {
    const d = DEFAULT_CENTER_BLUR_QR_CONFIG;

    const showQr = input.showQr ?? d.showQr;
    if (typeof showQr !== 'boolean') return { ok: false, error: 'showQr muss true oder false sein.' };

    const showHandleLabel = input.showHandleLabel ?? d.showHandleLabel;
    if (typeof showHandleLabel !== 'boolean') {
      return { ok: false, error: 'showHandleLabel muss true oder false sein.' };
    }

    const qrPlacement = input.qrPlacement ?? d.qrPlacement;
    if (qrPlacement !== 'both' && qrPlacement !== 'left' && qrPlacement !== 'right') {
      return { ok: false, error: "qrPlacement muss 'both', 'left' oder 'right' sein." };
    }

    const blurStrength = input.blurStrength ?? d.blurStrength;
    if (blurStrength !== 'medium' && blurStrength !== 'strong') {
      return { ok: false, error: "blurStrength muss 'medium' oder 'strong' sein." };
    }

    const zoomFactor = input.zoomFactor ?? d.zoomFactor;
    if (
      typeof zoomFactor !== 'number' ||
      !Number.isFinite(zoomFactor) ||
      zoomFactor < ZOOM_FACTOR_MIN ||
      zoomFactor > ZOOM_FACTOR_MAX
    ) {
      return { ok: false, error: `zoomFactor muss zwischen ${ZOOM_FACTOR_MIN} und ${ZOOM_FACTOR_MAX} liegen.` };
    }

    return { ok: true, value: { showQr, qrPlacement, showHandleLabel, blurStrength, zoomFactor } };
  }

  return { ok: false, error: `Unbekanntes Preset: ${String(presetId)}` };
}

const HANDLE_PATTERN = /^[a-z0-9._]{1,30}$/;
const PROFILE_URL_PATTERN = /^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([^/?#\s]+)\/?(?:[?#].*)?$/i;

/** Accepts `@Handle`, `handle` or a profile URL; returns the lowercase handle or null. */
export function normalizeInstagramHandle(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const urlMatch = PROFILE_URL_PATTERN.exec(trimmed);
  const candidate = (urlMatch ? urlMatch[1]! : trimmed).replace(/^@/, '').toLowerCase();
  return HANDLE_PATTERN.test(candidate) ? candidate : null;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) sorted[key] = sortKeysDeep(value[key]);
    return sorted;
  }
  return value;
}

/** Deterministic JSON (sorted keys) of everything that influences a story render. */
export function serializeStoryConfigForHash(input: {
  presetId: StoryPresetId;
  presetConfig: StoryPresetConfig;
  minVideoDurationSec: number;
  imageDurationSec: number;
  bezelPx: number;
  fps: number;
}): string {
  return JSON.stringify(sortKeysDeep(input));
}

export function buildStoryRenderId(storyId: string, configHash: string): string {
  return `story_${storyId}_${configHash.slice(0, 8)}`;
}

export function isStoryRenderId(id: string): boolean {
  return /^story_[A-Za-z0-9-]+_[0-9a-f]{8}$/.test(id);
}

/** Whole-number repeats so a short video reaches at least `minVideoDurationSec`. */
export function computeStoryLoopCount(
  sourceDurationSec: number,
  minVideoDurationSec: number,
  maxLoops = 10,
): number {
  if (!Number.isFinite(sourceDurationSec) || sourceDurationSec <= 0) return 1;
  const loops = Math.ceil(minVideoDurationSec / sourceDurationSec);
  return Math.min(Math.max(1, loops), Math.max(1, maxLoops));
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/**
 * Interleaves story render ids into the regular playlist: after every
 * `insertEveryNBeitraege`-th regular item comes one story slot of
 * `storiesPerSlot` stories (0 = the whole story block). Stories rotate through
 * slots with a running cursor; the regular pass is repeated until every story
 * has been shown equally often (capped by `maxItems`, whole passes only).
 */
export function buildInterleavedPlaylist(
  regularItems: string[],
  storyItems: string[],
  insertEveryNBeitraege: number,
  storiesPerSlot: number,
  maxItems = 200,
): string[] {
  if (storyItems.length === 0) return regularItems.slice(0, maxItems);
  if (regularItems.length === 0) return storyItems.slice(0, maxItems);

  const every = Math.max(1, Math.floor(insertEveryNBeitraege) || 1);
  const perSlot = Math.max(0, Math.floor(storiesPerSlot) || 0);
  const storyCount = storyItems.length;

  // Fewer regular items than N: still emit one slot at the end so stories never starve.
  const slotsPerPass = Math.max(1, Math.floor(regularItems.length / every));
  const storiesPerPass = slotsPerPass * perSlot;
  const storiesInSlot = perSlot === 0 ? storyCount : perSlot;

  const neededPasses = perSlot === 0 ? 1 : storyCount / gcd(storyCount, storiesPerPass);
  const passLength = regularItems.length + slotsPerPass * storiesInSlot;
  const passes = Math.min(neededPasses, Math.max(1, Math.floor(maxItems / passLength)));

  const result: string[] = [];
  let cursor = 0;
  for (let pass = 0; pass < passes; pass += 1) {
    let slotsEmitted = 0;
    for (let i = 0; i < regularItems.length; i += 1) {
      result.push(regularItems[i]!);
      const isSlotBoundary = (i + 1) % every === 0 && slotsEmitted < slotsPerPass;
      const isFinalFallbackSlot = i === regularItems.length - 1 && slotsEmitted === 0;
      if (isSlotBoundary || isFinalFallbackSlot) {
        slotsEmitted += 1;
        if (perSlot === 0) {
          result.push(...storyItems);
        } else {
          for (let s = 0; s < perSlot; s += 1) {
            result.push(storyItems[cursor % storyCount]!);
            cursor += 1;
          }
        }
      }
    }
  }
  return result.slice(0, maxItems);
}
