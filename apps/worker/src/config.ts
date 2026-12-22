import { homedir } from 'node:os';
import { join } from 'node:path';

export interface WorkerConfig {
  serverUrl: string;
  deviceToken: string;
  mediaDir: string;
  playlistPollMs: number;
  jobPollMs: number;
  expiryCheckMs: number;
  heartbeatIntervalMs: number;
  archivePollMs: number;
  liveVideoPollMs: number;
  storyRenderMode: 'immediate_throttled' | 'window_only';
  renderFensterStart: string;
  renderFensterEnde: string;
  ffmpegBin: string;
  ffprobeBin: string;
  encoder: 'h264_videotoolbox' | 'libx264';
  ffmpegThreads: number;
  useTaskPolicy: boolean;
}

const STORY_RENDER_MODES = ['immediate_throttled', 'window_only'] as const;
const ENCODERS = ['h264_videotoolbox', 'libx264'] as const;

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new Error(`${key} muss gesetzt sein.`);
  return value;
}

function str(env: NodeJS.ProcessEnv, key: string, fallback: string): string {
  const value = env[key]?.trim();
  return value ? value : fallback;
}

function positiveInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${key} muss eine positive ganze Zahl sein.`);
  return value;
}

function oneOf<T extends string>(env: NodeJS.ProcessEnv, key: string, allowed: readonly T[], fallback: T): T {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  if (!(allowed as readonly string[]).includes(raw)) {
    throw new Error(`${key} muss einer von ${allowed.join(', ')} sein.`);
  }
  return raw as T;
}

function bool(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const raw = env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new Error(`${key} muss true oder false sein.`);
}

export function readWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const home = env.HOME?.trim() || homedir();
  return {
    serverUrl: required(env, 'WALL_SERVER_URL').replace(/\/+$/, ''),
    deviceToken: required(env, 'WALL_DEVICE_TOKEN'),
    mediaDir: str(env, 'WALL_MEDIA_DIR', join(home, 'WallMedia')),
    playlistPollMs: positiveInt(env, 'WALL_PLAYLIST_POLL_MS', 12_000),
    jobPollMs: positiveInt(env, 'WALL_JOB_POLL_MS', 5_000),
    expiryCheckMs: positiveInt(env, 'WALL_EXPIRY_CHECK_MS', 60_000),
    heartbeatIntervalMs: positiveInt(env, 'WALL_HEARTBEAT_INTERVAL_MS', 10_000),
    archivePollMs: positiveInt(env, 'WALL_ARCHIVE_POLL_MS', 30_000),
    liveVideoPollMs: positiveInt(env, 'WALL_LIVE_VIDEO_POLL_MS', 30_000),
    storyRenderMode: oneOf(env, 'WALL_STORY_RENDER_MODE', STORY_RENDER_MODES, 'immediate_throttled'),
    renderFensterStart: str(env, 'WALL_RENDER_WINDOW_START', '01:00'),
    renderFensterEnde: str(env, 'WALL_RENDER_WINDOW_END', '06:00'),
    ffmpegBin: str(env, 'WALL_FFMPEG_BIN', 'ffmpeg'),
    ffprobeBin: str(env, 'WALL_FFPROBE_BIN', 'ffprobe'),
    encoder: oneOf(env, 'WALL_ENCODER', ENCODERS, 'h264_videotoolbox'),
    ffmpegThreads: positiveInt(env, 'WALL_FFMPEG_THREADS', 2),
    useTaskPolicy: bool(env, 'WALL_USE_TASKPOLICY', true),
  };
}
