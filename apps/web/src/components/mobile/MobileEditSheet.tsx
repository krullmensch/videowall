import {
  normalizeDrehung,
  videoLoopCycleDuration,
  type Asset,
  type Clip,
} from '@videowand/shared';
import { cn, ui } from '../../lib/ui';
import { computeClipPanOverhang, stepRotation90, videoLoopCount, wholeLoopCount } from '../../lib/timelineOps';
import { MobileBottomSheet } from './MobileBottomSheet';

export interface MobileEditSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bezelPx: number;
  /** The selected clip (null: nothing selected). */
  clip: Clip | null;
  asset: Asset | null;
  onUpdateClip: (clipId: string, patch: Partial<Clip>) => void;
  onSetLoops: (clipId: string, loops: number) => void;
  onEnterPanMode: () => void;
  onOpenLayout: () => void;
  onDeleteClip: (clipId: string) => void;
}

function formatSeconds(value: number): string {
  return `${value.toFixed(1).replace('.', ',')} s`;
}

function formatAngleLabel(normalizedAngle: number): string {
  return normalizedAngle === -180 ? '180°' : normalizedAngle === -90 ? '270°' : `${normalizedAngle}°`;
}

function placementLabel(clip: Clip): string {
  return clip.bereich === 'alle' ? 'Ganze Wand' : `Monitor ${clip.bereich}`;
}

const STEP_BUTTON =
  'inline-flex size-11 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-xl border border-white/10 bg-[#111114] text-[18px] font-semibold text-zinc-100 transition-colors hover:border-white/25 active:bg-white/[0.10] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40';

/** Bottom sheet for the selected timeline clip: length (loops / read-only), display and removal. */
export function MobileEditSheet({
  open,
  onOpenChange,
  bezelPx,
  clip,
  asset,
  onUpdateClip,
  onSetLoops,
  onEnterPanMode,
  onOpenLayout,
  onDeleteClip,
}: MobileEditSheetProps) {
  const close = () => onOpenChange(false);

  const subtitle = clip ? `${placementLabel(clip)}${asset ? ` · ${asset.originalName}` : ''}` : undefined;

  // Video length = whole video × loops; hidden while the video length is unknown (still probing).
  const cycle = clip && asset ? videoLoopCycleDuration(clip, asset) : null;
  const loops = clip && asset && cycle !== null ? videoLoopCount(clip, asset) : null;
  const rawLoops = clip && cycle !== null ? clip.dauer / cycle : null;
  // Whole counts step by one; a desktop length in between (× 1,4) first snaps to 1 / 2.
  const whole = rawLoops !== null ? wholeLoopCount(rawLoops) : null;
  const moreLoops = rawLoops === null ? 1 : whole !== null ? whole + 1 : Math.floor(rawLoops) + 1;
  const fewerLoops = rawLoops === null ? 1 : Math.max(1, whole !== null ? whole - 1 : Math.ceil(rawLoops) - 1);
  const canFewer = rawLoops !== null && (whole ?? rawLoops) > 1;
  const isImage = asset?.typ === 'bild';

  const panInfo = clip && asset ? computeClipPanOverhang(clip, asset, bezelPx) : null;
  const normalizedAngle = clip ? normalizeDrehung(clip.drehung ?? 0) : 0;
  const angleLabel = formatAngleLabel(normalizedAngle);

  let panDisabledReason: string | null = null;
  if (clip && asset) {
    if (clip.einpassung !== 'füllen') panDisabledReason = "Nur bei 'Füllen'";
    else if (normalizedAngle !== 0) panDisabledReason = 'Bei Drehung deaktiviert';
    else if (panInfo && !panInfo.canPan) panDisabledReason = 'Passt bereits exakt';
  }

  return (
    <MobileBottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Clip bearbeiten"
      subtitle={subtitle}
      compactBackdrop
      maxHeightVh={62}
    >
      <div className="flex flex-col gap-5">
        {!clip && (
          <p className="rounded-xl border border-white/10 bg-[#111114] px-3 py-2.5 text-[12px] leading-snug text-zinc-400">
            Tippe in der Timeline auf einen Clip, um ihn zu bearbeiten.
          </p>
        )}

        {clip && (
          <section className="flex flex-col gap-2.5" aria-label="Länge">
            <div className="flex items-center justify-between gap-2">
              <span className={cn(ui.label, 'text-zinc-300')}>Länge</span>
              <span className="font-mono text-[14px] font-semibold text-white tabular-nums">
                {formatSeconds(clip.dauer)}
              </span>
            </div>
            {loops !== null && rawLoops !== null ? (
              <div className="flex items-center gap-3" role="group" aria-label="Loops">
                <button
                  type="button"
                  aria-label="Weniger Loops"
                  disabled={!canFewer}
                  onClick={() => onSetLoops(clip.id, fewerLoops)}
                  className={STEP_BUTTON}
                >
                  −
                </button>
                <span className="min-w-[4.5rem] text-center font-mono text-[16px] font-semibold text-white tabular-nums">
                  {`× ${String(loops).replace('.', ',')}`}
                </span>
                <button
                  type="button"
                  aria-label="Mehr Loops"
                  onClick={() => onSetLoops(clip.id, moreLoops)}
                  className={STEP_BUTTON}
                >
                  +
                </button>
                <span className="text-[12px] leading-snug text-zinc-400">Video läuft ganz durch und wiederholt sich</span>
              </div>
            ) : isImage ? (
              <p className="text-[12px] leading-snug text-zinc-400">Länge per Griffe in der Timeline</p>
            ) : null}
          </section>
        )}

        {clip && asset && panInfo && (
          <section className="flex flex-col gap-3" aria-label="Darstellung">
            <span className={cn(ui.label, 'text-zinc-300')}>Darstellung</span>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Einpassung">
              <button
                type="button"
                onClick={() => onUpdateClip(clip.id, { einpassung: 'füllen' })}
                aria-pressed={clip.einpassung === 'füllen'}
                className={cn(
                  'min-h-[44px] cursor-pointer rounded-xl border text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40',
                  clip.einpassung === 'füllen'
                    ? 'border-white/50 bg-white text-black'
                    : 'border-white/10 bg-[#111114] text-zinc-300 hover:border-white/25',
                )}
              >
                Füllen
              </button>
              <button
                type="button"
                onClick={() => onUpdateClip(clip.id, { einpassung: 'einpassen' })}
                aria-pressed={clip.einpassung === 'einpassen'}
                className={cn(
                  'min-h-[44px] cursor-pointer rounded-xl border text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40',
                  clip.einpassung === 'einpassen'
                    ? 'border-white/50 bg-white text-black'
                    : 'border-white/10 bg-[#111114] text-zinc-300 hover:border-white/25',
                )}
              >
                Einpassen
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  disabled={!panInfo.canPan}
                  onClick={() => {
                    close();
                    onEnterPanMode();
                  }}
                  className="min-h-[44px] cursor-pointer rounded-xl border border-white/10 bg-[#111114] text-[13px] font-medium text-zinc-200 hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
                >
                  Ausschnitt
                </button>
                {panDisabledReason && (
                  <p className="text-center text-[11px] leading-snug text-zinc-400">{panDisabledReason}</p>
                )}
              </div>
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateClip(clip.id, { drehung: stepRotation90(clip.drehung) })
                  }
                  className="min-h-[44px] cursor-pointer rounded-xl border border-white/10 bg-[#111114] text-[13px] font-medium text-zinc-200 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
                >
                  90° drehen
                </button>
                <p className="text-center text-[11px] text-zinc-400 tabular-nums">
                  {angleLabel}
                </p>
              </div>
            </div>
          </section>
        )}

        {clip && (
          <section className="grid grid-cols-2 gap-2" aria-label="Clip">
            <button
              type="button"
              onClick={() => {
                close();
                onOpenLayout();
              }}
              className={cn(ui.secondary, 'min-h-[44px] w-full')}
            >
              Layout ändern
            </button>
            <button
              type="button"
              onClick={() => {
                onDeleteClip(clip.id);
                close();
              }}
              className="min-h-[44px] cursor-pointer rounded-xl border border-red-500/35 bg-red-500/10 text-[13px] font-medium text-red-300 hover:bg-red-500/15 hover:text-red-200 active:bg-red-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/40"
            >
              Clip löschen
            </button>
          </section>
        )}
      </div>
    </MobileBottomSheet>
  );
}
