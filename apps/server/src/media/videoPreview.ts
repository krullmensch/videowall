import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { filmstripLayout, type Asset } from '@videowand/shared';
import type { ProbeResult } from './probe.js';
import type { MediaStorage } from './storage.js';

const execFileAsync = promisify(execFile);

export interface VideoStreamMeta {
  codecName?: string;
  pixFmt?: string;
  rotation?: number;
  formatName?: string;
  ext: string;
  /** Average bitrate of the whole file; missing when size or duration is unknown. */
  bitrate?: number;
}

/**
 * Above this, the original is too heavy to stream to a browser: seeking and playing stall on ordinary connections.
 * Camera originals usually have 15-50 Mbit/s, clips from messengers and exports for the web stay below.
 */
const MAX_DIRECT_BITRATE = 12_000_000;

function averageBitrate(asset: Pick<Asset, 'groesseBytes' | 'dauer'>): number | undefined {
  return asset.dauer && asset.dauer > 0 ? (asset.groesseBytes * 8) / asset.dauer : undefined;
}

const isStreamableBitrate = (meta: VideoStreamMeta): boolean =>
  meta.bitrate === undefined || meta.bitrate <= MAX_DIRECT_BITRATE;

export type PreviewState =
  | { status: 'direct'; path: string; mimeType: string }
  | { status: 'ready'; path: string; mimeType: 'video/mp4' }
  | { status: 'processing' }
  | { status: 'failed'; fallbackPath: string; fallbackMimeType: string };

/** Lightweight preview status for UI polling (`GET /api/assets/:assetId/preview/status`). */
export interface PreviewStatusInfo {
  status: PreviewState['status'];
  /** 0-100 while `processing` and the encode has started with a known duration; absent otherwise (e.g. queued). */
  progress?: number;
  /** Only while `processing`: still waiting for an earlier encode, or being encoded right now. */
  phase?: PreviewPhase;
}

export type PreviewPhase = 'queued' | 'converting';

/**
 * Parse one chunk of `ffmpeg -progress` key=value output and return the latest encoded position in seconds,
 * or null when the chunk contains no usable time. Both `out_time_us` and `out_time_ms` are microseconds in ffmpeg.
 */
export function parseProgressSeconds(chunk: string): number | null {
  let latest: number | null = null;
  for (const line of chunk.split(/\r?\n/)) {
    const m = /^out_time_(?:us|ms)=(-?\d+)\s*$/.exec(line.trim());
    if (!m) continue;
    const us = Number(m[1]);
    if (Number.isFinite(us) && us >= 0) latest = us / 1_000_000;
  }
  return latest;
}

/** Convert an encoded position into a clamped integer percentage (0-99 while running; 100 is reserved for done). */
export function progressPercent(seconds: number, durationSec: number | undefined): number | undefined {
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) return undefined;
  return Math.max(0, Math.min(99, Math.floor((seconds / durationSec) * 100)));
}

export interface VideoPreviewServiceOptions {
  storage: MediaStorage;
  ffmpegBin?: string;
  ffprobeBin?: string;
  log?: (message: string) => void;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number | string }>;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { format_name?: string };
}

/** True only when the uploaded container and H.264 stream play reliably across Firefox, Safari, and Chrome. */
export function isDirectBrowserSafe(meta: VideoStreamMeta): boolean {
  return (
    isStreamableBitrate(meta) &&
    (meta.ext === '.mp4' || meta.ext === '.m4v') &&
    meta.codecName === 'h264' &&
    (meta.pixFmt === 'yuv420p' || meta.pixFmt === 'yuvj420p') &&
    (meta.rotation ?? 0) === 0
  );
}

/** True when the video bitstream is already 8-bit 4:2:0 H.264 without rotation and can be remuxed into MP4 without re-encoding. */
export function isFastRemuxable(meta: VideoStreamMeta): boolean {
  return (
    isStreamableBitrate(meta) &&
    meta.codecName === 'h264' &&
    (meta.pixFmt === 'yuv420p' || meta.pixFmt === 'yuvj420p') &&
    (meta.rotation ?? 0) === 0
  );
}

function normalizeRotation(raw: unknown): number {
  const n = Number(raw ?? 0);
  return Number.isFinite(n) ? ((Math.round(n) % 360) + 360) % 360 : 0;
}

/**
 * Generates fast H.264 MP4 preview proxies and JPEG poster frames for uploaded videos while keeping
 * original asset files untouched for the Mac render worker.
 */
export class VideoPreviewService {
  private readonly storage: MediaStorage;
  private readonly ffmpegBin: string;
  private readonly ffprobeBin: string;
  private readonly log?: (message: string) => void;

  private readonly directPass = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly inFlight = new Set<string>();
  private readonly deleted = new Set<string>();
  private readonly activeChildren = new Set<ChildProcess>();
  private readonly assetChildren = new Map<string, Set<ChildProcess>>();
  private readonly posterInFlight = new Map<string, Promise<string | null>>();
  private readonly filmstripInFlight = new Map<string, Promise<string | null>>();
  private readonly progress = new Map<string, number>();

  private queue: Array<{ asset: Asset; meta: VideoStreamMeta }> = [];
  private running = false;
  private encodingId: string | null = null;
  private closed = false;
  private seq = 0;

  constructor(options: VideoPreviewServiceOptions) {
    this.storage = options.storage;
    this.ffmpegBin = options.ffmpegBin ?? 'ffmpeg';
    this.ffprobeBin = options.ffprobeBin ?? 'ffprobe';
    this.log = options.log;
  }

  /** Pre-classify a freshly uploaded asset from its probe result and kick off background proxy + poster generation. */
  registerProbed(asset: Asset, probed: ProbeResult): void {
    if (this.closed || asset.typ !== 'video') return;
    this.deleted.delete(asset.id);
    void this.resolveFilmstrip(asset);
    const meta: VideoStreamMeta = {
      codecName: probed.codecName,
      pixFmt: probed.pixFmt,
      rotation: probed.rotation,
      formatName: probed.formatName,
      ext: extname(asset.originalName || asset.pfad).toLowerCase(),
      bitrate: averageBitrate(asset),
    };
    if (isDirectBrowserSafe(meta)) {
      this.directPass.add(asset.id);
      return;
    }
    void this.resolvePoster(asset);
    this.enqueue(asset, meta);
  }

  /** Return ready/direct playback info for `/api/assets/:assetId/preview`, or trigger lazy generation. */
  async resolvePreview(asset: Asset): Promise<PreviewState> {
    const sourcePath = this.storage.resolveAssetPath(asset.pfad);
    if (asset.typ !== 'video') {
      return { status: 'direct', path: sourcePath, mimeType: asset.mimeType };
    }
    const proxyPath = this.storage.videoPreviewPath(asset.id);
    if (existsSync(proxyPath)) {
      return { status: 'ready', path: proxyPath, mimeType: 'video/mp4' };
    }
    if (this.directPass.has(asset.id)) {
      return { status: 'direct', path: sourcePath, mimeType: 'video/mp4' };
    }
    if (this.failed.has(asset.id)) {
      return { status: 'failed', fallbackPath: sourcePath, fallbackMimeType: asset.mimeType };
    }
    if (this.inFlight.has(asset.id)) {
      return { status: 'processing' };
    }
    if (this.closed || this.deleted.has(asset.id)) {
      return { status: 'failed', fallbackPath: sourcePath, fallbackMimeType: asset.mimeType };
    }

    let meta: VideoStreamMeta;
    try {
      meta = { ...(await this.probeMeta(sourcePath, asset.originalName)), bitrate: averageBitrate(asset) };
    } catch {
      this.failed.add(asset.id);
      return { status: 'failed', fallbackPath: sourcePath, fallbackMimeType: asset.mimeType };
    }

    if (existsSync(proxyPath)) {
      return { status: 'ready', path: proxyPath, mimeType: 'video/mp4' };
    }
    if (isDirectBrowserSafe(meta)) {
      this.directPass.add(asset.id);
      return { status: 'direct', path: sourcePath, mimeType: 'video/mp4' };
    }
    if (this.inFlight.has(asset.id)) {
      return { status: 'processing' };
    }

    void this.resolvePoster(asset);
    this.enqueue(asset, meta);
    return { status: 'processing' };
  }

  /** Return the current proxy status plus encode progress, triggering lazy generation like `resolvePreview`. */
  async resolveStatus(asset: Asset): Promise<PreviewStatusInfo> {
    const state = await this.resolvePreview(asset);
    if (state.status !== 'processing') return { status: state.status };
    const progress = this.progress.get(asset.id);
    return { status: 'processing', phase: this.getPhase(asset.id), ...(progress === undefined ? {} : { progress }) };
  }

  /** Whether an asset in `processing` is being encoded or still waiting in the queue. */
  getPhase(assetId: string): PreviewPhase {
    return this.encodingId === assetId ? 'converting' : 'queued';
  }

  /** Current encode progress (0-99) for an asset whose proxy is being generated, if known. */
  getProgress(assetId: string): number | undefined {
    return this.progress.get(assetId);
  }

  /** Return the path to a JPEG first-frame poster for a video asset, extracting it on demand. */
  async resolvePoster(asset: Asset): Promise<string | null> {
    if (asset.typ !== 'video' || this.closed || this.deleted.has(asset.id)) return null;
    let sourcePath: string;
    try {
      sourcePath = this.storage.resolveAssetPath(asset.pfad);
    } catch {
      return null;
    }
    if (!existsSync(sourcePath)) return null;

    const posterPath = this.storage.videoPosterPath(asset.id);
    if (existsSync(posterPath)) return posterPath;

    const existing = this.posterInFlight.get(asset.id);
    if (existing) return existing;

    const promise = (async (): Promise<string | null> => {
      const tmpJpg = join(this.storage.videoPreviewsDir, `${asset.id}.tmp-${process.pid}-${++this.seq}.jpg`);
      try {
        await this.spawnFfmpeg(asset.id, [
          '-y',
          '-v',
          'error',
          '-i',
          sourcePath,
          '-frames:v',
          '1',
          '-vf',
          "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease",
          '-q:v',
          '4',
          '-f',
          'image2',
          tmpJpg,
        ]);
        if (!this.closed && !this.deleted.has(asset.id) && existsSync(sourcePath) && existsSync(tmpJpg)) {
          renameSync(tmpJpg, posterPath);
          return posterPath;
        }
        return null;
      } catch (err) {
        if (!this.closed && !this.deleted.has(asset.id)) {
          this.log?.(
            `Poster-Extraktion für Asset ${asset.id} fehlgeschlagen: ${err instanceof Error ? err.message : 'Unbekannter Fehler'}`,
          );
        }
        return null;
      } finally {
        rmSync(tmpJpg, { force: true });
      }
    })().finally(() => {
      this.posterInFlight.delete(asset.id);
    });

    this.posterInFlight.set(asset.id, promise);
    return promise;
  }

  /** Return the path to a horizontal JPEG filmstrip sprite for a video asset, generating it on demand. */
  async resolveFilmstrip(asset: Asset): Promise<string | null> {
    if (asset.typ !== 'video' || this.closed || this.deleted.has(asset.id)) return null;
    const layout = filmstripLayout(asset);
    if (!layout) return null;
    let sourcePath: string;
    try {
      sourcePath = this.storage.resolveAssetPath(asset.pfad);
    } catch {
      return null;
    }
    if (!existsSync(sourcePath)) return null;

    const filmstripPath = this.storage.videoFilmstripPath(asset.id);
    if (existsSync(filmstripPath)) return filmstripPath;

    const existing = this.filmstripInFlight.get(asset.id);
    if (existing) return existing;

    const promise = (async (): Promise<string | null> => {
      const tmpJpg = join(this.storage.videoPreviewsDir, `${asset.id}.tmp-${process.pid}-${++this.seq}.jpg`);
      try {
        await this.spawnFfmpeg(asset.id, [
          '-y',
          '-v',
          'error',
          '-i',
          sourcePath,
          '-vf',
          `fps=${layout.frames / asset.dauer!},scale=${layout.frameWidth}:${layout.frameHeight},tile=${layout.frames}x1`,
          '-frames:v',
          '1',
          '-q:v',
          '5',
          '-f',
          'image2',
          tmpJpg,
        ]);
        if (!this.closed && !this.deleted.has(asset.id) && existsSync(sourcePath) && existsSync(tmpJpg)) {
          renameSync(tmpJpg, filmstripPath);
          return filmstripPath;
        }
        return null;
      } catch (err) {
        if (!this.closed && !this.deleted.has(asset.id)) {
          this.log?.(
            `Filmstrip für Asset ${asset.id} fehlgeschlagen: ${err instanceof Error ? err.message : 'Unbekannter Fehler'}`,
          );
        }
        return null;
      } finally {
        rmSync(tmpJpg, { force: true });
      }
    })().finally(() => {
      this.filmstripInFlight.delete(asset.id);
    });

    this.filmstripInFlight.set(asset.id, promise);
    return promise;
  }

  /** True while a filmstrip for this asset is being generated. */
  isFilmstripPending(assetId: string): boolean {
    return this.filmstripInFlight.has(assetId);
  }

  /** Cancel active/queued work for an asset and remove generated preview and poster files. */
  cancelAndDelete(assetId: string): void {
    this.deleted.add(assetId);
    this.queue = this.queue.filter((item) => item.asset.id !== assetId);
    this.inFlight.delete(assetId);
    this.progress.delete(assetId);
    this.directPass.delete(assetId);
    this.failed.delete(assetId);

    const children = this.assetChildren.get(assetId);
    if (children) {
      for (const child of children) {
        try { child.kill('SIGKILL'); } catch { /* already exited */ }
      }
    }

    for (const pathFn of [
      () => this.storage.videoPreviewPath(assetId),
      () => this.storage.videoPosterPath(assetId),
      () => this.storage.videoFilmstripPath(assetId),
    ]) {
      try {
        this.storage.deleteFile(pathFn());
      } catch {
        /* invalid id or already deleted */
      }
    }
  }

  /** Stop queuing, terminate any running ffmpeg processes, and clean up temp preview files. */
  shutdown(): void {
    this.closed = true;
    this.queue = [];
    for (const child of this.activeChildren) {
      try { child.kill('SIGKILL'); } catch { /* already exited */ }
    }
    this.activeChildren.clear();
    this.assetChildren.clear();
    this.progress.clear();
    try {
      for (const entry of readdirSync(this.storage.videoPreviewsDir)) {
        if (entry.includes('.tmp-')) {
          rmSync(join(this.storage.videoPreviewsDir, entry), { force: true });
        }
      }
    } catch {
      /* directory unavailable */
    }
  }

  private enqueue(asset: Asset, meta: VideoStreamMeta): void {
    if (this.closed || this.deleted.has(asset.id) || this.inFlight.has(asset.id)) return;
    if (existsSync(this.storage.videoPreviewPath(asset.id))) return;
    this.inFlight.add(asset.id);
    this.queue.push({ asset, meta });
    void this.drainQueue();
  }

  private async drainQueue(): Promise<void> {
    if (this.running || this.closed) return;
    this.running = true;
    try {
      while (!this.closed && this.queue.length > 0) {
        const next = this.queue.shift()!;
        this.encodingId = next.asset.id;
        try {
          await this.generateProxy(next.asset, next.meta);
        } finally {
          this.encodingId = null;
          this.inFlight.delete(next.asset.id);
          this.progress.delete(next.asset.id);
        }
      }
    } finally {
      this.running = false;
      if (!this.closed && this.queue.length > 0) void this.drainQueue();
    }
  }

  private async generateProxy(asset: Asset, meta: VideoStreamMeta): Promise<void> {
    if (this.closed || this.deleted.has(asset.id)) return;
    let sourcePath: string;
    try {
      sourcePath = this.storage.resolveAssetPath(asset.pfad);
    } catch {
      return;
    }
    if (!existsSync(sourcePath)) return;

    const proxyPath = this.storage.videoPreviewPath(asset.id);
    if (existsSync(proxyPath)) return;

    const tmpPath = join(this.storage.videoPreviewsDir, `${asset.id}.tmp-${process.pid}-${++this.seq}.mp4`);
    const durationSec = asset.dauer;
    const onProgress = (seconds: number) => {
      const pct = progressPercent(seconds, durationSec);
      if (pct === undefined || this.closed || this.deleted.has(asset.id) || !this.inFlight.has(asset.id)) return;
      if (pct > (this.progress.get(asset.id) ?? -1)) this.progress.set(asset.id, pct);
    };
    try {
      if (progressPercent(0, durationSec) !== undefined) this.progress.set(asset.id, 0);
      let remuxed = false;
      if (isFastRemuxable(meta)) {
        try {
          await this.spawnFfmpeg(asset.id, [
            '-y',
            '-v',
            'error',
            '-i',
            sourcePath,
            '-map',
            '0:v:0',
            '-an',
            '-c:v',
            'copy',
            '-movflags',
            '+faststart',
            '-f',
            'mp4',
            tmpPath,
          ], onProgress);
          remuxed = true;
        } catch {
          rmSync(tmpPath, { force: true });
          if (this.closed || this.deleted.has(asset.id) || !existsSync(sourcePath)) return;
        }
      }

      if (!remuxed) {
        if (this.progress.has(asset.id)) this.progress.set(asset.id, 0);
        await this.spawnFfmpeg(asset.id, [
          '-y',
          '-v',
          'error',
          '-i',
          sourcePath,
          '-map',
          '0:v:0',
          '-an',
          '-vf',
          "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
          '-r',
          '30',
          '-g',
          '30',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '24',
          // Caps detailed footage at a rate that still seeks and plays smoothly on a phone connection.
          '-maxrate',
          '4M',
          '-bufsize',
          '8M',
          '-profile:v',
          'main',
          '-pix_fmt',
          'yuv420p',
          '-threads',
          '2',
          '-movflags',
          '+faststart',
          '-f',
          'mp4',
          tmpPath,
        ], onProgress);
      }

      if (!this.closed && !this.deleted.has(asset.id) && existsSync(sourcePath) && existsSync(tmpPath)) {
        renameSync(tmpPath, proxyPath);
      }
    } catch (err) {
      if (!this.closed && !this.deleted.has(asset.id)) {
        this.failed.add(asset.id);
        this.log?.(
          `Video-Vorschau für Asset ${asset.id} fehlgeschlagen: ${err instanceof Error ? err.message : 'Unbekannter Fehler'}`,
        );
      }
    } finally {
      rmSync(tmpPath, { force: true });
    }
  }

  private async probeMeta(filePath: string, originalName?: string): Promise<VideoStreamMeta> {
    const { stdout } = await execFileAsync(
      this.ffprobeBin,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    const out = JSON.parse(stdout) as FfprobeOutput;
    const v = out.streams?.find((s) => s.codec_type === 'video' && (s.width ?? 0) > 0 && (s.height ?? 0) > 0);
    if (!v) throw new Error('Kein Videostream gefunden.');
    const rawRot = v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0;
    return {
      codecName: v.codec_name,
      pixFmt: v.pix_fmt,
      rotation: normalizeRotation(rawRot),
      formatName: out.format?.format_name,
      ext: extname(originalName ?? filePath).toLowerCase(),
    };
  }

  private spawnFfmpeg(assetId: string, args: string[], onProgress?: (seconds: number) => void): Promise<void> {
    if (this.closed || this.deleted.has(assetId)) {
      return Promise.reject(new Error('Abgebrochen.'));
    }
    return new Promise((resolvePromise, rejectPromise) => {
      const fullArgs = onProgress ? ['-progress', 'pipe:1', '-nostats', ...args] : args;
      const child = spawn(this.ffmpegBin, fullArgs, { stdio: ['ignore', onProgress ? 'pipe' : 'ignore', 'pipe'] });
      if (onProgress) {
        let pending = '';
        child.stdout?.on('data', (chunk: Buffer) => {
          pending += chunk.toString('utf8');
          const cut = pending.lastIndexOf('\n');
          if (cut < 0) return;
          const complete = pending.slice(0, cut);
          pending = pending.slice(cut + 1);
          const seconds = parseProgressSeconds(complete);
          if (seconds !== null) onProgress(seconds);
        });
      }
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < 4096) stderr += chunk.toString('utf8');
      });

      this.activeChildren.add(child);
      let set = this.assetChildren.get(assetId);
      if (!set) {
        set = new Set();
        this.assetChildren.set(assetId, set);
      }
      set.add(child);

      let settled = false;
      const cleanup = () => {
        this.activeChildren.delete(child);
        const s = this.assetChildren.get(assetId);
        if (s) {
          s.delete(child);
          if (s.size === 0) this.assetChildren.delete(assetId);
        }
      };

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectPromise(err);
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (code === 0 && !this.closed && !this.deleted.has(assetId)) {
          resolvePromise();
        } else {
          rejectPromise(new Error(stderr.trim() || `ffmpeg exited with code ${code ?? 'null'}`));
        }
      });
    });
  }
}
