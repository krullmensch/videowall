import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import type { Asset } from '@videowand/shared';
import type { ProbeResult } from './probe.js';
import type { MediaStorage } from './storage.js';

const execFileAsync = promisify(execFile);

export interface VideoStreamMeta {
  codecName?: string;
  pixFmt?: string;
  rotation?: number;
  formatName?: string;
  ext: string;
}

export type PreviewState =
  | { status: 'direct'; path: string; mimeType: string }
  | { status: 'ready'; path: string; mimeType: 'video/mp4' }
  | { status: 'processing' }
  | { status: 'failed'; fallbackPath: string; fallbackMimeType: string };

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
    (meta.ext === '.mp4' || meta.ext === '.m4v') &&
    meta.codecName === 'h264' &&
    (meta.pixFmt === 'yuv420p' || meta.pixFmt === 'yuvj420p') &&
    (meta.rotation ?? 0) === 0
  );
}

/** True when the video bitstream is already 8-bit 4:2:0 H.264 without rotation and can be remuxed into MP4 without re-encoding. */
export function isFastRemuxable(meta: VideoStreamMeta): boolean {
  return (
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

  private queue: Array<{ asset: Asset; meta: VideoStreamMeta }> = [];
  private running = false;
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
    const meta: VideoStreamMeta = {
      codecName: probed.codecName,
      pixFmt: probed.pixFmt,
      rotation: probed.rotation,
      formatName: probed.formatName,
      ext: extname(asset.originalName || asset.pfad).toLowerCase(),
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
      meta = await this.probeMeta(sourcePath, asset.originalName);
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

  /** Cancel active/queued work for an asset and remove generated preview and poster files. */
  cancelAndDelete(assetId: string): void {
    this.deleted.add(assetId);
    this.queue = this.queue.filter((item) => item.asset.id !== assetId);
    this.inFlight.delete(assetId);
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
        try {
          await this.generateProxy(next.asset, next.meta);
        } finally {
          this.inFlight.delete(next.asset.id);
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
    try {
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
          ]);
          remuxed = true;
        } catch {
          rmSync(tmpPath, { force: true });
          if (this.closed || this.deleted.has(asset.id) || !existsSync(sourcePath)) return;
        }
      }

      if (!remuxed) {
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
        ]);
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

  private spawnFfmpeg(assetId: string, args: string[]): Promise<void> {
    if (this.closed || this.deleted.has(assetId)) {
      return Promise.reject(new Error('Abgebrochen.'));
    }
    return new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(this.ffmpegBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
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
