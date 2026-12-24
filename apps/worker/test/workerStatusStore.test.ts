import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkerStatusStore, type WorkerStatusSnapshot } from '../src/workerStatusStore.js';

let mediaDir: string;

beforeEach(() => {
  mediaDir = mkdtempSync(join(tmpdir(), 'worker-status-'));
});
afterEach(() => {
  chmodSync(mediaDir, 0o755);
  rmSync(mediaDir, { recursive: true, force: true });
});

const readStatus = (): WorkerStatusSnapshot => JSON.parse(readFileSync(join(mediaDir, '.worker-status.json'), 'utf8'));

describe('WorkerStatusStore', () => {
  it('writesHeartbeatOkAndClearsLastServerError', () => {
    const store = new WorkerStatusStore(mediaDir, () => new Date('2026-12-17T10:00:00.000Z'));

    store.recordHeartbeatError(new Error('ECONNREFUSED'));
    let status = readStatus();
    expect(status.serverReachable).toBe(false);
    expect(status.lastServerError).toContain('ECONNREFUSED');
    expect(status.lastHeartbeatOkAt).toBeNull();
    expect(status.updatedAt).toBe('2026-12-17T10:00:00.000Z');

    store.recordHeartbeatOk();
    status = readStatus();
    expect(status.serverReachable).toBe(true);
    expect(status.lastServerError).toBeNull();
    expect(status.lastHeartbeatOkAt).not.toBeNull();
  });

  it('truncates long error messages to 300 characters', () => {
    const store = new WorkerStatusStore(mediaDir);
    store.recordHeartbeatError(new Error('x'.repeat(1000)));
    expect(readStatus().lastServerError).toHaveLength(300);
  });

  it('tracksActiveAndCompletedJobsAtomically', () => {
    const store = new WorkerStatusStore(mediaDir, () => new Date('2026-12-17T10:00:00.000Z'));

    store.recordJobStarted('b1', 'beitrag');
    let status = readStatus();
    expect(status.activeJob).toEqual({ id: 'b1', jobType: 'beitrag', startedAt: '2026-12-17T10:00:00.000Z' });
    expect(status.lastCompletedJob).toBeNull();

    store.recordJobFinished('b1', 'beitrag', true);
    status = readStatus();
    expect(status.activeJob).toBeNull();
    expect(status.lastCompletedJob).toEqual({
      id: 'b1',
      jobType: 'beitrag',
      finishedAt: '2026-12-17T10:00:00.000Z',
      ok: true,
    });
    expect(readdirSync(mediaDir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('records a failed job as not ok', () => {
    const store = new WorkerStatusStore(mediaDir);
    store.recordJobStarted('s1', 'instagram_story');
    store.recordJobFinished('s1', 'instagram_story', false, new Error('ffmpeg exploded'));
    const status = readStatus();
    expect(status.activeJob).toBeNull();
    expect(status.lastCompletedJob).toMatchObject({ id: 's1', jobType: 'instagram_story', ok: false });
  });

  it('swallowsWriteErrorsWithoutThrowing', () => {
    // mediaDir is a regular file, so mkdir/write beneath it fails.
    const blocker = join(mediaDir, 'blocker');
    writeFileSync(blocker, 'x');
    const store = new WorkerStatusStore(join(blocker, 'nested'));

    expect(() => store.recordHeartbeatOk()).not.toThrow();
    expect(() => store.recordHeartbeatError(new Error('x'))).not.toThrow();
    expect(() => store.recordJobStarted('b1', 'beitrag')).not.toThrow();
    expect(() => store.recordJobFinished('b1', 'beitrag', false, 'bad')).not.toThrow();
    expect(existsSync(join(blocker, 'nested', '.worker-status.json'))).toBe(false);
  });
});

describe('WorkerStatusStore progress, history and summary', () => {
  it('throttles progress writes and clamps to 0..99', () => {
    let nowMs = 0;
    const store = new WorkerStatusStore(mediaDir, () => new Date(nowMs));
    store.recordJobStarted('b1', 'beitrag', 'Titel');
    store.recordJobProgress('b1', 1); // < 2 % and < 1 s
    expect(readStatus().activeJob?.progress).toBeUndefined();
    store.recordJobProgress('b1', 2);
    expect(readStatus().activeJob?.progress).toBe(2);
    nowMs = 1_000;
    store.recordJobProgress('b1', 3);
    expect(readStatus().activeJob?.progress).toBe(3);
    store.recordJobProgress('other', 50);
    store.recordJobProgress('b1', 200);
    expect(readStatus().activeJob).toMatchObject({ title: 'Titel', progress: 99 });
  });

  it('keeps the ten newest finished jobs with title and error', () => {
    const store = new WorkerStatusStore(mediaDir);
    for (let i = 0; i < 11; i++) {
      store.recordJobStarted(`j${i}`, 'beitrag', `T${i}`);
      store.recordJobFinished(`j${i}`, 'beitrag', i !== 10, i === 10 ? new Error('kaputt') : undefined);
    }
    const status = readStatus();
    expect(status.recentJobs).toHaveLength(10);
    expect(status.recentJobs[0]).toMatchObject({ id: 'j10', title: 'T10', ok: false, error: 'kaputt' });
    expect(status.lastCompletedJob).toEqual(status.recentJobs[0]);
  });

  it('writes the job summary only when it changes', () => {
    let nowMs = 0;
    const store = new WorkerStatusStore(mediaDir, () => new Date(nowMs));
    const summary = { renderFensterStart: '02:00', renderFensterEnde: '05:00', queued: [], failed: [] };
    store.recordJobSummary(summary);
    nowMs = 60_000;
    store.recordJobSummary({ ...summary });
    expect(readStatus()).toMatchObject({ renderWindow: { start: '02:00', end: '05:00' }, updatedAt: new Date(0).toISOString() });
  });

  it('drops the render window and marks planned contributions as immediate while the server has it off', () => {
    const store = new WorkerStatusStore(mediaDir);
    const job = (id: string, status: 'geplant' | 'laeuft') => ({ id, jobType: 'beitrag' as const, title: id, status, sofortRendern: false });
    const summary = {
      renderFensterStart: '02:00', renderFensterEnde: '05:00', failed: [],
      queued: [job('b1', 'laeuft'), { id: 's1', jobType: 'instagram_story' as const, title: 's1', status: 'geplant' as const }, job('b2', 'geplant')],
    };
    store.recordJobSummary({ ...summary, renderFensterAktiv: false });
    expect(readStatus().renderWindow).toBeNull();
    expect(readStatus().queuedJobs).toEqual([summary.queued[0], summary.queued[1], { ...summary.queued[2], sofortRendern: true }]);

    store.recordJobSummary({ ...summary, renderFensterAktiv: true });
    expect(readStatus()).toMatchObject({ renderWindow: { start: '02:00', end: '05:00' }, queuedJobs: summary.queued });
  });
});

describe('WorkerStatusStore restart', () => {
  it('hydrates the job history from the previous run', () => {
    const first = new WorkerStatusStore(mediaDir);
    first.recordJobStarted('b1', 'beitrag', 'Titel');
    first.recordJobFinished('b1', 'beitrag', true);

    new WorkerStatusStore(mediaDir).recordHeartbeatOk();
    const status = readStatus();
    expect(status.recentJobs).toMatchObject([{ id: 'b1', title: 'Titel', ok: true }]);
    expect(status.lastCompletedJob).toEqual(status.recentJobs[0]);
  });

  it('ignores a malformed status file and invalid entries', () => {
    const path = join(mediaDir, '.worker-status.json');
    for (const content of ['{not json', 'null', JSON.stringify({ recentJobs: [{ id: 1 }, null], lastCompletedJob: 'x' })]) {
      writeFileSync(path, content);
      new WorkerStatusStore(mediaDir).recordHeartbeatOk();
      expect(readStatus()).toMatchObject({ recentJobs: [], lastCompletedJob: null });
    }
  });
});
