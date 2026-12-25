import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  clipsOverlap,
  computeTimelineDuration,
  computeVideoLoopSegments,
  defaultAssetDuration,
  defaultProjektionForAsset,
  domainsCollide,
  isVideoClipLooped,
  MAX_VERSCHIEBUNG_PX,
  normalizeDrehung,
  resolveClipLayout,
  videoLoopCycleDuration,
  type Asset,
  type Clip,
  type ClipBereich,
  type ClipProjektion,
  type Timeline,
} from '@videowand/shared';
import {
  ControlSlider,
  Crop,
  Expand,
  Magnet,
  MediaImage,
  Movie,
  MultiplePages,
  NavArrowDown,
  NavArrowUp,
  PauseSolid,
  PlaySolid,
  Plus,
  Redo,
  Repeat,
  SkipPrev,
  Trash,
  Undo,
  ViewColumns3,
  WarningTriangle,
} from 'iconoir-react';
import {
  applyClipEdit,
  buildDefaultClip,
  collectSnapPoints,
  deleteClips,
  hasClipConflict,
  isPortraitOnWallCropped,
  lengthEditClipIds,
  MIN_DAUER,
  moveClips,
  selectedSyncGroup,
  setClipsBereich,
  snapDelta,
} from '../lib/timelineOps';
import { usePlayback } from '../hooks/usePlayback';
import { BereichPicker } from './BereichPicker';
import { ClipFilmstrip } from './ClipFilmstrip';
import { cn, ui } from '../lib/ui';
import { NumberField } from './ui/NumberField';
import { PopoverPanel } from './ui/PopoverPanel';
import { WallPreviewCanvas, formatTime } from './WallPreviewCanvas';

export interface TimelineEditorProps {
  timeline: Timeline;
  assets: Asset[];
  bezelPx: number;
  readOnly?: boolean;
  /** „Einfügen“ und die „+“-Buttons; ohne Handler gibt es beide nicht. */
  onInsert?: (bereich: ClipBereich) => void;
  selectedClipIds?: string[];
  onSelectClips?: (ids: string[]) => void;
  renderInspectorExternally?: boolean;
  externalConflict?: string | null;
  onClearExternalConflict?: () => void;
  compactMobile?: boolean;
  onChange?: (next: Timeline) => void;
  /** Undo/Redo des Studio-Controllers; ohne beide Handler keine Buttons und kein Tastenkürzel. */
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  /** Steuert die Wiedergabe von außen (z. B. Tutorial); reagiert nur auf Wertwechsel. */
  playbackCommand?: 'play-from-start' | 'stop' | null;
}

export interface TimelineEditorHandle {
  getTime(): number;
  /** Abspielkopf auf `t` setzen und dorthin scrollen, auch wenn die Timeline gerade erst so lang wird. */
  revealTime(t: number): void;
}

export const CONFLICT_MESSAGE =
  'Konflikt: Clips dürfen sich auf demselben Monitor oder mit „Ganze Wand“ nicht überschneiden.';
/** Sichtbare Basisbreite der Zeitleiste: 1 Minute füllt den Viewport. */
export const TIMELINE_BASE_DURATION = 60;
/** Feste Breite der Monitor-Beschriftungsspalte. */
export const TIMELINE_LABEL_WIDTH_PX = 92;

/** Rasterbreite: nur die Spuren skalieren mit der Ansicht, damit Pixel pro Sekunde konstant bleiben. */
export function timelineContentWidth(viewDuration: number, zoom = 1): string {
  const label = `${TIMELINE_LABEL_WIDTH_PX}px`;
  return `calc(${label} + (100% - ${label}) * ${(viewDuration / TIMELINE_BASE_DURATION) * zoom})`;
}
const ZOOM_STEPS = [0.5, 1, 1.5, 2, 3, 4];
const MIN_ZOOM = ZOOM_STEPS[0]!;
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1]!;
/** Nur „Alles zeigen“ darf unter `MIN_ZOOM`, damit auch lange Beiträge ganz sichtbar sind. */
const MIN_FIT_ZOOM = 0.15;
const clampZoom = (zoom: number, min = MIN_ZOOM) => Math.max(min, Math.min(MAX_ZOOM, zoom));
const SHORTCUTS: [string, string][] = [
  ['Leertaste', 'Abspielen / Pause'],
  ['Entf / Backspace', 'Löschen'],
  ['Cmd/Ctrl + Z', 'Rückgängig'],
  ['A / 1 / 2 / 3', 'Auswahl auf ganze Wand / Monitor legen, sonst Ziel wählen'],
  ['Alt', 'Beim Kürzen nicht einrasten'],
  ['Shift', 'In 15°-Schritten drehen / auf die ganze Wand ziehen'],
  ['Cmd/Ctrl + Scroll', 'Zoom'],
];
/** Empfohlene Maximaldauer eines Beitrags; darüber erscheint ein Hinweis. */
export const MAX_RECOMMENDED_DURATION = 60;
export const DURATION_WARNING_TEXT =
  'Hinweis: Dein Beitrag ist länger als 1 Minute und wird womöglich abgelehnt. Empfohlen sind 30–45 Sekunden (max. 60 Sekunden).';
/** Einrast-Abstand in Bildschirmpixeln. */
const SNAP_PX = 8;
const MONITORS: (1 | 2 | 3)[] = [1, 2, 3];
/** Schmale Icon-Buttons, damit die Abspielleiste bei 1280 px Fensterbreite einzeilig bleibt. */
const BAR_ICON = cn(ui.icon, 'sm:size-7');

export { buildDefaultClip, hasClipConflict };

const round = (n: number) => Math.round(n * 100) / 100;
const ms = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Bündig anliegende Kanten dürfen nicht an Fließkomma-Rauschen scheitern: bis zu 1 ms nachgeben.
 * `applyClipEdit` prüft dabei alle Clips einer intakten Synchron-Gruppe.
 */
function nudgeTrim(clip: Clip, clips: Clip[], mode: 'trim-left' | 'trim-right'): Clip {
  const shorter = { ...clip, dauer: ms(clip.dauer - 0.001) };
  const tries = [clip, shorter];
  if (mode === 'trim-left') {
    const start = ms(clip.start + 0.001);
    const inPunkt = clip.inPunkt === undefined ? undefined : ms(clip.inPunkt + 0.001);
    tries.push({ ...shorter, start, inPunkt });
  }
  return tries.find((t) => applyClipEdit(clips, t) !== null) ?? clip;
}

interface DragState {
  clipId: string;
  mode: 'move' | 'trim-left' | 'trim-right';
  start: number;
  dauer: number;
  inPunkt: number;
  bereich: ClipBereich;
  conflict: boolean;
  /** Zeitpunkt, an dem gerade eingerastet ist (Hilfslinie). */
  guide: number | null;
  /** Ansichtsdauer bei Ziehbeginn; bis zum Loslassen schrumpft die Ansicht nicht darunter. */
  viewDuration: number;
  /** Gruppenverschieben: Vorschau aller bewegten Clips samt Versatz für das Loslassen. */
  group?: { clips: Clip[]; delta: number; trackDelta: number };
  /** Trimmen: alle Clips, die Start und Länge teilen (intakte Synchron-Gruppe oder nur der gegriffene). */
  trimIds?: string[];
}

/** Aufgezogener Auswahlrahmen: Sekunden und Höhenanteil der drei Spuren (0–1). */
interface Marquee {
  from: number;
  to: number;
  top: number;
  bottom: number;
}

interface PortraitFallbackHint {
  clipId: string;
  monitor: 1 | 2 | 3;
}

function buildTicks(duration: number): number[] {
  const step = 5;
  const out: number[] = [];
  for (let t = 0; t <= duration + 1e-6; t += step) {
    out.push(Math.round(t * 100) / 100);
  }
  return out;
}

export interface LayoutTemplatesProps {
  onFullWall: () => void;
  onThreeMonitors: () => void;
  disabled?: boolean;
}

/** Direkt sichtbare Layout-Vorlagen (rechte Seitenleiste bzw. Standalone-Panel). */
export function LayoutTemplates({ onFullWall, onThreeMonitors, disabled = false }: LayoutTemplatesProps) {
  return (
    <div className="flex flex-col gap-2" aria-label="Vorlagen" role="group">
      <span className={ui.label}>Vorlagen</span>
      <button
        type="button"
        onClick={onFullWall}
        disabled={disabled}
        title="Erzeugt einen Wand-Clip über Monitor 1–3"
        className={cn(ui.secondary, 'h-auto min-h-11 w-full justify-start whitespace-normal px-3 py-1.5 text-left sm:h-auto sm:min-h-9')}
      >
        <ViewColumns3 className="size-4" aria-hidden="true" />
        <span>Querformat über alle drei verteilen</span>
      </button>
      <button
        type="button"
        onClick={onThreeMonitors}
        disabled={disabled}
        title="Jeweils 1 Medium pro Monitor"
        className={cn(ui.secondary, 'h-auto min-h-11 w-full justify-start whitespace-normal px-3 py-1.5 text-left sm:h-auto sm:min-h-9')}
      >
        <MultiplePages className="size-4" aria-hidden="true" />
        <span>Drei Hochformate nebeneinander</span>
      </button>
    </div>
  );
}

const WARNING_FIX =
  'inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded bg-white px-2.5 text-[12px] font-medium text-black hover:bg-zinc-200';

function ProjectionMiniDiagram({ mode }: { mode: ClipProjektion }) {
  return (
    <svg width="26" height="14" viewBox="0 0 26 14" aria-hidden="true" className="shrink-0">
      {mode === 'wand' ? (
        <>
          <rect x="0.5" y="0.5" width="7" height="13" rx="1" fill="currentColor" fillOpacity="0.85" />
          <rect x="9.5" y="0.5" width="7" height="13" rx="1" stroke="currentColor" strokeOpacity="0.45" fill="none" strokeDasharray="1.5 1" />
          <rect x="18.5" y="0.5" width="7" height="13" rx="1" stroke="currentColor" strokeOpacity="0.45" fill="none" strokeDasharray="1.5 1" />
        </>
      ) : (
        <>
          <rect x="0.5" y="0.5" width="7" height="13" rx="1" fill="currentColor" fillOpacity="0.95" />
          <rect x="9.5" y="0.5" width="7" height="13" rx="1" fill="currentColor" fillOpacity="0.18" />
          <rect x="18.5" y="0.5" width="7" height="13" rx="1" fill="currentColor" fillOpacity="0.18" />
        </>
      )}
    </svg>
  );
}

export interface ClipInspectorProps {
  clip: Clip | null;
  asset: Asset | undefined;
  bezelPx: number;
  readOnly?: boolean;
  /** The clip belongs to an intact Synchron group: time edits apply to all three monitors. */
  istSynchron?: boolean;
  /** `einzeln`: change only this clip and split it from its Synchron group. */
  onUpdate: (next: Clip, opts?: { einzeln?: boolean }) => boolean;
  onRemove: () => void;
}

/** Studio inspector for the selected clip, usable inside the right sidebar or standalone below the timeline. */
export function ClipInspector({
  clip,
  asset,
  bezelPx,
  readOnly = false,
  istSynchron = false,
  onUpdate,
  onRemove,
}: ClipInspectorProps) {
  const syncHintId = useId();
  /** Clip, dessen Zeiten getrennt von seiner Synchron-Gruppe geändert werden; gilt nur für diese Auswahl. */
  const [einzelnId, setEinzelnId] = useState<string | null>(null);
  if (einzelnId !== null && (!istSynchron || einzelnId !== clip?.id)) setEinzelnId(null);
  if (!clip) {
    return (
      <div className="flex flex-col gap-2 p-4 text-[12px] text-zinc-500">
        <p className="font-medium text-zinc-300">Kein Clip ausgewählt</p>
        <p className="text-pretty">
          Wähle einen Clip in der Zeitleiste aus, um Startzeit, Dauer oder Einpassung anzupassen.
        </p>
      </div>
    );
  }

  const source = { width: asset?.breite || 1, height: asset?.hoehe || 1 };
  const layout = resolveClipLayout(clip, source, bezelPx);
  const isInvisibleOnMonitor = clip.bereich !== 'alle' && layout.visibleRect === null;
  const loopCycle = videoLoopCycleDuration(clip, asset);
  const isLooped = isVideoClipLooped(clip, asset);
  const loopCount = loopCycle ? clip.dauer / loopCycle : 1;

  const einzeln = istSynchron && einzelnId === clip.id;
  const zeigtSynchron = istSynchron && !readOnly;
  const editTime = (field: 'start' | 'dauer', value: number) => {
    const next: Clip = { ...clip, [field]: round(value) };
    return einzeln ? onUpdate(next, { einzeln: true }) : onUpdate(next);
  };

  const moveTo = (bereich: ClipBereich) => {
    if (bereich === clip.bereich) return;
    const moved = setClipsBereich({ version: 1, clips: [clip] }, [clip.id], bereich, asset ? [asset] : []);
    if (moved) onUpdate(moved.clips[0]!);
  };

  const versatzX = clip.versatz?.x ?? 0;
  const versatzY = clip.versatz?.y ?? 0;
  const shiftX = clip.verschiebung?.x ?? 0;
  const shiftY = clip.verschiebung?.y ?? 0;
  const drehung = normalizeDrehung(clip.drehung);
  const cutsPortrait = isPortraitOnWallCropped(clip, asset);
  const rotateQuarter = () => onUpdate({ ...clip, drehung: normalizeDrehung((Math.floor(drehung / 90) + 1) * 90) });

  const editPlacement = (field: 'x' | 'y' | 'drehung', value: number) => {
    if (field === 'drehung') return onUpdate({ ...clip, drehung: Math.round(normalizeDrehung(value) * 10) / 10 });
    const px = Math.round(value);
    return onUpdate({ ...clip, verschiebung: field === 'x' ? { x: px, y: shiftY } : { x: shiftX, y: px } });
  };

  return (
    <div className="flex flex-col divide-y divide-white/[0.08]" aria-label="Clip-Einstellungen">
      <div className="flex items-start gap-2.5 p-3">
        <div className="flex size-8 shrink-0 items-center justify-center rounded border border-white/10 bg-[#111114] text-zinc-400">
          {asset?.typ === 'video' ? (
            <Movie className="size-4" aria-hidden="true" />
          ) : (
            <MediaImage className="size-4" aria-hidden="true" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-zinc-100" title={asset?.originalName}>
            {asset?.originalName ?? 'Unbekanntes Medium'}
          </p>
          {asset && (
            <p className="font-mono text-[11px] text-zinc-500 tabular-nums">
              {asset.breite}×{asset.hoehe}
              {asset.typ === 'video' && typeof asset.dauer === 'number' ? ` · ${asset.dauer.toFixed(1)}s` : ''}
            </p>
          )}
        </div>
      </div>

      {cutsPortrait && (
        <div className="p-3">
          <div
            data-testid="portrait-wall-warning"
            className="flex flex-col items-start gap-2 rounded-md border border-amber-400/30 bg-amber-400/10 px-2.5 py-2 text-[11px] text-amber-200"
          >
            <span className="flex items-start gap-1.5">
              <WarningTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              Hochformat über alle 3 Monitore schneidet ~⅔ ab.
            </span>
            {!readOnly && (
              <button type="button" onClick={() => onUpdate({ ...clip, einpassung: 'einpassen' })} className={WARNING_FIX}>
                Ganz sichtbar
              </button>
            )}
          </div>
        </div>
      )}

      {isInvisibleOnMonitor && (
        <div className="p-3">
          <div
            data-testid="invisible-warning"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-[11px] text-amber-200"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <WarningTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              Im Ausschnitt nichts sichtbar
            </span>
            {!readOnly && (
              <button type="button" onClick={() => onUpdate({ ...clip, projektion: 'monitor' })} className={WARNING_FIX}>
                Monitor füllen
              </button>
            )}
          </div>
        </div>
      )}

      <MonitorField label="Monitor des Clips" value={clip.bereich} onChange={moveTo} disabled={readOnly} />

      {/* Zeit */}
      <div className="flex flex-col gap-2 p-3">
        <span className={ui.label}>Zeit</span>
        <div key={clip.id} className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className={ui.label}>Startzeit (Sekunden)</span>
            <NumberField
              min={0}
              step={0.1}
              disabled={readOnly}
              value={clip.start}
              onCommit={(value) => editTime('start', value)}
              aria-describedby={zeigtSynchron ? syncHintId : undefined}
              className={ui.inputSm}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className={ui.label}>Dauer (Sekunden)</span>
            <NumberField
              min={MIN_DAUER}
              step={0.1}
              disabled={readOnly}
              value={clip.dauer}
              onCommit={(value) => editTime('dauer', value)}
              aria-describedby={zeigtSynchron ? syncHintId : undefined}
              className={ui.inputSm}
            />
          </label>
          {isLooped && loopCycle !== null && (
            <div
              data-testid="clip-loop-badge"
              className="col-span-2 flex items-center gap-1.5 rounded border border-white/10 bg-[#111114] px-2.5 py-1.5 font-mono text-[11px] text-zinc-300 tabular-nums"
            >
              <Repeat className="size-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
              <span>
                Wiederholungen · {Number.isInteger(Math.round(loopCount * 10) / 10) ? Math.round(loopCount) : loopCount.toFixed(1)}× ({loopCycle.toFixed(1)} s)
              </span>
            </div>
          )}
        </div>
        {zeigtSynchron && (
          <>
            <p id={syncHintId} className="text-[11px] text-zinc-400 text-pretty">
              {einzeln
                ? `Startzeit und Dauer gelten nur für Monitor ${clip.bereich}. Eine Änderung trennt die Gruppe.`
                : 'Startzeit und Dauer gelten für Monitor 1, 2 und 3.'}
            </p>
            <button
              type="button"
              aria-pressed={einzeln}
              onClick={() => setEinzelnId(einzeln ? null : clip.id)}
              className={cn(ui.chip, 'w-full', einzeln && ui.chipActive)}
            >
              Nur diesen Monitor ändern
            </button>
          </>
        )}
      </div>

      {/* Bildausschnitt */}
      <div className="flex flex-col gap-2 p-3">
        <span className={ui.label}>Bildausschnitt</span>
        <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Einpassung">
          <button
            type="button"
            disabled={readOnly}
            aria-pressed={clip.einpassung === 'füllen'}
            title="Füllt die Fläche komplett, überstehende Ränder werden abgeschnitten"
            onClick={() => onUpdate({ ...clip, einpassung: 'füllen' })}
            className={cn(ui.chip, clip.einpassung === 'füllen' && ui.chipActive)}
          >
            Bildschirmfüllend
          </button>
          <button
            type="button"
            disabled={readOnly}
            aria-pressed={clip.einpassung === 'einpassen'}
            title="Zeigt das ganze Medium, ggf. mit schwarzen Rändern"
            onClick={() => onUpdate({ ...clip, einpassung: 'einpassen' })}
            className={cn(ui.chip, clip.einpassung === 'einpassen' && ui.chipActive)}
          >
            Ganz sichtbar
          </button>
        </div>
        {!readOnly && (
          <button type="button" onClick={rotateQuarter} className={cn(ui.secondary, 'w-full justify-start px-3 text-[13px]')}>
            <Redo className="size-3.5 text-zinc-400" aria-hidden="true" />
            90° drehen
          </button>
        )}
      </div>

      <details>
        <summary className="cursor-pointer select-none px-3 py-2.5 text-[12px] font-medium text-zinc-300 hover:text-white">
          Erweitert (Position, Drehung, Projektion)
        </summary>
        <div className="flex flex-col divide-y divide-white/[0.08] border-t border-white/[0.08]">
          {/* Projektion (nur bei Einzelmonitor) */}
          {clip.bereich !== 'alle' && (
            <div className="flex flex-col gap-2 p-3">
              <span className={ui.label}>Projektion</span>
              <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Projektion">
                <button
                  type="button"
                  disabled={readOnly}
                  aria-pressed={layout.effectiveProjektion === 'wand'}
                  onClick={() => onUpdate({ ...clip, projektion: 'wand' })}
                  className={cn(
                    ui.chip,
                    'h-9 justify-start px-2.5 text-[12px]',
                    layout.effectiveProjektion === 'wand' && ui.chipActive,
                  )}
                >
                  <ProjectionMiniDiagram mode="wand" />
                  <span className="truncate">Wand-Ausschnitt</span>
                </button>
                <button
                  type="button"
                  disabled={readOnly}
                  aria-pressed={layout.effectiveProjektion === 'monitor'}
                  onClick={() => onUpdate({ ...clip, projektion: 'monitor' })}
                  className={cn(
                    ui.chip,
                    'h-9 justify-start px-2.5 text-[12px]',
                    layout.effectiveProjektion === 'monitor' && ui.chipActive,
                  )}
                >
                  <ProjectionMiniDiagram mode="monitor" />
                  <span className="truncate">Monitor füllen</span>
                </button>
              </div>
            </div>
          )}

            <div className="flex flex-col p-3">
            <PopoverPanel
              disabled={readOnly || clip.einpassung !== 'füllen'}
              triggerClassName={cn(ui.secondary, 'w-full justify-between px-3 text-[13px]')}
              trigger={
                <>
                  <span className="inline-flex items-center gap-1.5">
                    <ControlSlider className="size-3.5 text-zinc-400" aria-hidden="true" />
                    Versatz anpassen
                  </span>
                  <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                    {versatzX.toFixed(1)}, {versatzY.toFixed(1)}
                  </span>
                </>
              }
            >
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className={ui.label}>Versatz</span>
                  <button
                    type="button"
                    onClick={() => onUpdate({ ...clip, versatz: { x: 0, y: 0 } })}
                    className={cn(ui.ghost, 'h-8 px-2 text-[12px]')}
                  >
                    <Undo className="size-3.5" aria-hidden="true" />
                    Zentrieren
                  </button>
                </div>
                <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
                  <span className="flex items-center justify-between">
                    <span className={ui.label}>Versatz X</span>
                    <span className="font-mono tabular-nums">{versatzX.toFixed(2)}</span>
                  </span>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={versatzX}
                    onChange={(e) =>
                      onUpdate({
                        ...clip,
                        versatz: { x: Number(e.target.value), y: versatzY },
                      })
                    }
                    className="accent-white"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
                  <span className="flex items-center justify-between">
                    <span className={ui.label}>Versatz Y</span>
                    <span className="font-mono tabular-nums">{versatzY.toFixed(2)}</span>
                  </span>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={versatzY}
                    onChange={(e) =>
                      onUpdate({
                        ...clip,
                        versatz: { x: versatzX, y: Number(e.target.value) },
                      })
                    }
                    className="accent-white"
                  />
                </label>
              </div>
            </PopoverPanel>
            </div>

          {/* Freie Position & Drehung (auch direkt auf der Leinwand ziehbar) */}
          <div className="flex flex-col gap-2 p-3">
            <div className="flex items-center justify-between">
              <span className={ui.label}>Position &amp; Drehung</span>
              {!readOnly && (shiftX !== 0 || shiftY !== 0 || drehung !== 0) && (
                <button
                  type="button"
                  onClick={() => onUpdate({ ...clip, verschiebung: { x: 0, y: 0 }, drehung: 0 })}
                  className={cn(ui.ghost, 'h-7 px-2 text-[12px]')}
                >
                  <Undo className="size-3.5" aria-hidden="true" />
                  Zurücksetzen
                </button>
              )}
            </div>
            <div key={clip.id} className="grid grid-cols-3 gap-2">
              <label className="flex flex-col gap-1">
                <span className={ui.label}>X (px)</span>
                <NumberField
                  step={1}
                  min={-MAX_VERSCHIEBUNG_PX}
                  max={MAX_VERSCHIEBUNG_PX}
                  disabled={readOnly}
                  value={shiftX}
                  onCommit={(value) => editPlacement('x', value)}
                  className={cn(ui.inputSm, 'font-mono tabular-nums')}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className={ui.label}>Y (px)</span>
                <NumberField
                  step={1}
                  min={-MAX_VERSCHIEBUNG_PX}
                  max={MAX_VERSCHIEBUNG_PX}
                  disabled={readOnly}
                  value={shiftY}
                  onCommit={(value) => editPlacement('y', value)}
                  className={cn(ui.inputSm, 'font-mono tabular-nums')}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className={ui.label}>Drehung (°)</span>
                {/* Ohne Grenzen: 270° wird zu −90° umgerechnet statt gekappt. */}
                <NumberField
                  step={1}
                  disabled={readOnly}
                  value={drehung}
                  onCommit={(value) => editPlacement('drehung', value)}
                  className={cn(ui.inputSm, 'font-mono tabular-nums')}
                />
              </label>
            </div>
            {!readOnly && (
              <p className="text-[11px] text-zinc-500 text-pretty">
                Tipp: Medium in der Vorschau ziehen zum Verschieben, runden Griff ziehen zum Drehen.
              </p>
            )}
          </div>
        </div>
      </details>

      {!readOnly && (
        <div className="p-3">
          <button type="button" onClick={onRemove} className={cn(ui.dangerGhost, 'w-full justify-start')}>
            <Trash className="size-3.5" aria-hidden="true" />
            Clip entfernen
          </button>
        </div>
      )}
    </div>
  );
}

/** Beschriftete Monitorwahl im Inspektor; anders als „Ziel:“ in der Leiste verschiebt sie Clips. */
function MonitorField({
  label,
  value,
  onChange,
  disabled,
  className,
}: {
  label: string;
  value: ClipBereich | null;
  onChange: (bereich: ClipBereich) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn('flex flex-col gap-2 p-3', className)}>
      <span className={ui.label}>Monitor</span>
      <BereichPicker value={value} onChange={onChange} disabled={disabled} />
    </div>
  );
}

export interface MultiClipInspectorProps {
  count: number;
  onRemove: () => void;
  /** Set when the selection is exactly one intact Synchron group: its common length. */
  gruppenDauer?: number;
  /** New common length; `false` when a clip is in the way. */
  onSetGruppenDauer?: (dauer: number) => boolean;
  /** Common area of the selection, `null` when mixed; shown only with `onSetBereich`. */
  bereich?: ClipBereich | null;
  /** Moves all selected clips. */
  onSetBereich?: (bereich: ClipBereich) => void;
}

/** Inspektor bei Mehrfachauswahl: Anzahl, gemeinsame Werte und Entfernen, keine Einzelwerte. */
export function MultiClipInspector({
  count,
  onRemove,
  gruppenDauer,
  onSetGruppenDauer,
  bereich = null,
  onSetBereich,
}: MultiClipInspectorProps) {
  const hintId = useId();
  return (
    <div className="flex flex-col gap-2 p-3" aria-label="Clip-Einstellungen">
      <p className="text-[13px] font-medium text-zinc-100">{count} Clips ausgewählt</p>
      {onSetBereich && <MonitorField label="Monitor der Clips" value={bereich} onChange={onSetBereich} className="p-0" />}
      {gruppenDauer !== undefined && onSetGruppenDauer && (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1">
            <span className={ui.label}>Dauer (Sekunden)</span>
            <NumberField
              min={MIN_DAUER}
              step={0.1}
              value={gruppenDauer}
              onCommit={(value) => onSetGruppenDauer(round(value))}
              aria-describedby={hintId}
              className={ui.inputSm}
            />
          </label>
          <p id={hintId} className="text-[11px] text-zinc-400 text-pretty">
            Gilt für Monitor 1, 2 und 3.
          </p>
        </div>
      )}
      <button type="button" onClick={onRemove} className={cn(ui.dangerGhost, 'w-full justify-start')}>
        <Trash className="size-3.5" aria-hidden="true" />
        Clips entfernen
      </button>
    </div>
  );
}

/** Measures its box and renders the filmstrip as the clip block background. */
const ClipFilmstripFill = memo(function ClipFilmstripFill({ asset, clip }: { asset: Asset | undefined; clip: Clip }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: Math.round(el.clientWidth), h: Math.round(el.clientHeight) });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} className="pointer-events-none absolute inset-0 opacity-95" aria-hidden="true">
      {size.w > 0 && size.h > 0 && <ClipFilmstrip asset={asset} clip={clip} widthPx={size.w} heightPx={size.h} />}
    </div>
  );
});

/** Einfarbige Beschriftungsleiste unter den Vorschaubildern eines Clips. */
function ClipLabelBar({
  icon,
  name,
  meta,
  loop = false,
  selected,
  conflict,
  invisible,
}: {
  icon: ReactNode;
  name: string;
  meta: string;
  loop?: boolean;
  selected: boolean;
  conflict: boolean;
  invisible: boolean;
}) {
  return (
    <div
      data-testid="clip-label-bar"
      className={cn(
        'relative z-[2] flex h-[20px] shrink-0 items-center gap-1.5 border-t px-2 text-[11px] leading-none transition-colors',
        conflict
          ? 'border-t-red-400/50 bg-red-950/95 text-red-100'
          : selected
            ? 'border-t-white/30 bg-[#27272f] text-white'
            : cn('border-t-white/15 text-zinc-200 group-hover:bg-[#1e1e24]', loop ? 'bg-[#121216]' : 'bg-[#16161a]'),
        loop && 'border-dashed',
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      <span className="hidden shrink-0 font-mono text-[10px] text-zinc-400 tabular-nums sm:inline">{meta}</span>
      {invisible && (
        <span className="size-1.5 shrink-0 rounded-full bg-amber-400" title="Im gewählten Monitor ist nichts sichtbar" />
      )}
    </div>
  );
}

export const TimelineEditor = forwardRef<TimelineEditorHandle, TimelineEditorProps>(function TimelineEditor(
  {
  timeline,
  assets,
  bezelPx,
  readOnly = false,
  onInsert,
  selectedClipIds: controlledSelectedIds,
  onSelectClips,
  renderInspectorExternally = false,
  externalConflict = null,
  onClearExternalConflict,
  compactMobile = false,
  onChange,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
  playbackCommand,
  }: TimelineEditorProps,
  ref,
) {
  const [uncontrolledSelectedIds, setUncontrolledSelectedIds] = useState<string[]>([]);
  const selectedIds = controlledSelectedIds ?? uncontrolledSelectedIds;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const isControlled = controlledSelectedIds !== undefined;
  const setSelectedIds = useCallback(
    (ids: string[]) => {
      selectedIdsRef.current = ids;
      if (!isControlled) setUncontrolledSelectedIds(ids);
      onSelectClips?.(ids);
    },
    [isControlled, onSelectClips],
  );
  const setSelectedClipId = useCallback(
    (id: string | null) => setSelectedIds(id === null ? [] : [id]),
    [setSelectedIds],
  );
  /** Einzelauswahl: nur sie bekommt Inspektor, Canvas-Rahmen und Tastenkürzel. */
  const selectedClipId = selectedIds.length === 1 ? selectedIds[0]! : null;

  const [collapsed, setCollapsed] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [portraitHint, setPortraitHint] = useState<PortraitFallbackHint | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [dropTarget, setDropTarget] = useState<ClipBereich | null>(null);
  const [magnet, setMagnet] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  /** Unterdrückt das Klick-Ereignis, das nach dem Aufziehen eines Rahmens folgt. */
  const marqueeDraggedRef = useRef(false);

  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const dragRef = useRef<DragState | null>(null);
  const tracksColRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const total = computeTimelineDuration(timeline);
  const displayedClips = useMemo(
    () =>
      timeline.clips.map((c) =>
        drag?.group
          ? (drag.group.clips.find((m) => m.id === c.id) ?? c)
          : drag && (drag.clipId === c.id || drag.trimIds?.includes(c.id))
          ? {
              ...c,
              start: drag.start,
              dauer: drag.dauer,
              inPunkt: drag.inPunkt,
              bereich: drag.clipId === c.id ? drag.bereich : c.bereich,
            }
          : c,
      ),
    [timeline.clips, drag],
  );
  // Live-Gesamtdauer inkl. laufendem Ziehen/Trimmen, damit Hinweis & Ansicht sofort reagieren
  const effectiveTotal = Math.max(0, ...displayedClips.map((c) => c.start + c.dauer));
  const isOverRecommended = effectiveTotal > MAX_RECOMMENDED_DURATION;
  const viewDuration = Math.max(
    drag?.viewDuration ?? 0,
    effectiveTotal > TIMELINE_BASE_DURATION ? Math.ceil((effectiveTotal + 5) / 5) * 5 : TIMELINE_BASE_DURATION,
  );
  const viewDurationRef = useRef(viewDuration);
  viewDurationRef.current = viewDuration;
  const playback = usePlayback(total);
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  useEffect(() => {
    // Läuft nur bei Wertwechsel; total/play lesen über Refs, damit ein gleichzeitig getauschter Timeline-Stand zählt.
    if (playbackCommand === 'play-from-start') {
      playbackRef.current.seek(0);
      playbackRef.current.play();
    } else if (playbackCommand === 'stop') {
      playbackRef.current.pause();
      playbackRef.current.seek(0);
    }
  }, [playbackCommand]);
  // Erst nach dem Rendern springen: `seek` begrenzt auf die Länge, die eben erst wachsen kann.
  const [reveal, setReveal] = useState<{ t: number } | null>(null);
  useImperativeHandle(
    ref,
    () => ({ getTime: () => playbackRef.current.currentTime, revealTime: (t) => setReveal({ t }) }),
    [],
  );
  useEffect(() => {
    if (!reveal) return;
    playbackRef.current.pause();
    playbackRef.current.seek(reveal.t);
    const scroller = scrollRef.current;
    const laneWidth = tracksColRef.current?.getBoundingClientRect().width ?? 0;
    if (!scroller || laneWidth <= 0) return;
    const x = (reveal.t / viewDuration) * laneWidth;
    const visible = scroller.clientWidth - TIMELINE_LABEL_WIDTH_PX;
    if (x < scroller.scrollLeft || x > scroller.scrollLeft + visible) {
      scroller.scrollLeft = Math.max(0, x - visible * 0.1);
    }
  }, [reveal]);
  // Nativ statt onWheel: nur ein nicht-passiver Listener verhindert den Seitenzoom des Browsers.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = Math.max(-50, Math.min(50, e.deltaY));
      // Ein mit „Alles zeigen“ gesetzter Zoom unter `MIN_ZOOM` springt beim Scrollen nicht hoch.
      setZoom((z) => clampZoom(z * Math.exp(-delta * 0.005), Math.min(z, MIN_ZOOM)));
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', onWheel);
  }, [collapsed]);
  const playheadPercent = Math.min(100, Math.max(0, (playback.currentTime / viewDuration) * 100));
  const ticks = useMemo(() => buildTicks(viewDuration), [viewDuration]);

  const selectedClip = timeline.clips.find((c) => c.id === selectedClipId) ?? null;
  const syncGroup = selectedSyncGroup(timeline.clips, selectedIds);

  useEffect(() => {
    const present = selectedIds.filter((id) => timeline.clips.some((c) => c.id === id));
    if (present.length !== selectedIds.length) setSelectedIds(present);
  }, [timeline, selectedIds, setSelectedIds]);

  const hasConflict = useCallback(
    (candidate: Clip, clips: Clip[]) => hasClipConflict(candidate, clips),
    [],
  );

  const emit = useCallback((clips: Clip[]) => {
    onChangeRef.current?.({ ...timelineRef.current, clips });
  }, []);

  const updateClip = useCallback(
    (next: Clip, opts?: { einzeln?: boolean }): boolean => {
      const clips = applyClipEdit(timelineRef.current.clips, next, opts);
      if (!clips) {
        setConflict(CONFLICT_MESSAGE);
        return false;
      }
      setConflict(null);
      onClearExternalConflict?.();
      emit(clips);
      return true;
    },
    [emit, onClearExternalConflict],
  );

  const earliestFreeStart = useCallback((bereich: ClipBereich, dauer: number): number => {
    let start = 0;
    const relevant = timelineRef.current.clips
      .filter((c) => domainsCollide(c.bereich, bereich))
      .sort((a, b) => a.start - b.start);
    for (const c of relevant) {
      if (clipsOverlap({ bereich, start, dauer }, c)) start = c.start + c.dauer;
    }
    return round(start);
  }, []);

  const addClip = useCallback(
    (clip: Clip, asset?: Asset): boolean => {
      if (hasConflict(clip, timelineRef.current.clips)) {
        setConflict(CONFLICT_MESSAGE);
        return false;
      }
      setConflict(null);
      if (asset && clip.bereich !== 'alle' && asset.hoehe > asset.breite && clip.projektion === 'monitor') {
        setPortraitHint({ clipId: clip.id, monitor: clip.bereich });
      } else {
        setPortraitHint(null);
      }
      emit([...timelineRef.current.clips, clip]);
      setSelectedClipId(clip.id);
      return true;
    },
    [emit, hasConflict, setSelectedClipId],
  );

  /** Clip-Ids vor `onInsert`, um danach den Hochformat-Hinweis zu zeigen. */
  const beforeInsertRef = useRef<Set<string> | null>(null);
  const requestInsert = (bereich: ClipBereich) => {
    setConflict(null);
    setPortraitHint(null);
    beforeInsertRef.current = new Set(timelineRef.current.clips.map((c) => c.id));
    onInsert?.(bereich);
  };
  useEffect(() => {
    const before = beforeInsertRef.current;
    if (!before) return;
    beforeInsertRef.current = null;
    for (const clip of timeline.clips) {
      if (before.has(clip.id) || clip.bereich === 'alle' || clip.projektion !== 'monitor') continue;
      const asset = assetMap.get(clip.assetId);
      if (asset && asset.hoehe > asset.breite) {
        setPortraitHint({ clipId: clip.id, monitor: clip.bereich });
        return;
      }
    }
  });

  /** Ziel für „Einfügen“, unabhängig von der Auswahl. */
  const [insertTarget, setInsertTarget] = useState<ClipBereich>('alle');
  const selectedBereiche = new Set(timeline.clips.filter((c) => selectedIds.includes(c.id)).map((c) => c.bereich));

  /** Tasten A, 1, 2, 3 und Mehrfach-Inspektor: verschiebt die Auswahl, ohne Auswahl setzen sie das Ziel. */
  const chooseBereich = useCallback(
    (bereich: ClipBereich) => {
      const ids = selectedIdsRef.current;
      if (ids.length === 0) {
        setInsertTarget(bereich);
        return;
      }
      const { clips } = timelineRef.current;
      if (clips.every((c) => !ids.includes(c.id) || c.bereich === bereich)) return;
      const next = setClipsBereich(timelineRef.current, ids, bereich, assets);
      if (!next) {
        setConflict(CONFLICT_MESSAGE);
        return;
      }
      setConflict(null);
      setPortraitHint(null);
      onClearExternalConflict?.();
      emit(next.clips);
    },
    [assets, emit, onClearExternalConflict],
  );

  const dropAssetAt = (assetId: string, bereich: ClipBereich, startSec?: number) => {
    const asset = assetMap.get(assetId);
    if (!asset) return;
    const dauer = defaultAssetDuration(asset);
    const start = startSec !== undefined ? startSec : earliestFreeStart(bereich, dauer);
    addClip(buildDefaultClip(asset, bereich, start), asset);
  };

  const removeSelected = useCallback(() => {
    if (selectedIdsRef.current.length === 0) return;
    setConflict(null);
    setPortraitHint(null);
    emit(deleteClips(timelineRef.current, selectedIdsRef.current).clips);
    setSelectedIds([]);
  }, [emit, setSelectedIds]);

  const toggleSelected = (id: string) => {
    const ids = selectedIdsRef.current;
    setSelectedIds(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  };

  // --- Auswahlrahmen auf leerer Spurfläche ---
  const startMarquee = (e: ReactPointerEvent) => {
    marqueeDraggedRef.current = false;
    if (readOnly || e.button > 0) return;
    const rect = () => tracksColRef.current?.getBoundingClientRect();
    const first = rect();
    if (!first || first.width <= 0 || first.height <= 0) return;
    const base = e.shiftKey || e.metaKey || e.ctrlKey ? selectedIdsRef.current : [];
    const startX = e.clientX;
    const startY = e.clientY;
    // Relativ zur Spur gemerkt, damit Scrollen während des Ziehens den Anfang nicht verschiebt.
    const originX = startX - first.left;
    const originY = startY - first.top;

    const onMove = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - startX) > 2 || Math.abs(ev.clientY - startY) > 4) marqueeDraggedRef.current = true;
      const r = rect();
      if (!marqueeDraggedRef.current || !r) return;
      const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
      const xs = [originX, ev.clientX - r.left].map((x) => clamp01(x / r.width) * viewDuration);
      const ys = [originY, ev.clientY - r.top].map((y) => clamp01(y / r.height));
      const next = { from: Math.min(...xs), to: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
      setMarquee(next);
      const touched = timelineRef.current.clips.filter((c) => {
        const top = c.bereich === 'alle' ? 0 : (c.bereich - 1) / 3;
        const bottom = c.bereich === 'alle' ? 1 : c.bereich / 3;
        return c.start < next.to && c.start + c.dauer > next.from && top < next.bottom && bottom > next.top;
      });
      setSelectedIds([...base, ...touched.map((c) => c.id).filter((id) => !base.includes(id))]);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setMarquee(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // --- Ruler scrubbing ---
  const scrubbingRef = useRef(false);
  const timeFromClientX = useCallback(
    (clientX: number, el: HTMLElement | null): number => {
      if (!el) return 0;
      const r = el.getBoundingClientRect();
      return Math.max(0, Math.min(viewDuration, ((clientX - r.left) / Math.max(1, r.width)) * viewDuration));
    },
    [viewDuration],
  );

  const onRulerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    playback.pause();
    scrubbingRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    playback.seek(round(timeFromClientX(e.clientX, e.currentTarget)));
  };
  const onRulerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    playback.seek(round(timeFromClientX(e.clientX, e.currentTarget)));
  };
  const onRulerUp = () => {
    scrubbingRef.current = false;
  };
  const onRulerKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Home') {
      e.preventDefault();
      playback.seek(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      playback.seek(total);
    }
  };

  // --- Drag & Drop aus MediaLibrary auf 3 Monitor-Zeilen oder Ruler ('alle') ---
  const onTargetDragOver = (e: DragEvent, bereich: ClipBereich) => {
    if (readOnly) return;
    if (!e.dataTransfer.types.includes('application/x-videowand-asset')) return;
    e.preventDefault();
    setDropTarget(e.shiftKey ? 'alle' : bereich);
  };

  const onTargetDrop = (e: DragEvent<HTMLDivElement>, bereich: ClipBereich) => {
    if (readOnly) return;
    if (!e.dataTransfer.types.includes('application/x-videowand-asset')) return;
    e.preventDefault();
    const targetBereich = e.shiftKey ? 'alle' : bereich;
    setDropTarget(null);
    const assetId = e.dataTransfer.getData('application/x-videowand-asset');
    if (!assetId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;
    const raw = Math.max(0, ratio * viewDuration);
    let startSec = round(raw);
    if (magnet && rect.width > 0) {
      const points = collectSnapPoints(timelineRef.current.clips, null, playback.currentTime);
      const snap = snapDelta([0], raw, points, (SNAP_PX * viewDuration) / rect.width);
      // +1 ms, falls die Nachbarkante durch Rundung minimal hinter dem Einrastpunkt liegt.
      if (snap.guide !== null) {
        const asset = assetMap.get(assetId);
        const fits = asset && !hasClipConflict(buildDefaultClip(asset, targetBereich, snap.guide), timelineRef.current.clips);
        startSec = fits ? snap.guide : ms(snap.guide + 0.001);
      }
    }
    dropAssetAt(assetId, targetBereich, startSec);
  };

  // --- Clips ziehen / trimmen (geometrische Zeilenberechnung ohne elementFromPoint) ---
  const startPointerEdit = (
    e: ReactPointerEvent,
    clip: Clip,
    mode: 'move' | 'trim-left' | 'trim-right',
  ) => {
    if (readOnly || e.button > 0) return;
    e.stopPropagation();
    // Auswahl mit Zusatztaste erst beim Loslassen umschalten, sonst verlöre Shift-Ziehen die Gruppe.
    const modifier = e.shiftKey || e.metaKey || e.ctrlKey;
    const wasSelected = selectedIdsRef.current.includes(clip.id);
    if (!modifier && !wasSelected) setSelectedClipId(clip.id);
    const laneWidth = tracksColRef.current?.getBoundingClientRect().width ?? 0;

    const secPerPx = laneWidth > 0 ? viewDuration / laneWidth : 0;
    const startX = e.clientX;
    const startScroll = scrollRef.current?.scrollLeft ?? 0;
    const origIn = clip.inPunkt ?? 0;
    const asset = assetMap.get(clip.assetId);
    const members =
      mode === 'move' && wasSelected
        ? timelineRef.current.clips.filter((c) => selectedIdsRef.current.includes(c.id))
        : [clip];
    const ids = members.map((c) => c.id);
    const isGroup = ids.length > 1;
    const edges = members.flatMap((c) => [c.start, c.start + c.dauer]);
    const minStart = Math.min(...members.map((c) => c.start));
    const end = clip.start + clip.dauer;
    const tolerance = SNAP_PX * secPerPx;
    // Eine intakte Synchron-Gruppe bleibt beim Trimmen gleich lang; Verschieben gilt nur dem gegriffenen Clip.
    const trimIds = mode === 'move' ? undefined : lengthEditClipIds(timelineRef.current.clips, clip);
    const snapPoints = () => collectSnapPoints(timelineRef.current.clips, trimIds ?? ids, playbackRef.current.currentTime);

    const initial: DragState = {
      clipId: clip.id,
      mode,
      start: clip.start,
      dauer: clip.dauer,
      inPunkt: origIn,
      bereich: clip.bereich,
      conflict: false,
      guide: null,
      viewDuration,
      trimIds,
    };
    dragRef.current = initial;
    let moved = false;

    const monitorFromY = (clientY: number): 1 | 2 | 3 => {
      const r = tracksColRef.current?.getBoundingClientRect();
      if (!r || r.height <= 0) return typeof clip.bereich === 'number' ? clip.bereich : 1;
      const rel = (clientY - r.top) / r.height;
      if (rel < 1 / 3) return 1;
      if (rel < 2 / 3) return 2;
      return 3;
    };

    const scroller = scrollRef.current;
    let lastMove: PointerEvent | null = null;
    // Scrollen bei ruhender Maus (Rad, Trackpad) verschiebt den Clip mit.
    const onScroll = () => {
      if (lastMove) onMove(lastMove);
    };

    const onMove = (ev: PointerEvent) => {
      lastMove = ev;
      const dxPx = ev.clientX - startX + ((scrollRef.current?.scrollLeft ?? 0) - startScroll);
      const dx = dxPx * secPerPx;
      const cur = dragRef.current;
      if (!cur) return;
      if (Math.abs(dxPx) > 2 || Math.abs(ev.clientY - e.clientY) > 4) {
        // Ziehen eines noch nicht ausgewählten Clips mit Zusatztaste wählt nur ihn.
        if (!moved && !wasSelected && modifier) setSelectedClipId(clip.id);
        moved = true;
      }
      if (laneWidth <= 0) return;

      let nextStart = clip.start;
      let nextDauer = clip.dauer;
      let nextIn = origIn;
      let nextBereich: ClipBereich = clip.bereich;
      let guide: number | null = null;
      const snapping = magnet && moved;

      if (mode === 'move') {
        let delta = round(Math.max(0, clip.start + dx)) - clip.start;
        if (snapping) {
          const snap = snapDelta(edges, dx, snapPoints(), tolerance);
          if (snap.guide !== null && minStart + snap.delta >= -1e-6) {
            delta = snap.delta;
            guide = snap.guide;
          }
        }
        if (isGroup) {
          delta = Math.max(delta, -minStart);
          const trackDelta = monitorFromY(ev.clientY) - monitorFromY(e.clientY);
          const result = moveClips(timelineRef.current, ids, delta, trackDelta);
          const tracks = members.flatMap((c) => (c.bereich === 'alle' ? [] : [c.bereich]));
          const shift = tracks.length
            ? Math.max(1 - Math.min(...tracks), Math.min(3 - Math.max(...tracks), trackDelta))
            : 0;
          // Bei Kollision liefert moveClips nichts: die Vorschau zeigt trotzdem die gezogene Lage.
          const preview = result
            ? result.clips.filter((c) => ids.includes(c.id))
            : members.map((c) => ({
                ...c,
                start: ms(c.start + delta),
                bereich: c.bereich === 'alle' ? c.bereich : ((c.bereich + shift) as 1 | 2 | 3),
              }));
          const next: DragState = {
            ...cur,
            viewDuration: viewDurationRef.current,
            conflict: !result,
            guide: result ? guide : null,
            group: { clips: preview, delta, trackDelta },
          };
          dragRef.current = next;
          setDrag(next);
          return;
        }
        nextStart = Math.max(0, ms(clip.start + delta));
        if (clip.bereich === 'alle') {
          // Alle-Clips bleiben horizontal gesperrt, ausser Alt wird gezielt gehalten
          nextBereich = ev.altKey ? monitorFromY(ev.clientY) : 'alle';
        } else {
          nextBereich = ev.shiftKey ? 'alle' : monitorFromY(ev.clientY);
        }
      } else if (mode === 'trim-right') {
        const rawDauer = Math.max(MIN_DAUER, clip.dauer + dx);
        nextDauer = round(rawDauer);
        if (snapping && !ev.altKey) {
          let bestDist = Infinity;
          const cycle = videoLoopCycleDuration({ inPunkt: origIn }, asset);
          if (cycle !== null) {
            const loop = round(Math.max(1, Math.round(rawDauer / cycle)) * cycle);
            const dist = Math.abs(rawDauer - loop);
            if (dist <= Math.max(0.25, tolerance) && loop >= MIN_DAUER) {
              nextDauer = loop;
              bestDist = dist;
            }
          }
          const points = snapPoints().filter((p) => p - clip.start >= MIN_DAUER - 1e-6);
          const snap = snapDelta([clip.start + rawDauer], 0, points, tolerance);
          if (snap.guide !== null && Math.abs(snap.delta) < bestDist) {
            nextDauer = ms(snap.guide - clip.start);
            guide = snap.guide;
          }
        }
      } else {
        // Linker Trim verschiebt Start und In-Punkt gemeinsam, Ende bleibt fix
        const minDelta = Math.max(-clip.start, asset?.typ === 'video' ? -origIn : -Infinity);
        const maxInShift =
          asset?.typ === 'video' && typeof asset.dauer === 'number'
            ? Math.max(0, asset.dauer - MIN_DAUER - origIn)
            : Infinity;
        const maxDelta = Math.min(clip.dauer - MIN_DAUER, maxInShift);
        let shift = Math.max(minDelta, Math.min(maxDelta, dx));
        nextStart = round(clip.start + shift);
        if (snapping && !ev.altKey) {
          const points = snapPoints().filter(
            (p) => p - clip.start >= minDelta - 1e-6 && p - clip.start <= maxDelta + 1e-6,
          );
          const snap = snapDelta([clip.start], shift, points, tolerance);
          if (snap.guide !== null) {
            shift = snap.delta;
            nextStart = snap.guide;
            guide = snap.guide;
          }
        }
        nextDauer = ms(end - nextStart);
        if (asset?.typ === 'video') nextIn = ms(origIn + (nextStart - clip.start));
      }

      let candidate: Clip = {
        ...clip,
        start: nextStart,
        dauer: nextDauer,
        inPunkt: asset?.typ === 'video' ? nextIn : undefined,
        bereich: nextBereich,
      };
      const clips = timelineRef.current.clips;
      if (mode === 'move') {
        // moveClips rundet und löst Fließkomma-Rauschen an bündigen Kanten auf.
        const rebased = clips.map((c) => (c.id === clip.id ? { ...c, bereich: nextBereich } : c));
        const result = moveClips({ ...timelineRef.current, clips: rebased }, ids, nextStart - clip.start, 0);
        candidate = result?.clips.find((c) => c.id === clip.id) ?? candidate;
        nextStart = candidate.start;
      } else {
        candidate = nudgeTrim(candidate, clips, mode);
        nextStart = candidate.start;
        nextDauer = candidate.dauer;
        nextIn = candidate.inPunkt ?? nextIn;
      }
      const hasColl = mode === 'move' ? hasConflict(candidate, clips) : applyClipEdit(clips, candidate) === null;
      const next: DragState = {
        clipId: clip.id,
        mode,
        start: nextStart,
        dauer: nextDauer,
        inPunkt: nextIn,
        bereich: nextBereich,
        conflict: hasColl,
        guide: hasColl ? null : guide,
        // Höchststand halten: schrumpft die Ansicht mitten im Ziehen, klemmt der
        // Browser scrollLeft und der Clip springt unter der Maus weg.
        viewDuration: viewDurationRef.current,
        trimIds,
      };
      dragRef.current = next;
      setDrag(next);
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      scroller?.removeEventListener('scroll', onScroll);
      const fin = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!moved) {
        if (ev.type === 'pointercancel') return;
        if (modifier) toggleSelected(clip.id);
        else setSelectedClipId(clip.id);
        return;
      }
      if (!fin) return;
      if (fin.conflict) {
        setConflict(CONFLICT_MESSAGE);
        return;
      }
      if (fin.group) {
        const { delta, trackDelta } = fin.group;
        const before = timelineRef.current;
        const result = moveClips(before, ids, delta, trackDelta);
        if (!result) {
          setConflict(CONFLICT_MESSAGE);
          return;
        }
        const changed = result.clips.some((c, i) => {
          const old = before.clips[i]!;
          return c.start !== old.start || c.bereich !== old.bereich;
        });
        if (!changed) return;
        setConflict(null);
        onClearExternalConflict?.();
        emit(result.clips);
        return;
      }
      const projektion: ClipProjektion | undefined =
        fin.bereich === 'alle'
          ? undefined
          : clip.bereich === 'alle'
            ? (asset ? defaultProjektionForAsset(asset, fin.bereich) : 'wand')
            : clip.projektion;
      updateClip(
        {
          ...clip,
          start: fin.start,
          dauer: fin.dauer,
          inPunkt: asset?.typ === 'video' ? fin.inPunkt : undefined,
          bereich: fin.bereich,
          projektion,
        },
        { einzeln: mode === 'move' },
      );
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    scroller?.addEventListener('scroll', onScroll);
  };

  // --- Global Keyboard Shortcuts ---
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Cmd/Ctrl+Z (mit Shift: Redo) greift überall, außer beim Tippen in Eingabefeldern.
      if (onUndo && onRedo && !readOnly && (e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z')) {
        const active = document.activeElement as HTMLElement | null;
        const typing = Boolean(
          active && (active.isContentEditable || active.matches('input, textarea, select')),
        );
        const dialogOpen = Boolean(
          document.querySelector("[role='dialog'], [role='alertdialog'], [role='menu']"),
        );
        if (!typing && !dialogOpen) {
          e.preventDefault();
          if (e.shiftKey) onRedo();
          else onUndo();
        }
        return;
      }
      if (!readOnly && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === 'a' || e.key === 'A')) {
        const active = document.activeElement as HTMLElement | null;
        const typing = Boolean(active && (active.isContentEditable || active.matches('input, textarea, select')));
        if (!typing && !document.querySelector("[role='dialog'], [role='alertdialog'], [role='menu']")) {
          e.preventDefault();
          setSelectedIds(timelineRef.current.clips.map((c) => c.id));
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.isContentEditable ||
          active.matches("input, textarea, select, [role='combobox'], [role='option'], [role='menuitem']"))
      ) {
        return;
      }
      if (document.querySelector("[role='dialog'], [role='alertdialog'], [role='menu']")) return;

      switch (e.key) {
        case ' ':
          // Auf Bedienelementen gehört die Leertaste dem Element selbst; Clip-Blöcke geben sie an die Wiedergabe weiter.
          if (
            active?.matches('button, a, summary') ||
            (active?.matches("[role='button']") && !active.hasAttribute('data-clip-id'))
          ) {
            break;
          }
          e.preventDefault();
          playback.togglePlay();
          break;
        case 'ArrowLeft':
        case 'ArrowRight': {
          e.preventDefault();
          const delta = (e.shiftKey ? 1 : 0.1) * (e.key === 'ArrowRight' ? 1 : -1);
          playback.pause();
          playback.seek(round(playback.currentTime + delta));
          break;
        }
        case 'Home':
          e.preventDefault();
          playback.seek(0);
          break;
        case 'End':
          e.preventDefault();
          playback.seek(total);
          break;
        case 'Delete':
        case 'Backspace':
          if (!readOnly && selectedIds.length > 0) {
            e.preventDefault();
            removeSelected();
          }
          break;
        case 'a':
        case 'A':
        case '1':
        case '2':
        case '3':
          if (!readOnly) {
            e.preventDefault();
            chooseBereich(e.key === 'a' || e.key === 'A' ? 'alle' : (Number(e.key) as 1 | 2 | 3));
          }
          break;
        case 'Escape':
          setSelectedIds([]);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chooseBereich, onRedo, onUndo, playback, readOnly, removeSelected, selectedIds, setSelectedIds, total]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Zentrale Bühne */}
      <div data-tour="wand" className="flex min-h-0 flex-1 flex-col">
        <WallPreviewCanvas
          bezelPx={bezelPx}
          timeline={timeline}
          assets={assets}
          currentTime={playback.currentTime}
          playing={playback.playing}
          selectedClipId={selectedClipId}
          readOnly={readOnly}
          onDropAssetOnMonitor={readOnly ? undefined : (assetId, bereich) => dropAssetAt(assetId, bereich)}
          onSelectClip={setSelectedClipId}
          onUpdateClip={readOnly ? undefined : updateClip}
        />
      </div>

      {/* Mobil: Zeitleiste erst ab Tablet; Vorlagen liegen in der Seitenleiste */}
      {compactMobile && !readOnly && (
        <p className="border-t border-white/10 bg-[#09090b] px-3 py-2 text-[11px] text-zinc-500 md:hidden">
          Feinbearbeitung der Zeitleiste ab Tablet/Desktop.
        </p>
      )}

      {/* Konflikt & Portrait-Hinweise */}
      {portraitHint && timeline.clips.some((c) => c.id === portraitHint.clipId && c.bereich === portraitHint.monitor) && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#09090b] px-4 py-1.5 text-[12px] text-zinc-300"
          role="status"
        >
          <span>
            Hochformat-Medium wurde automatisch passend auf Monitor {portraitHint.monitor} gelegt.
          </span>
          <button
            type="button"
            onClick={() => {
              const target = timelineRef.current.clips.find((c) => c.id === portraitHint.clipId);
              if (target) updateClip({ ...target, projektion: 'wand' });
              setPortraitHint(null);
            }}
            className={cn(ui.ghost, 'h-8 px-2.5 text-white')}
          >
            Als Wand-Ausschnitt
          </button>
        </div>
      )}
      {isOverRecommended && (
        <div
          data-testid="duration-warning"
          role="alert"
          className="flex items-start gap-2 border-t border-amber-400/40 bg-amber-400/15 px-4 py-2 text-[12px] font-medium text-amber-200"
        >
          <WarningTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span className="text-pretty">{DURATION_WARNING_TEXT}</span>
        </div>
      )}
      {(conflict || externalConflict) && (
        <div
          className="border-t border-red-500/30 bg-red-500/10 px-4 py-1.5 text-[12px] text-red-300"
          role="alert"
          aria-live="assertive"
        >
          {conflict ?? externalConflict}
        </div>
      )}

      {/* Integriertes 3-Zeilen-Timeline-Dock (Sweetsplat-Stil) */}
      <section
        data-tour="timeline"
        className={cn(
          'flex shrink-0 flex-col border-t border-white/10 bg-[#09090b]',
          compactMobile && 'hidden md:flex',
          collapsed ? 'h-[45px]' : 'h-[clamp(256px,26vh,340px)]',
        )}
        aria-label="Zeitleiste"
      >
        {/* Transport-Bar */}
        <div className="@container flex min-h-11 shrink-0 flex-wrap items-center gap-1 px-2 py-1">
          <button
            type="button"
            className={BAR_ICON}
            aria-label="Zum Anfang"
            title="Zum Anfang (Pos1)"
            onClick={() => playback.rewind()}
          >
            <SkipPrev className="size-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-white text-black transition-colors hover:bg-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:opacity-40 cursor-pointer"
            aria-label={playback.playing ? 'Pause' : 'Abspielen'}
            title={playback.playing ? 'Pause (Leertaste)' : 'Abspielen (Leertaste)'}
            disabled={total <= 0}
            onClick={() => playback.togglePlay()}
          >
            {playback.playing ? (
              <PauseSolid className="size-4" aria-hidden="true" />
            ) : (
              <PlaySolid className="size-4" aria-hidden="true" />
            )}
          </button>
          <span className="whitespace-nowrap font-mono text-[12px] tabular-nums text-zinc-200">
            {formatTime(playback.currentTime)}
            <span
              data-testid="timeline-total"
              className={isOverRecommended ? 'font-semibold text-amber-300' : 'text-zinc-500'}
            >
              {' '}
              / {formatTime(effectiveTotal)}
            </span>
          </span>

          {!readOnly && (
            <div
              role="group"
              aria-label="Ziel für Einfügen"
              className="mx-auto flex items-center gap-1 [&_[role=group]]:gap-0.5 [&_[role=group]>button]:min-w-7 [&_[role=group]>button]:px-1.5"
            >
              <span className="whitespace-nowrap text-[12px] text-zinc-400" title="Monitor für Einfügen">
                Ziel:
              </span>
              <BereichPicker value={insertTarget} onChange={setInsertTarget} />
              {onInsert && (
                <button
                  type="button"
                  className={cn(ui.secondary, 'h-8 shrink-0 px-2 text-[12px] sm:h-8 sm:px-2')}
                  title="Angehakte Medien am Abspielkopf einfügen"
                  onClick={() => requestInsert(insertTarget)}
                >
                  Einfügen
                </button>
              )}
            </div>
          )}

          {/* Als Block, damit die Werkzeuge gemeinsam in die zweite Zeile wandern. */}
          <div className="ml-auto flex items-center">
            <button
              type="button"
              className={BAR_ICON}
              aria-label="Herauszoomen"
              title="Herauszoomen"
              disabled={zoom <= MIN_ZOOM}
              onClick={() => setZoom((z) => [...ZOOM_STEPS].reverse().find((step) => step < z - 0.01) ?? MIN_ZOOM)}
            >
              −
            </button>
            <span
              data-testid="timeline-zoom-level"
              className="hidden w-[34px] text-center font-mono text-[11px] tabular-nums text-zinc-400 @min-[780px]:inline-block"
            >
              {String(Number(zoom.toFixed(zoom < MIN_ZOOM ? 2 : 1))).replace('.', ',')}×
            </span>
            <button
              type="button"
              className={BAR_ICON}
              aria-label="Hineinzoomen"
              title="Hineinzoomen (Cmd/Ctrl + Scroll)"
              disabled={zoom >= MAX_ZOOM}
              onClick={() => setZoom((z) => ZOOM_STEPS.find((step) => step > z + 0.01) ?? MAX_ZOOM)}
            >
              +
            </button>
            <button
              type="button"
              className={cn(BAR_ICON, '@min-[780px]:w-auto @min-[780px]:px-2')}
              aria-label="Alles zeigen"
              title="Alles zeigen (ganze Zeitleiste)"
              onClick={() => setZoom(clampZoom(Math.min(1, TIMELINE_BASE_DURATION / viewDuration), MIN_FIT_ZOOM))}
            >
              <Expand className="size-4 @min-[780px]:hidden" aria-hidden="true" />
              <span className="hidden text-[12px] @min-[780px]:inline">Alles zeigen</span>
            </button>
            {!readOnly && (
              <button
                type="button"
                className={cn(BAR_ICON, magnet && 'bg-white/[0.08] text-white')}
                aria-label="Magnetisches Einrasten"
                aria-pressed={magnet}
                title="Magnetisches Einrasten"
                onClick={() => setMagnet((on) => !on)}
              >
                <Magnet className="size-4" aria-hidden="true" />
              </button>
            )}

            {onUndo && onRedo && !readOnly && (
              <>
                <div className="mx-1 h-4 w-px shrink-0 bg-white/10" />
                <button
                  type="button"
                  className={BAR_ICON}
                  aria-label="Rückgängig"
                  title="Rückgängig (Cmd/Ctrl+Z)"
                  disabled={!canUndo}
                  onClick={onUndo}
                >
                  <Undo className="size-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={BAR_ICON}
                  aria-label="Wiederholen"
                  title="Wiederholen (Cmd/Ctrl+Shift+Z)"
                  disabled={!canRedo}
                  onClick={onRedo}
                >
                  <Redo className="size-4" aria-hidden="true" />
                </button>
              </>
            )}

            <PopoverPanel
              triggerLabel="Tastenkürzel anzeigen"
              triggerClassName={BAR_ICON}
              side="top"
              align="end"
              trigger={<span aria-hidden="true">?</span>}
            >
              <dl data-testid="shortcut-help" className="flex flex-col gap-1.5 text-[12px]">
                {SHORTCUTS.map(([key, label]) => (
                  <div key={key} className="flex items-baseline justify-between gap-3">
                    <dt className="shrink-0 font-mono text-[11px] text-zinc-200">{key}</dt>
                    <dd className="text-right text-zinc-400">{label}</dd>
                  </div>
                ))}
              </dl>
            </PopoverPanel>

            <button
              type="button"
              className={BAR_ICON}
              aria-label={collapsed ? 'Timeline ausklappen' : 'Timeline einklappen'}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((c) => !c)}
            >
              {collapsed ? (
                <NavArrowUp className="size-4" aria-hidden="true" />
              ) : (
                <NavArrowDown className="size-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* Scrollbares 3-Monitor-Spann-Raster */}
        {!collapsed && (
          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-x-scroll overflow-y-hidden border-t border-white/10"
          >
            <div
              data-testid="timeline-grid"
              className={cn('relative grid h-full', zoom >= 1 && 'min-w-full')}
              style={{
                width: timelineContentWidth(viewDuration, zoom),
                gridTemplateColumns: `${TIMELINE_LABEL_WIDTH_PX}px 1fr`,
                gridTemplateRows: '30px repeat(3, minmax(0, 1fr))',
              }}
            >
              {/* Kopfzelle über Monitor-Spalte */}
              <div
                className="sticky left-0 z-30 flex items-center justify-between border-b border-r border-white/10 bg-[#09090b] px-2 text-[11px] font-medium text-zinc-400"
                style={{ gridColumn: 1, gridRow: 1 }}
              >
                <span>Monitore</span>
                {!readOnly && onInsert && (
                  <button
                    type="button"
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-white/[0.08] hover:text-white cursor-pointer"
                    aria-label="Clip über alle drei Monitore hinzufügen"
                    title="Ganze Wand (+)"
                    onClick={() => requestInsert('alle')}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {/* Interaktives Lineal (Scrubbing + Alle-Dropzone) */}
              <div
                ref={rulerRef}
                role="slider"
                tabIndex={0}
                aria-label="Abspielposition"
                aria-valuemin={0}
                aria-valuemax={viewDuration}
                aria-valuenow={round(playback.currentTime)}
                aria-valuetext={`${playback.currentTime.toFixed(1)} Sekunden`}
                className={cn(
                  'relative z-10 h-[30px] overflow-hidden cursor-ew-resize select-none border-b border-white/10 bg-[#09090b] outline-none focus-visible:ring-1 focus-visible:ring-white/50',
                  dropTarget === 'alle' && 'bg-white/[0.08]',
                )}
                style={{ gridColumn: 2, gridRow: 1 }}
                onPointerDown={onRulerDown}
                onPointerMove={onRulerMove}
                onPointerUp={onRulerUp}
                onPointerCancel={onRulerUp}
                onKeyDown={onRulerKey}
                onDragOver={(e) => onTargetDragOver(e, 'alle')}
                onDragLeave={() => setDropTarget(null)}
                onDrop={(e) => onTargetDrop(e, 'alle')}
              >
                {ticks.map((t) => {
                  const pct = (t / viewDuration) * 100;
                  const alignClass = pct <= 0.5 ? 'pl-1.5' : pct >= 98 ? '-translate-x-full pr-1.5' : '-translate-x-1/2';
                  return (
                    <div
                      key={t}
                      className="pointer-events-none absolute bottom-0 flex flex-col items-start"
                      style={{ left: `${pct}%` }}
                    >
                      <span className={cn('whitespace-nowrap font-mono text-[11px] text-zinc-400 tabular-nums', alignClass)}>
                        {Number.isInteger(t) ? `${t}s` : `${t.toFixed(1)}s`}
                      </span>
                      <span className="h-2 w-px bg-white/20" />
                    </div>
                  );
                })}
              </div>

              {/* 3 Monitor-Zeilen (Col 1 Labels + Col 2 Lanes) */}
              {MONITORS.map((m, idx) => (
                <div key={m} className="contents">
                  <div
                    className={cn(
                      'sticky left-0 z-30 flex items-center justify-between border-r border-white/10 bg-[#09090b] px-2 text-[12px] font-medium text-zinc-300',
                      idx < 2 && 'border-b border-b-white/[0.06]',
                    )}
                    style={{ gridColumn: 1, gridRow: idx + 2 }}
                  >
                    <span className="truncate font-mono text-[12px] text-zinc-300">{m}</span>
                    {!readOnly && onInsert && (
                      <button
                        type="button"
                        aria-label={`Clip zu „Monitor ${m}“ hinzufügen`}
                        title={`Medium zu Monitor ${m} hinzufügen`}
                        onClick={() => requestInsert(m)}
                        className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.08] hover:text-white cursor-pointer"
                      >
                        <Plus className="size-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  <div
                    data-bereich={String(m)}
                    data-testid={`track-${m}`}
                    onDragOver={(e) => onTargetDragOver(e, m)}
                    onDragLeave={() => setDropTarget(null)}
                    onDrop={(e) => onTargetDrop(e, m)}
                    onPointerDown={startMarquee}
                    onClick={() => {
                      if (marqueeDraggedRef.current) marqueeDraggedRef.current = false;
                      else setSelectedClipId(null);
                    }}
                    className={cn(
                      'relative select-none bg-black/40',
                      idx < 2 && 'border-b border-white/[0.06]',
                      (dropTarget === m || dropTarget === 'alle') && 'bg-white/[0.06]',
                    )}
                    style={{ gridColumn: 2, gridRow: idx + 2 }}
                  />
                </div>
              ))}

              {/* Spanning Clips Overlay (Col 2, Zeilen 1..3) */}
              <div
                ref={tracksColRef}
                className="pointer-events-none relative z-10"
                style={{ gridColumn: 2, gridRow: '2 / 5' }}
              >
                {displayedClips.map((c) => {
                  const asset = assetMap.get(c.assetId);
                  const selected = selectedIds.includes(c.id);
                  const isDraggingThis = drag?.group
                    ? drag.group.clips.some((m) => m.id === c.id)
                    : drag?.clipId === c.id || Boolean(drag?.trimIds?.includes(c.id));
                  const isConflict = isDraggingThis && Boolean(drag?.conflict);
                  const isAll = c.bereich === 'alle';
                  const layout = resolveClipLayout(
                    c,
                    { width: asset?.breite || 1, height: asset?.hoehe || 1 },
                    bezelPx,
                  );
                  const isInvisible = !isAll && layout.visibleRect === null;
                  const topStyle = isAll ? '4px' : `calc(${((c.bereich as number) - 1) * 33.333}% + 4px)`;
                  const heightStyle = isAll ? 'calc(100% - 8px)' : 'calc(33.333% - 8px)';
                  const loopSegments = computeVideoLoopSegments(c, asset);
                  const isLooped = loopSegments.length > 1;
                  const clipLabel = `${asset?.originalName ?? 'Unbekanntes Medium'}, ${
                    isAll ? 'Monitor 1–3' : `Monitor ${c.bereich}`
                  }, ${c.start.toFixed(1)}–${(c.start + c.dauer).toFixed(1)} s${
                    isLooped ? `, ${loopSegments.length} Wiederholungen` : ''
                  }`;
                  const scopeIcon = isAll ? (
                    <ViewColumns3 className="size-3 shrink-0 text-zinc-400" aria-hidden="true" />
                  ) : layout.effectiveProjektion === 'wand' ? (
                    <Crop className="size-3 shrink-0 text-zinc-400" aria-hidden="true" />
                  ) : null;

                  return (
                    <div
                      key={c.id}
                      role="button"
                      tabIndex={0}
                      data-clip-id={c.id}
                      data-bereich={String(c.bereich)}
                      data-loop-count={isLooped ? String(loopSegments.length) : undefined}
                      aria-label={clipLabel}
                      aria-pressed={selected}
                      style={{
                        left: `${(c.start / viewDuration) * 100}%`,
                        width: `${(c.dauer / viewDuration) * 100}%`,
                        top: topStyle,
                        height: heightStyle,
                      }}
                      title={`${asset?.originalName ?? 'Unbekanntes Medium'} · ${c.start.toFixed(1)} s – ${(c.start + c.dauer).toFixed(1)} s${isLooped ? ` (${loopSegments.length} Wiederholungen)` : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        // Zeiger-Klicks wertet pointerup aus (außer nur lesend); detail 0 = Tastatur bzw. Hilfstechnik.
                        if (e.detail !== 0 && !readOnly) return;
                        if (e.shiftKey || e.metaKey || e.ctrlKey) toggleSelected(c.id);
                        else setSelectedClipId(c.id);
                      }}
                      // macOS: Ctrl-Klick soll auswählen statt das Kontextmenü zu öffnen.
                      onContextMenu={(e) => {
                        if (e.ctrlKey) e.preventDefault();
                      }}
                      onKeyDown={(e) => {
                        const modified = e.shiftKey || e.metaKey || e.ctrlKey;
                        // Die nackte Leertaste steuert die Wiedergabe (globaler Handler).
                        if (e.key === 'Enter' || (e.key === ' ' && modified)) {
                          e.preventDefault();
                          e.stopPropagation();
                          if (e.shiftKey || e.metaKey || e.ctrlKey) toggleSelected(c.id);
                          else setSelectedClipId(c.id);
                        }
                      }}
                      onPointerDown={(e) => {
                        const rawClip = timeline.clips.find((x) => x.id === c.id) ?? c;
                        startPointerEdit(e, rawClip, 'move');
                      }}
                      className={cn(
                        'group pointer-events-auto absolute min-w-[20px] cursor-grab select-none overflow-hidden rounded-[4px] active:cursor-grabbing outline-none focus-visible:ring-2 focus-visible:ring-white/40',
                        !isLooped &&
                          cn(
                            'flex flex-col border bg-black transition-colors',
                            isConflict
                              ? 'border-dashed border-red-400'
                              : selected
                                ? 'border-white ring-1 ring-white/40'
                                : 'border-white/15 hover:border-white/30',
                          ),
                      )}
                    >
                      {isLooped ? (
                        <div className="absolute inset-x-0 top-0 bottom-[20px] bg-black">
                          <ClipFilmstripFill asset={asset} clip={c} />
                        </div>
                      ) : (
                        <div className="relative min-h-0 flex-1 overflow-hidden bg-black">
                          <ClipFilmstripFill asset={asset} clip={c} />
                        </div>
                      )}

                      {!readOnly && (
                        <span
                          className="absolute inset-y-0 left-0 z-10 w-2.5 max-w-[30%] cursor-ew-resize bg-transparent group-hover:bg-white/25"
                          aria-hidden="true"
                          onPointerDown={(e) => {
                            const rawClip = timeline.clips.find((x) => x.id === c.id) ?? c;
                            startPointerEdit(e, rawClip, 'trim-left');
                          }}
                        />
                      )}

                      {isLooped ? (
                        <div className="relative flex h-full items-stretch gap-[2px]">
                          {loopSegments.map((seg) => (
                            <div
                              key={seg.index}
                              data-testid="clip-loop-segment"
                              data-loop-index={String(seg.index)}
                              data-is-loop={seg.isLoop ? 'true' : 'false'}
                              style={{ width: `${(seg.durationSec / c.dauer) * 100}%` }}
                              className={cn(
                                'relative flex min-w-0 flex-col justify-end overflow-hidden rounded-[4px] border transition-colors',
                                seg.isLoop && 'border-dashed',
                                isConflict
                                  ? 'border-dashed border-red-400'
                                  : selected
                                    ? seg.isLoop
                                      ? 'border-white/75'
                                      : 'border-white ring-1 ring-white/40'
                                    : seg.isLoop
                                      ? 'border-white/20 group-hover:border-white/35'
                                      : 'border-white/15 group-hover:border-white/30',
                              )}
                            >
                              <ClipLabelBar
                                icon={
                                  seg.isLoop ? (
                                    <Repeat className="size-3 shrink-0 text-zinc-400" aria-hidden="true" />
                                  ) : (
                                    scopeIcon
                                  )
                                }
                                name={asset?.originalName ?? 'Unbekanntes Medium'}
                                meta={seg.isLoop ? `×${seg.index + 1}` : `${seg.durationSec.toFixed(1)}s`}
                                loop={seg.isLoop}
                                selected={selected}
                                conflict={isConflict}
                                invisible={!seg.isLoop && isInvisible}
                              />
                            </div>
                          ))}
                        </div>
                      ) : (
                        <ClipLabelBar
                          icon={scopeIcon}
                          name={asset?.originalName ?? 'Unbekanntes Medium'}
                          meta={`${c.dauer.toFixed(1)}s`}
                          selected={selected}
                          conflict={isConflict}
                          invisible={isInvisible}
                        />
                      )}

                      {!readOnly && (
                        <span
                          className="trim absolute inset-y-0 right-0 z-10 w-2.5 max-w-[30%] cursor-ew-resize bg-white/10 opacity-60 transition-opacity group-hover:bg-white/35 group-hover:opacity-100"
                          title="Ziehen zum Kürzen oder Wiederholen (Alt: ohne Einrasten)"
                          aria-hidden="true"
                          onPointerDown={(e) => {
                            const rawClip = timeline.clips.find((x) => x.id === c.id) ?? c;
                            startPointerEdit(e, rawClip, 'trim-right');
                          }}
                        />
                      )}
                    </div>
                  );
                })}
                {marquee && (
                  <div
                    data-testid="timeline-marquee"
                    className="pointer-events-none absolute z-20 border border-sky-400 bg-sky-400/15"
                    style={{
                      left: `${(marquee.from / viewDuration) * 100}%`,
                      width: `${((marquee.to - marquee.from) / viewDuration) * 100}%`,
                      top: `${marquee.top * 100}%`,
                      height: `${(marquee.bottom - marquee.top) * 100}%`,
                    }}
                    aria-hidden="true"
                  />
                )}
              </div>

              {/* 1-Minuten-Grenze, sobald der Beitrag länger als 60 s ist */}
              {effectiveTotal > TIMELINE_BASE_DURATION && (
                <div
                  className="pointer-events-none relative z-[15]"
                  style={{ gridColumn: 2, gridRow: '1 / 5' }}
                >
                  <div
                    data-testid="timeline-one-minute-marker"
                    className="absolute inset-y-0 w-0 border-l-2 border-dashed border-amber-400/80"
                    style={{ left: `${(TIMELINE_BASE_DURATION / viewDuration) * 100}%` }}
                    title="1 Minute"
                    aria-hidden="true"
                  />
                </div>
              )}

              {drag && drag.guide !== null && (
                <div
                  className="pointer-events-none relative z-[15]"
                  style={{ gridColumn: 2, gridRow: '1 / 5' }}
                >
                  <div
                    data-testid="timeline-snap-guide"
                    className="absolute inset-y-0 w-px bg-sky-400"
                    style={{ left: `${(drag.guide / viewDuration) * 100}%` }}
                    aria-hidden="true"
                  />
                </div>
              )}

              {/* Einheitlicher vertikaler Playhead über Lineal + alle 3 Zeilen */}
              <div
                className="pointer-events-none relative z-20"
                style={{ gridColumn: 2, gridRow: '1 / 5' }}
              >
                <div
                  data-testid="timeline-playhead"
                  className={cn(
                    'playhead absolute inset-y-0 w-[2px] bg-white',
                    playheadPercent > 0 && '-translate-x-1/2',
                  )}
                  style={{ left: `${playheadPercent}%` }}
                  aria-hidden="true"
                >
                  <span
                    className={cn(
                      'absolute top-0 block h-2.5 w-2.5 rounded-b-[2px] bg-white',
                      playheadPercent > 0 ? '-left-[4px]' : 'left-0',
                    )}
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Fallback-Inspector unter dem Dock, falls TimelineEditor standalone eingebettet ist */}
      {!renderInspectorExternally && !readOnly && selectedIds.length > 0 && (
        <div className="bg-[#09090b]">
          {selectedIds.length > 1 && (
            <div className="border-t border-white/10">
              <MultiClipInspector
                count={selectedIds.length}
                onRemove={removeSelected}
                gruppenDauer={syncGroup?.[0]?.dauer}
                onSetGruppenDauer={syncGroup ? (dauer) => updateClip({ ...syncGroup[0]!, dauer }) : undefined}
                bereich={selectedBereiche.size === 1 ? [...selectedBereiche][0]! : null}
                onSetBereich={chooseBereich}
              />
            </div>
          )}
          {selectedClip && (
            <div className="border-t border-white/10">
              <ClipInspector
                clip={selectedClip}
                asset={assetMap.get(selectedClip.assetId)}
                bezelPx={bezelPx}
                readOnly={readOnly}
                istSynchron={lengthEditClipIds(timeline.clips, selectedClip).length === 3}
                onUpdate={updateClip}
                onRemove={removeSelected}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
});
