import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isTutorialDemoAsset } from '../tutorial/demoIds';
import { getAssetPreviewStatus, type VideoPreviewStatusResponse, type VideoPreviewStatusValue } from '../api/client';

/** Server-side phase of a preview that is not finished yet. */
export type VideoPreviewPhase = 'queued' | 'converting';

export interface VideoPreviewStatusState {
  /** `unknown` until the first response arrives (or when the status endpoint is unreachable). */
  status: VideoPreviewStatusValue | 'unknown';
  /** 0-100 while `processing` and the server knows the encode progress. */
  progress?: number;
  /** Only while `processing`, and only when the server reports it. */
  phase?: VideoPreviewPhase;
  /** Set together with `unknown` once polling gave up. */
  unreachable?: boolean;
}

export interface UseVideoPreviewStatusOptions {
  enabled?: boolean;
  intervalMs?: number;
  /** Give up after this many polls while still processing (default ≈ 20 min at 1.5 s). */
  maxPolls?: number;
}

const MAX_NETWORK_ERRORS = 3;
const DEFAULT_INTERVAL_MS = 1500;
const DEFAULT_MAX_POLLS = 800;
const READY_STATE: VideoPreviewStatusState = { status: 'ready' };
const UNKNOWN_STATE: VideoPreviewStatusState = { status: 'unknown' };

function toState(res: VideoPreviewStatusResponse): VideoPreviewStatusState {
  if (res.status !== 'processing') return { status: res.status };
  const { phase } = res as { phase?: unknown };
  return {
    status: 'processing',
    ...(typeof res.progress === 'number' ? { progress: Math.max(0, Math.min(100, res.progress)) } : {}),
    ...(phase === 'queued' || phase === 'converting' ? { phase } : {}),
  };
}

const sameState = (a: VideoPreviewStatusState | undefined, b: VideoPreviewStatusState): boolean =>
  a !== undefined &&
  a.status === b.status &&
  a.progress === b.progress &&
  a.phase === b.phase &&
  Boolean(a.unreachable) === Boolean(b.unreachable);

/** Polls one asset until its preview is finished; returns a cancel function. */
function pollPreviewStatus(
  assetId: string,
  { intervalMs, maxPolls }: { intervalMs: number; maxPolls: number },
  onState: (state: VideoPreviewStatusState) => void,
): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polls = 0;
  let errors = 0;

  const schedule = () => {
    timer = setTimeout(() => void poll(), intervalMs);
  };

  const poll = async () => {
    polls += 1;
    try {
      const res = await getAssetPreviewStatus(assetId);
      if (cancelled) return;
      errors = 0;
      onState(toState(res));
      if (res.status === 'processing') {
        if (polls < maxPolls) schedule();
        else onState({ status: 'unknown', unreachable: true });
      }
    } catch {
      if (cancelled) return;
      errors += 1;
      if (errors < MAX_NETWORK_ERRORS && polls < maxPolls) schedule();
      else onState({ status: 'unknown', unreachable: true });
    }
  };

  void poll();
  return () => {
    cancelled = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}

/**
 * Polls `GET /api/assets/:assetId/preview/status` until the browser preview proxy is `ready`, `direct` or `failed`.
 * Pass `null` (or `enabled: false`) for non-video assets to skip polling entirely.
 */
export function useVideoPreviewStatus(
  assetId: string | null | undefined,
  { enabled = true, intervalMs = DEFAULT_INTERVAL_MS, maxPolls = DEFAULT_MAX_POLLS }: UseVideoPreviewStatusOptions = {},
): VideoPreviewStatusState {
  const isDemo = isTutorialDemoAsset(assetId);
  const [state, setState] = useState<VideoPreviewStatusState>({ status: isDemo ? 'ready' : 'unknown' });

  useEffect(() => {
    if (isDemo) return;
    setState({ status: 'unknown' });
    if (!assetId || !enabled) return;
    return pollPreviewStatus(assetId, { intervalMs, maxPolls }, (next) =>
      setState((prev) => (sameState(prev, next) ? prev : next)),
    );
  }, [assetId, enabled, intervalMs, maxPolls, isDemo]);

  return isDemo ? READY_STATE : state;
}

/**
 * Like `useVideoPreviewStatus` for any number of videos. Finished videos are asked only once, also when their id
 * leaves the list and comes back. `retry` asks again for every video whose status could not be fetched.
 */
export function useVideoPreviewStatuses(
  assetIds: readonly string[],
  { intervalMs = DEFAULT_INTERVAL_MS, maxPolls = DEFAULT_MAX_POLLS }: Omit<UseVideoPreviewStatusOptions, 'enabled'> = {},
): { states: Record<string, VideoPreviewStatusState>; retry: () => void } {
  const [known, setKnown] = useState<Record<string, VideoPreviewStatusState>>({});
  const knownRef = useRef(known);
  knownRef.current = known;
  const pollersRef = useRef<Map<string, () => void>>(new Map());
  const [round, setRound] = useState(0);
  const idsKey = Array.from(new Set(assetIds)).join('|');

  useEffect(() => {
    const pollers = pollersRef.current;
    const wanted = new Set(idsKey ? idsKey.split('|') : []);
    pollers.forEach((cancel, id) => {
      if (wanted.has(id)) return;
      cancel();
      pollers.delete(id);
    });
    wanted.forEach((id) => {
      const status = knownRef.current[id]?.status;
      if (pollers.has(id) || isTutorialDemoAsset(id)) return;
      if (status !== undefined && status !== 'processing' && status !== 'unknown') return;
      pollers.set(
        id,
        pollPreviewStatus(id, { intervalMs, maxPolls }, (next) =>
          setKnown((prev) => (sameState(prev[id], next) ? prev : { ...prev, [id]: next })),
        ),
      );
    });
  }, [idsKey, intervalMs, maxPolls, round]);

  useEffect(() => {
    const pollers = pollersRef.current;
    return () => {
      pollers.forEach((cancel) => cancel());
      pollers.clear();
    };
  }, []);

  const retry = useCallback(() => {
    for (const [id, state] of Object.entries(knownRef.current)) {
      if (!state.unreachable) continue;
      pollersRef.current.get(id)?.();
      pollersRef.current.delete(id);
    }
    setKnown((prev) => Object.fromEntries(Object.entries(prev).filter(([, state]) => !state.unreachable)));
    setRound((n) => n + 1);
  }, []);

  const states = useMemo(() => {
    const ids = idsKey ? idsKey.split('|') : [];
    return Object.fromEntries(ids.map((id) => [id, isTutorialDemoAsset(id) ? READY_STATE : (known[id] ?? UNKNOWN_STATE)]));
  }, [idsKey, known]);

  return { states, retry };
}
