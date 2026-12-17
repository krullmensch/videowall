import { join } from 'node:path';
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
  activeJob: { id: string; jobType: WorkerJobType; startedAt: string } | null;
  lastCompletedJob: { id: string; jobType: WorkerJobType; finishedAt: string; ok: boolean } | null;
}

const MAX_ERROR_LENGTH = 300;

const formatError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > MAX_ERROR_LENGTH ? message.slice(0, MAX_ERROR_LENGTH) : message;
};

/**
 * Mirrors worker health into `<mediaDir>/.worker-status.json` so local tools (e.g. the Mac control app)
 * can inspect the worker without scraping logs. Telemetry only: write failures are swallowed.
 */
export class WorkerStatusStore {
  private readonly path: string;
  private readonly now: () => Date;
  private snapshot: WorkerStatusSnapshot;

  constructor(mediaDir: string, now: () => Date = () => new Date()) {
    this.path = join(mediaDir, '.worker-status.json');
    this.now = now;
    this.snapshot = {
      updatedAt: now().toISOString(),
      serverReachable: false,
      lastHeartbeatOkAt: null,
      lastServerError: null,
      activeJob: null,
      lastCompletedJob: null,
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

  recordJobStarted(id: string, jobType: WorkerJobType): void {
    this.snapshot.activeJob = { id, jobType, startedAt: this.now().toISOString() };
    this.persist();
  }

  recordJobFinished(id: string, jobType: WorkerJobType, ok: boolean, _error?: unknown): void {
    this.snapshot.activeJob = null;
    this.snapshot.lastCompletedJob = { id, jobType, finishedAt: this.now().toISOString(), ok };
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
