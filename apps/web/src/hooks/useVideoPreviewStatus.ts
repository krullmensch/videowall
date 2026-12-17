import { useEffect, useState } from 'react';
import { isTutorialDemoAsset } from '../tutorial/demoIds';
import { getAssetPreviewStatus, type VideoPreviewStatusValue } from '../api/client';

export interface VideoPreviewStatusState {
  /** `unknown` until the first response arrives (or when the status endpoint is unreachable). */
  status: VideoPreviewStatusValue | 'unknown';
  /** 0-100 while `processing` and the server knows the encode progress. */
  progress?: number;
}

export interface UseVideoPreviewStatusOptions {
  enabled?: boolean;
  intervalMs?: number;
  /** Give up after this many polls while still processing (default ≈ 20 min at 1.5 s). */
  maxPolls?: number;
}

const MAX_NETWORK_ERRORS = 3;
const READY_STATE: VideoPreviewStatusState = { status: 'ready' };

/**
 * Polls `GET /api/assets/:assetId/preview/status` until the browser preview proxy is `ready`, `direct` or `failed`.
 * Pass `null` (or `enabled: false`) for non-video assets to skip polling entirely.
 */
export function useVideoPreviewStatus(
  assetId: string | null | undefined,
  { enabled = true, intervalMs = 1500, maxPolls = 800 }: UseVideoPreviewStatusOptions = {},
): VideoPreviewStatusState {
  const isDemo = isTutorialDemoAsset(assetId);
  const [state, setState] = useState<VideoPreviewStatusState>({ status: isDemo ? 'ready' : 'unknown' });

  useEffect(() => {
    if (isDemo) return;
    setState({ status: 'unknown' });
    if (!assetId || !enabled) return;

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
        const next: VideoPreviewStatusState =
          res.status === 'processing' && typeof res.progress === 'number'
            ? { status: 'processing', progress: Math.max(0, Math.min(100, res.progress)) }
            : { status: res.status };
        setState((prev) => (prev.status === next.status && prev.progress === next.progress ? prev : next));
        if (res.status === 'processing') {
          if (polls < maxPolls) schedule();
          else setState({ status: 'unknown' });
        }
      } catch {
        if (cancelled) return;
        errors += 1;
        if (errors < MAX_NETWORK_ERRORS && polls < maxPolls) schedule();
        else setState({ status: 'unknown' });
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [assetId, enabled, intervalMs, maxPolls, isDemo]);

  return isDemo ? READY_STATE : state;
}
