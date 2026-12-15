import { cn } from '../lib/ui';

export interface PreviewProgressBarProps {
  /** 0-100; undefined renders an indeterminate (sliding) bar. */
  progress?: number;
  label: string;
  className?: string;
}

/** Determinate or indeterminate progress bar for video preview proxy generation. */
export function PreviewProgressBar({ progress, label, className }: PreviewProgressBarProps) {
  const known = typeof progress === 'number';
  const pct = known ? Math.max(0, Math.min(100, Math.round(progress))) : undefined;
  return (
    <div
      className={cn('relative h-1.5 overflow-hidden rounded-full bg-white/10', className)}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-busy="true"
    >
      {known ? (
        <div className="h-full rounded-full bg-sky-400 transition-[width] duration-500" style={{ width: `${pct}%` }} />
      ) : (
        <div className="preview-indeterminate absolute inset-y-0 left-0 w-2/5 rounded-full bg-sky-400/80" />
      )}
    </div>
  );
}
