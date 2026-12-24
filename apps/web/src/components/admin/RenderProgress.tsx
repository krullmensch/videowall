import type { Beitrag } from '@videowand/shared';
import { cn } from '../../lib/ui';
import { PreviewProgressBar } from '../PreviewProgressBar';

/** Render progress of a running job as a row of its own across the whole card. */
export function RenderProgress({ beitrag, className }: { beitrag: Beitrag; className?: string }) {
  if (beitrag.renderStatus !== 'laeuft') return null;
  const percent = Math.round(Math.min(100, Math.max(0, beitrag.renderFortschritt ?? 0)));
  return (
    <div className={cn('flex w-full flex-col gap-1.5', className)}>
      <div className="flex items-baseline justify-between gap-3 text-[12px] text-zinc-300">
        <span>Render-Fortschritt</span>
        <span className="font-mono text-[13px] font-medium text-zinc-100 tabular-nums">{percent} %</span>
      </div>
      <PreviewProgressBar progress={percent} label={`Render-Fortschritt von ${beitrag.titel}`} />
    </div>
  );
}
