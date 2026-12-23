import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Asset, ClipBereich } from '@videowand/shared';
import type { TimelineEditorHandle } from '../components/TimelineEditor';
import { showToast } from '../components/ui/Toaster';
import {
  arrangeOnMonitors,
  collapseSyncGroup,
  convertToFullWall,
  insertAssets,
  insertThreeMonitors,
  smartPlaceAssets,
  type PlacementResult,
} from '../lib/timelineOps';
import type { StudioController } from './useStudioController';

export interface MediaPrompt {
  message: string;
  /** Neu je Auslösung, damit derselbe Hinweis erneut hervorgehoben wird. */
  nonce: number;
}

/** Einfügen und Vorlagen auf dem Desktop: Ausgewähltes oder Angehaktes, bei eindeutiger Wahl alle Medien, sonst Hinweis. */
export function useDesktopTimelineActions(
  controller: StudioController,
  editorRef: RefObject<TimelineEditorHandle | null>,
  /** `paused`: Tutorial oder nur lesend – später ausgelöste Toast-Aktionen ändern dann nichts. */
  options?: { paused?: boolean },
) {
  const pausedRef = useRef(false);
  pausedRef.current = options?.paused ?? false;
  const { assets, selectedAssetIds } = controller;
  /** Für später ausgelöste Toast-Aktionen: immer der aktuelle Stand. */
  const controllerRef = useRef(controller);
  controllerRef.current = controller;
  const [mediaPrompt, setMediaPrompt] = useState<MediaPrompt | null>(null);
  const nonceRef = useRef(0);
  /** Stand beim Auslösen: kommt ein Haken oder Upload dazu, ist der Hinweis erledigt. */
  const baselineRef = useRef({ checked: 0, assets: 0 });

  useEffect(() => {
    const base = baselineRef.current;
    if (selectedAssetIds.length > base.checked || assets.length > base.assets) setMediaPrompt(null);
    // Abgehakt oder gelöscht: neuer Vergleichsstand.
    baselineRef.current = { checked: selectedAssetIds.length, assets: assets.length };
  }, [assets.length, selectedAssetIds.length]);

  /** Angehakte Medien in Reihenfolge des Anhakens; null = Hinweis ausgelöst. */
  const requireChecked = useCallback(
    (count: 1 | 3): Asset[] | null => {
      const checked = selectedAssetIds.flatMap((id) => assets.find((a) => a.id === id) ?? []);
      if (checked.length >= count) return checked;
      // Ohne Haken ist die Wahl eindeutig, wenn genau so viele Medien da sind wie gebraucht.
      if (checked.length === 0 && assets.length === count) return [...assets];
      const message =
        assets.length === 0
          ? 'Lade zuerst ein Medium hoch.'
          : count === 3
            ? 'Hake drei Medien an.'
            : 'Hake zuerst ein Medium an.';
      nonceRef.current += 1;
      setMediaPrompt({ message, nonce: nonceRef.current });
      return null;
    },
    [assets, selectedAssetIds],
  );

  /** Ein Undo-Schritt, danach Auswahl und Abspielkopf auf den betroffenen Clips. */
  const apply = (result: PlacementResult) => {
    if (result.clipIds.length === 0) return;
    controller.setInspectorConflict(null);
    // Schon passend: kein leerer Undo-Schritt.
    if (JSON.stringify(result.timeline) !== JSON.stringify(controller.timeline)) {
      controller.setTimeline(result.timeline);
    }
    controller.setSelectedClipIds(result.clipIds);
    editorRef.current?.revealTime(result.start);
  };

  const playheadTime = () => editorRef.current?.getTime() ?? 0;

  const selectedClipsInTimeline = () =>
    controller.selectedClipIds.filter((id) => controller.timeline.clips.some((c) => c.id === id));

  const insertChecked = (bereich: ClipBereich) => {
    const checked = requireChecked(1);
    if (checked) apply(insertAssets(controller.timeline, checked, bereich, playheadTime()));
  };

  /** Nimmt ein automatisches 1·2·3 bis auf Monitor 1 zurück. */
  const keepOnlyMonitor1 = (clipId: string) => {
    if (pausedRef.current) return;
    const current = controllerRef.current;
    if (!current.timeline.clips.some((c) => c.id === clipId)) return;
    current.setTimeline(collapseSyncGroup(current.timeline, clipId));
    current.setSelectedClipIds([clipId]);
  };

  /** „Auf Wand legen“ an einem Medium: Platz richtet sich nach dem Format. */
  const quickInsert = (asset: Asset) => {
    setMediaPrompt(null);
    const at = playheadTime();
    const result = smartPlaceAssets(controller.timeline, [asset], at);
    const starts = result.timeline.clips.filter((c) => result.placedClipIds.includes(c.id)).map((c) => c.start);
    apply({
      timeline: result.timeline,
      clipIds: result.placedClipIds,
      start: starts.length > 0 ? Math.min(...starts) : at,
    });
    const first = result.placedClipIds[0];
    if (result.chosenTarget !== 'sync' || !first) return;
    showToast({
      id: 'desktop-auto-sync',
      title: 'Hochformat synchron auf allen 3 Monitoren platziert',
      durationMs: 9000,
      actions: [{ label: 'Nur Monitor 1', onClick: () => keepOnlyMonitor1(first) }],
    });
  };

  /** „Querformat über alle drei verteilen“: Auswahl umwandeln, sonst Angehaktes einfügen. */
  const applyFullWall = () => {
    const ids = selectedClipsInTimeline();
    if (ids.length > 0) apply(convertToFullWall(controller.timeline, ids));
    else insertChecked('alle');
  };

  /** „Drei Hochformate nebeneinander“: genau drei ausgewählte umordnen, sonst drei angehakte einfügen. */
  const applyThreeMonitors = () => {
    const ids = selectedClipsInTimeline();
    if (ids.length === 3) {
      apply(arrangeOnMonitors(controller.timeline, ids as [string, string, string]));
      return;
    }
    const checked = requireChecked(3);
    if (!checked) return;
    const three = checked.slice(0, 3) as [Asset, Asset, Asset];
    apply(insertThreeMonitors(controller.timeline, three, playheadTime()));
  };

  return { insertChecked, quickInsert, applyFullWall, applyThreeMonitors, mediaPrompt, requireChecked };
}
