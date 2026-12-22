import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { PresetFilterPlan } from './presets/types.js';

const TASKPOLICY_PATH = '/usr/sbin/taskpolicy';
const STDERR_TAIL_BYTES = 4096;
const KILL_GRACE_MS = 5000;
export const PREVIEW_MAX_WIDTH = 640;

export interface FfmpegCommandOptions {
  ffmpegBin: string;
  ffmpegArgs: string[];
  useTaskPolicy: boolean;
  platform?: NodeJS.Platform;
  /** Override for tests; defaults to checking `/usr/sbin/taskpolicy`. */
  taskpolicyAvailable?: boolean;
}

/** Runs ffmpeg at background QoS + nice 15 on macOS so a render never starves the wall player. */
export function buildFfmpegCommand(options: FfmpegCommandOptions): { command: string; args: string[] } {
  const platform = options.platform ?? process.platform;
  const available = options.taskpolicyAvailable ?? existsSync(TASKPOLICY_PATH);
  if (options.useTaskPolicy && platform === 'darwin' && available) {
    return { command: 'taskpolicy', args: ['-b', 'nice', '-n', '15', options.ffmpegBin, ...options.ffmpegArgs] };
  }
  return { command: options.ffmpegBin, args: options.ffmpegArgs };
}

export interface RunFfmpegRenderArgs {
  ffmpegBin: string;
  ffprobeBin: string;
  encoder: 'h264_videotoolbox' | 'libx264';
  /** Retry once with `libx264` when `h264_videotoolbox` exits non-zero. Default `true`. */
  allowSoftwareFallback?: boolean;
  threads: number;
  useTaskPolicy: boolean;
  fps: number;
  plan: PresetFilterPlan;
  durationSec: number;
  /** Final output, e.g. `<mediaDir>/<outputId>.mp4`. Written as `<outputPath>.tmp`, then renamed. */
  outputPath: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 0..1 */
  onProgress?: (fraction: number) => void;
}

export interface RunFfmpegRenderResult {
  /** Measured duration of the rendered file. */
  durationSec: number;
  /** JPEG (max 640 px wide) as Base64. */
  previewBase64: string;
}

function videoEncoderArgs(encoder: RunFfmpegRenderArgs['encoder']): string[] {
  return encoder === 'h264_videotoolbox'
    ? ['-c:v', 'h264_videotoolbox', '-b:v', '16M', '-allow_sw', '1']
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21'];
}

export function buildRenderArgs(args: RunFfmpegRenderArgs, tmpPath: string): string[] {
  return [
    '-hide_banner', '-nostdin', '-y', '-nostats',
    '-progress', 'pipe:1',
    '-filter_complex_threads', String(args.threads),
    ...args.plan.inputs.flat(),
    '-filter_complex', args.plan.filterComplex,
    '-map', `[${args.plan.outputLabel}]`,
    '-an',
    ...videoEncoderArgs(args.encoder),
    '-threads', String(args.threads),
    '-pix_fmt', 'yuv420p',
    '-r', String(args.fps),
    '-g', String(args.fps),
    '-t', args.durationSec.toFixed(3),
    '-movflags', '+faststart',
    '-f', 'mp4',
    tmpPath,
  ];
}

export interface LiveVideoCommandOptions {
  ffmpegBin: string;
  useTaskPolicy: boolean;
  input: string;
  output: string;
  fps: number;
  platform?: NodeJS.Platform;
  taskpolicyAvailable?: boolean;
}

const LIVE_TRANSCODE_TIMEOUT_MS = 30 * 60_000;

/** Small silent preview copy for the admin live view; always at `nice -n 15`. */
export function buildLiveVideoCommand(options: LiveVideoCommandOptions): { command: string; args: string[] } {
  const ffmpegArgs = [
    '-hide_banner', '-nostdin', '-y', '-i', options.input,
    '-vf', 'scale=960:-2', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p',
    '-g', String(options.fps), '-movflags', '+faststart', '-threads', '2', '-f', 'mp4', options.output,
  ];
  const command = buildFfmpegCommand({ ...options, ffmpegArgs });
  // taskpolicy already includes nice; without it the priority is lowered here.
  return command.command === 'taskpolicy' ? command : { command: 'nice', args: ['-n', '15', options.ffmpegBin, ...ffmpegArgs] };
}

export async function runLiveTranscode(options: LiveVideoCommandOptions & { signal?: AbortSignal }): Promise<void> {
  const { command, args } = buildLiveVideoCommand(options);
  const result = await runProcess(command, args, { signal: options.signal, timeoutMs: LIVE_TRANSCODE_TIMEOUT_MS });
  if (result.code !== 0) {
    throw new Error(`Live-Kopie fehlgeschlagen (Code ${result.code}): ${result.stderrTail.trim().slice(-800)}`);
  }
}

interface RunResult {
  code: number | null;
  stderrTail: string;
}

function runProcess(
  command: string,
  commandArgs: string[],
  options: { signal?: AbortSignal; timeoutMs?: number; onStdoutLine?: (line: string) => void },
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('ffmpeg render aborted'));
      return;
    }
    const child: ChildProcess = spawn(command, commandArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderrTail = '';
    let stdoutBuf = '';
    let abortReason: string | null = null;
    let killTimer: NodeJS.Timeout | undefined;

    const terminate = (reason: string): void => {
      if (abortReason || child.exitCode !== null) return;
      abortReason = reason;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
    };
    const timeout = options.timeoutMs ? setTimeout(() => terminate(`ffmpeg timed out after ${options.timeoutMs} ms`), options.timeoutMs) : undefined;
    const onAbort = (): void => terminate('ffmpeg render aborted');
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-STDERR_TAIL_BYTES);
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      if (!options.onStdoutLine) return;
      stdoutBuf += chunk.toString('utf8');
      let idx: number;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        options.onStdoutLine(stdoutBuf.slice(0, idx).trim());
        stdoutBuf = stdoutBuf.slice(idx + 1);
      }
    });

    const cleanup = (): void => {
      if (timeout) clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (error) => {
      cleanup();
      reject(error);
    });
    child.on('close', (code) => {
      cleanup();
      if (abortReason) reject(new Error(abortReason));
      else resolve({ code, stderrTail });
    });
  });
}

/** Duration in seconds via ffprobe (`format=duration`). Throws when unreadable or not positive. */
export async function probeDurationSec(ffprobeBin: string, path: string): Promise<number> {
  const out: string[] = [];
  const result = await runProcess(
    ffprobeBin,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', path],
    { onStdoutLine: (line) => out.push(line), timeoutMs: 30_000 },
  );
  const duration = Number(out.find((line) => line !== ''));
  if (result.code !== 0 || !Number.isFinite(duration) || duration <= 0) {
    throw new Error(`ffprobe konnte die Dauer nicht lesen (${path}): ${result.stderrTail.trim() || 'keine Ausgabe'}`);
  }
  return duration;
}

async function extractPreview(args: RunFfmpegRenderArgs, videoPath: string, durationSec: number): Promise<string> {
  const previewPath = join(dirname(args.outputPath), `.${basename(args.outputPath)}.preview.jpg`);
  const seek = Math.min(1, durationSec / 2).toFixed(3);
  try {
    const cmd = buildFfmpegCommand({
      ffmpegBin: args.ffmpegBin,
      useTaskPolicy: args.useTaskPolicy,
      ffmpegArgs: [
        '-hide_banner', '-nostdin', '-y', '-ss', seek, '-f', 'mp4', '-i', videoPath,
        '-frames:v', '1', '-vf', `scale='min(${PREVIEW_MAX_WIDTH},iw)':-2`, '-q:v', '4', '-f', 'image2', previewPath,
      ],
    });
    const result = await runProcess(cmd.command, cmd.args, { signal: args.signal, timeoutMs: 60_000 });
    if (result.code !== 0) throw new Error(`Vorschaubild fehlgeschlagen: ${result.stderrTail.trim()}`);
    return (await readFile(previewPath)).toString('base64');
  } finally {
    await rm(previewPath, { force: true });
  }
}

async function encodeOnce(args: RunFfmpegRenderArgs, tmpPath: string): Promise<RunResult> {
  const cmd = buildFfmpegCommand({
    ffmpegBin: args.ffmpegBin,
    useTaskPolicy: args.useTaskPolicy,
    ffmpegArgs: buildRenderArgs(args, tmpPath),
  });
  return runProcess(cmd.command, cmd.args, {
    signal: args.signal,
    timeoutMs: args.timeoutMs,
    onStdoutLine: (line) => {
      const match = /^out_time_(?:us|ms)=(\d+)$/.exec(line);
      if (match && args.onProgress) {
        args.onProgress(Math.min(1, Number(match[1]) / 1_000_000 / args.durationSec));
      }
    },
  });
}

/**
 * Renders `args.plan` to `<outputPath>.tmp` (throttled), grabs a JPEG preview, then atomically renames
 * to `outputPath`. Any failure/abort/timeout kills ffmpeg and removes the `.tmp` file.
 */
export async function runFfmpegRender(args: RunFfmpegRenderArgs): Promise<RunFfmpegRenderResult> {
  const tmpPath = `${args.outputPath}.tmp`;
  try {
    let result = await encodeOnce(args, tmpPath);
    if (
      result.code !== 0 &&
      args.encoder === 'h264_videotoolbox' &&
      args.allowSoftwareFallback !== false &&
      !args.signal?.aborted
    ) {
      await rm(tmpPath, { force: true });
      result = await encodeOnce({ ...args, encoder: 'libx264' }, tmpPath);
    }
    if (result.code !== 0) {
      throw new Error(`ffmpeg beendete sich mit Code ${result.code}: ${result.stderrTail.trim().slice(-800)}`);
    }
    const durationSec = await probeDurationSec(args.ffprobeBin, tmpPath);
    const previewBase64 = await extractPreview(args, tmpPath, durationSec);
    await rename(tmpPath, args.outputPath);
    return { durationSec, previewBase64 };
  } catch (error) {
    await rm(tmpPath, { force: true });
    throw error;
  }
}
