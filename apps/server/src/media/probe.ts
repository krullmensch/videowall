import { execFile } from 'node:child_process';
import { extname } from 'node:path';
import { promisify } from 'node:util';
import type { AssetTyp } from '@videowand/shared';

const execFileAsync = promisify(execFile);

export class UnsupportedMediaError extends Error {}

export interface ProbeResult {
  typ: AssetTyp;
  breite: number;
  hoehe: number;
  dauer?: number;
  mimeType: string;
  codecName?: string;
  pixFmt?: string;
  rotation?: number;
  formatName?: string;
}

export interface MediaProber {
  probe(filePath: string, originalName?: string): Promise<ProbeResult>;
}

interface FfStream {
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  nb_frames?: string;
  duration?: string;
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number | string }>;
}
interface FfOutput {
  streams?: FfStream[];
  format?: { format_name?: string; duration?: string };
}

const MSG = 'Datei ist kein unterstütztes Bild oder Video.';
const IMAGE_FORMATS = ['image2', 'png_pipe', 'jpeg_pipe', 'webp_pipe', 'mjpeg', 'gif', 'bmp_pipe', 'tiff_pipe'];
const IMAGE_CODECS = ['png', 'mjpeg', 'webp', 'bmp', 'tiff'];

function positive(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function rotationOf(s: FfStream): number {
  const raw = s.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? s.tags?.rotate ?? 0;
  const n = Number(raw);
  return Number.isFinite(n) ? ((Math.round(n) % 360) + 360) % 360 : 0;
}

function imageMime(codec: string | undefined, ext: string): string {
  if (codec === 'png') return 'image/png';
  if (codec === 'mjpeg') return 'image/jpeg';
  if (codec === 'webp') return 'image/webp';
  if (codec === 'gif') return 'image/gif';
  if (codec === 'bmp') return 'image/bmp';
  if (codec === 'tiff') return 'image/tiff';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/octet-stream';
}

function videoMime(formatName: string, ext: string): string {
  if (formatName.includes('webm')) return 'video/webm';
  if (formatName.includes('matroska')) return 'video/x-matroska';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mkv') return 'video/x-matroska';
  return 'video/mp4';
}

export function createFfprobeProber(ffprobeBin = 'ffprobe'): MediaProber {
  return {
    async probe(filePath, originalName) {
      let out: FfOutput;
      try {
        const { stdout } = await execFileAsync(
          ffprobeBin,
          ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
          { maxBuffer: 16 * 1024 * 1024 },
        );
        out = JSON.parse(stdout) as FfOutput;
      } catch {
        throw new UnsupportedMediaError(MSG);
      }
      const v = out.streams?.find((s) => s.codec_type === 'video' && (s.width ?? 0) > 0 && (s.height ?? 0) > 0);
      if (!v) throw new UnsupportedMediaError(MSG);
      let breite = v.width!;
      let hoehe = v.height!;
      const rot = rotationOf(v);
      if (rot === 90 || rot === 270) [breite, hoehe] = [hoehe, breite];

      const formatName = out.format?.format_name ?? '';
      const ext = extname(originalName ?? filePath).toLowerCase();
      const duration = positive(v.duration) ?? positive(out.format?.duration);
      const isImage =
        formatName.split(',').some((f) => IMAGE_FORMATS.includes(f)) ||
        (IMAGE_CODECS.includes(v.codec_name ?? '') && (v.nb_frames === '1' || duration === undefined));
      if (isImage) {
        return { typ: 'bild', breite, hoehe, dauer: undefined, mimeType: imageMime(v.codec_name, ext) };
      }
      if (duration === undefined) throw new UnsupportedMediaError(MSG);
      return {
        typ: 'video',
        breite,
        hoehe,
        dauer: duration,
        mimeType: videoMime(formatName, ext),
        codecName: v.codec_name,
        pixFmt: v.pix_fmt,
        rotation: rot,
        formatName,
      };
    },
  };
}
