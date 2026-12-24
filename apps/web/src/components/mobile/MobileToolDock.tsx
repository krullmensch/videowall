import { EditPencil, MediaImage } from 'iconoir-react';
import type { SVGProps } from 'react';
import { cn } from '../../lib/ui';

/** Drei aufrecht stehende Bildschirme für den Layout-Button. */
function ThreeScreensIcon({ className, ...rest }: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 26 16" className={className} aria-hidden="true" {...rest}>
      <rect x="0.5" y="1" width="7" height="14" rx="1" fill="currentColor" />
      <rect x="9.5" y="1" width="7" height="14" rx="1" fill="currentColor" />
      <rect x="18.5" y="1" width="7" height="14" rx="1" fill="currentColor" />
    </svg>
  );
}

export interface MobileToolDockProps {
  activeSheet: 'media' | 'layout' | 'edit' | 'submit' | null;
  activeUploadCount: number;
  /** Short placement hint next to "Layout" (e.g. "Wand", "1·2·3", "2"). */
  layoutHint: string;
  /** A clip is selected or under the playhead on the focused monitor. */
  canEdit: boolean;
  onOpenMedia: () => void;
  onOpenLayout: () => void;
  onOpenEdit: () => void;
}

const DOCK_BUTTON =
  'flex min-h-[48px] w-full touch-manipulation flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] phone-landscape:min-h-[44px] phone-landscape:flex-row phone-landscape:gap-2 font-medium transition-colors disabled:pointer-events-none disabled:opacity-40';

/**
 * Bottom tool dock: the three entry points into the mobile sheets (media, layout, edit).
 * Badges the media button while uploads are still running.
 */
export function MobileToolDock({
  activeSheet,
  activeUploadCount,
  layoutHint,
  canEdit,
  onOpenMedia,
  onOpenLayout,
  onOpenEdit,
}: MobileToolDockProps) {
  return (
    <div className="grid shrink-0 grid-cols-3 items-center gap-2 border-t border-white/10 bg-black px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1.5 phone-landscape:pb-[max(0.125rem,env(safe-area-inset-bottom))] phone-landscape:pt-0.5">
      <button
        type="button"
        data-tour="mobile-medien"
        onClick={onOpenMedia}
        className={cn(
          DOCK_BUTTON,
          activeSheet === 'media'
            ? 'bg-white/[0.08] text-white'
            : 'text-zinc-400 hover:bg-white/[0.05] active:bg-white/[0.08]',
        )}
      >
        <span className="relative flex items-center justify-center">
          <MediaImage className="size-5" aria-hidden="true" />
          {activeUploadCount > 0 && (
            <span
              aria-label={`${activeUploadCount} aktive Uploads`}
              className="absolute -right-2 -top-1.5 min-w-[16px] rounded-full bg-white px-1 text-center font-mono text-[10px] leading-4 text-black tabular-nums"
            >
              {activeUploadCount}
            </span>
          )}
        </span>
        <span>Medien</span>
      </button>

      <div data-tour="mobile-werkzeuge" className="col-span-2 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onOpenLayout}
        className={cn(
          DOCK_BUTTON,
          activeSheet === 'layout'
            ? 'bg-white/[0.08] text-white'
            : 'text-zinc-400 hover:bg-white/[0.05] active:bg-white/[0.08]',
        )}
      >
        <ThreeScreensIcon className="size-5" />
        <span className="flex items-center gap-1">
          Layout
          <span className="text-[11px] font-normal text-zinc-500">{layoutHint}</span>
        </span>
      </button>

        <button
          type="button"
          onClick={onOpenEdit}
          disabled={!canEdit}
          className={cn(
            DOCK_BUTTON,
            activeSheet === 'edit'
              ? 'bg-white/[0.08] text-white'
              : 'text-zinc-400 hover:bg-white/[0.05] active:bg-white/[0.08]',
          )}
        >
          <EditPencil className="size-5" aria-hidden="true" />
          <span>Bearbeiten</span>
        </button>
      </div>
    </div>
  );
}
