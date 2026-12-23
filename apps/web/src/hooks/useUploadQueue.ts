import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Asset } from '@videowand/shared';
import { ApiError, uploadAssetWithTus } from '../api/client';

export const HEIC_ERROR_MESSAGE =
  "HEIC-Fotos werden nicht direkt unterstützt. Bitte als JPEG auswählen oder in den iOS-Kameraeinstellungen 'Maximale Kompatibilität' aktivieren.";
export const PDF_ERROR_MESSAGE =
  'PDF-Dateien werden nicht unterstützt. Tipp (z. B. Canva/PowerPoint): Als PNG (Bild) oder MP4 (Video) exportieren.';
export const LARGE_FILE_WARNING = 'Große Datei – Upload kann im Mobilfunk länger dauern. App offen lassen.';
export const LARGE_FILE_BYTES = 200 * 1024 * 1024;

export type UploadQueueStatus = 'queued' | 'uploading' | 'done' | 'error' | 'aborted';

export interface UploadQueueItem {
  id: string;
  name: string;
  sizeBytes: number;
  progress: number;
  status: UploadQueueStatus;
  error?: string;
  warning?: string;
  /** `false`: trying again cannot succeed. */
  retryable?: boolean;
}

export interface EnqueueOptions {
  onAssetUploaded?: (assetId: string | null, item: UploadQueueItem) => void;
}

export interface UploadQueue {
  items: UploadQueueItem[];
  hasActiveUploads: boolean;
  activeCount: number;
  enqueueFiles: (files: FileList | File[], opts?: EnqueueOptions) => Promise<void>;
  cancelUpload: (uploadId: string) => void;
  /** Re-queues a failed or aborted upload with its original file. No-op otherwise. */
  retryUpload: (uploadId: string) => void;
  dismissUpload: (uploadId: string) => void;
  clearAll: () => void;
}

export interface UseUploadQueueOptions {
  ensureBeitrag: () => Promise<string>;
  onReloadAssets: () => Promise<Asset[] | void>;
  onNotifyError?: (msg: string) => void;
  onNotifyWarning?: (msg: string) => void;
}

export function isHeicFile(file: Pick<File, 'name' | 'type'>): boolean {
  const name = file.name.toLowerCase();
  const type = (file.type || '').toLowerCase();
  return name.endsWith('.heic') || name.endsWith('.heif') || type === 'image/heic' || type === 'image/heif';
}

export function isPdfFile(file: Pick<File, 'name' | 'type'>): boolean {
  return file.name.toLowerCase().endsWith('.pdf') || (file.type || '').toLowerCase() === 'application/pdf';
}

/** Why a file cannot be uploaded at all, or null if it may be tried. */
export function unsupportedFileMessage(file: Pick<File, 'name' | 'type'>): string | null {
  if (isHeicFile(file)) return HEIC_ERROR_MESSAGE;
  if (isPdfFile(file)) return PDF_ERROR_MESSAGE;
  return null;
}

interface Job {
  id: string;
  file: File;
  opts?: EnqueueOptions;
  settle: () => void;
  cancelled: boolean;
  cancel: () => void;
  cancelPromise: Promise<never>;
}

interface WakeLockSentinelLike {
  release?: () => Promise<void>;
}

let uploadCounter = 0;
function makeUploadId(): string {
  uploadCounter += 1;
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2, 10);
  return `upload-${uploadCounter}-${rand}`;
}

const CANCELLED = Symbol('upload-cancelled');
/** Server rejections that the same file would get again. */
const PERMANENT_STATUSES = [409, 413, 422];

/** Source of an unfinished upload, kept for retry. */
interface StoredUpload {
  file: File;
  opts?: EnqueueOptions;
  /** Set once the file is on the server: a retry only reloads the asset list. */
  uploaded?: { assetId: string | null };
}

/** `done` settles once the queue has finished (or dropped) the job. */
function createJob(id: string, file: File, opts?: EnqueueOptions): { job: Job; done: Promise<void> } {
  let settle: () => void = () => undefined;
  const done = new Promise<void>((resolve) => (settle = resolve));
  let rejectCancel: (reason: unknown) => void = () => undefined;
  const cancelPromise = new Promise<never>((_, reject) => (rejectCancel = reject));
  cancelPromise.catch(() => undefined);
  const job: Job = {
    id,
    file,
    opts,
    settle,
    cancelled: false,
    cancel: () => rejectCancel(CANCELLED),
    cancelPromise,
  };
  return { job, done };
}

/** Serial (concurrency 1) tus upload queue with per-file ids, HEIC/PDF rejection and screen wake lock. */
export function useUploadQueue(options: UseUploadQueueOptions): UploadQueue {
  const [items, setItems] = useState<UploadQueueItem[]>([]);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const pendingRef = useRef<Job[]>([]);
  const jobsRef = useRef<Map<string, Job>>(new Map());
  const abortsRef = useRef<Map<string, () => void>>(new Map());
  const filesRef = useRef<Map<string, StoredUpload>>(new Map());
  const runningRef = useRef(false);
  const mountedRef = useRef(true);

  const patchItem = useCallback((id: string, patch: Partial<UploadQueueItem>) => {
    if (!mountedRef.current) return;
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  }, []);

  /** Frees the id for a retry; a newer job under the same id stays untouched. */
  const releaseJob = useCallback((job: Job) => {
    if (jobsRef.current.get(job.id) === job) jobsRef.current.delete(job.id);
  }, []);

  const runJob = useCallback(
    async (job: Job) => {
      if (job.cancelled) {
        releaseJob(job);
        patchItem(job.id, { status: 'aborted' });
        return;
      }
      const stored = filesRef.current.get(job.id);
      let uploaded = stored?.uploaded;
      patchItem(job.id, { status: 'uploading', progress: uploaded ? 100 : 0 });
      try {
        if (!uploaded) {
          const beitragId = await optionsRef.current.ensureBeitrag();
          if (job.cancelled) throw CANCELLED;
          const { promise, abort } = uploadAssetWithTus({
            beitragId,
            file: job.file,
            onProgress: (percent) => patchItem(job.id, { progress: percent }),
          });
          abortsRef.current.set(job.id, abort);
          try {
            uploaded = { assetId: await Promise.race([promise, job.cancelPromise]) };
          } finally {
            abortsRef.current.delete(job.id);
          }
          if (stored) stored.uploaded = uploaded;
        }
        const { assetId } = uploaded;
        await optionsRef.current.onReloadAssets();
        filesRef.current.delete(job.id);
        patchItem(job.id, { status: 'done', progress: 100 });
        try {
          job.opts?.onAssetUploaded?.(assetId, {
            id: job.id,
            name: job.file.name,
            sizeBytes: job.file.size,
            progress: 100,
            status: 'done',
          });
        } catch {
          /* caller callback errors must not break the queue */
        }
      } catch (e) {
        releaseJob(job);
        if (e === CANCELLED || job.cancelled) {
          patchItem(job.id, { status: 'aborted' });
          return;
        }
        const msg = e instanceof Error && e.message ? e.message : 'Upload fehlgeschlagen.';
        // Once the file is on the server only the reload is repeated, so that is always worth a retry.
        const permanent = !uploaded && e instanceof ApiError && PERMANENT_STATUSES.includes(e.status);
        if (permanent) filesRef.current.delete(job.id);
        patchItem(job.id, { status: 'error', error: msg, retryable: !permanent });
        optionsRef.current.onNotifyError?.(`„${job.file.name}“ konnte nicht hochgeladen werden: ${msg}`);
      }
    },
    [patchItem, releaseJob],
  );

  const pump = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    let lock: WakeLockSentinelLike | null = null;
    try {
      try {
        const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinelLike> } })
          .wakeLock;
        lock = (await wl?.request('screen')) ?? null;
      } catch {
        lock = null;
      }
      while (pendingRef.current.length > 0) {
        const job = pendingRef.current.shift()!;
        try {
          await runJob(job);
        } finally {
          releaseJob(job);
          job.settle();
        }
      }
    } finally {
      runningRef.current = false;
      try {
        await lock?.release?.();
      } catch {
        /* ignore */
      }
      // A file may have been enqueued between the last loop check and the flag reset.
      if (pendingRef.current.length > 0) void pump();
    }
  }, [runJob, releaseJob]);

  const enqueueFiles = useCallback(
    (files: FileList | File[], opts?: EnqueueOptions): Promise<void> => {
      const list = Array.from(files);
      const newItems: UploadQueueItem[] = [];
      const waits: Promise<void>[] = [];
      const newJobs: Job[] = [];

      for (const file of list) {
        const id = makeUploadId();
        const base: UploadQueueItem = {
          id,
          name: file.name,
          sizeBytes: file.size,
          progress: 0,
          status: 'queued',
        };
        const unsupported = unsupportedFileMessage(file);
        if (unsupported) {
          newItems.push({ ...base, status: 'error', error: unsupported, retryable: false });
          optionsRef.current.onNotifyError?.(`„${file.name}“: ${unsupported}`);
          continue;
        }
        if (file.size > LARGE_FILE_BYTES) {
          base.warning = LARGE_FILE_WARNING;
          optionsRef.current.onNotifyWarning?.(LARGE_FILE_WARNING);
        }
        newItems.push(base);

        const { job, done } = createJob(id, file, opts);
        waits.push(done);
        filesRef.current.set(id, { file, opts });
        newJobs.push(job);
      }

      if (newItems.length === 0) return Promise.resolve();
      setItems((prev) => [...prev, ...newItems]);
      for (const job of newJobs) {
        jobsRef.current.set(job.id, job);
        pendingRef.current.push(job);
      }
      if (newJobs.length > 0) void pump();
      return Promise.all(waits).then(() => undefined);
    },
    [pump],
  );

  const cancelUpload = useCallback((uploadId: string) => {
    const job = jobsRef.current.get(uploadId);
    if (!job || job.cancelled) return;
    job.cancelled = true;
    const idx = pendingRef.current.indexOf(job);
    if (idx >= 0) {
      pendingRef.current.splice(idx, 1);
      jobsRef.current.delete(uploadId);
      if (mountedRef.current) {
        setItems((prev) => prev.map((it) => (it.id === uploadId ? { ...it, status: 'aborted' } : it)));
      }
      job.settle();
      return;
    }
    try {
      abortsRef.current.get(uploadId)?.();
    } catch {
      /* ignore */
    }
    job.cancel();
  }, []);

  const retryUpload = useCallback(
    (uploadId: string) => {
      const stored = filesRef.current.get(uploadId);
      // A job under this id means it is still queued or uploading.
      if (!stored || jobsRef.current.has(uploadId)) return;
      const { job } = createJob(uploadId, stored.file, stored.opts);
      patchItem(uploadId, { status: 'queued', progress: 0, error: undefined, retryable: undefined });
      jobsRef.current.set(uploadId, job);
      pendingRef.current.push(job);
      void pump();
    },
    [patchItem, pump],
  );

  const dismissUpload = useCallback(
    (uploadId: string) => {
      cancelUpload(uploadId);
      filesRef.current.delete(uploadId);
      setItems((prev) => prev.filter((it) => it.id !== uploadId));
    },
    [cancelUpload],
  );

  const clearAll = useCallback(() => {
    Array.from(jobsRef.current.keys()).forEach((id) => cancelUpload(id));
    filesRef.current.clear();
    setItems([]);
  }, [cancelUpload]);

  useEffect(() => {
    mountedRef.current = true;
    const jobs = jobsRef.current;
    return () => {
      mountedRef.current = false;
      Array.from(jobs.keys()).forEach((id) => cancelUpload(id));
    };
  }, [cancelUpload]);

  const activeCount = useMemo(
    () => items.filter((it) => it.status === 'queued' || it.status === 'uploading').length,
    [items],
  );

  return useMemo(
    () => ({
      items,
      hasActiveUploads: activeCount > 0,
      activeCount,
      enqueueFiles,
      cancelUpload,
      retryUpload,
      dismissUpload,
      clearAll,
    }),
    [items, activeCount, enqueueFiles, cancelUpload, retryUpload, dismissUpload, clearAll],
  );
}
