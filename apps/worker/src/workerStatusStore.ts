import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeviceRenderJobSummaryItem, DeviceRenderJobsSummaryResponse } from '@videowand/shared';
import { writeFileAtomic } from './storyExpiryStore.js';

export type WorkerJobType = 'beitrag' | 'instagram_story';

export interface WorkerJobSummary {
  id: string;
  jobType: WorkerJobType;
  startedAt?: string;
  finishedAt?: string;
  ok?: boolean;
  error?: string;
}

export interface WorkerStatusSnapshot {
  updatedAt: string;
  serverReachable: boolean;
  lastHeartbeatOkAt: string | null;
  lastServerError: string | null;
  activeJob: { id: string; jobType: WorkerJobType; title?: string; startedAt: string; progress?: number } | null;
  lastCompletedJob: WorkerFinishedJob | null;
  /** Newest first, at most `MAX_RECENT_JOBS`. */
  recentJobs: WorkerFinishedJob[];
  queuedJobs: DeviceRenderJobSummaryItem[];
  failedJobs: DeviceRenderJobSummaryItem[];
  /** `null` while the server has the render window turned off (or was not asked yet). */
  renderWindow: { start: string; end: string } | null;
}

export interface WorkerFinishedJob {
  id: string;
  jobType: WorkerJobType;
  title?: string;
  finishedAt: string;
  ok: boolean;
  error?: string;
}

const MAX_ERROR_LENGTH = 300;
const MAX_RECENT_JOBS = 10;
const PROGRESS_PERSIST_INTERVAL_MS = 1_000;
const PROGRESS_PERSIST_STEP = 2;

const formatError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > MAX_ERROR_LENGTH ? message.slice(0, MAX_ERROR_LENGTH) : message;
};

const isFinishedJob = (value: unknown): value is WorkerFinishedJob => {
  if (typeof value !== 'object' || value === null) return false;
  const job = value as Record<string, unknown>;
  return typeof job.id === 'string'
    && (job.jobType === 'beitrag' || job.jobType === 'instagram_story')
    && typeof job.finishedAt === 'string'
    && typeof job.ok === 'boolean'
    && (job.title === undefined || typeof job.title === 'string')
    && (job.error === undefined || typeof job.error === 'string');
};

/** Job history of the previous run; empty if the status file is missing or malformed. */
const readHistory = (path: string): Pick<WorkerStatusSnapshot, 'recentJobs' | 'lastCompletedJob'> => {
  try {
    const stored = JSON.parse(readFileSync(path, 'utf8')) as Partial<WorkerStatusSnapshot> | null;
    const recentJobs = Array.isArray(stored?.recentJobs)
      ? stored.recentJobs.filter(isFinishedJob).slice(0, MAX_RECENT_JOBS)
      : [];
    const last = stored?.lastCompletedJob;
    return { recentJobs, lastCompletedJob: isFinishedJob(last) ? last : null };
  } catch {
    return { recentJobs: [], lastCompletedJob: null };
  }
};

/**
 * Mirrors worker health into `<mediaDir>/.worker-status.json` so local tools (e.g. the Mac control app)
 * can inspect the worker without scraping logs. Telemetry only: write failures are swallowed.
 */
export class WorkerStatusStore {
  private readonly path: string;
  private readonly now: () => Date;
  private snapshot: WorkerStatusSnapshot;
  private persistedProgress = { atMs: 0, value: 0 };

  constructor(mediaDir: string, now: () => Date = () => new Date()) {
    this.path = join(mediaDir, '.worker-status.json');
    this.now = now;
    this.snapshot = {
      updatedAt: now().toISOString(),
      serverReachable: false,
      lastHeartbeatOkAt: null,
      lastServerError: null,
      activeJob: null,
      ...readHistory(this.path),
      queuedJobs: [],
      failedJobs: [],
      renderWindow: null,
    };
  }

  recordHeartbeatOk(): void {
    this.snapshot.serverReachable = true;
    this.snapshot.lastHeartbeatOkAt = this.now().toISOString();
    this.snapshot.lastServerError = null;
    this.persist();
  }

  recordHeartbeatError(error: unknown): void {
    this.snapshot.serverReachable = false;
    this.snapshot.lastServerError = formatError(error);
    this.persist();
  }

  recordJobStarted(id: string, jobType: WorkerJobType, title?: string): void {
    const startedAt = this.now();
    this.snapshot.activeJob = { id, jobType, title, startedAt: startedAt.toISOString() };
    this.persistedProgress = { atMs: startedAt.getTime(), value: 0 };
    this.persist();
  }

  /** Every value is kept in memory; the file is written at most once per second or per 2 % step. */
  recordJobProgress(id: string, progress: number): void {
    const job = this.snapshot.activeJob;
    if (job?.id !== id || !Number.isFinite(progress)) return;
    const value = Math.min(99, Math.max(0, Math.round(progress)));
    job.progress = value;
    const atMs = this.now().getTime();
    const delta = Math.abs(value - this.persistedProgress.value);
    if (delta === 0 || (delta < PROGRESS_PERSIST_STEP && atMs - this.persistedProgress.atMs < PROGRESS_PERSIST_INTERVAL_MS)) return;
    this.persistedProgress = { atMs, value };
    this.persist();
  }

  recordJobFinished(id: string, jobType: WorkerJobType, ok: boolean, error?: unknown, title?: string): void {
    const active = this.snapshot.activeJob;
    const finished: WorkerFinishedJob = {
      id,
      jobType,
      title: title ?? (active?.id === id ? active.title : undefined),
      finishedAt: this.now().toISOString(),
      ok,
      error: !ok && error !== undefined ? formatError(error) : undefined,
    };
    this.snapshot.activeJob = null;
    this.snapshot.lastCompletedJob = finished;
    this.snapshot.recentJobs = [finished, ...this.snapshot.recentJobs].slice(0, MAX_RECENT_JOBS);
    this.persist();
  }

  recordJobSummary(summary: DeviceRenderJobsSummaryResponse): void {
    // Missing on older servers, which always apply the window.
    const windowOff = summary.renderFensterAktiv === false;
    const next = {
      // Without a window every planned contribution is due at once; the Mac app would label it "Nachtfenster" otherwise.
      queuedJobs: windowOff
        ? summary.queued.map((job) => (job.jobType === 'beitrag' && job.status === 'geplant' ? { ...job, sofortRendern: true } : job))
        : summary.queued,
      failedJobs: summary.failed,
      renderWindow: windowOff ? null : { start: summary.renderFensterStart, end: summary.renderFensterEnde },
    };
    const { queuedJobs, failedJobs, renderWindow } = this.snapshot;
    if (JSON.stringify(next) === JSON.stringify({ queuedJobs, failedJobs, renderWindow })) return;
    Object.assign(this.snapshot, next);
    this.persist();
  }

  private persist(): void {
    this.snapshot.updatedAt = this.now().toISOString();
    try {
      writeFileAtomic(this.path, JSON.stringify(this.snapshot, null, 2));
    } catch {
      // Status is best-effort telemetry; it must never interrupt the worker.
    }
  }
}
