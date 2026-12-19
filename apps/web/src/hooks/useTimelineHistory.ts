import { useCallback, useEffect, useRef, useState } from 'react';

/** Maximale Anzahl an zurückgehenden Timeline-Zuständen. */
export const TIMELINE_HISTORY_LIMIT = 50;
/** Folgende Edit innerhalb dieses Fensters (ms) wird mit dem vorherigen zu einem Eintrag zusammengeführt. */
export const TIMELINE_HISTORY_COALESCE_MS = 400;

export type SetTimelineValue<T> = (update: T | ((prev: T) => T)) => void;

export interface TimelineHistory {
  /** Liefert true, wenn tatsächlich ein Zustand wiederhergestellt wurde. */
  undo(): boolean;
  /** Liefert true, wenn tatsächlich ein Zustand wiederhergestellt wurde. */
  redo(): boolean;
  canUndo: boolean;
  canRedo: boolean;
  /**
   * Ruft auf, bevor ein nutzerseitiger Timeline-Set die aktuelle Timeline als
   * Zustand speichert (zusammengeführte Edits innerhalb von
   * TIMELINE_HISTORY_COALESCE_MS landen in einem Eintrag).
   */
  record(): void;
  /** Leert past + future (Hydration, Server-Refresh, Prune, Reset). */
  clear(): void;
}

/**
 * Undo/redo-Stack für eine Timeline, die in `value` (zustandsbehaftet außerhalb
 * dieses Hooks) liegt. `setCurrent` setzt die Timeline zurück — der aufrufende
 * Code markiert dabei selbst den Entwurf als geändert (z. B. `markDirty()`).
 *
 * `record()` wird von der nutzerseitigen Set-Funktion vor jedem Set aufgerufen;
 * systemseitige Sets (Hydration, Prune, Server-Refresh, Reset) rufen stattdessen
 * `clear()` auf.
 */
export function useTimelineHistory<T extends object>(
  value: T,
  setCurrent: SetTimelineValue<T>,
): TimelineHistory {
  const pastRef = useRef<T[]>([]);
  const futureRef = useRef<T[]>([]);
  const lastPushAtRef = useRef<number | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const [historyVersion, setHistoryVersion] = useState(0);

  const commit = useCallback(() => {
    setHistoryVersion((v) => v + 1);
  }, []);

  const record = useCallback(() => {
    const prev = valueRef.current;
    // Eine neue Bearbeitung (auch nach einem Undo) macht Redo unmöglich.
    if (futureRef.current.length > 0) futureRef.current = [];
    const now = Date.now();
    // Gleitendes Fenster: jeder Aufruf wird mit dem vorherigen verglichen, nicht mit dem Push.
    const push = lastPushAtRef.current === null || now - lastPushAtRef.current > TIMELINE_HISTORY_COALESCE_MS;
    lastPushAtRef.current = now;
    if (!push) return; // Zusammenführen: der älteste Zustand ist bereits gemerkt.
    pastRef.current = [...pastRef.current, prev].slice(-TIMELINE_HISTORY_LIMIT);
    commit();
  }, [commit]);

  const undo = useCallback((): boolean => {
    const prev = pastRef.current[pastRef.current.length - 1];
    if (prev === undefined) return false;
    pastRef.current = pastRef.current.slice(0, -1);
    futureRef.current = [...futureRef.current, valueRef.current];
    lastPushAtRef.current = null;
    setCurrent(prev);
    commit();
    return true;
  }, [commit, setCurrent]);

  const redo = useCallback((): boolean => {
    const next = futureRef.current[futureRef.current.length - 1];
    if (next === undefined) return false;
    futureRef.current = futureRef.current.slice(0, -1);
    pastRef.current = [...pastRef.current, valueRef.current];
    lastPushAtRef.current = null;
    setCurrent(next);
    commit();
    return true;
  }, [commit, setCurrent]);

  const clear = useCallback(() => {
    pastRef.current = [];
    futureRef.current = [];
    lastPushAtRef.current = null;
    commit();
  }, [commit]);

  useEffect(
    () => () => {
      pastRef.current = [];
      futureRef.current = [];
      lastPushAtRef.current = null;
    },
    [],
  );

  return { undo, redo, canUndo: pastRef.current.length > 0, canRedo: futureRef.current.length > 0, record, clear };
}
