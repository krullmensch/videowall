import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Asset, ClipBereich } from '@videowand/shared';
import type { TimelineEditorHandle } from '../components/TimelineEditor';
import {
  arrangeOnMonitors,
  convertToFullWall,
  insertAssets,
  insertThreeMonitors,
  type PlacementResult,
} from '../lib/timelineOps';
import type { StudioController } from './useStudioController';

export interface MediaPrompt {
  message: string;
  /** Neu je Auslösung, damit derselbe Hinweis erneut hervorgehoben wird. */
  nonce: number;
}

/** Einfügen und Vorlagen auf dem Desktop: nur Ausgewähltes oder Angehaktes, sonst Hinweis an der Medien-Leiste. */
export function useDesktopTimelineActions(
  controller: StudioController,
  editorRef: RefObject<TimelineEditorHandle | null>,
) {
  const { assets, selectedAssetIds } = controller;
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

  return { insertChecked, applyFullWall, applyThreeMonitors, mediaPrompt, requireChecked };
}
