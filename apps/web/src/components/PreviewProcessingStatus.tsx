import type { Asset } from '@videowand/shared';
import { Check, WarningTriangle } from 'iconoir-react';
import { useVideoPreviewStatuses, type VideoPreviewStatusState } from '../hooks/useVideoPreviewStatus';
import { cn, ui } from '../lib/ui';
import { PreviewProgressBar } from './PreviewProgressBar';

/** Combined server state of several video previews, worst news first. */
export type PreviewProcessingState = 'checking' | 'queued' | 'converting' | 'failed' | 'unreachable' | 'ready';

export interface PreviewProcessingSummary {
  state: PreviewProcessingState;
  /** Videos whose preview is finished. */
  ready: number;
  total: number;
  /** Mean over all videos while converting; undefined when the server reports no percentage. */
  progress?: number;
  failedIds: string[];
}

/** Reduces the states of all videos to the one that is shown. */
export function summarizePreviewStates(states: Record<string, VideoPreviewStatusState>): PreviewProcessingSummary {
  const entries = Object.entries(states);
  const list = entries.map(([, s]) => s);
  const isReady = (s: VideoPreviewStatusState) => s.status === 'ready' || s.status === 'direct';
  const processing = list.filter((s) => s.status === 'processing');
  const failedIds = entries.filter(([, s]) => s.status === 'failed').map(([id]) => id);
  const summary = { ready: list.filter(isReady).length, total: list.length, failedIds };

  if (processing.length > 0) {
    const converting = processing.some((s) => s.phase === 'converting' || typeof s.progress === 'number');
    if (!converting) return { ...summary, state: 'queued' };
    const known = processing.some((s) => typeof s.progress === 'number');
    const sum = list.reduce((acc, s) => acc + (s.status === 'processing' ? (s.progress ?? 0) : s.status === 'unknown' ? 0 : 100), 0);
    return { ...summary, state: 'converting', ...(known ? { progress: sum / list.length } : {}) };
  }
  if (list.some((s) => s.status === 'unknown' && !s.unreachable)) return { ...summary, state: 'checking' };
  if (failedIds.length > 0) return { ...summary, state: 'failed' };
  if (list.some((s) => s.unreachable)) return { ...summary, state: 'unreachable' };
  return { ...summary, state: 'ready' };
}

export interface PreviewProcessingStatusProps {
  /** Assets or bare asset ids. Assets that are not videos are ignored; names are only shown for assets. */
  videos: ReadonlyArray<string | Pick<Asset, 'id' | 'typ' | 'originalName'>>;
  /** Render nothing once every preview is ready. Default: false. */
  hideWhenReady?: boolean;
  className?: string;
}

/**
 * State of the browser previews for a set of videos: waiting, converting (with progress), ready, failed or
 * unreachable (with retry). Polls the server itself and renders nothing without videos.
 */
export function PreviewProcessingStatus({ videos, hideWhenReady = false, className }: PreviewProcessingStatusProps) {
  const names = new Map<string, string | undefined>();
  for (const v of videos) {
    if (typeof v === 'string') names.set(v, names.get(v));
    else if (v.typ === 'video') names.set(v.id, v.originalName);
  }
  const { states, retry } = useVideoPreviewStatuses(Array.from(names.keys()));
  const { state, ready, total, progress, failedIds } = summarizePreviewStates(states);
  if (total === 0) return null;

  const many = total > 1;
  const failedNames = failedIds.map((id) => names.get(id)).filter(Boolean).join(', ');
  const title = {
    checking: 'Status der Vorschau wird abgefragt…',
    queued: 'Vorschau wartet auf Konvertierung…',
    converting: many ? 'Vorschauen werden konvertiert…' : 'Vorschau wird konvertiert…',
    ready: many ? 'Alle Vorschauen bereit' : 'Vorschau bereit',
    failed: many ? `${failedIds.length} von ${total} Vorschauen fehlgeschlagen` : 'Vorschau fehlgeschlagen',
    unreachable: 'Status der Vorschau nicht abrufbar',
  }[state];
  const detail = {
    checking: null,
    queued: 'Das Video ist hochgeladen. Der Server konvertiert vorher noch andere Videos.',
    converting: 'Das Video ist hochgeladen. Die Vorschau startet von selbst, sobald sie fertig ist.',
    ready: null,
    failed: `${failedNames ? `${failedNames}: ` : ''}Der Server konnte daraus keine Browser-Vorschau erstellen. Das Original ist gespeichert und davon nicht betroffen.`,
    unreachable: 'Der Server antwortet gerade nicht.',
  }[state];
  const busy = state === 'queued' || state === 'converting';
  const visible = !(hideWhenReady && state === 'ready');

  return (
    <div data-testid="preview-processing-status" data-state={state} className={cn(visible && 'w-full', className)}>
      {/* Eigener Text ohne Prozentwert, damit Screenreader nur Zustandswechsel hören. */}
      <span className="sr-only" role="status" aria-live="polite">
        {state === 'checking' ? '' : title}
      </span>
      {visible && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-white/10 bg-[#09090b] px-3 py-2.5 text-left">
          <div className="flex items-center gap-2 text-[13px] text-zinc-100">
            {state === 'ready' ? (
              <Check className="size-4 shrink-0 text-emerald-400" aria-hidden="true" />
            ) : state === 'failed' || state === 'unreachable' ? (
              <WarningTriangle className="size-4 shrink-0 text-amber-300" aria-hidden="true" />
            ) : (
              <span
                className="size-4 shrink-0 animate-spin rounded-full border-2 border-white/15 border-t-sky-400"
                aria-hidden="true"
              />
            )}
            <span className="min-w-0 flex-1 font-medium">{title}</span>
            {busy && many && (
              <span className="shrink-0 text-[12px] text-zinc-300 tabular-nums">
                {ready} von {total} bereit
              </span>
            )}
            {typeof progress === 'number' && (
              <span className="shrink-0 font-mono text-[12px] text-zinc-200 tabular-nums">{Math.round(progress)} %</span>
            )}
          </div>
          {busy && <PreviewProgressBar progress={progress} label="Fortschritt der Vorschau-Konvertierung" />}
          {detail && <p className="text-[12px] break-words text-zinc-400 text-pretty">{detail}</p>}
          {state === 'unreachable' && (
            <button type="button" onClick={retry} className={cn(ui.secondary, 'self-start')}>
              Erneut prüfen
            </button>
          )}
        </div>
      )}
    </div>
  );
}
