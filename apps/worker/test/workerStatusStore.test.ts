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
