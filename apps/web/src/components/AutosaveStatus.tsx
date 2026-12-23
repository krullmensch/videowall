import type { SaveStatus } from '../hooks/useStudioController';

/** Compact draft autosave state for the desktop header. */
export function AutosaveStatus({
  status,
  error,
  onRetry,
}: {
  status: SaveStatus;
  error: string | null;
  onRetry: () => void;
}) {
  if (status === 'idle') return null;
  if (status === 'error') {
    return (
      <button
        type="button"
        onClick={onRetry}
        title={error ?? undefined}
        className="cursor-pointer text-[11px] font-medium text-red-300 underline"
      >
        Speicherfehler · Erneut
      </button>
    );
  }
  return <span className="text-[11px] text-zinc-500">{status === 'saved' ? 'Gespeichert' : 'Speichert…'}</span>;
}
