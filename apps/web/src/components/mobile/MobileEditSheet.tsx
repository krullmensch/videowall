import { useState } from 'react';
import {
  DURATION_TOLERANCE_SECONDS,
  isVideoClipLooped,
  normalizeDrehung,
  type Asset,
  type Clip,
} from '@videowand/shared';
import { assetFileUrl, assetVideoPosterUrl } from '../../api/client';
import { cn, ui } from '../../lib/ui';
import {
  computeClipPanOverhang,
  roundMs,
  sceneClips,
  stepRotation90,
  type MobileScene,
  type MonitorSlot,
} from '../../lib/mobileScenes';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MobileBottomSheet } from './MobileBottomSheet';

export interface MobileEditSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bezelPx: number;
  activeScene: MobileScene | null;
  activeSceneIndex: number;
  sceneCount: number;
  totalDuration: number;
  activeClip: Clip | null;
  activeAsset: Asset | null;
  activeSlotLabel: string;
  focus: 1 | 2 | 3 | 'all';
  assets: Asset[];
  onChangeSceneDuration: (dauer: number) => void;
  onUpdateClip: (clipId: string, patch: Partial<Clip>, asset?: Asset) => void;
  onSelectFocus: (next: 1 | 2 | 3 | 'all') => void;
  onUpdateAllClips: (getPatch: (clip: Clip) => Partial<Clip>) => void;
  onClearAllSlots: () => void;
  onEnterPanMode: () => void;
  onMoveScene: (dir: -1 | 1) => void;
  onClearSlot: () => void;
  onDeleteScene: () => void;
}

const PRESET_DURATIONS = [5, 10, 15, 30] as const;
const MONITOR_SLOTS = [1, 2, 3] as const;

function formatSeconds(value: number): string {
  return `${value.toFixed(1).replace('.', ',')} s`;
}

function formatTimecode(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round((seconds - m * 60) * 10);
  const sWhole = Math.floor(s / 10);
  const sTenth = s % 10;
  return `${m}:${String(sWhole).padStart(2, '0')},${sTenth}`;
}

function formatAngleLabel(normalizedAngle: number): string {
  return normalizedAngle === -180 ? '180°' : normalizedAngle === -90 ? '270°' : `${normalizedAngle}°`;
}

function assetThumbUrl(asset: Asset): string {
  return asset.typ === 'video' ? assetVideoPosterUrl(asset.id) : assetFileUrl(asset.id);
}

/** Native range input with a 44px (h-11) touch area. */
function RangeRow({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <span className={ui.label}>{label}</span>
        <span className="font-mono text-[13px] text-zinc-200 tabular-nums">{display}</span>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-11 w-full cursor-pointer accent-white"
      />
    </div>
  );
}

/** Bottom sheet for adjusting the active scene (duration, in-point, display, order, deletion). */
export function MobileEditSheet({
  open,
  onOpenChange,
  bezelPx,
  activeScene,
  activeSceneIndex,
  sceneCount,
  totalDuration,
  activeClip,
  activeAsset,
  activeSlotLabel,
  focus,
  assets,
  onChangeSceneDuration,
  onUpdateClip,
  onSelectFocus,
  onUpdateAllClips,
  onClearAllSlots,
  onEnterPanMode,
  onMoveScene,
  onClearSlot,
  onDeleteScene,
}: MobileEditSheetProps) {
  const [confirmDeleteScene, setConfirmDeleteScene] = useState(false);

  const assetById = new Map(assets.map((a) => [a.id, a]));
  const isMonitorsMode = activeScene?.mode === 'monitors';
  const isMultiMonitorOverview = isMonitorsMode && focus === 'all';
  const occupiedClips = activeScene ? sceneClips(activeScene) : [];

  const subtitle = !activeScene
    ? undefined
    : activeScene.mode === 'alle'
      ? `Szene ${activeSceneIndex + 1} · Ganze Wand${activeAsset ? ` · ${activeAsset.originalName}` : ''}`
      : focus === 'all'
        ? `Szene ${activeSceneIndex + 1} · Alle Monitore`
        : `Szene ${activeSceneIndex + 1} · Monitor ${focus}${activeAsset ? ` · ${activeAsset.originalName}` : ''}`;

  // --- overview (all occupied monitors edited together) -----------------------------------------
  const overviewLooped = occupiedClips.some((clip) => {
    const asset = assetById.get(clip.assetId);
    return Boolean(asset && isVideoClipLooped(clip, asset));
  });
  const overviewOriginalDuration = (() => {
    if (occupiedClips.length === 0) return null;
    const durations: number[] = [];
    for (const clip of occupiedClips) {
      const asset = assetById.get(clip.assetId);
      if (!asset || asset.typ !== 'video' || typeof asset.dauer !== 'number' || asset.dauer <= 0) {
        return null;
      }
      durations.push(asset.dauer);
    }
    const first = durations[0]!;
    return durations.every((d) => Math.abs(d - first) <= 0.05) ? roundMs(first) : null;
  })();
  const overviewAngles = occupiedClips.map((c) => normalizeDrehung(c.drehung ?? 0));
  const overviewSameAngle = overviewAngles.every((a) => a === overviewAngles[0]);
  const overviewAngleLabel = overviewSameAngle
    ? formatAngleLabel(overviewAngles[0] ?? 0)
    : 'Gemischt';

  // --- single clip / single monitor --------------------------------------------------------------
  const isLooped = isMultiMonitorOverview
    ? overviewLooped
    : Boolean(activeClip && activeAsset && isVideoClipLooped(activeClip, activeAsset));

  const showInPunkt =
    !isMultiMonitorOverview &&
    Boolean(activeClip) &&
    activeAsset?.typ === 'video' &&
    typeof activeAsset?.dauer === 'number' &&
    (activeAsset?.dauer ?? 0) > 0.5;
  const maxInPunkt = showInPunkt && activeAsset
    ? Math.max(0, roundMs(activeAsset.dauer! - DURATION_TOLERANCE_SECONDS - 0.05))
    : 0;

  const showDisplay = !isMultiMonitorOverview && Boolean(activeClip && activeAsset);
  const panInfo =
    activeClip && activeAsset ? computeClipPanOverhang(activeClip, activeAsset, bezelPx) : null;
  const normalizedAngle = activeClip ? normalizeDrehung(activeClip.drehung ?? 0) : 0;
  const angleLabel = formatAngleLabel(normalizedAngle);

  let panDisabledReason: string | null = null;
  if (activeClip && activeAsset) {
    if (activeClip.einpassung !== 'füllen') panDisabledReason = "Nur bei 'Füllen'";
    else if (normalizedAngle !== 0) panDisabledReason = 'Bei Drehung deaktiviert';
    else if (panInfo && !panInfo.canPan) panDisabledReason = 'Passt bereits exakt';
  }

  const originalDuration = isMultiMonitorOverview
    ? overviewOriginalDuration
    : activeAsset?.typ === 'video' && typeof activeAsset.dauer === 'number' && activeAsset.dauer > 0
      ? roundMs(activeAsset.dauer)
      : null;

  const showClearSlotButton = isMultiMonitorOverview
    ? occupiedClips.length > 0
    : Boolean(activeClip);
  const clearSlotLabel = isMultiMonitorOverview
    ? 'Alle Monitore leeren'
    : activeSlotLabel === 'Ganze Wand'
      ? 'Wand leeren'
      : 'Monitor leeren';

  const close = () => onOpenChange(false);

  return (
    <MobileBottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Szene & Clip bearbeiten"
      subtitle={subtitle}
      compactBackdrop
      maxHeightVh={62}
    >
      <div className="flex flex-col gap-5">
        {isMonitorsMode && occupiedClips.length > 0 && (
          <div role="group" aria-label="Bearbeitungsbereich" className="flex items-stretch gap-1.5">
            <button
              type="button"
              onClick={() => onSelectFocus('all')}
              aria-pressed={focus === 'all'}
              className={cn(
                'min-h-[44px] flex-1 cursor-pointer touch-manipulation rounded-lg border px-2 text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40',
                focus === 'all'
                  ? 'border-white/50 bg-white text-black'
                  : 'border-white/10 bg-[#111114] text-zinc-300 hover:border-white/25',
              )}
            >
              Alle
            </button>
            {MONITOR_SLOTS.map((slot) => {
              const clip = activeScene?.mode === 'monitors' ? activeScene.clips[slot] : undefined;
              const asset = clip ? assetById.get(clip.assetId) : undefined;
              const active = focus === slot;
              return (
                <button
                  key={slot}
                  type="button"
                  aria-label={`Monitor ${slot}`}
                  aria-pressed={active}
                  onClick={() => onSelectFocus(slot)}
                  className={cn(
                    'flex min-h-[44px] min-w-[44px] flex-1 cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-lg border px-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40',
                    active
                      ? 'border-white/50 bg-white/[0.12] text-white'
                      : 'border-white/10 bg-[#111114] text-zinc-400 hover:border-white/25',
                  )}
                >
                  <span
                    className={cn(
                      'relative flex size-6 shrink-0 items-center justify-center overflow-hidden rounded border border-white/15 bg-black',
                      !asset && 'opacity-60',
                    )}
                  >
                    {asset ? (
                      <img
                        src={assetThumbUrl(asset)}
                        alt=""
                        aria-hidden="true"
                        draggable={false}
                        className="size-full object-cover"
                        onError={(e) => {
                          e.currentTarget.style.visibility = 'hidden';
                        }}
                      />
                    ) : (
                      <span aria-hidden="true" className="text-[10px] leading-none text-zinc-500">
                        –
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-[11px] font-semibold">M{slot}</span>
                </button>
              );
            })}
          </div>
        )}

        {activeScene && (
          <section className="flex flex-col gap-3" aria-label="Szenen-Dauer">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={cn(ui.label, 'text-zinc-300')}>Szenen-Dauer</span>
              <div className="flex items-center gap-2">
                {totalDuration > 60 && (
                  <span className="inline-flex h-6 items-center rounded-full border border-amber-400/40 bg-amber-400/10 px-2.5 text-[12px] font-medium text-amber-300">
                    Gesamt &gt; 60s
                  </span>
                )}
                {isLooped && (
                  <span className="inline-flex h-6 items-center rounded-full border border-white/15 bg-[#111114] px-2.5 text-[12px] text-zinc-300">
                    Video loopt
                  </span>
                )}
                <span className="font-mono text-[14px] font-semibold text-white tabular-nums">
                  {formatSeconds(activeScene.dauer)}
                </span>
              </div>
            </div>
            <input
              type="range"
              aria-label="Szenen-Dauer"
              min={1}
              max={Math.max(60, Math.ceil(activeScene.dauer))}
              step={0.5}
              value={Math.min(Math.max(60, Math.ceil(activeScene.dauer)), Math.max(1, activeScene.dauer))}
              onChange={(e) => onChangeSceneDuration(Number(e.target.value))}
              className="h-11 w-full cursor-pointer accent-white"
            />
            <div className="flex flex-wrap gap-2">
              {PRESET_DURATIONS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onChangeSceneDuration(preset)}
                  aria-pressed={Math.abs(activeScene.dauer - preset) < 0.001}
                  className={cn(
                    ui.chip,
                    'min-h-[40px] flex-1',
                    Math.abs(activeScene.dauer - preset) < 0.001 && ui.chipActive,
                  )}
                >
                  {preset}s
                </button>
              ))}
              {originalDuration !== null && (
                <button
                  type="button"
                  onClick={() => onChangeSceneDuration(originalDuration)}
                  aria-pressed={activeScene.dauer === originalDuration}
                  className={cn(
                    ui.chip,
                    'min-h-[40px] flex-1',
                    activeScene.dauer === originalDuration && ui.chipActive,
                  )}
                >
                  Original
                </button>
              )}
            </div>
          </section>
        )}

        {isMonitorsMode && focus !== 'all' && !activeClip && (
          <p className="rounded-xl border border-white/10 bg-[#111114] px-3 py-2.5 text-[12px] leading-snug text-zinc-400">
            Monitor {focus} ist aktuell leer.
          </p>
        )}

        {showInPunkt && activeClip && activeAsset && maxInPunkt > 0 && (
          <section className="flex flex-col gap-3" aria-label="Video-Ausschnitt">
            <div className="flex items-center justify-between">
              <span className={cn(ui.label, 'text-zinc-300')}>Video-Ausschnitt (Startpunkt)</span>
            </div>
            <RangeRow
              label="Start im Video"
              value={Math.min(maxInPunkt, activeClip.inPunkt ?? 0)}
              min={0}
              max={maxInPunkt}
              step={0.1}
              display={formatTimecode(activeClip.inPunkt ?? 0)}
              onChange={(value) => onUpdateClip(activeClip.id, { inPunkt: value }, activeAsset)}
            />
          </section>
        )}

        {isMultiMonitorOverview && occupiedClips.length > 0 && (
          <section className="flex flex-col gap-3" aria-label="Darstellung">
            <span className={cn(ui.label, 'text-zinc-300')}>Darstellung</span>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Einpassung">
              <button
                type="button"
                onClick={() => onUpdateAllClips(() => ({ einpassung: 'füllen' }))}
                aria-pressed={occupiedClips.every((c) => c.einpassung === 'füllen')}
                className={cn(
                  'min-h-[44px] cursor-pointer rounded-xl border text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40',
                  occupiedClips.every((c) => c.einpassung === 'füllen')
                    ? 'border-white/50 bg-white text-black'
                    : 'border-white/10 bg-[#111114] text-zinc-300 hover:border-white/25',
                )}
              >
                Füllen
              </button>
              <button
                type="button"
                onClick={() => onUpdateAllClips(() => ({ einpassung: 'einpassen' }))}
                aria-pressed={occupiedClips.every((c) => c.einpassung === 'einpassen')}
                className={cn(
                  'min-h-[44px] cursor-pointer rounded-xl border text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40',
                  occupiedClips.every((c) => c.einpassung === 'einpassen')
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
                  disabled
                  className="min-h-[44px] cursor-not-allowed rounded-xl border border-white/10 bg-[#111114] text-[13px] font-medium text-zinc-200 opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
                >
                  Ausschnitt
                </button>
                <p className="text-center text-[11px] leading-snug text-zinc-400">
                  Einzelnen Monitor wählen
                </p>
              </div>
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  onClick={() => {
                    const nextAngle = stepRotation90(overviewAngles[0] ?? 0);
                    onUpdateAllClips(() => ({ drehung: nextAngle }));
                  }}
                  className="min-h-[44px] cursor-pointer rounded-xl border border-white/10 bg-[#111114] text-[13px] font-medium text-zinc-200 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
                >
                  90° drehen
                </button>
                <p className="text-center text-[11px] text-zinc-400 tabular-nums">
                  {overviewAngleLabel}
                </p>
              </div>
            </div>
          </section>
        )}

        {showDisplay && activeClip && activeAsset && panInfo && (
          <section className="flex flex-col gap-3" aria-label="Darstellung">
            <span className={cn(ui.label, 'text-zinc-300')}>Darstellung</span>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Einpassung">
              <button
                type="button"
                onClick={() => onUpdateClip(activeClip.id, { einpassung: 'füllen' }, activeAsset)}
                aria-pressed={activeClip.einpassung === 'füllen'}
                className={cn(
                  'min-h-[44px] cursor-pointer rounded-xl border text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40',
                  activeClip.einpassung === 'füllen'
                    ? 'border-white/50 bg-white text-black'
                    : 'border-white/10 bg-[#111114] text-zinc-300 hover:border-white/25',
                )}
              >
                Füllen
              </button>
              <button
                type="button"
                onClick={() => onUpdateClip(activeClip.id, { einpassung: 'einpassen' }, activeAsset)}
                aria-pressed={activeClip.einpassung === 'einpassen'}
                className={cn(
                  'min-h-[44px] cursor-pointer rounded-xl border text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40',
                  activeClip.einpassung === 'einpassen'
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
                    onUpdateClip(activeClip.id, { drehung: stepRotation90(activeClip.drehung) }, activeAsset)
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

        <section className="flex flex-col gap-2.5" aria-label="Szene & Entfernen">
          {sceneCount > 1 && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={activeSceneIndex <= 0}
                onClick={() => onMoveScene(-1)}
                className={cn(ui.secondary, 'min-h-[44px] w-full')}
              >
                ← Nach vorn
              </button>
              <button
                type="button"
                disabled={activeSceneIndex >= sceneCount - 1}
                onClick={() => onMoveScene(1)}
                className={cn(ui.secondary, 'min-h-[44px] w-full')}
              >
                Nach hinten →
              </button>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            {showClearSlotButton && (
              <button
                type="button"
                onClick={() => {
                  if (isMultiMonitorOverview) onClearAllSlots();
                  else onClearSlot();
                  close();
                }}
                className={cn(
                  'min-h-[44px] cursor-pointer rounded-xl border border-red-500/35 bg-red-500/10 text-[13px] font-medium text-red-300 hover:bg-red-500/15 hover:text-red-200 active:bg-red-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/40',
                )}
              >
                {clearSlotLabel}
              </button>
            )}
            <button
              type="button"
              onClick={() => setConfirmDeleteScene(true)}
              className={cn(
                'min-h-[44px] cursor-pointer rounded-xl border border-red-500/35 bg-red-500/10 text-[13px] font-medium text-red-300 hover:bg-red-500/15 active:bg-red-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/40',
                !showClearSlotButton && 'col-span-2',
              )}
            >
              Szene löschen
            </button>
          </div>
        </section>
      </div>

      <ConfirmDialog
        open={confirmDeleteScene}
        onOpenChange={setConfirmDeleteScene}
        title="Szene löschen?"
        description="Alle Clips dieser Szene werden aus der Timeline entfernt."
        confirmLabel="Löschen"
        destructive
        onConfirm={() => {
          setConfirmDeleteScene(false);
          onDeleteScene();
          close();
        }}
      />
    </MobileBottomSheet>
  );
}
