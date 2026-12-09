import { useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  clipsOverlap,
  computeTimelineDuration,
  createFullWallClip,
  createThreeMonitorClips,
  defaultAssetDuration,
  domainsCollide,
  type Asset,
  type Clip,
  type ClipBereich,
  type Timeline,
} from '@videowand/shared';
import { WallPreviewCanvas } from './WallPreviewCanvas';

export interface TimelineEditorProps {
  timeline: Timeline;
  assets: Asset[];
  bezelPx: number;
  readOnly?: boolean;
  selectedAssetIds?: string[];
  onChange?: (next: Timeline) => void;
}

const CONFLICT_MESSAGE =
  'Konflikt: Clips dürfen sich auf demselben Bereich oder mit „Ganze Wand“ nicht überschneiden.';
const MIN_DAUER = 0.1;

const TRACKS: { bereich: ClipBereich; label: string }[] = [
  { bereich: 'alle', label: 'Ganze Wand' },
  { bereich: 1, label: 'Monitor 1' },
  { bereich: 2, label: 'Monitor 2' },
  { bereich: 3, label: 'Monitor 3' },
];

const round = (n: number) => Math.round(n * 100) / 100;

function parseBereich(value: string | null | undefined): ClipBereich | null {
  if (value === 'alle') return 'alle';
  if (value === '1') return 1;
  if (value === '2') return 2;
  if (value === '3') return 3;
  return null;
}

interface DragState {
  clipId: string;
  mode: 'move' | 'trim';
  start: number;
  dauer: number;
  bereich: ClipBereich;
}

let idCounter = 0;
function newClipId(): string {
  idCounter += 1;
  return `clip-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function TimelineEditor({
  timeline,
  assets,
  bezelPx,
  readOnly = false,
  selectedAssetIds = [],
  onChange,
}: TimelineEditorProps) {
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [dropTarget, setDropTarget] = useState<ClipBereich | null>(null);

  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const dragRef = useRef<DragState | null>(null);

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const total = computeTimelineDuration(timeline);
  const viewDuration = Math.max(30, total + 10);
  const playheadPercent = Math.min(100, Math.max(0, (currentTime / viewDuration) * 100));

  const selectedClip = timeline.clips.find((c) => c.id === selectedClipId) ?? null;

  useEffect(() => {
    if (selectedClipId && !timeline.clips.some((c) => c.id === selectedClipId)) {
      setSelectedClipId(null);
    }
  }, [timeline, selectedClipId]);

  const hasConflict = (candidate: Clip, clips: Clip[]) =>
    clips.some((c) => c.id !== candidate.id && clipsOverlap(candidate, c));

  const maxDauerFor = (clip: Pick<Clip, 'assetId' | 'inPunkt'>): number => {
    const asset = assetMap.get(clip.assetId);
    if (asset?.typ === 'video' && typeof asset.dauer === 'number') {
      return Math.max(MIN_DAUER, asset.dauer - (clip.inPunkt ?? 0));
    }
    return Infinity;
  };

  const emit = (clips: Clip[]) => onChangeRef.current?.({ ...timelineRef.current, clips });

  /** Ersetzt einen Clip; lehnt bei Überschneidung ab. */
  const updateClip = (next: Clip): boolean => {
    const clips = timelineRef.current.clips;
    if (hasConflict(next, clips)) {
      setConflict(CONFLICT_MESSAGE);
      return false;
    }
    setConflict(null);
    emit(clips.map((c) => (c.id === next.id ? next : c)));
    return true;
  };

  const earliestFreeStart = (bereich: ClipBereich, dauer: number): number => {
    let start = 0;
    const relevant = timelineRef.current.clips
      .filter((c) => domainsCollide(c.bereich, bereich))
      .sort((a, b) => a.start - b.start);
    for (const c of relevant) {
      if (clipsOverlap({ bereich, start, dauer }, c)) start = c.start + c.dauer;
    }
    return round(start);
  };

  const makeClip = (asset: Asset, bereich: ClipBereich, start: number): Clip => ({
    id: newClipId(),
    assetId: asset.id,
    bereich,
    start: round(Math.max(0, start)),
    dauer: defaultAssetDuration(asset),
    inPunkt: asset.typ === 'video' ? 0 : undefined,
    einpassung: 'füllen',
    versatz: { x: 0, y: 0 },
  });

  const addClip = (clip: Clip): boolean => {
    if (hasConflict(clip, timelineRef.current.clips)) {
      setConflict(CONFLICT_MESSAGE);
      return false;
    }
    setConflict(null);
    setHint(null);
    emit([...timelineRef.current.clips, clip]);
    setSelectedClipId(clip.id);
    return true;
  };

  // --- Schnellaktionen ---
  const insertStartFor = (candidates: Clip[]): number =>
    candidates.some((cand) =>
      timelineRef.current.clips.some((c) => clipsOverlap(cand, c)),
    )
      ? computeTimelineDuration(timelineRef.current)
      : 0;

  const pickSelected = (): Asset[] => {
    const sel = selectedAssetIds
      .map((id) => assetMap.get(id))
      .filter((a): a is Asset => Boolean(a));
    return sel;
  };

  const quickFullWall = () => {
    const sel = pickSelected();
    const asset = sel[0] ?? assets[0];
    if (!asset) {
      setHint('Bitte zuerst ein Bild oder Video hochladen.');
      return;
    }
    const probe = createFullWallClip(asset, 0);
    const start = insertStartFor([probe]);
    const clip = start === 0 ? probe : createFullWallClip(asset, start);
    setHint(null);
    setConflict(null);
    emit([...timelineRef.current.clips, clip]);
    setSelectedClipId(clip.id);
  };

  const quickThree = () => {
    const sel = pickSelected();
    let three: Asset[] | null = null;
    if (sel.length >= 3) three = sel.slice(0, 3);
    else if (assets.length >= 3) three = assets.slice(0, 3);
    if (!three) {
      setHint('Für drei Hochformate werden mindestens drei Medien benötigt.');
      return;
    }
    const tuple = three as [Asset, Asset, Asset];
    const probe = createThreeMonitorClips(tuple, 0);
    const start = insertStartFor(probe);
    const clips = start === 0 ? probe : createThreeMonitorClips(tuple, start);
    setHint(null);
    setConflict(null);
    emit([...timelineRef.current.clips, ...clips]);
    setSelectedClipId(clips[0].id);
  };

  const addViaButton = (bereich: ClipBereich) => {
    const asset = pickSelected()[0] ?? assets[0];
    if (!asset) {
      setHint('Bitte zuerst ein Bild oder Video hochladen.');
      return;
    }
    const dauer = defaultAssetDuration(asset);
    addClip(makeClip(asset, bereich, earliestFreeStart(bereich, dauer)));
  };

  // --- Drag & Drop aus der Medienbibliothek ---
  const onLaneDragOver = (e: DragEvent, bereich: ClipBereich) => {
    if (readOnly) return;
    e.preventDefault();
    setDropTarget(bereich);
  };

  const onLaneDrop = (e: DragEvent<HTMLDivElement>, bereich: ClipBereich) => {
    if (readOnly) return;
    e.preventDefault();
    setDropTarget(null);
    const assetId = e.dataTransfer.getData('application/x-videowand-asset');
    const asset = assetMap.get(assetId);
    if (!asset) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;
    const t = Math.max(0, ratio * viewDuration);
    addClip(makeClip(asset, bereich, t));
  };

  // --- Clips ziehen / kürzen ---
  const startPointerEdit = (
    e: ReactPointerEvent,
    clip: Clip,
    mode: 'move' | 'trim',
    laneEl: HTMLElement | null,
  ) => {
    if (readOnly) return;
    e.stopPropagation();
    setSelectedClipId(clip.id);
    const laneWidth = laneEl?.getBoundingClientRect().width ?? 0;
    if (laneWidth <= 0) return;
    const secPerPx = viewDuration / laneWidth;
    const startX = e.clientX;
    const initial: DragState = {
      clipId: clip.id,
      mode,
      start: clip.start,
      dauer: clip.dauer,
      bereich: clip.bereich,
    };
    dragRef.current = initial;
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) * secPerPx;
      const cur = dragRef.current;
      if (!cur) return;
      if (Math.abs(ev.clientX - startX) > 2) moved = true;
      let next: DragState;
      if (mode === 'move') {
        let bereich = cur.bereich;
        const el =
          typeof document.elementFromPoint === 'function'
            ? document.elementFromPoint(ev.clientX, ev.clientY)
            : null;
        const lane = el?.closest?.('[data-bereich]') as HTMLElement | null;
        const parsed = parseBereich(lane?.dataset.bereich);
        if (parsed !== null) bereich = parsed;
        next = { ...cur, bereich, start: round(Math.max(0, clip.start + dx)) };
      } else {
        const max = maxDauerFor(clip);
        next = { ...cur, dauer: round(Math.min(max, Math.max(MIN_DAUER, clip.dauer + dx))) };
      }
      dragRef.current = next;
      setDrag(next);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      const fin = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!fin || !moved) return;
      updateClip({ ...clip, start: fin.start, dauer: fin.dauer, bereich: fin.bereich });
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // --- Inspector ---
  const numberEdit = (field: 'start' | 'dauer' | 'inPunkt', raw: string) => {
    if (!selectedClip) return;
    const value = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(value)) return;
    const next: Clip = { ...selectedClip };
    if (field === 'start') {
      if (value < 0) return;
      next.start = round(value);
    } else if (field === 'dauer') {
      if (value < MIN_DAUER) return;
      next.dauer = round(Math.min(value, maxDauerFor(selectedClip)));
    } else {
      const asset = assetMap.get(selectedClip.assetId);
      const maxIn = asset?.typ === 'video' && asset.dauer ? Math.max(0, asset.dauer - selectedClip.dauer) : Infinity;
      if (value < 0 || value > maxIn) return;
      next.inPunkt = round(value);
    }
    updateClip(next);
  };

  const removeSelected = () => {
    if (!selectedClip) return;
    setConflict(null);
    emit(timelineRef.current.clips.filter((c) => c.id !== selectedClip.id));
    setSelectedClipId(null);
  };

  const selectedAsset = selectedClip ? assetMap.get(selectedClip.assetId) : undefined;

  return (
    <div className="editor">
      <WallPreviewCanvas
        bezelPx={bezelPx}
        timeline={timeline}
        assets={assets}
        currentTime={currentTime}
        playing={playing}
        onTimeChange={setCurrentTime}
        onTogglePlay={() => setPlaying((p) => !p)}
      />

      {!readOnly && (
        <div className="quick-actions">
          <button type="button" onClick={quickFullWall}>
            Querformat über alle drei verteilen
          </button>
          <button type="button" onClick={quickThree}>
            Drei Hochformate nebeneinander
          </button>
        </div>
      )}

      {hint && (
        <div className="banner hint" role="status">
          {hint}
        </div>
      )}
      {conflict && (
        <div className="banner error" role="alert">
          {conflict}
        </div>
      )}

      <div className="tracks" aria-label="Zeitleiste">
        {TRACKS.map(({ bereich, label }) => (
          <div className="track" key={String(bereich)}>
            <div className="track-label">
              <span>{label}</span>
              {!readOnly && (
                <button
                  type="button"
                  aria-label={`Clip zu „${label}“ hinzufügen`}
                  title="Medium hinzufügen"
                  onClick={() => addViaButton(bereich)}
                >
                  +
                </button>
              )}
            </div>
            <div
              className={`track-lane${dropTarget === bereich ? ' drop' : ''}`}
              data-bereich={String(bereich)}
              data-testid={`track-${bereich}`}
              onDragOver={(e) => onLaneDragOver(e, bereich)}
              onDragLeave={() => setDropTarget(null)}
              onDrop={(e) => onLaneDrop(e, bereich)}
            >
              <div
                className="playhead"
                style={{ left: `${playheadPercent}%` }}
                aria-hidden="true"
              />
              {timeline.clips
                .map((c) =>
                  drag && drag.clipId === c.id
                    ? { ...c, start: drag.start, dauer: drag.dauer, bereich: drag.bereich }
                    : c,
                )
                .filter((c) => c.bereich === bereich)
                .map((c) => {
                  const asset = assetMap.get(c.assetId);
                  const selected = c.id === selectedClipId;
                  return (
                    <div
                      key={c.id}
                      role="button"
                      tabIndex={0}
                      className={`clip${selected ? ' selected' : ''}`}
                      style={{
                        left: `${(c.start / viewDuration) * 100}%`,
                        width: `${(c.dauer / viewDuration) * 100}%`,
                      }}
                      title={`${asset?.originalName ?? 'Unbekanntes Medium'} · ${c.start.toFixed(1)} s – ${(c.start + c.dauer).toFixed(1)} s`}
                      onClick={() => setSelectedClipId(c.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') setSelectedClipId(c.id);
                      }}
                      onPointerDown={(e) =>
                        startPointerEdit(
                          e,
                          timeline.clips.find((x) => x.id === c.id) ?? c,
                          'move',
                          e.currentTarget.parentElement,
                        )
                      }
                    >
                      {asset?.originalName ?? 'Unbekanntes Medium'}
                      {!readOnly && (
                        <span
                          className="trim"
                          aria-hidden="true"
                          onPointerDown={(e) =>
                            startPointerEdit(
                              e,
                              timeline.clips.find((x) => x.id === c.id) ?? c,
                              'trim',
                              e.currentTarget.parentElement?.parentElement ?? null,
                            )
                          }
                        />
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        ))}
      </div>

      {!readOnly && selectedClip && (
        <section className="card" aria-label="Clip-Einstellungen">
          <h3>Clip-Einstellungen: {selectedAsset?.originalName ?? 'Unbekanntes Medium'}</h3>
          <div className="inspector">
            <label>
              Bereich
              <select
                value={String(selectedClip.bereich)}
                onChange={(e) => {
                  const b = parseBereich(e.target.value);
                  if (b !== null) updateClip({ ...selectedClip, bereich: b });
                }}
              >
                <option value="alle">Alle drei (ganze Wand)</option>
                <option value="1">Nur Monitor 1</option>
                <option value="2">Nur Monitor 2</option>
                <option value="3">Nur Monitor 3</option>
              </select>
            </label>
            <label>
              Startzeit (Sekunden)
              <input
                type="number"
                min={0}
                step={0.1}
                value={selectedClip.start}
                onChange={(e) => numberEdit('start', e.target.value)}
              />
            </label>
            <label>
              Dauer (Sekunden)
              <input
                type="number"
                min={MIN_DAUER}
                step={0.1}
                value={selectedClip.dauer}
                onChange={(e) => numberEdit('dauer', e.target.value)}
              />
            </label>
            {selectedAsset?.typ === 'video' && (
              <label>
                In-Punkt (Sekunden)
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={selectedClip.inPunkt ?? 0}
                  onChange={(e) => numberEdit('inPunkt', e.target.value)}
                />
              </label>
            )}
            <label>
              Einpassung
              <select
                value={selectedClip.einpassung}
                onChange={(e) =>
                  updateClip({
                    ...selectedClip,
                    einpassung: e.target.value === 'einpassen' ? 'einpassen' : 'füllen',
                  })
                }
              >
                <option value="füllen">füllen (zuschneiden)</option>
                <option value="einpassen">einpassen (mit Rändern)</option>
              </select>
            </label>
            <label>
              Versatz X
              <input
                type="range"
                min={-1}
                max={1}
                step={0.05}
                disabled={selectedClip.einpassung !== 'füllen'}
                value={selectedClip.versatz?.x ?? 0}
                onChange={(e) =>
                  updateClip({
                    ...selectedClip,
                    versatz: { x: Number(e.target.value), y: selectedClip.versatz?.y ?? 0 },
                  })
                }
              />
            </label>
            <label>
              Versatz Y
              <input
                type="range"
                min={-1}
                max={1}
                step={0.05}
                disabled={selectedClip.einpassung !== 'füllen'}
                value={selectedClip.versatz?.y ?? 0}
                onChange={(e) =>
                  updateClip({
                    ...selectedClip,
                    versatz: { x: selectedClip.versatz?.x ?? 0, y: Number(e.target.value) },
                  })
                }
              />
            </label>
            <button type="button" className="danger" onClick={removeSelected}>
              Clip entfernen
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
