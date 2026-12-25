import {
  normalizeDrehung,
  videoLoopCycleDuration,
  type Asset,
  type Clip,
} from '@videowand/shared';
import { useId } from 'react';
import { cn, ui } from '../../lib/ui';
import { MIN_DAUER, computeClipPanOverhang, stepRotation90, videoLoopCount, wholeLoopCount } from '../../lib/timelineOps';
import { NumberField } from '../ui/NumberField';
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
  /** Video: new clip length in seconds (longer than the source loops). */
  onSetDauer: (clipId: string, dauer: number) => void;
  /** Video: second of the source at which the clip begins. */
  onSetInPunkt: (clipId: string, inPunkt: number) => void;
  onShortenVideo: (clipId: string, maxSec: number) => void;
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

/** At least 44 px high; 16 px font, below that iOS zooms into the field. */
const VALUE_FIELD =
  'h-11 w-20 rounded-xl border border-white/20 bg-[#111114] px-2 text-right font-mono text-[16px] font-semibold text-white tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40';

/** Fields show at most one decimal; NumberField only commits what was typed. */
const oneDecimal = (value: number) => Math.round(value * 10) / 10;

const SECOND_STEPS = [-5, -1, 1, 5] as const;
/** Above this length the sheet offers to cut the clip to SHORTEN_TO_SEC. */
const MAX_RECOMMENDED_SEC = 60;
const SHORTEN_TO_SEC = 45;

/** −5 s / −1 s / +1 s / +5 s buttons for one time value, limited to [min, max]. */
function SecondStepper({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (next: number) => void;
}) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-4 gap-2">
      {SECOND_STEPS.map((step) => {
        const text = `${step < 0 ? '−' : '+'}${Math.abs(step)} s`;
        return (
          <button
            key={step}
            type="button"
            aria-label={`${label} ${text}`}
            disabled={step < 0 ? value <= min + 1e-3 : value >= max - 1e-3}
            onClick={() => onChange(Math.min(max, Math.max(min, value + step)))}
            className="min-h-[44px] cursor-pointer touch-manipulation rounded-xl border border-white/10 bg-[#111114] font-mono text-[14px] font-semibold text-zinc-100 tabular-nums transition-colors hover:border-white/25 active:bg-white/[0.10] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}

/** Bottom sheet for the selected timeline clip: length (cut, loops, image hint), display and removal. */
export function MobileEditSheet({
  open,
  onOpenChange,
  bezelPx,
  clip,
  asset,
  onUpdateClip,
  onSetLoops,
  onSetDauer,
  onSetInPunkt,
  onShortenVideo,
  onEnterPanMode,
  onOpenLayout,
  onDeleteClip,
}: MobileEditSheetProps) {
  const close = () => onOpenChange(false);
  const dauerId = useId();
  const inPunktId = useId();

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
  const isVideo = asset?.typ === 'video';
  const inPunkt = Math.max(0, clip?.inPunkt ?? 0);
  // Without a known source length there is no safe range for the start point.
  const sourceDauer = isVideo && typeof asset.dauer === 'number' && asset.dauer > MIN_DAUER ? asset.dauer : null;

  const panInfo = clip && asset ? computeClipPanOverhang(clip, asset, bezelPx) : null;
  const normalizedAngle = clip ? normalizeDrehung(clip.drehung ?? 0) : 0;
  const angleLabel = formatAngleLabel(normalizedAngle);

  let panDisabledReason: string | null = null;
  if (clip && asset) {
    if (clip.einpassung !== 'füllen') panDisabledReason = "Nur bei 'Bildschirmfüllend'";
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
          <section
            className="flex flex-col gap-2.5"
            aria-label="Länge"
            // iOS keeps a field focused while a button is tapped: apply the typed value before the step.
            onPointerDown={(e) => {
              const active = document.activeElement;
              if (active instanceof HTMLInputElement && active !== e.target) active.blur();
            }}
          >
            <div className="flex items-center justify-between gap-2">
              {isVideo ? (
                <>
                  <label htmlFor={dauerId} className={cn(ui.label, 'text-zinc-300')}>
                    Länge
                  </label>
                  <span className="flex items-center gap-2 font-mono text-[14px] font-semibold text-white">
                    <NumberField
                      key={clip.id}
                      id={dauerId}
                      value={oneDecimal(clip.dauer)}
                      min={MIN_DAUER}
                      onCommit={(next) => onSetDauer(clip.id, next)}
                      className={VALUE_FIELD}
                    />
                    s
                  </span>
                </>
              ) : (
                <>
                  <span className={cn(ui.label, 'text-zinc-300')}>Länge</span>
                  <span className="font-mono text-[14px] font-semibold text-white tabular-nums">
                    {formatSeconds(clip.dauer)}
                  </span>
                </>
              )}
            </div>
            {isVideo && (
              <>
                {clip.dauer > MAX_RECOMMENDED_SEC && (
                  <button
                    type="button"
                    onClick={() => onShortenVideo(clip.id, SHORTEN_TO_SEC)}
                    className="min-h-[44px] w-full cursor-pointer touch-manipulation rounded-xl bg-white text-[14px] font-semibold text-black transition-colors hover:bg-zinc-200 active:bg-zinc-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                  >
                    {`Auf ${SHORTEN_TO_SEC} s kürzen`}
                  </button>
                )}
                <SecondStepper
                  label="Dauer"
                  value={clip.dauer}
                  min={MIN_DAUER}
                  max={Infinity}
                  onChange={(next) => onSetDauer(clip.id, next)}
                />
                {sourceDauer !== null && (
                  <>
                    <div className="mt-1 flex items-center justify-between gap-2">
                      <label htmlFor={inPunktId} className={cn(ui.label, 'text-zinc-300')}>
                        Video beginnt bei
                      </label>
                      <span className="flex items-center gap-2 font-mono text-[14px] font-semibold text-white tabular-nums">
                        <NumberField
                          key={clip.id}
                          id={inPunktId}
                          value={oneDecimal(inPunkt)}
                          min={0}
                          max={sourceDauer - MIN_DAUER}
                          onCommit={(next) => onSetInPunkt(clip.id, next)}
                          className={VALUE_FIELD}
                        />
                        {`s von ${formatSeconds(sourceDauer)}`}
                      </span>
                    </div>
                    <SecondStepper
                      label="Startpunkt"
                      value={inPunkt}
                      min={0}
                      max={sourceDauer - MIN_DAUER}
                      onChange={(next) => onSetInPunkt(clip.id, next)}
                    />
                  </>
                )}
              </>
            )}
            {loops !== null && rawLoops !== null ? (
              <>
                <span className={cn(ui.label, 'mt-1 text-zinc-300')}>Wiederholungen</span>
                <div className="flex items-center gap-3" role="group" aria-label="Wiederholungen">
                  <button
                    type="button"
                    aria-label="Weniger Wiederholungen"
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
                    aria-label="Mehr Wiederholungen"
                    onClick={() => onSetLoops(clip.id, moreLoops)}
                    className={STEP_BUTTON}
                  >
                    +
                  </button>
                  <span className="text-[12px] leading-snug text-zinc-400">So oft läuft das Video ganz durch</span>
                </div>
              </>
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
                Bildschirmfüllend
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
                Ganz sichtbar
              </button>
              <p className="text-center text-[12px] leading-snug text-zinc-400">
                Ränder werden abgeschnitten
              </p>
              <p className="text-center text-[12px] leading-snug text-zinc-400">
                Evtl. mit schwarzen Rändern
              </p>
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
                  className="min-h-[44px] cursor-pointer rounded-xl border border-white/10 bg-[#111114] text-[13px] font-medium text-zinc-200 hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                >
                  Ausschnitt
                </button>
                {panDisabledReason && (
                  <p className="text-center text-[12px] leading-snug text-zinc-400">{panDisabledReason}</p>
                )}
              </div>
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateClip(clip.id, { drehung: stepRotation90(clip.drehung) })
                  }
                  className="min-h-[44px] cursor-pointer rounded-xl border border-white/10 bg-[#111114] text-[13px] font-medium text-zinc-200 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                >
                  90° drehen
                </button>
                <p className="text-center text-[12px] text-zinc-400 tabular-nums">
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
